/**
 * Capture SPP output openings from the prover worker and match them to the
 * commitments in the payload about to be signed. Missing openings fail closed
 * later in the sign gate.
 */

import {
  Networks,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import { SPP_POOL_APPLICATION_FEE_STROOPS } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { decodeTransactEconomics } from '@solanym/wallet-core/src/stellar/spp/sppEconomicsBinding.js';
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import { inspectSppAuthEntry } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import type { SppBoundNoteOpenings } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import { readSppHostFeeScope } from './sppHostFeeScope.js';
import { readSppHostOpeningKeys } from './sppHostAccountSurface.js';

const PORT_HANDSHAKE = 'astrym-spp-openings-port';
const BN254 = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

type CapturedPlan = {
  outputAmounts: [string, string];
  recipientNoteKeys: [string | null, string | null];
  samples: number[][];
};

const captures: CapturedPlan[] = [];
let installed = false;

function packagedWorkerUrl(scriptURL: string): URL | null {
  try {
    const parsed = new URL(scriptURL, globalThis.location?.href);
    const origin = globalThis.location?.origin;
    if (!origin || parsed.origin !== origin) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function installSppHostProverOpeningCapture(): void {
  if (installed || typeof Worker === 'undefined') return;
  installed = true;
  const NativeWorker = Worker;
  const Wrapped = function (this: Worker, scriptURL: string | URL, options?: WorkerOptions) {
    const url = String(scriptURL);
    const packaged = packagedWorkerUrl(url);
    const pathname = packaged?.pathname ?? null;
    if (pathname === '/spp/dist/workers/prover-worker.js') {
      const wrapper = new URL('/spp-prover-openings-worker.js', url);
      wrapper.searchParams.set('src', url);
      const worker = new NativeWorker(wrapper, { ...options, type: 'module' });
      bindOpeningsPort(worker);
      return worker;
    }
    if (pathname === '/spp/dist/workers/storage-worker.js') {
      return new NativeWorker(scriptURL, { ...options, type: 'module' });
    }
    return new NativeWorker(scriptURL, options);
  } as unknown as typeof Worker;
  Wrapped.prototype = NativeWorker.prototype;
  globalThis.Worker = Wrapped;
}

/**
 * Private capture port for one openings worker owned by this host page.
 * Messages on any other port or channel are ignored.
 */
function bindOpeningsPort(worker: Worker): void {
  if (typeof MessageChannel === 'undefined') return;
  const channel = new MessageChannel();
  channel.port1.addEventListener('message', (event: MessageEvent<CapturedPlan>) => {
    const data = event.data;
    if (!data || !Array.isArray(data.outputAmounts) || !Array.isArray(data.samples)) return;
    captures.push(data);
    if (captures.length > 4) captures.shift();
    relaySppProverCaptureToServiceWorker(data);
  });
  channel.port1.start();
  worker.postMessage({ type: PORT_HANDSHAKE }, [channel.port2]);
}

/**
 * The openings worker cannot reach the service worker directly (dedicated
 * workers have no chrome.runtime). The host page forwards each capture over
 * the host bridge; the SW accepts it only from the spp-host document.
 */
function relaySppProverCaptureToServiceWorker(data: CapturedPlan): void {
  try {
    if (typeof chrome === 'undefined' || typeof chrome.runtime?.sendMessage !== 'function') return;
    void Promise.resolve(chrome.runtime.sendMessage({
      channel: 'astrym-spp-host-bridge',
      type: 'SPP_HOST_PROVER_CAPTURE',
      payload: {
        outputAmounts: data.outputAmounts,
        recipientNoteKeys: data.recipientNoteKeys,
        samples: data.samples,
      },
    })).catch(() => undefined);
  } catch {
    // Best effort: a missing capture still fails closed at signing.
  }
}

export function resetSppHostProverOpeningsForTests(): void {
  captures.length = 0;
  installed = false;
}

export function rememberSppHostProverCaptureForTests(plan: CapturedPlan): void {
  captures.push(plan);
}

export function readSppHostProverCapturesForTests(): CapturedPlan[] {
  return captures.slice();
}

/** Build openings for the active payment, or null when this sign is not a payment. */
export async function openingsForSppHostSign(
  kind: 'message' | 'transaction' | 'auth_entry',
  input: string,
  account: string,
  recipient: string | null = null,
): Promise<SppBoundNoteOpenings | null> {
  const scope = readSppHostFeeScope();
  if (!scope || kind === 'message') return null;
  if (scope.operation !== 'deposit' && scope.operation !== 'transfer' && scope.operation !== 'withdraw') {
    return null;
  }
  let commitments: { commitment0: string; commitment1: string; extAmount: bigint };
  try {
    commitments = commitmentsOf(kind, input, account);
  } catch {
    return null;
  }
  const keys = await readSppHostOpeningKeys(recipient);
  for (let index = captures.length - 1; index >= 0; index -= 1) {
    const opened = openCapture(
      captures[index]!,
      commitments,
      keys.ownNoteKeyHex,
      scope.operation,
    );
    if (opened) {
      captures.splice(index, 1);
      return opened;
    }
  }
  throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: missing note opening');
}

function commitmentsOf(
  kind: 'transaction' | 'auth_entry',
  input: string,
  account: string,
): { commitment0: string; commitment1: string; extAmount: bigint } {
  let args: xdr.ScVal[];
  if (kind === 'auth_entry') {
    args = inspectSppAuthEntry(input, account).args;
  } else {
    const parsed = TransactionBuilder.fromXDR(input, Networks.TESTNET);
    if (!('operations' in parsed) || parsed.operations.length !== 1) {
      throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: payment envelope is not one invocation');
    }
    const op = parsed.operations[0] as { func?: { invokeContract?: { args?: xdr.ScVal[] } } };
    const invokeArgs = op.func?.invokeContract?.args;
    if (!invokeArgs || invokeArgs.length !== 3) {
      throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: payment envelope is missing transact arguments');
    }
    args = invokeArgs;
  }
  const decoded = decodeTransactEconomics(args[0]!, args[1]!, args[2]!, account);
  return {
    commitment0: decoded.outputCommitment0Hex,
    commitment1: decoded.outputCommitment1Hex,
    extAmount: decoded.extAmount,
  };
}

function openCapture(
  plan: CapturedPlan,
  commitments: { commitment0: string; commitment1: string; extAmount: bigint },
  ownNoteKeyHex: string,
  operation: 'deposit' | 'transfer' | 'withdraw',
): SppBoundNoteOpenings | null {
  const output0 = openOne(plan.outputAmounts[0], plan.recipientNoteKeys[0], ownNoteKeyHex, plan.samples, commitments.commitment0);
  const output1 = openOne(plan.outputAmounts[1], plan.recipientNoteKeys[1], ownNoteKeyHex, plan.samples, commitments.commitment1);
  if (!output0 || !output1) return null;
  const fee = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);
  let recipientNoteKeyHex = ownNoteKeyHex;
  let recipientAmount = 0n;
  switch (operation) {
    case 'deposit':
      recipientAmount = commitments.extAmount - fee;
      break;
    case 'transfer':
      recipientNoteKeyHex = output0.notePublicKeyHex !== ownNoteKeyHex
        ? output0.notePublicKeyHex
        : output1.notePublicKeyHex;
      if (recipientNoteKeyHex === ownNoteKeyHex) return null;
      recipientAmount = output0.notePublicKeyHex === recipientNoteKeyHex
        ? BigInt(output0.amountStroops)
        : BigInt(output1.amountStroops);
      break;
    case 'withdraw':
      recipientAmount = 0n;
      break;
    default: {
      const unexpected: never = operation;
      throw new Error(`unknown payment operation ${String(unexpected)}`);
    }
  }
  const outputs = [output0, output1];
  const recipientIndexes = [0, 1].filter((index) => (
    outputs[index]!.notePublicKeyHex === recipientNoteKeyHex
    && BigInt(outputs[index]!.amountStroops) === recipientAmount
  ));
  if (recipientIndexes.length !== 1) return null;
  const change = outputs[1 - recipientIndexes[0]!]!;
  if (change.notePublicKeyHex !== ownNoteKeyHex) return null;
  return {
    ownNoteKeyHex,
    recipientNoteKeyHex,
    expectedChangeStroops: change.amountStroops,
    output0,
    output1,
  };
}

function openOne(
  amount: string,
  recipientKey: string | null,
  ownNoteKeyHex: string,
  samples: number[][],
  commitmentHex: string,
): { notePublicKeyHex: string; amountStroops: string; blindingHex: string } | null {
  if (!/^[0-9]+$/.test(amount)) return null;
  const notePublicKeyHex = keyHex(recipientKey) ?? ownNoteKeyHex;
  const matches: string[] = [];
  for (const sample of samples) {
    if (sample.length !== 32) continue;
    const blindingHex = reduceBlinding(sample);
    if (commitmentOf(amount, notePublicKeyHex, blindingHex) === commitmentHex) matches.push(blindingHex);
  }
  if (matches.length !== 1) return null;
  return { notePublicKeyHex, amountStroops: amount, blindingHex: matches[0]! };
}

function keyHex(value: string | null): string | null {
  if (!value) return null;
  const hex = value.replace(/^0x/i, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}

function reduceBlinding(sample: number[]): string {
  let value = 0n;
  for (let index = 0; index < 32; index += 1) value += BigInt(sample[index]!) << (8n * BigInt(index));
  value %= BN254;
  let hex = '';
  for (let index = 0; index < 32; index += 1) {
    hex += Number(value & 0xffn).toString(16).padStart(2, '0');
    value >>= 8n;
  }
  return hex;
}

function commitmentOf(amount: string, notePublicKeyHex: string, blindingHex: string): string {
  const commitment = sppNoteCommitment(
    BigInt(amount),
    hexBytes(notePublicKeyHex),
    hexBytes(blindingHex),
  );
  return commitment.toString(16).padStart(64, '0');
}

function hexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

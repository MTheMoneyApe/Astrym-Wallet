/**
 * Service-worker copy of prover openings. Blindings arrive only from the
 * packaged openings worker and are matched to registry keys fetched here.
 */

import { Networks, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { SPP_POOL_APPLICATION_FEE_STROOPS } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { decodeTransactEconomics } from '@solanym/wallet-core/src/stellar/spp/sppEconomicsBinding.js';
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import {
  inspectSppAuthEntry,
  readSppPendingAstrymPaymentIntent,
  type SppBoundNoteOpenings,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import { fetchAstrymRegistryNoteKey } from './sppAstrymRegistryLookup.js';

const BN254 = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;

export type SppProverCapture = {
  outputAmounts: [string, string];
  recipientNoteKeys: [string | null, string | null];
  samples: number[][];
};

const captures: SppProverCapture[] = [];

export function rememberSppProverCapture(plan: SppProverCapture): void {
  captures.push(plan);
  if (captures.length > 4) captures.shift();
}

export function resetSppProverCapturesForTests(): void {
  captures.length = 0;
}

export async function openingsForSwSign(
  kind: 'transaction' | 'auth_entry',
  input: string,
  account: string,
): Promise<SppBoundNoteOpenings> {
  const intent = readSppPendingAstrymPaymentIntent(account);
  if (!intent || (intent.operation !== 'deposit' && intent.operation !== 'transfer' && intent.operation !== 'withdraw')) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: payment openings need exactly one unused approval');
  }
  const ownNoteKeyHex = await fetchAstrymRegistryNoteKey(account);
  const recipientNoteKeyHex = intent.operation === 'transfer'
    ? await fetchAstrymRegistryNoteKey(requireRecipient(intent.recipient))
    : ownNoteKeyHex;
  const commitments = commitmentsOf(kind, input, account);
  for (let index = captures.length - 1; index >= 0; index -= 1) {
    const opened = openCapture(captures[index]!, commitments, ownNoteKeyHex, recipientNoteKeyHex, intent.operation);
    if (opened) {
      captures.splice(index, 1);
      return opened;
    }
  }
  throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: missing note opening');
}

function requireRecipient(recipient: string | null): string {
  if (!recipient) throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: transfer recipient is missing');
  return recipient;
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
  plan: SppProverCapture,
  commitments: { commitment0: string; commitment1: string; extAmount: bigint },
  ownNoteKeyHex: string,
  recipientNoteKeyHex: string,
  operation: 'deposit' | 'transfer' | 'withdraw',
): SppBoundNoteOpenings | null {
  const output0 = openOne(plan.outputAmounts[0], plan.recipientNoteKeys[0], ownNoteKeyHex, plan.samples, commitments.commitment0);
  const output1 = openOne(plan.outputAmounts[1], plan.recipientNoteKeys[1], ownNoteKeyHex, plan.samples, commitments.commitment1);
  if (!output0 || !output1) return null;
  const fee = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);
  let recipientAmount = 0n;
  switch (operation) {
    case 'deposit':
      recipientAmount = commitments.extAmount - fee;
      break;
    case 'transfer':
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
  const commitment = sppNoteCommitment(BigInt(amount), hexBytes(notePublicKeyHex), hexBytes(blindingHex));
  return commitment.toString(16).padStart(64, '0');
}

function hexBytes(hex: string): Uint8Array {
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

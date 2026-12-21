import { Networks, TransactionBuilder } from '@stellar/stellar-sdk';
import {
  claimSignedRegistration, openRegistrationPermit, closeRegistrationPermit, assertRegistrationPermit,
} from '@solanym/wallet-core/src/stellar/spp/SppWalletSignerAdapter.js';
import type { SppOperatorApprovalView } from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';

type Session = {
  account: string;
  generation: number;
  permit: ReturnType<typeof openRegistrationPermit>;
  assertLive: () => Promise<void>;
  checkGeneration?: () => Promise<void>;
  envelope?: string;
  hash?: string;
  reserved?: boolean;
  submitted: boolean;
};
let current: Session | undefined;

export function registrationFor(account: string, generation: number) {
  if (!current) return undefined;
  if (current.account !== account || current.generation !== generation || current.submitted) {
    throw new Error('Registration session mismatch');
  }
  assertRegistrationPermit(current.permit, account);
  return current;
}

export async function withRegistrationSession<T>(
  view: SppOperatorApprovalView,
  assertLive: () => Promise<void>,
  run: (session: Session) => Promise<T>,
): Promise<T> {
  if (current) throw new Error('Registration already in progress');
  const session: Session = {
    account: view.binding.account, generation: view.binding.generation,
    permit: openRegistrationPermit(view), submitted: false, assertLive,
  };
  current = session;
  try {
    await assertLive();
    assertRegistrationPermit(session.permit, session.account);
    return await run(session);
  } finally {
    closeRegistrationPermit(session.permit);
    current = undefined;
  }
}

export function recordRegistrationEnvelope(session: Session, envelope: string, checkGeneration: () => Promise<void>) {
  if (session !== current || session.envelope || session.submitted) throw new Error('Unexpected registration envelope');
  assertRegistrationPermit(session.permit, session.account);
  claimSignedRegistration(session.permit, session.account, envelope);
  const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
  session.hash = Array.from(tx.hash(), byte => byte.toString(16).padStart(2, '0')).join('');
  session.checkGeneration = checkGeneration;
  session.envelope = envelope;
}

// Reserve before awaiting to prevent concurrent resubmission. Never retry a timeout.
export async function takeRegistrationSubmission(body: string): Promise<string | null> {
  const session = current;
  if (!session?.envelope || !session.checkGeneration || session.reserved) return null;
  let rpc;
  try { rpc = JSON.parse(body); } catch { return null; }
  if (!rpc || Array.isArray(rpc) || rpc.jsonrpc !== '2.0' || rpc.method !== 'sendTransaction' ||
      !(typeof rpc.id === 'string' || Number.isSafeInteger(rpc.id)) ||
      Object.keys(rpc).length !== 4 || !rpc.params || Object.keys(rpc.params).length !== 1 ||
      rpc.params.transaction !== session.envelope) return null;
  session.reserved = true;
  await session.assertLive();
  await session.checkGeneration();
  if (session !== current) throw new Error('Registration ended');
  assertRegistrationPermit(session.permit, session.account);
  session.submitted = true;
  return JSON.stringify({ jsonrpc: '2.0', id: rpc.id, method: 'sendTransaction', params: { transaction: session.envelope } });
}

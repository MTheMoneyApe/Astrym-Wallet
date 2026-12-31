/**
 * Remember the exact envelope the service worker signed for a pinned payment.
 * Submit forwarding consumes that envelope once and checks the wallet signature.
 */

import { Keypair, Networks, TransactionBuilder } from '@stellar/stellar-sdk';

let signed: { envelope: string; account: string } | null = null;

export function recordSppSignedPaymentEnvelope(envelope: string, account: string): void {
  signed = { envelope, account };
}

export function takeSppSignedPaymentEnvelope(envelope: string): boolean {
  const current = signed;
  if (!current || current.envelope !== envelope) return false;
  signed = null;
  try {
    const tx = TransactionBuilder.fromXDR(envelope, Networks.TESTNET);
    if (!('signatures' in tx) || tx.signatures.length === 0) return false;
    const hash = tx.hash();
    const keypair = Keypair.fromPublicKey(current.account);
    return tx.signatures.some((decorated) => keypair.verify(hash, decorated.signature));
  } catch {
    return false;
  }
}

export function resetSppSignedPaymentEnvelopeForTests(): void {
  signed = null;
}

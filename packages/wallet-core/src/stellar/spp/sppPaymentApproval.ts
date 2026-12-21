/**
 * E2 payment approvals bound to verified E1 economics.
 *
 * Minting does not require the Testnet broadcast gate and does not sign.
 * Each approval is single-use, time-bounded, and tied to one live session.
 */

import { Networks } from '@stellar/stellar-sdk';
import {
  SppSignerError,
  assertStellarTestnetPassphrase,
  verifySppPaymentEconomicsIntent,
  type SppSignIntent,
} from './sppSignGate.js';
import type { SppNoteOpening, SppPoolEconomicsBinding } from './sppEconomicsBinding.js';

export const SPP_PAYMENT_APPROVAL_TTL_MS = 120_000;
/** Live approvals kept after expired rows are pruned. Mint rejects when this cap is full. */
export const SPP_PAYMENT_APPROVAL_MAX_PENDING = 8;

export type SppPaymentApprovalSession = {
  generation: number;
  account: string;
  networkPassphrase: string;
};

export type SppPaymentApprovalPresentation = {
  intent: SppSignIntent;
  session: SppPaymentApprovalSession;
};

export type SppPaymentApprovalView = {
  id: string;
  intent: SppSignIntent;
  session: SppPaymentApprovalSession;
  mintedAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
};

type StoredPaymentApproval = {
  id: string;
  intent: SppSignIntent;
  session: SppPaymentApprovalSession;
  mintedAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
};

const pending: StoredPaymentApproval[] = [];

function assertSession(session: SppPaymentApprovalSession, account: string): SppPaymentApprovalSession {
  if (!Number.isSafeInteger(session.generation) || session.generation <= 0) {
    throw new SppSignerError(
      'SPP payment approval requires a live prepare generation',
      'INVALID_REQUEST',
    );
  }
  assertStellarTestnetPassphrase(session.networkPassphrase);
  if (session.account !== account) {
    throw new SppSignerError(
      'SPP payment approval session account does not match the intent',
      'UNAUTHORIZED',
    );
  }
  return {
    generation: session.generation,
    account: session.account,
    networkPassphrase: Networks.TESTNET,
  };
}

function economicsEqual(
  left: SppPoolEconomicsBinding,
  right: SppPoolEconomicsBinding,
): boolean {
  return left.extAmountStroops === right.extAmountStroops
    && left.poolFeeStroops === right.poolFeeStroops
    && left.txFeeStroops === right.txFeeStroops
    && left.publicAmountStroops === right.publicAmountStroops
    && left.extRecipient === right.extRecipient
    && left.outputCommitment0Hex === right.outputCommitment0Hex
    && left.outputCommitment1Hex === right.outputCommitment1Hex
    && left.extDataHashHex === right.extDataHashHex
    && left.proofScValXdr === right.proofScValXdr
    && left.extDataScValXdr === right.extDataScValXdr
    && left.authTreeXdr === right.authTreeXdr
    && left.quoteTransactionXdr === right.quoteTransactionXdr
    && left.ownNoteKeyHex === right.ownNoteKeyHex
    && left.recipientNoteKeyHex === right.recipientNoteKeyHex
    && left.expectedChangeStroops === right.expectedChangeStroops
    && left.encryptedOutput0Sha256 === right.encryptedOutput0Sha256
    && left.encryptedOutput1Sha256 === right.encryptedOutput1Sha256;
}

function intentMatches(stored: SppSignIntent, presented: SppSignIntent): boolean {
  if (
    stored.operation !== presented.operation
    || stored.amountStroops !== presented.amountStroops
    || stored.recipient !== presented.recipient
    || stored.networkPassphrase !== presented.networkPassphrase
    || stored.poolContractId !== presented.poolContractId
    || stored.tokenContractId !== presented.tokenContractId
    || stored.maxFeeStroops !== presented.maxFeeStroops
    || stored.account !== presented.account
    || stored.economicsDigestHex !== presented.economicsDigestHex
  ) {
    return false;
  }
  if (!stored.economics || !presented.economics) return false;
  return economicsEqual(stored.economics, presented.economics);
}

function dropExpired(nowMs: number): void {
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.expiresAtMs <= nowMs) pending.splice(i, 1);
  }
}

function findApproval(id: string): StoredPaymentApproval {
  const row = pending.find((item) => item.id === id);
  if (!row) {
    throw new SppSignerError('SPP payment approval was not found', 'UNAUTHORIZED');
  }
  return row;
}

function assertLiveMatch(
  row: StoredPaymentApproval,
  presented: SppPaymentApprovalPresentation,
  nowMs: number,
): SppSignIntent {
  if (row.consumed) {
    throw new SppSignerError('SPP payment approval already used', 'UNAUTHORIZED');
  }
  if (row.expiresAtMs <= nowMs) {
    throw new SppSignerError('SPP payment approval expired', 'UNAUTHORIZED');
  }
  const session = assertSession(presented.session, presented.intent.account);
  if (
    row.session.generation !== session.generation
    || row.session.account !== session.account
    || row.session.networkPassphrase !== session.networkPassphrase
  ) {
    throw new SppSignerError('SPP payment approval session mismatch', 'UNAUTHORIZED');
  }
  const frozen = verifySppPaymentEconomicsIntent(presented.intent);
  if (!intentMatches(row.intent, frozen)) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: presented payment does not match the approval',
      'INVALID_REQUEST',
    );
  }
  return frozen;
}

function freezeOpening(opening: SppNoteOpening | null): SppNoteOpening | null {
  return opening ? Object.freeze({ ...opening }) : null;
}

function freezeEconomics(economics: SppPoolEconomicsBinding): SppPoolEconomicsBinding {
  return Object.freeze({
    ...economics,
    output0: freezeOpening(economics.output0),
    output1: freezeOpening(economics.output1),
  });
}

function freezeIntent(intent: SppSignIntent): SppSignIntent {
  return Object.freeze({
    ...intent,
    economics: intent.economics ? freezeEconomics(intent.economics) : intent.economics ?? null,
  });
}

function freezeSession(session: SppPaymentApprovalSession): SppPaymentApprovalSession {
  return Object.freeze({ ...session });
}

function viewOf(row: StoredPaymentApproval): SppPaymentApprovalView {
  return Object.freeze({
    id: row.id,
    intent: freezeIntent(row.intent),
    session: freezeSession(row.session),
    mintedAtMs: row.mintedAtMs,
    expiresAtMs: row.expiresAtMs,
    consumed: row.consumed,
  });
}

/**
 * Mint one payment approval after E1 economics and session binding succeed.
 * Broadcast and signing gates are not consulted and are not changed.
 */
export function mintSppPaymentApproval(
  intent: SppSignIntent,
  session: SppPaymentApprovalSession,
  nowMs: number = Date.now(),
): string {
  const frozen = freezeIntent(verifySppPaymentEconomicsIntent(intent));
  const bound = freezeSession(assertSession(session, frozen.account));
  dropExpired(nowMs);
  if (pending.length >= SPP_PAYMENT_APPROVAL_MAX_PENDING) {
    throw new SppSignerError(
      'SPP payment approval pending cap exceeded',
      'UNAUTHORIZED',
    );
  }
  const id = crypto.randomUUID();
  pending.push({
    id,
    intent: frozen,
    session: bound,
    mintedAtMs: nowMs,
    expiresAtMs: nowMs + SPP_PAYMENT_APPROVAL_TTL_MS,
    consumed: false,
  });
  return id;
}

/** Check a minted approval without consuming it. */
export function verifySppPaymentApproval(
  id: string,
  presented: SppPaymentApprovalPresentation,
  nowMs: number = Date.now(),
): SppPaymentApprovalView {
  dropExpired(nowMs);
  const row = findApproval(id);
  assertLiveMatch(row, presented, nowMs);
  return viewOf(row);
}

/** Consume a matching approval. A second use is rejected. */
export function consumeSppPaymentApproval(
  id: string,
  presented: SppPaymentApprovalPresentation,
  nowMs: number = Date.now(),
): SppPaymentApprovalView {
  dropExpired(nowMs);
  const row = findApproval(id);
  assertLiveMatch(row, presented, nowMs);
  row.consumed = true;
  return viewOf(row);
}

export function sppPaymentApprovalCount(): number {
  return pending.length;
}

export function revokeSppPaymentApprovals(account?: string): number {
  if (account === undefined) {
    const removed = pending.length;
    pending.length = 0;
    return removed;
  }
  const kept = pending.filter((row) => row.intent.account !== account);
  const removed = pending.length - kept.length;
  pending.length = 0;
  pending.push(...kept);
  return removed;
}

/** Test-only. Production has no message that clears used payment approvals. */
export function resetSppPaymentApprovalsForTests(): void {
  pending.length = 0;
}

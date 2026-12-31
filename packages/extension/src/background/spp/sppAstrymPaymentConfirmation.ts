/**
 * Single-use Astrym Testnet payment confirmations.
 * Used when the popup confirms a payment before a quote XDR exists.
 * Ids are UUIDs so they pass the IPC schema. Replay is rejected.
 */

import type { SppPaymentApprovalSession } from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';
import type { SppSignIntent } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';

const TTL_MS = 120_000;

type StoredConfirmation = {
  id: string;
  intent: SppSignIntent;
  session: SppPaymentApprovalSession;
  expiresAtMs: number;
  consumed: boolean;
};

const pending: StoredConfirmation[] = [];

function dropExpired(nowMs: number): void {
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.expiresAtMs <= nowMs) pending.splice(i, 1);
  }
}

function find(id: string): StoredConfirmation {
  const row = pending.find((item) => item.id === id);
  if (!row) {
    throw Object.assign(new Error('SPP payment confirmation was not found'), {
      name: 'UNAUTHORIZED',
      code: 'UNAUTHORIZED',
    });
  }
  return row;
}

function assertMatch(
  row: StoredConfirmation,
  intent: SppSignIntent,
  session: SppPaymentApprovalSession,
  nowMs: number,
): void {
  if (row.consumed) {
    throw Object.assign(new Error('SPP payment confirmation already used'), {
      name: 'UNAUTHORIZED',
      code: 'UNAUTHORIZED',
    });
  }
  if (row.expiresAtMs <= nowMs) {
    throw Object.assign(new Error('SPP payment confirmation expired'), {
      name: 'UNAUTHORIZED',
      code: 'UNAUTHORIZED',
    });
  }
  if (
    row.session.generation !== session.generation
    || row.session.account !== session.account
    || row.intent.operation !== intent.operation
    || row.intent.amountStroops !== intent.amountStroops
    || row.intent.recipient !== intent.recipient
    || row.intent.poolContractId !== intent.poolContractId
    || row.intent.account !== intent.account
    || row.intent.maxFeeStroops !== intent.maxFeeStroops
  ) {
    throw Object.assign(new Error('SPP payment confirmation does not match the presented payment'), {
      name: 'UNAUTHORIZED',
      code: 'UNAUTHORIZED',
    });
  }
}

export function mintSppAstrymPaymentConfirmation(
  intent: SppSignIntent,
  session: SppPaymentApprovalSession,
  nowMs: number = Date.now(),
): string {
  dropExpired(nowMs);
  const id = crypto.randomUUID();
  pending.push({
    id,
    intent,
    session,
    expiresAtMs: nowMs + TTL_MS,
    consumed: false,
  });
  return id;
}

export function verifySppAstrymPaymentConfirmation(
  id: string,
  intent: SppSignIntent,
  session: SppPaymentApprovalSession,
  nowMs: number = Date.now(),
): void {
  dropExpired(nowMs);
  assertMatch(find(id), intent, session, nowMs);
}

export function consumeSppAstrymPaymentConfirmation(
  id: string,
  intent: SppSignIntent,
  session: SppPaymentApprovalSession,
  nowMs: number = Date.now(),
): void {
  dropExpired(nowMs);
  const row = find(id);
  assertMatch(row, intent, session, nowMs);
  row.consumed = true;
}

export function isSppAstrymPaymentConfirmationId(id: string | null | undefined): boolean {
  return typeof id === 'string' && pending.some((row) => row.id === id);
}

export function resetSppAstrymPaymentConfirmationsForTests(): void {
  pending.length = 0;
}

/** Drop stored Astrym payment confirmations on lock, reset, or account switch. */
export function revokeSppAstrymPaymentConfirmations(account?: string): void {
  if (!account) {
    pending.length = 0;
    return;
  }
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.intent.account === account) pending.splice(i, 1);
  }
}

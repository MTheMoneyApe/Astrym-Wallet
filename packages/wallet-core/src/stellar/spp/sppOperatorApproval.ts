/**
 * E3 Testnet-only per-transaction operator approvals.
 *
 * Each approval is a single-use, 120s challenge bound to one action, account,
 * and live prepare generation. Minting never opens broadcast, signing,
 * private-payment, or Public network gates. The Public network is rejected unconditionally.
 */

import { Networks } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import {
  SppSignerError,
  verifySppPaymentEconomicsIntent,
  type SppSignIntent,
} from './sppSignGate.js';
import {
  astrymTestnetPinInputForPool,
  isSppAstrymTestnetPinnedTarget,
} from './sppBroadcastGate.js';
import { assertSppTestnetPaymentAmountBound } from './sppFeePolicy.js';
import {
  verifySppPaymentApproval,
  type SppPaymentApprovalPresentation,
} from './sppPaymentApproval.js';

export const SPP_OPERATOR_APPROVAL_TTL_MS = 120_000;
/** Live approvals kept after expired rows are pruned. Mint rejects when this cap is full. */
export const SPP_OPERATOR_APPROVAL_MAX_PENDING = 8;

export type SppOperatorApprovalAction =
  | 'register_public_keys'
  | 'deposit'
  | 'transfer'
  | 'withdraw';

export type SppOperatorApprovalBinding = {
  action: SppOperatorApprovalAction;
  account: string;
  networkPassphrase: string;
  generation: number;
  registryContractId: string | null;
  poolContractId: string | null;
  amountStroops: string | null;
  recipient: string | null;
  maxFeeStroops: string;
  paymentApprovalId: string | null;
  economicsDigestHex: string | null;
  registerNoteKeyHex: string | null;
  registerEncryptionKeyHex: string | null;
};

export type SppOperatorApprovalView = {
  id: string;
  challengeHex: string;
  binding: SppOperatorApprovalBinding;
  mintedAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
};

type StoredOperatorApproval = {
  id: string;
  challengeHex: string;
  binding: SppOperatorApprovalBinding;
  mintedAtMs: number;
  expiresAtMs: number;
  consumed: boolean;
  globalEpoch: number;
  accountEpoch: number;
};

const pending: StoredOperatorApproval[] = [];
let globalEpoch = 0;
const accountEpochs = new Map<string, number>();

export function sppOperatorApprovalEpoch(): number {
  return globalEpoch;
}

export function sppOperatorApprovalAccountEpoch(account: string): number {
  return accountEpochs.get(account) ?? 0;
}

function rowRevoked(row: StoredOperatorApproval): boolean {
  return row.globalEpoch !== globalEpoch
    || row.accountEpoch !== sppOperatorApprovalAccountEpoch(row.binding.account);
}

/** Public network, Futurenet, and every non-Testnet passphrase fail. There is no override. */
export function assertSppOperatorApprovalTestnetOnly(passphrase: string): void {
  if (passphrase !== Networks.TESTNET) {
    throw new SppSignerError(
      'SPP operator approval is Testnet-only; Public network is rejected',
      'UNAUTHORIZED',
    );
  }
}

function hexOf(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

function challengeHexOf(binding: SppOperatorApprovalBinding): string {
  const canonical = [
    'spp-operator-approval-v1',
    binding.action,
    binding.account,
    binding.networkPassphrase,
    String(binding.generation),
    binding.registryContractId ?? '',
    binding.poolContractId ?? '',
    binding.amountStroops ?? '',
    binding.recipient ?? '',
    binding.maxFeeStroops,
    binding.paymentApprovalId ?? '',
    binding.economicsDigestHex ?? '',
    binding.registerNoteKeyHex ?? '',
    binding.registerEncryptionKeyHex ?? '',
  ].join('|');
  return hexOf(sha256(new TextEncoder().encode(canonical)));
}

function freezeBinding(binding: SppOperatorApprovalBinding): SppOperatorApprovalBinding {
  return Object.freeze({ ...binding });
}

function assertGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation <= 0) {
    throw new SppSignerError(
      'SPP operator approval requires a live prepare generation',
      'INVALID_REQUEST',
    );
  }
}

function assertHex32(value: string | null, label: string): string {
  if (!value || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new SppSignerError(`SPP operator approval ${label} is missing`, 'INVALID_REQUEST');
  }
  return value.toLowerCase();
}

function assertFee(maxFeeStroops: string): void {
  if (!/^[1-9][0-9]*$/.test(maxFeeStroops)) {
    throw new SppSignerError('SPP operator approval max fee is invalid', 'INVALID_REQUEST');
  }
}

function normalizeRegister(binding: SppOperatorApprovalBinding): SppOperatorApprovalBinding {
  if (
    binding.poolContractId
    || binding.amountStroops
    || binding.recipient
    || binding.paymentApprovalId
    || binding.economicsDigestHex
  ) {
    throw new SppSignerError(
      'SPP operator approval for register_public_keys cannot carry a payment intent',
      'INVALID_REQUEST',
    );
  }
  if (!binding.registryContractId) {
    throw new SppSignerError(
      'SPP operator approval for register_public_keys requires a registry contract',
      'INVALID_REQUEST',
    );
  }
  return freezeBinding({
    action: 'register_public_keys',
    account: binding.account,
    networkPassphrase: Networks.TESTNET,
    generation: binding.generation,
    registryContractId: binding.registryContractId,
    poolContractId: null,
    amountStroops: null,
    recipient: null,
    maxFeeStroops: binding.maxFeeStroops,
    paymentApprovalId: null,
    economicsDigestHex: null,
    registerNoteKeyHex: assertHex32(binding.registerNoteKeyHex, 'note key'),
    registerEncryptionKeyHex: assertHex32(binding.registerEncryptionKeyHex, 'encryption key'),
  });
}

function normalizeAstrymPaymentConfirmation(
  binding: SppOperatorApprovalBinding,
  payment: SppPaymentApprovalPresentation,
): SppOperatorApprovalBinding {
  const intent = payment.intent;
  if (
    intent.operation !== 'deposit'
    && intent.operation !== 'transfer'
    && intent.operation !== 'withdraw'
  ) {
    throw new SppSignerError(
      'SPP operator approval action does not match the payment confirmation',
      'UNAUTHORIZED',
    );
  }
  if (intent.operation !== binding.action) {
    throw new SppSignerError(
      'SPP operator approval action does not match the payment confirmation',
      'UNAUTHORIZED',
    );
  }
  if (intent.account !== binding.account || payment.session.account !== binding.account) {
    throw new SppSignerError(
      'SPP operator approval account does not match the payment confirmation',
      'UNAUTHORIZED',
    );
  }
  if (payment.session.generation !== binding.generation) {
    throw new SppSignerError(
      'SPP operator approval generation does not match the payment confirmation',
      'UNAUTHORIZED',
    );
  }
  assertSppOperatorApprovalTestnetOnly(intent.networkPassphrase);
  assertSppOperatorApprovalTestnetOnly(payment.session.networkPassphrase);
  try {
    assertSppTestnetPaymentAmountBound(intent.operation, intent.amountStroops);
  } catch (error) {
    throw new SppSignerError(
      error instanceof Error ? error.message : 'SPP_AMOUNT_BOUND',
      'INVALID_REQUEST',
    );
  }
  if (
    binding.poolContractId !== intent.poolContractId
    || binding.amountStroops !== intent.amountStroops
    || binding.recipient !== intent.recipient
    || binding.maxFeeStroops !== intent.maxFeeStroops
  ) {
    throw new SppSignerError(
      'SPP operator approval payment fields do not match the payment confirmation',
      'UNAUTHORIZED',
    );
  }
  return freezeBinding({
    action: intent.operation,
    account: intent.account,
    networkPassphrase: Networks.TESTNET,
    generation: binding.generation,
    registryContractId: null,
    poolContractId: intent.poolContractId,
    amountStroops: intent.amountStroops,
    recipient: intent.recipient,
    maxFeeStroops: intent.maxFeeStroops,
    paymentApprovalId: binding.paymentApprovalId,
    economicsDigestHex: null,
    registerNoteKeyHex: null,
    registerEncryptionKeyHex: null,
  });
}

function normalizePayment(
  binding: SppOperatorApprovalBinding,
  payment: SppPaymentApprovalPresentation | undefined,
  nowMs: number,
): SppOperatorApprovalBinding {
  if (binding.registerNoteKeyHex || binding.registerEncryptionKeyHex || binding.registryContractId) {
    throw new SppSignerError(
      'SPP operator approval for a payment cannot carry registration keys',
      'INVALID_REQUEST',
    );
  }
  if (
    payment
    && !payment.intent.economics
    && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(payment.intent.poolContractId))
  ) {
    return normalizeAstrymPaymentConfirmation(binding, payment);
  }
  if (!binding.paymentApprovalId || !payment) {
    throw new SppSignerError(
      'SPP operator approval for a payment requires a live E2 payment approval',
      'UNAUTHORIZED',
    );
  }
  const verified = verifySppPaymentApproval(binding.paymentApprovalId, payment, nowMs);
  const frozen = verifySppPaymentEconomicsIntent(verified.intent);
  if (frozen.operation !== binding.action) {
    throw new SppSignerError(
      'SPP operator approval action does not match the E2 payment approval',
      'UNAUTHORIZED',
    );
  }
  if (frozen.account !== binding.account || payment.session.account !== binding.account) {
    throw new SppSignerError(
      'SPP operator approval account does not match the E2 payment approval',
      'UNAUTHORIZED',
    );
  }
  if (payment.session.generation !== binding.generation) {
    throw new SppSignerError(
      'SPP operator approval generation does not match the E2 payment approval',
      'UNAUTHORIZED',
    );
  }
  assertSppOperatorApprovalTestnetOnly(frozen.networkPassphrase);
  assertSppOperatorApprovalTestnetOnly(payment.session.networkPassphrase);
  if (!frozen.economicsDigestHex) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: operator approval requires verified E1 economics',
      'INVALID_REQUEST',
    );
  }
  const presentedDigest = binding.economicsDigestHex?.toLowerCase() ?? null;
  const frozenDigest = frozen.economicsDigestHex.toLowerCase();
  if (
    binding.poolContractId !== frozen.poolContractId
    || binding.amountStroops !== frozen.amountStroops
    || binding.recipient !== frozen.recipient
    || binding.maxFeeStroops !== frozen.maxFeeStroops
    || presentedDigest !== frozenDigest
  ) {
    throw new SppSignerError(
      'SPP operator approval payment fields do not match the E2 payment approval',
      'UNAUTHORIZED',
    );
  }
  return freezeBinding({
    action: frozen.operation,
    account: frozen.account,
    networkPassphrase: Networks.TESTNET,
    generation: binding.generation,
    registryContractId: null,
    poolContractId: frozen.poolContractId,
    amountStroops: frozen.amountStroops,
    recipient: frozen.recipient,
    maxFeeStroops: frozen.maxFeeStroops,
    paymentApprovalId: binding.paymentApprovalId,
    economicsDigestHex: frozen.economicsDigestHex,
    registerNoteKeyHex: null,
    registerEncryptionKeyHex: null,
  });
}

function normalizeBinding(
  binding: SppOperatorApprovalBinding,
  payment: SppPaymentApprovalPresentation | undefined,
  nowMs: number,
): SppOperatorApprovalBinding {
  if (!binding.account) {
    throw new SppSignerError('SPP operator approval account is missing', 'INVALID_REQUEST');
  }
  assertGeneration(binding.generation);
  assertSppOperatorApprovalTestnetOnly(binding.networkPassphrase);
  assertFee(binding.maxFeeStroops);
  switch (binding.action) {
    case 'register_public_keys':
      return normalizeRegister(binding);
    case 'deposit':
    case 'transfer':
    case 'withdraw':
      return normalizePayment(binding, payment, nowMs);
    default: {
      const unexpected: never = binding.action;
      throw new SppSignerError(`Unknown SPP operator action ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function bindingsEqual(
  left: SppOperatorApprovalBinding,
  right: SppOperatorApprovalBinding,
): boolean {
  return left.action === right.action
    && left.account === right.account
    && left.networkPassphrase === right.networkPassphrase
    && left.generation === right.generation
    && left.registryContractId === right.registryContractId
    && left.poolContractId === right.poolContractId
    && left.amountStroops === right.amountStroops
    && left.recipient === right.recipient
    && left.maxFeeStroops === right.maxFeeStroops
    && left.paymentApprovalId === right.paymentApprovalId
    && left.economicsDigestHex === right.economicsDigestHex
    && left.registerNoteKeyHex === right.registerNoteKeyHex
    && left.registerEncryptionKeyHex === right.registerEncryptionKeyHex;
}

function dropExpired(nowMs: number): void {
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.expiresAtMs <= nowMs || rowRevoked(pending[i]!)) {
      pending.splice(i, 1);
    }
  }
}

function findApproval(id: string): StoredOperatorApproval {
  const row = pending.find((item) => item.id === id);
  if (!row) {
    throw new SppSignerError('SPP operator approval was not found', 'UNAUTHORIZED');
  }
  return row;
}

function assertLiveMatch(
  row: StoredOperatorApproval,
  presented: SppOperatorApprovalBinding,
  payment: SppPaymentApprovalPresentation | undefined,
  nowMs: number,
): SppOperatorApprovalBinding {
  if (rowRevoked(row)) {
    throw new SppSignerError('SPP operator approval was revoked', 'UNAUTHORIZED');
  }
  if (row.consumed) {
    throw new SppSignerError('SPP operator approval already used', 'UNAUTHORIZED');
  }
  if (row.expiresAtMs <= nowMs) {
    throw new SppSignerError('SPP operator approval expired', 'UNAUTHORIZED');
  }
  const frozen = normalizeBinding(presented, payment, nowMs);
  if (!bindingsEqual(row.binding, frozen) || row.challengeHex !== challengeHexOf(frozen)) {
    throw new SppSignerError(
      'SPP operator approval does not match the presented transaction',
      'UNAUTHORIZED',
    );
  }
  return frozen;
}

function viewOf(row: StoredOperatorApproval): SppOperatorApprovalView {
  return Object.freeze({
    id: row.id,
    challengeHex: row.challengeHex,
    binding: freezeBinding(row.binding),
    mintedAtMs: row.mintedAtMs,
    expiresAtMs: row.expiresAtMs,
    consumed: row.consumed,
  });
}

/**
 * Mint one Testnet-only operator approval. Broadcast and signing gates are
 * not consulted and are not changed.
 */
export function mintSppOperatorApproval(
  binding: SppOperatorApprovalBinding,
  nowMs: number = Date.now(),
  expectedEpoch: number = globalEpoch,
  payment?: SppPaymentApprovalPresentation,
  expectedAccountEpoch: number = sppOperatorApprovalAccountEpoch(binding.account),
): string {
  if (
    expectedEpoch !== globalEpoch
    || expectedAccountEpoch !== sppOperatorApprovalAccountEpoch(binding.account)
  ) {
    throw new SppSignerError('SPP operator approval was revoked before mint', 'UNAUTHORIZED');
  }
  const frozen = normalizeBinding(binding, payment, nowMs);
  dropExpired(nowMs);
  if (pending.length >= SPP_OPERATOR_APPROVAL_MAX_PENDING) {
    throw new SppSignerError(
      'SPP operator approval pending cap exceeded',
      'UNAUTHORIZED',
    );
  }
  const id = crypto.randomUUID();
  pending.push({
    id,
    challengeHex: challengeHexOf(frozen),
    binding: frozen,
    mintedAtMs: nowMs,
    expiresAtMs: nowMs + SPP_OPERATOR_APPROVAL_TTL_MS,
    consumed: false,
    globalEpoch,
    accountEpoch: sppOperatorApprovalAccountEpoch(frozen.account),
  });
  return id;
}

export function verifySppOperatorApproval(
  id: string,
  presented: SppOperatorApprovalBinding,
  nowMs: number = Date.now(),
  payment?: SppPaymentApprovalPresentation,
): SppOperatorApprovalView {
  dropExpired(nowMs);
  const row = findApproval(id);
  assertLiveMatch(row, presented, payment, nowMs);
  return viewOf(row);
}

export function consumeSppOperatorApproval(
  id: string,
  presented: SppOperatorApprovalBinding,
  nowMs: number = Date.now(),
  payment?: SppPaymentApprovalPresentation,
): SppOperatorApprovalView {
  dropExpired(nowMs);
  const row = findApproval(id);
  assertLiveMatch(row, presented, payment, nowMs);
  row.consumed = true;
  const view = viewOf(row);
  if (row.binding.action === 'register_public_keys') registrationReceipts.set(view, row);
  return view;
}

export function sppOperatorApprovalCount(): number {
  return pending.length;
}

export function revokeSppOperatorApprovals(account?: string): number {
  if (account === undefined) {
    globalEpoch += 1;
    accountEpochs.clear();
    const removed = pending.length;
    pending.length = 0;
    return removed;
  }
  accountEpochs.set(account, sppOperatorApprovalAccountEpoch(account) + 1);
  const kept = pending.filter((row) => row.binding.account !== account);
  const removed = pending.length - kept.length;
  pending.length = 0;
  pending.push(...kept);
  return removed;
}

/** Test-only. Production has no message that clears used operator approvals. */
export function resetSppOperatorApprovalsForTests(): void {
  pending.length = 0;
  globalEpoch = 0;
  accountEpochs.clear();
}

// Only an actual consumed operator approval can begin a registration.
// Neither a structured clone nor a caller-supplied "consumed" flag is a receipt.
const registrationReceipts = new WeakMap<SppOperatorApprovalView, StoredOperatorApproval>();

export function claimRegistrationReceipt(view: SppOperatorApprovalView): () => void {
  const row = registrationReceipts.get(view);
  if (!row || row.binding.action !== 'register_public_keys') throw new SppSignerError('Invalid registration receipt');
  registrationReceipts.delete(view);
  const check = () => {
    if (rowRevoked(row) || Date.now() >= row.expiresAtMs || !pending.includes(row)) {
      throw new SppSignerError('Registration receipt expired or revoked');
    }
  };
  check();
  return check;
}

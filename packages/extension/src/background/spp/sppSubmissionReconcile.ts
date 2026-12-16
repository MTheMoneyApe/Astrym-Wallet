/**
 * Durable ambiguous-submission lock and getTransaction reconciliation.
 * The only RPC method this module builds is getTransaction, and only after
 * the Soroban read allowlist accepts the body.
 */

import { STELLAR_SOROBAN_TESTNET_RPC } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import {
  listUnresolvedSubmissions,
  reconcileUnresolvedSubmission,
  setUnresolvedSubmissionStore,
  type ReconcileTxStatus,
  type SubmissionReconcileResult,
  type UnresolvedSubmissionRecord,
  type UnresolvedSubmissionStore,
} from '@solanym/wallet-core/src/stellar/spp/sppExecutionGuard.js';
import {
  allowlistedGetTransactionBody,
  allowlistedSorobanReadBody,
} from './sppHostBridgeHandlers.js';

export const SPP_UNRESOLVED_SUBMISSIONS_KEY = 'astrym.spp.unresolvedSubmissions';

/** One popup open or worker start must not fan out an unbounded getTransaction burst. */
export const SPP_RECONCILE_RECORDS_PER_PASS = 8;
export const SPP_RECONCILE_MIN_INTERVAL_MS = 5_000;
export const SPP_RECONCILE_DIRECT_TIMEOUT_MS = 10_000;
/** Popup payload cap. Separate from the RPC body cap. */
export const SPP_RECONCILE_RESPONSE_MAX_BYTES = 4_096;
/** getTransaction JSON cap. A real result fits; an unbounded body does not. */
export const SPP_RECONCILE_RPC_MAX_BYTES = 65_536;

type ChromeLocalArea = {
  get: (
    key: string,
    callback?: (items: Record<string, unknown>) => void,
  ) => Promise<Record<string, unknown>> | void;
  set: (
    items: Record<string, unknown>,
    callback?: () => void,
  ) => Promise<void> | void;
};

function chromeLocal(): ChromeLocalArea | null {
  const local = (globalThis as { chrome?: { storage?: { local?: ChromeLocalArea } } }).chrome?.storage
    ?.local;
  if (!local?.get || !local?.set) return null;
  return local;
}

function lastChromeError(): string | null {
  try {
    const message = (globalThis as { chrome?: { runtime?: { lastError?: { message?: string } } } }).chrome
      ?.runtime?.lastError?.message;
    return message ?? null;
  } catch {
    return null;
  }
}

function storageGet(local: ChromeLocalArea, key: string): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (items: Record<string, unknown> | undefined) => {
      if (settled) return;
      settled = true;
      resolve(items ?? {});
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    try {
      const maybe = local.get(key, (items) => {
        const err = lastChromeError();
        if (err) fail(new Error(err));
        else finish(items);
      });
      if (maybe && typeof (maybe as Promise<unknown>).then === 'function') {
        void (maybe as Promise<Record<string, unknown>>).then(finish, fail);
      }
    } catch (error) {
      fail(error);
    }
  });
}

function storageSet(local: ChromeLocalArea, items: Record<string, unknown>): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error(String(error)));
    };
    try {
      const maybe = local.set(items, () => {
        const err = lastChromeError();
        if (err) fail(new Error(err));
        else finish();
      });
      if (maybe && typeof (maybe as Promise<unknown>).then === 'function') {
        void (maybe as Promise<void>).then(finish, fail);
      }
    } catch (error) {
      fail(error);
    }
  });
}

export function parseUnresolvedSubmissionRecords(raw: unknown): UnresolvedSubmissionRecord[] {
  if (!Array.isArray(raw)) return [];
  const records: UnresolvedSubmissionRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const fingerprint = (item as { fingerprint?: unknown }).fingerprint;
    const hashes = (item as { hashes?: unknown }).hashes;
    const at = (item as { at?: unknown }).at;
    if (typeof fingerprint !== 'string' || !Array.isArray(hashes)) continue;
    const kept = hashes.filter((hash): hash is string => typeof hash === 'string' && hash.length > 0);
    if (kept.length === 0) continue;
    records.push({
      fingerprint,
      hashes: kept,
      at: typeof at === 'number' && Number.isFinite(at) ? at : Date.now(),
    });
  }
  return records;
}

export function chromeLocalUnresolvedStore(local: ChromeLocalArea = chromeLocal()!): UnresolvedSubmissionStore {
  return {
    async read() {
      const raw = await storageGet(local, SPP_UNRESOLVED_SUBMISSIONS_KEY);
      return parseUnresolvedSubmissionRecords(raw[SPP_UNRESOLVED_SUBMISSIONS_KEY]);
    },
    async write(records) {
      await storageSet(local, {
        [SPP_UNRESOLVED_SUBMISSIONS_KEY]: records.map((record) => ({
          fingerprint: record.fingerprint,
          hashes: [...record.hashes],
          at: record.at,
        })),
      });
    },
  };
}

/** Point the guard at chrome.storage.local. No-op when the extension API is absent. */
export function installChromeUnresolvedSubmissionStore(): void {
  const local = chromeLocal();
  if (!local) return;
  setUnresolvedSubmissionStore(chromeLocalUnresolvedStore(local));
}

export type SorobanTxStatus = ReconcileTxStatus | 'UNKNOWN';

export function parseSorobanGetTransactionStatus(body: string): SorobanTxStatus {
  try {
    const parsed = JSON.parse(body) as { result?: { status?: unknown } };
    const status = parsed.result?.status;
    switch (status) {
      case 'SUCCESS':
      case 'FAILED':
      case 'NOT_FOUND':
        return status;
      default:
        return 'UNKNOWN';
    }
  } catch {
    return 'UNKNOWN';
  }
}

/**
 * Fetch one hash with getTransaction. The body is the allowlisted rebuild;
 * anything else is not sent.
 */
export async function readAllowlistedGetTransactionStatus(
  hash: string,
  fetchRead: (url: string, init?: RequestInit) => Promise<Response>,
  rpcUrl: string = STELLAR_SOROBAN_TESTNET_RPC,
): Promise<SorobanTxStatus> {
  const body = allowlistedGetTransactionBody(hash);
  if (!body) return 'UNKNOWN';
  const forwarded = allowlistedSorobanReadBody(body);
  if (!forwarded) return 'UNKNOWN';
  let method: unknown;
  try {
    method = (JSON.parse(forwarded) as { method?: unknown }).method;
  } catch {
    return 'UNKNOWN';
  }
  if (method !== 'getTransaction') return 'UNKNOWN';
  try {
    const response = await fetchRead(rpcUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: forwarded,
    });
    if (!response.ok) return 'UNKNOWN';
    const text = await readBoundedResponseText(response, SPP_RECONCILE_RPC_MAX_BYTES);
    if (text === null) return 'UNKNOWN';
    return parseSorobanGetTransactionStatus(text);
  } catch {
    return 'UNKNOWN';
  }
}

async function readBoundedResponseText(response: Response, maxBytes: number): Promise<string | null> {
  const body = response.body;
  if (!body) return '';
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export type SppSubmissionLockState = {
  fingerprint: string;
  locked: boolean;
  pending: boolean;
  confirmation: 'confirmed' | 'failed' | 'unknown';
};

function lockStateFromReconcile(
  fingerprint: string,
  result: SubmissionReconcileResult,
): SppSubmissionLockState {
  if (result.locked) {
    return { fingerprint, locked: true, pending: true, confirmation: 'unknown' };
  }
  switch (result.confirmation) {
    case 'confirmed':
    case 'failed':
    case 'unknown':
      return {
        fingerprint,
        locked: false,
        pending: false,
        confirmation: result.confirmation,
      };
    default: {
      const unexpected: never = result.confirmation;
      return unexpected;
    }
  }
}

let reconcilePass: Promise<SppSubmissionLockState[]> | null = null;
let reconcileFinishedAt = 0;
let reconcileCached: SppSubmissionLockState[] = [];
const reconcileAttemptAt = new Map<string, number>();

export type SppReconcileFailure = {
  name: string;
  message: string;
};

let reconcileFailure: SppReconcileFailure | null = null;

export function sppReconcileFailure(): SppReconcileFailure | null {
  return reconcileFailure;
}

/** Fail-closed: record the error and leave unresolved locks in place. */
export function recordSppReconcileFailure(error: unknown): void {
  const name = error instanceof Error && error.name ? error.name.slice(0, 80) : 'Error';
  const raw = error instanceof Error && error.message ? error.message : 'Reconcile failed';
  const message = raw.replace(/[A-Fa-f0-9]{16,}/g, '[redacted]').slice(0, 180);
  reconcileFailure = { name, message };
  console.error(`SPP submission reconcile failed (${name})`);
}

export function resetSppSubmissionReconcileScheduleForTests(): void {
  reconcilePass = null;
  reconcileFinishedAt = 0;
  reconcileCached = [];
  reconcileAttemptAt.clear();
  reconcileFailure = null;
}

function submissionResponseBytes(states: readonly SppSubmissionLockState[]): number {
  return new TextEncoder().encode(JSON.stringify({ submissions: states })).byteLength;
}

function fitsResponseCap(states: readonly SppSubmissionLockState[], next: SppSubmissionLockState): boolean {
  return submissionResponseBytes([...states, next]) <= SPP_RECONCILE_RESPONSE_MAX_BYTES;
}

/**
 * Reconcile durable unresolved fingerprints through the Soroban read allowlist.
 * getTransaction is the only RPC method this sends. One pass is in flight at a
 * time, waits out the minimum interval, and stops at the record and byte caps.
 * Direct mode aborts the lookup; Nym keeps the transport timeout and no signal.
 */
export async function reconcileStoredUnresolvedSubmissions(input: {
  fetchRead: (url: string, init?: RequestInit) => Promise<Response>;
  rpcUrl?: string;
  directMode?: boolean;
  directTimeoutMs?: number;
  now?: number;
}): Promise<SppSubmissionLockState[]> {
  const now = input.now ?? Date.now();
  if (reconcilePass) return reconcilePass;
  if (reconcileFinishedAt !== 0 && now - reconcileFinishedAt < SPP_RECONCILE_MIN_INTERVAL_MS) {
    return reconcileCached;
  }
  const pass = runReconcilePass(input);
  reconcilePass = pass;
  try {
    const states = await pass;
    reconcileCached = states;
    reconcileFinishedAt = input.now ?? Date.now();
    reconcileFailure = null;
    return states;
  } finally {
    if (reconcilePass === pass) reconcilePass = null;
  }
}

async function runReconcilePass(input: {
  fetchRead: (url: string, init?: RequestInit) => Promise<Response>;
  rpcUrl?: string;
  directMode?: boolean;
  directTimeoutMs?: number;
  now?: number;
}): Promise<SppSubmissionLockState[]> {
  const now = input.now ?? Date.now();
  const timeoutMs = input.directTimeoutMs ?? SPP_RECONCILE_DIRECT_TIMEOUT_MS;
  const fetchRead = input.directMode
    ? (url: string, init?: RequestInit) => {
      if (url !== STELLAR_SOROBAN_TESTNET_RPC) {
        throw new Error('Direct reconcile refused a non-allowlisted RPC URL');
      }
      return input.fetchRead(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
    }
    : input.fetchRead;
  const records = [...await listUnresolvedSubmissions()].sort((left, right) => {
    const leftAttempt = reconcileAttemptAt.get(left.fingerprint) ?? 0;
    const rightAttempt = reconcileAttemptAt.get(right.fingerprint) ?? 0;
    if (leftAttempt !== rightAttempt) return leftAttempt - rightAttempt;
    return left.at - right.at;
  });
  const states: SppSubmissionLockState[] = [];
  let fetched = 0;
  for (const record of records) {
    const pendingState: SppSubmissionLockState = {
      fingerprint: record.fingerprint,
      locked: true,
      pending: true,
      confirmation: 'unknown',
    };
    const lastAttempt = reconcileAttemptAt.get(record.fingerprint) ?? 0;
    const recentlyAttempted = lastAttempt !== 0 && now - lastAttempt < SPP_RECONCILE_MIN_INTERVAL_MS;
    if (fetched >= SPP_RECONCILE_RECORDS_PER_PASS || recentlyAttempted) {
      if (!fitsResponseCap(states, pendingState)) break;
      states.push(pendingState);
      continue;
    }
    const sizeProbe: SppSubmissionLockState = {
      fingerprint: record.fingerprint,
      locked: false,
      pending: false,
      confirmation: 'confirmed',
    };
    if (!fitsResponseCap(states, sizeProbe)) break;
    fetched += 1;
    reconcileAttemptAt.set(record.fingerprint, now);
    const result = await reconcileFingerprintThroughReadAllowlist({
      fingerprint: record.fingerprint,
      fetchRead,
      ...(input.rpcUrl === undefined ? {} : { rpcUrl: input.rpcUrl }),
    });
    states.push(lockStateFromReconcile(record.fingerprint, result));
  }
  return states;
}

export async function reconcileFingerprintThroughReadAllowlist(input: {
  fingerprint: string;
  fetchRead: (url: string, init?: RequestInit) => Promise<Response>;
  rpcUrl?: string;
}): Promise<SubmissionReconcileResult> {
  return reconcileUnresolvedSubmission({
    fingerprint: input.fingerprint,
    readTransaction: async (hash) => {
      const status = await readAllowlistedGetTransactionStatus(
        hash,
        input.fetchRead,
        input.rpcUrl ?? STELLAR_SOROBAN_TESTNET_RPC,
      );
      switch (status) {
        case 'SUCCESS':
        case 'FAILED':
        case 'NOT_FOUND':
          return status;
        case 'UNKNOWN':
          return 'NOT_FOUND';
        default: {
          const unexpected: never = status;
          void unexpected;
          return 'NOT_FOUND';
        }
      }
    },
  });
}

export async function confirmationFromAllowlistedGetTransaction(
  hash: string,
  fetchRead: (url: string, init?: RequestInit) => Promise<Response>,
  rpcUrl?: string,
): Promise<'confirmed' | 'submitted' | 'failed'> {
  const status = await readAllowlistedGetTransactionStatus(hash, fetchRead, rpcUrl);
  switch (status) {
    case 'SUCCESS':
      return 'confirmed';
    case 'FAILED':
      return 'failed';
    case 'NOT_FOUND':
    case 'UNKNOWN':
      return 'submitted';
    default: {
      const unexpected: never = status;
      return unexpected;
    }
  }
}

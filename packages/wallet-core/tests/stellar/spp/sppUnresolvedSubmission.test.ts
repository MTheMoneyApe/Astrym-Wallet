import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/stellar/spp/sppSignGate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../src/stellar/spp/sppSignGate.js')>();
  const { sppProbeEconomicsBypass } = await import('./seams/sppProbeEconomicsBypass.js');
  return {
    ...actual,
    assertSppPoolPaymentEconomicsBound(
      operation: Parameters<typeof actual.assertSppPoolPaymentEconomicsBound>[0],
    ): void {
      if (sppProbeEconomicsBypass.enabled) return;
      actual.assertSppPoolPaymentEconomicsBound(operation);
    },
  };
});

import { sppProbeEconomicsBypass } from './seams/sppProbeEconomicsBypass.js';
import { runSppProbedPoolPayment } from './seams/runSppProbedPoolPayment.js';
import {
  executeSppPrivatePayment,
  type SppPrivatePool,
} from '../../../src/stellar/spp/sppNymOption.js';
import {
  beginPrivatePaymentExecution,
  hasUnresolvedSubmission,
  hydrateUnresolvedSubmissions,
  persistUnresolvedSubmission,
  privatePaymentFingerprint,
  reconcileUnresolvedSubmission,
  resetPrivatePaymentExecutionGuardForTests,
  resetUnresolvedSubmissionStoreForTests,
  setUnresolvedSubmissionStore,
  type UnresolvedSubmissionRecord,
} from '../../../src/stellar/spp/sppExecutionGuard.js';
import {
  resetSppBroadcastGateForTests,
  setSppTestnetBroadcastAuthorized,
} from '../../../src/stellar/spp/sppBroadcastGate.js';

const RPC = 'https://soroban-testnet.stellar.org';

function memoryStore(saved: UnresolvedSubmissionRecord[]) {
  return {
    async read() {
      return saved.map((record) => ({ ...record, hashes: [...record.hashes] }));
    },
    async write(records: readonly UnresolvedSubmissionRecord[]) {
      saved.splice(
        0,
        saved.length,
        ...records.map((record) => ({ ...record, hashes: [...record.hashes] })),
      );
    },
  };
}

function poolWith(deposit: SppPrivatePool['deposit']): SppPrivatePool {
  return {
    deposit,
    transfer: vi.fn(async () => ({ txHash: null })),
    withdraw: vi.fn(async () => ({ txHash: null })),
  };
}

describe('unresolved SPP submission lock', () => {
  beforeEach(() => {
    setSppTestnetBroadcastAuthorized(true);
  });

  afterEach(() => {
    resetPrivatePaymentExecutionGuardForTests();
    resetUnresolvedSubmissionStoreForTests();
    resetSppBroadcastGateForTests();
  });

  it('persists a multi-hash SUBMISSION_UNKNOWN and the lock survives reload', async () => {
    const saved: UnresolvedSubmissionRecord[] = [];
    setUnresolvedSubmissionStore(memoryStore(saved));
    const nymFetch = vi.fn(async () => new Response('{"result":"ok"}', { status: 200 }));
    await expect(runSppProbedPoolPayment({
      request: { operation: 'deposit', amount: 10n, recipient: null },
      rpcUrl: RPC,
      nymFetch,
      pool: poolWith(async () => ({ txHash: 'first', txHashes: ['first', 'second'] })),
      preferInjectedTransport: true,
    })).rejects.toMatchObject({
      code: 'SUBMISSION_UNKNOWN',
      txHashes: ['first', 'second'],
    });
    expect(saved).toHaveLength(1);
    expect(saved[0]?.hashes).toEqual(['first', 'second']);
    const fingerprint = saved[0]?.fingerprint ?? '';
    resetPrivatePaymentExecutionGuardForTests();
    expect(saved).toEqual([
      expect.objectContaining({ fingerprint, hashes: ['first', 'second'] }),
    ]);
    expect(await hasUnresolvedSubmission(fingerprint)).toBe(true);
    await hydrateUnresolvedSubmissions();
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/reconcil/);
  });

  it('blocks re-authorization of the same fingerprint until getTransaction reconciles it', async () => {
    const fingerprint = 'deposit|pool-contract|10|';
    const saved: UnresolvedSubmissionRecord[] = [];
    setUnresolvedSubmissionStore(memoryStore(saved));
    await persistUnresolvedSubmission({
      fingerprint,
      hashes: ['hash-1', 'hash-2'],
      at: 42,
    });
    resetPrivatePaymentExecutionGuardForTests();
    await hydrateUnresolvedSubmissions();
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/getTransaction/);

    const seen: string[] = [];
    const stillLocked = await reconcileUnresolvedSubmission({
      fingerprint,
      readTransaction: async (hash) => {
        seen.push(hash);
        return hash === 'hash-1' ? 'SUCCESS' : 'NOT_FOUND';
      },
    });
    expect(stillLocked).toEqual({ locked: true });
    expect(seen).toEqual(['hash-1', 'hash-2']);
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/reconcil/);

    const cleared = await reconcileUnresolvedSubmission({
      fingerprint,
      readTransaction: async () => 'FAILED',
    });
    expect(cleared).toEqual({ locked: false, confirmation: 'failed' });
    expect(saved).toEqual([]);
    const release = beginPrivatePaymentExecution(fingerprint);
    release.release();
  });

  it('locks a single submitted hash until getTransaction reconciles it', async () => {
    const saved: UnresolvedSubmissionRecord[] = [];
    setUnresolvedSubmissionStore(memoryStore(saved));
    const poolContract = StrKey.encodeContract(Keypair.random().rawPublicKey());
    const amountStroops = '10';
    const fingerprint = privatePaymentFingerprint({
      operation: 'deposit',
      poolContract,
      amountStroops,
      recipient: null,
    });
    const request = { operation: 'deposit' as const, poolContract, amountStroops };
    const pay = async (
      confirmTransaction: (hash: string) => Promise<'SUCCESS' | 'FAILED' | 'NOT_FOUND'>,
      txHash = 'only-hash',
    ) => {
      sppProbeEconomicsBypass.enabled = true;
      try {
        return await executeSppPrivatePayment({
          gate: { mode: 'nym', connected: true, selected: true },
          request,
          rpcUrl: RPC,
          nymFetch: async () => new Response('{"result":"ok"}', { status: 200 }),
          pool: poolWith(async () => ({ txHash })),
          preferInjectedTransport: true,
          authorizationFingerprint: fingerprint,
          confirmTransaction,
        });
      } finally {
        sppProbeEconomicsBypass.enabled = false;
      }
    };

    const submitted = await pay(async () => 'NOT_FOUND');
    expect(submitted.confirmation).toBe('submitted');
    expect(submitted.txHashes).toEqual(['only-hash']);
    expect(saved).toEqual([
      expect.objectContaining({ fingerprint, hashes: ['only-hash'] }),
    ]);
    resetPrivatePaymentExecutionGuardForTests();
    expect(await hasUnresolvedSubmission(fingerprint)).toBe(true);
    await hydrateUnresolvedSubmissions();
    await expect(pay(async () => 'SUCCESS')).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' });

    const pending = await reconcileUnresolvedSubmission({
      fingerprint,
      readTransaction: async () => 'NOT_FOUND',
    });
    expect(pending).toEqual({ locked: true });
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/reconcil/);

    const failed = await reconcileUnresolvedSubmission({
      fingerprint,
      readTransaction: async () => 'FAILED',
    });
    expect(failed).toEqual({ locked: false, confirmation: 'failed' });
    expect(saved).toEqual([]);
    const failedPayment = await pay(async () => 'FAILED');
    expect(failedPayment.confirmation).toBe('failed');
    expect(await hasUnresolvedSubmission(fingerprint)).toBe(false);
    resetPrivatePaymentExecutionGuardForTests();

    const confirmed = await pay(async () => 'SUCCESS', 'ok-hash');
    expect(confirmed.confirmation).toBe('confirmed');
    expect(saved).toEqual([]);
    expect(await hasUnresolvedSubmission(fingerprint)).toBe(false);
  });

  it('returns unknown and does not call getTransaction when no record exists', async () => {
    const readTransaction = vi.fn(async () => 'SUCCESS' as const);
    await expect(reconcileUnresolvedSubmission({
      fingerprint: 'fp-missing-record',
      readTransaction,
    })).resolves.toEqual({ locked: false, confirmation: 'unknown' });
    expect(readTransaction).not.toHaveBeenCalled();
  });

  it('keeps the in-memory lock when the durable write fails', async () => {
    const saved: UnresolvedSubmissionRecord[] = [];
    setUnresolvedSubmissionStore({
      async read() {
        return saved.map((record) => ({ ...record, hashes: [...record.hashes] }));
      },
      async write() {
        throw new Error('storage write failed');
      },
    });
    const fingerprint = 'fp-write-fail';
    await expect(persistUnresolvedSubmission({
      fingerprint,
      hashes: ['hash-1'],
      at: 1,
    })).rejects.toThrow(/storage write failed/);
    expect(saved).toEqual([]);
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/reconcil/);
  });

  it('keeps a fresh lock when reconcile writes while persist is in flight', async () => {
    const saved: UnresolvedSubmissionRecord[] = [];
    let emptyWriteEntered: (() => void) | undefined;
    const releaseEmptyWrite: { release?: () => void } = {};
    const emptyWriteGate = new Promise<void>((resolve) => {
      emptyWriteEntered = resolve;
    });
    const emptyWriteRelease = new Promise<void>((resolve) => {
      releaseEmptyWrite.release = resolve;
    });
    let pausedEmptyWrite = false;
    setUnresolvedSubmissionStore({
      async read() {
        return saved.map((record) => ({ ...record, hashes: [...record.hashes] }));
      },
      async write(records) {
        if (records.length === 0 && !pausedEmptyWrite) {
          pausedEmptyWrite = true;
          emptyWriteEntered?.();
          await emptyWriteRelease;
        }
        saved.splice(
          0,
          saved.length,
          ...records.map((record) => ({ ...record, hashes: [...record.hashes] })),
        );
      },
    });
    const oldFingerprint = 'fp-old-lock-01';
    const freshFingerprint = 'fp-fresh-lock';
    await persistUnresolvedSubmission({
      fingerprint: oldFingerprint,
      hashes: ['old-hash'],
      at: 1,
    });
    const reconcilePromise = reconcileUnresolvedSubmission({
      fingerprint: oldFingerprint,
      readTransaction: async () => 'SUCCESS',
    });
    await emptyWriteGate;
    const persistPromise = persistUnresolvedSubmission({
      fingerprint: freshFingerprint,
      hashes: ['fresh-hash'],
      at: 2,
    });
    releaseEmptyWrite.release?.();
    await expect(reconcilePromise).resolves.toEqual({ locked: false, confirmation: 'confirmed' });
    await persistPromise;
    expect(saved.map((record) => record.fingerprint)).toEqual([freshFingerprint]);
    expect(() => beginPrivatePaymentExecution(freshFingerprint)).toThrow(/reconcil/);
    const released = beginPrivatePaymentExecution(oldFingerprint);
    released.release();
  });

  it('does not delete a lock whose hashes changed during getTransaction', async () => {
    const saved: UnresolvedSubmissionRecord[] = [];
    setUnresolvedSubmissionStore(memoryStore(saved));
    const fingerprint = 'fp-hash-changed';
    await persistUnresolvedSubmission({
      fingerprint,
      hashes: ['old-hash'],
      at: 1,
    });
    const result = await reconcileUnresolvedSubmission({
      fingerprint,
      readTransaction: async () => {
        await persistUnresolvedSubmission({
          fingerprint,
          hashes: ['new-hash'],
          at: 2,
        });
        return 'SUCCESS';
      },
    });
    expect(result).toEqual({ locked: true });
    expect(saved).toEqual([
      expect.objectContaining({ fingerprint, hashes: ['new-hash'] }),
    ]);
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/reconcil/);
  });

  it('blocks executeSppPrivatePayment after a failed persist without skipping hydrate', async () => {
    setUnresolvedSubmissionStore({
      async read() {
        return [];
      },
      async write() {
        throw new Error('storage write failed');
      },
    });
    const poolContract = StrKey.encodeContract(Keypair.random().rawPublicKey());
    const amountStroops = '10';
    const fingerprint = privatePaymentFingerprint({
      operation: 'deposit',
      poolContract,
      amountStroops,
      recipient: null,
    });
    await expect(persistUnresolvedSubmission({
      fingerprint,
      hashes: ['ambiguous-hash'],
      at: 1,
    })).rejects.toThrow(/storage write failed/);
    const deposit = vi.fn(async () => ({ txHash: 'again' }));
    sppProbeEconomicsBypass.enabled = true;
    try {
      await expect(executeSppPrivatePayment({
        gate: { mode: 'nym', connected: true, selected: true },
        request: { operation: 'deposit', poolContract, amountStroops },
        rpcUrl: RPC,
        nymFetch: async () => new Response('{"result":"ok"}', { status: 200 }),
        pool: poolWith(deposit),
        preferInjectedTransport: true,
        authorizationFingerprint: fingerprint,
        confirmTransaction: async () => 'SUCCESS',
      })).rejects.toMatchObject({ code: 'SUBMISSION_UNKNOWN' });
    } finally {
      sppProbeEconomicsBypass.enabled = false;
    }
    expect(deposit).not.toHaveBeenCalled();
  });

  it('keeps the 15s duplicate window after a successful reconcile', async () => {
    const saved: UnresolvedSubmissionRecord[] = [];
    setUnresolvedSubmissionStore(memoryStore(saved));
    const fingerprint = 'fp-recent-window';
    const execution = beginPrivatePaymentExecution(fingerprint);
    execution.release({ completed: true });
    await persistUnresolvedSubmission({
      fingerprint,
      hashes: ['hash-1'],
      at: 4,
    });
    await expect(reconcileUnresolvedSubmission({
      fingerprint,
      readTransaction: async () => 'SUCCESS',
    })).resolves.toEqual({ locked: false, confirmation: 'confirmed' });
    expect(() => beginPrivatePaymentExecution(fingerprint)).toThrow(/duplicado/);
  });

  it('rejects a repeat after a confirmed payment as DUPLICATE_EXECUTION', async () => {
    const poolContract = StrKey.encodeContract(Keypair.random().rawPublicKey());
    const amountStroops = '10';
    const deposit = vi.fn(async () => ({ txHash: 'ok-hash' }));
    const request = { operation: 'deposit' as const, poolContract, amountStroops };
    const fingerprint = privatePaymentFingerprint({
      operation: 'deposit',
      poolContract,
      amountStroops,
      recipient: null,
    });
    const run = () => {
      sppProbeEconomicsBypass.enabled = true;
      return executeSppPrivatePayment({
        gate: { mode: 'nym', connected: true, selected: true },
        request,
        rpcUrl: RPC,
        nymFetch: async () => new Response('{"result":"ok"}', { status: 200 }),
        pool: poolWith(deposit),
        preferInjectedTransport: true,
        authorizationFingerprint: fingerprint,
        confirmTransaction: async () => 'SUCCESS',
      }).finally(() => {
        sppProbeEconomicsBypass.enabled = false;
      });
    };
    await expect(run()).resolves.toMatchObject({ confirmation: 'confirmed' });
    await expect(run()).rejects.toMatchObject({ code: 'DUPLICATE_EXECUTION' });
    expect(deposit).toHaveBeenCalledOnce();
  });

  it('rejects a repeat after a failed payment as DUPLICATE_EXECUTION', async () => {
    const poolContract = StrKey.encodeContract(Keypair.random().rawPublicKey());
    const amountStroops = '10';
    const deposit = vi.fn(async () => ({ txHash: 'bad-hash' }));
    const request = { operation: 'deposit' as const, poolContract, amountStroops };
    const fingerprint = privatePaymentFingerprint({
      operation: 'deposit',
      poolContract,
      amountStroops,
      recipient: null,
    });
    const run = () => {
      sppProbeEconomicsBypass.enabled = true;
      return executeSppPrivatePayment({
        gate: { mode: 'nym', connected: true, selected: true },
        request,
        rpcUrl: RPC,
        nymFetch: async () => new Response('{"result":"ok"}', { status: 200 }),
        pool: poolWith(deposit),
        preferInjectedTransport: true,
        authorizationFingerprint: fingerprint,
        confirmTransaction: async () => 'FAILED',
      }).finally(() => {
        sppProbeEconomicsBypass.enabled = false;
      });
    };
    await expect(run()).resolves.toMatchObject({ confirmation: 'failed' });
    await expect(run()).rejects.toMatchObject({ code: 'DUPLICATE_EXECUTION' });
    expect(deposit).toHaveBeenCalledOnce();
  });
});

import { describe, expect, it } from 'vitest';
import {
  initializeSppHostWritePool,
  SppPoolExecuteError,
  mapSdkPoolExecuteResult,
} from '../../src/spp-host/sppHostWritePoolFactory.js';

describe('mapSdkPoolExecuteResult', () => {
  it('keeps every completed hash and does not confirm a prefix', () => {
    const failed = () => mapSdkPoolExecuteResult({
      status: 'failed',
      hashes: ['step-1', 'step-2'],
      message: 'submit stopped',
    });
    expect(failed).toThrow(SppPoolExecuteError);
    try {
      failed();
    } catch (cause) {
      expect(cause).toBeInstanceOf(SppPoolExecuteError);
      if (cause instanceof SppPoolExecuteError) {
        expect(cause.txHashes).toEqual(['step-1', 'step-2']);
        expect(cause.message).toContain('step-1');
        expect(cause.message).toContain('step-2');
      }
    }
    expect(mapSdkPoolExecuteResult({
      status: 'ok',
      hashes: ['only'],
    })).toEqual({ txHash: 'only', txHashes: ['only'] });
    expect(mapSdkPoolExecuteResult({
      status: 'ok',
      hashes: ['first', 'second'],
    })).toEqual({ txHash: null, txHashes: ['first', 'second'] });
  });
});

it('stops before binding a write pool when the initial sync fails', async () => {
  const input = {
    signer: {},
    networkPassphrase: 'Test SDF Network ; September 2015',
    client: {
      account: async () => ({ derivePrivacyKeys: async () => undefined }),
      sync: async () => { throw new Error('private upstream details'); },
    },
  } as unknown as Parameters<typeof initializeSppHostWritePool>[0];
  await expect(initializeSppHostWritePool(input)).rejects.toThrow('SPP registry sync failed. Check Nym and retry preparation.');
});

it('fail-closes write-pool init on a non-Testnet passphrase', async () => {
  const input = {
    signer: {},
    networkPassphrase: 'Public Global Stellar Network ; September 2015',
    client: {
      account: async () => ({ derivePrivacyKeys: async () => undefined }),
      sync: async () => undefined,
    },
  } as unknown as Parameters<typeof initializeSppHostWritePool>[0];
  await expect(initializeSppHostWritePool(input)).rejects.toThrow('Testnet-only');
});

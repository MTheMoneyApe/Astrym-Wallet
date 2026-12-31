import { afterEach, describe, expect, it, vi } from 'vitest';
import { withSppHostNymFetchProxy } from '../../src/spp-host/sppHostNymFetchProxy.js';
import { SPP_HOST_BRIDGE_CHANNEL } from '../../src/shared/sppHostBridge.js';

describe('withSppHostNymFetchProxy', () => {
  const originalFetch = globalThis.fetch;

  it('keeps Nym active until the last overlapping operation finishes', async () => {
    const url = 'https://rpc.example.test';
    const send = vi.fn();
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const first = withSppHostNymFetchProxy(url, async () => {}, send);
    const second = withSppHostNymFetchProxy(url, () => pending, send);
    await first;
    expect(globalThis.fetch).not.toBe(originalFetch);
    await expect(withSppHostNymFetchProxy(url, async () => {}, vi.fn())).rejects.toThrow(/Conflicting/);
    finish();
    await second;
    expect(globalThis.fetch).toBe(originalFetch);
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('routes same-origin Soroban requests through the SW sender', async () => {
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH_RESULT',
      id: message.id,
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: '{"jsonrpc":"2.0","result":"healthy"}',
    }));

    const clearnet = vi.fn().mockResolvedValue(new Response('clearnet'));
    globalThis.fetch = clearnet as typeof fetch;

    const rpcUrl = 'https://soroban-testnet.stellar.org';
    const body = await withSppHostNymFetchProxy(
      rpcUrl,
      async () => {
        const res = await fetch(rpcUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: '{}',
        });
        return res.text();
      },
      send,
    );

    expect(body).toContain('healthy');
    expect(send).toHaveBeenCalledOnce();
    expect(clearnet).not.toHaveBeenCalled();
  });

  it('sets the proxied Response url to the absolute request URL', async () => {
    const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH_RESULT',
      id: message.id,
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: '{}',
    }));
    const rpcUrl = 'https://soroban-testnet.stellar.org';
    const responseUrl = await withSppHostNymFetchProxy(
      rpcUrl,
      async () => {
        const res = await fetch(rpcUrl, { method: 'POST', body: '{}' });
        return res.url;
      },
      send,
    );
    expect(responseUrl).toBe(new URL(rpcUrl).href);
  });

  it('leaves other origins on the previous fetch', async () => {
    const send = vi.fn();
    const clearnet = vi.fn().mockResolvedValue(new Response('other'));
    globalThis.fetch = clearnet as typeof fetch;

    await withSppHostNymFetchProxy(
      'https://soroban-testnet.stellar.org',
      async () => {
        await fetch('https://example.com/');
      },
      send,
    );

    expect(send).not.toHaveBeenCalled();
    expect(clearnet).toHaveBeenCalledOnce();
  });
});

it('preserves WASM Request bodies and never retries a refused RPC directly', async () => {
  const saved = globalThis.fetch;
  const direct = vi.fn();
  globalThis.fetch = direct;
  try {
    const rpc = 'https://soroban-testnet.stellar.org';
    const body = JSON.stringify({ jsonrpc: '2.0', id: 12, method: 'getLatestLedger' });
    const send = vi.fn(async () => { throw new Error('Nym offline'); });
    await expect(withSppHostNymFetchProxy(rpc, () =>
      fetch(new Request(rpc, { method: 'POST', body })), send)).rejects.toThrow(/Nym offline/);
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      payload: expect.objectContaining({ method: 'POST', body }),
    }));
    expect(direct).not.toHaveBeenCalled();
  } finally { globalThis.fetch = saved; }
});

it('shares Nym routing across equivalent root RPC URLs with and without a trailing slash', async () => {
  const saved = globalThis.fetch;
  const direct = vi.fn();
  globalThis.fetch = direct;
  const send = vi.fn().mockImplementation(async (message: { id: string }) => ({
    channel: SPP_HOST_BRIDGE_CHANNEL,
    type: 'SPP_HOST_NYM_FETCH_RESULT',
    id: message.id,
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: {},
    bodyText: 'private',
  }));
  try {
    await withSppHostNymFetchProxy('https://soroban-testnet.stellar.org/', async () => {
      const result = await withSppHostNymFetchProxy('https://soroban-testnet.stellar.org', async () => {
        return (await fetch('https://soroban-testnet.stellar.org/', { method: 'POST', body: '{}' })).text();
      }, send);
      expect(result).toBe('private');
      expect(globalThis.fetch).not.toBe(direct);

      for (const different of [
        'https://other.example.test/',
        'https://soroban-testnet.stellar.org/other',
        'https://soroban-testnet.stellar.org/?other=1',
        'not-a-url',
      ]) {
        const rejected = vi.fn(async () => {});
        await expect(withSppHostNymFetchProxy(different, rejected, send)).rejects.toThrow(/Conflicting/);
        expect(rejected).not.toHaveBeenCalled();
      }
      await expect(
        withSppHostNymFetchProxy('https://soroban-testnet.stellar.org', async () => {}, vi.fn()),
      ).rejects.toThrow(/Conflicting/);
    }, send);
    expect(send).toHaveBeenCalledOnce();
    expect(direct).not.toHaveBeenCalled();
    expect(globalThis.fetch).toBe(direct);
  } finally {
    globalThis.fetch = saved;
  }
});

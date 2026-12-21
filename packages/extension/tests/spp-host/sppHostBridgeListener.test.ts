import { afterEach, describe, expect, it, vi } from 'vitest';

const executePayment = vi.fn(async (_request: unknown) => ({ ok: true }));
const executeQuery = vi.fn(async (_request: unknown) => ({ ok: true }));
const clearPool = vi.fn((_reason?: string) => undefined);

vi.mock('../../src/spp-host/sppHostWritePool.js', () => ({
  executeSppHostWritePool: (request: unknown) => executePayment(request),
  clearSppHostWritePool: (reason?: string) => clearPool(reason),
  setSppHostLifecyclePublisher: () => undefined,
}));

vi.mock('../../src/spp-host/sppHostAccountQuery.js', () => ({
  executeSppHostAccountQuery: (request: unknown) => executeQuery(request),
}));

import { SPP_HOST_BRIDGE_CHANNEL } from '../../src/shared/sppHostBridge.js';
import { installEmbeddedReceiver, sendSppInternal } from '../../src/shared/sppEmbeddedTransport.js';
import {
  installSppHostBridgeListener,
  isSppServiceWorkerSender,
} from '../../src/spp-host/sppHostBridgeListener.js';

const RUNTIME_ID = 'test-extension-id';

type Listener = (
  message: unknown,
  sender: { id?: string; url?: string; tab?: { id: number } },
  sendResponse: (response: unknown) => void,
) => boolean | void;

function installWithChrome(): Listener[] {
  const listeners: Listener[] = [];
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      id: RUNTIME_ID,
      onMessage: {
        addListener(fn: Listener) {
          listeners.push(fn);
        },
        removeListener(fn: Listener) {
          const index = listeners.indexOf(fn);
          if (index >= 0) listeners.splice(index, 1);
        },
      },
      sendMessage: () => undefined,
    },
  };
  installSppHostBridgeListener();
  return listeners;
}

const worker = { id: RUNTIME_ID };
const popup = { id: RUNTIME_ID, url: `chrome-extension://${RUNTIME_ID}/popup.html` };
const hostTab = {
  id: RUNTIME_ID,
  url: `chrome-extension://${RUNTIME_ID}/spp-host.html`,
  tab: { id: 4 },
};

describe('spp-host bridge listener sender', () => {
  afterEach(() => {
    executePayment.mockClear();
    executeQuery.mockClear();
    clearPool.mockClear();
    delete (globalThis as { chrome?: unknown }).chrome;
  });

  it('accepts only a tab-less service worker from this extension', () => {
    expect(isSppServiceWorkerSender(worker, RUNTIME_ID)).toBe(true);
    expect(isSppServiceWorkerSender({
      id: RUNTIME_ID,
      url: `chrome-extension://${RUNTIME_ID}/background.js`,
    }, RUNTIME_ID)).toBe(true);
    expect(isSppServiceWorkerSender({
      id: 'astrym-android-webapp',
      url: '/webapp.html',
    }, 'astrym-android-webapp')).toBe(false);
    expect(isSppServiceWorkerSender({
      id: 'astrym-android-webapp',
      url: 'https://wallet.example/webapp.html',
    }, 'astrym-android-webapp')).toBe(false);
    expect(isSppServiceWorkerSender(popup, RUNTIME_ID)).toBe(false);
    expect(isSppServiceWorkerSender(hostTab, RUNTIME_ID)).toBe(false);
    expect(isSppServiceWorkerSender({
      id: RUNTIME_ID,
      url: 'https://evil.example/background.js',
    }, RUNTIME_ID)).toBe(false);
    expect(isSppServiceWorkerSender(undefined, RUNTIME_ID)).toBe(false);
  });

  it('runs execute and account query only for the service worker', async () => {
    const listeners = installWithChrome();
    const execute = {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_EXECUTE_PRIVATE_PAYMENT',
      id: 'e1',
      payload: {
        operation: 'deposit',
        poolContract: 'C'.padEnd(56, 'A'),
        amountStroops: '10',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        nymMode: 'nym',
        nymConnected: true,
        sppSelected: true,
      },
    };
    const query = {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_ACCOUNT_QUERY',
      id: 'q1',
      payload: { action: 'snapshot', nymMode: 'nym', nymConnected: true },
    };
    const sendResponse = () => undefined;
    for (const listener of listeners) {
      listener(execute, popup, sendResponse);
      listener(query, popup, sendResponse);
    }
    expect(executePayment).not.toHaveBeenCalled();
    expect(executeQuery).not.toHaveBeenCalled();

    for (const listener of listeners) {
      listener(execute, worker, sendResponse);
      listener(query, worker, sendResponse);
    }
    await Promise.resolve();
    expect(executePayment).toHaveBeenCalledOnce();
    expect(executeQuery).toHaveBeenCalledOnce();
  });

  it('clears the write pool only when the service worker says cleared', () => {
    const listeners = installWithChrome();
    const cleared = {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_POOL_LIFECYCLE',
      generation: 1,
      state: 'cleared',
    };
    for (const listener of listeners) {
      listener(cleared, hostTab, () => undefined);
    }
    expect(clearPool).not.toHaveBeenCalled();
    for (const listener of listeners) {
      listener(cleared, worker, () => undefined);
    }
    expect(clearPool).toHaveBeenCalledOnce();
  });
});

const WEB_ID = 'astrym-android-webapp';
const WEB_URL = 'https://astrym-wallet.vercel.app/webapp.html';

function stubProductionWallet() {
  const page = { location: { href: WEB_URL }, isSecureContext: true, top: {} as unknown };
  page.top = page;
  vi.stubGlobal('window', page);
  const listeners: Listener[] = [];
  const sendMessage = vi.fn();
  vi.stubGlobal('chrome', {
    runtime: {
      id: WEB_ID,
      sendMessage,
      onMessage: {
        addListener(fn: Listener) {
          listeners.push(fn);
        },
        removeListener(fn: Listener) {
          const index = listeners.indexOf(fn);
          if (index >= 0) listeners.splice(index, 1);
        },
      },
    },
  });
  return { listeners, sendMessage };
}

describe('embedded spp-host lifecycle clear', () => {
  afterEach(() => {
    executePayment.mockClear();
    executeQuery.mockClear();
    clearPool.mockClear();
    vi.unstubAllGlobals();
  });

  it('clears the write pool when the embedded worker sends lifecycle cleared', async () => {
    stubProductionWallet();
    const handles = installSppHostBridgeListener();
    try {
      await expect(sendSppInternal('worker', {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_POOL_LIFECYCLE',
        generation: 1,
        state: 'cleared',
      })).resolves.toEqual({ ok: true });
      expect(clearPool).toHaveBeenCalledWith('background cleared lifecycle');
    } finally {
      handles.dispose();
    }
  });

  it('rejects spoofed senders and invalid lifecycle states without clearing', async () => {
    const { listeners } = stubProductionWallet();
    const handles = installSppHostBridgeListener();
    const disposeWorker = installEmbeddedReceiver('worker', () => ({ ok: true }));
    const spoofed = {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_POOL_LIFECYCLE',
      generation: 1,
      state: 'cleared',
    };
    try {
      expect(isSppServiceWorkerSender({ id: WEB_ID, url: WEB_URL }, WEB_ID)).toBe(false);
      expect(isSppServiceWorkerSender({ id: WEB_ID, url: '/webapp.html' }, WEB_ID)).toBe(false);
      for (const listener of listeners) {
        listener(spoofed, { id: WEB_ID, url: WEB_URL }, () => undefined);
        listener(spoofed, { id: WEB_ID, url: '/webapp.html' }, () => undefined);
      }
      await expect(sendSppInternal('worker', {
        ...spoofed,
        state: 'session_ready_readonly',
      })).rejects.toThrow(/BRIDGE/);
      await expect(sendSppInternal('worker', {
        ...spoofed,
        state: 'error',
      })).rejects.toThrow(/BRIDGE/);
      expect(clearPool).not.toHaveBeenCalled();
    } finally {
      disposeWorker();
      handles.dispose();
    }
  });
});

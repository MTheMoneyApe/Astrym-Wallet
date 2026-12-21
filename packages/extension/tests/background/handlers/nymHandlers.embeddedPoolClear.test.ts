import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  disconnect: vi.fn(),
  setMode: vi.fn(),
  syncGatewayConfigUi: vi.fn(),
  getSnapshot: vi.fn(),
  getNymRuntimeController: vi.fn(),
  clearSppAutoPrepareOnNymDisconnect: vi.fn(),
  clearSppPrivatePool: vi.fn(),
  revokeSppSignApprovals: vi.fn(),
  clearPool: vi.fn(),
}));

vi.mock('../../../src/background/nym/NymRuntimeController.js', () => ({
  getNymRuntimeController: mocks.getNymRuntimeController,
}));
vi.mock('../../../src/background/spp/sppAutoPrepare.js', () => ({
  clearSppAutoPrepareOnNymDisconnect: mocks.clearSppAutoPrepareOnNymDisconnect,
  ensureSppAutoPrepareIfNeeded: vi.fn(),
}));
vi.mock('../../../src/background/spp/sppPrivatePoolRegistry.js', () => ({
  clearSppPrivatePool: mocks.clearSppPrivatePool,
}));
vi.mock('@solanym/wallet-core/src/stellar/spp/sppSignGate.js', () => ({
  revokeSppSignApprovals: mocks.revokeSppSignApprovals,
}));
vi.mock('../../../src/background/nym/NymLiveSmoke.js', () => ({
  runNymLiveSmoke: vi.fn(),
}));
vi.mock('../../../src/spp-host/sppHostWritePool.js', () => ({
  executeSppHostWritePool: vi.fn(),
  clearSppHostWritePool: (reason?: string) => mocks.clearPool(reason),
  setSppHostLifecyclePublisher: () => undefined,
}));
vi.mock('../../../src/spp-host/sppHostAccountQuery.js', () => ({
  executeSppHostAccountQuery: vi.fn(),
}));

import { SPP_HOST_BRIDGE_CHANNEL } from '../../../src/shared/sppHostBridge.js';
import { installSppHostBridgeListener } from '../../../src/spp-host/sppHostBridgeListener.js';
import {
  createNymDisconnectHandler,
  createNymSetModeHandler,
} from '../../../src/background/handlers/nymHandlers.js';

const WEB_ID = 'astrym-android-webapp';
const WEB_URL = 'https://astrym-wallet.vercel.app/webapp.html';

const disconnectedSnapshot = {
  state: 'disconnected',
  lastError: null,
  connected: false,
  implementation: 'mixfetch',
  selfAddress: null,
  mode: 'direct',
  documentReady: true,
  diagnosticCode: 'OK',
  diagnosticStage: null,
  assetsReady: true,
  gatewayAllowlistConfigured: true,
  selectedGateway: null,
  gatewayIdentityKey: null,
  gatewayHostPermissionGranted: null,
  gatewayHostPermissionPattern: null,
};

function stubProductionWallet() {
  const page = { location: { href: WEB_URL }, isSecureContext: true, top: {} as unknown };
  page.top = page;
  vi.stubGlobal('window', page);
  const sendMessage = vi.fn();
  vi.stubGlobal('chrome', {
    runtime: {
      id: WEB_ID,
      sendMessage,
      onMessage: { addListener() {}, removeListener() {} },
    },
  });
  return sendMessage;
}

describe('embedded Nym disconnect clears the host write pool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.disconnect.mockResolvedValue(disconnectedSnapshot);
    mocks.setMode.mockResolvedValue(undefined);
    mocks.syncGatewayConfigUi.mockResolvedValue(undefined);
    mocks.getSnapshot.mockReturnValue(disconnectedSnapshot);
    mocks.getNymRuntimeController.mockReturnValue({
      disconnect: mocks.disconnect,
      setMode: mocks.setMode,
      syncGatewayConfigUi: mocks.syncGatewayConfigUi,
      getSnapshot: mocks.getSnapshot,
    });
    mocks.clearSppAutoPrepareOnNymDisconnect.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('clears writePool on NYM_DISCONNECT through the embedded worker transport', async () => {
    const sendMessage = stubProductionWallet();
    const handles = installSppHostBridgeListener();
    try {
      await createNymDisconnectHandler()({} as never);
      expect(sendMessage).not.toHaveBeenCalled();
      expect(mocks.clearPool).toHaveBeenCalledWith('background cleared lifecycle');
    } finally {
      handles.dispose();
    }
  });

  it('clears writePool on NYM_SET_MODE exit through the embedded worker transport', async () => {
    const sendMessage = stubProductionWallet();
    const handles = installSppHostBridgeListener();
    try {
      await createNymSetModeHandler()({ mode: 'direct' });
      expect(sendMessage).not.toHaveBeenCalled();
      expect(mocks.clearPool).toHaveBeenCalledWith('background cleared lifecycle');
    } finally {
      handles.dispose();
    }
  });

  it('does not clear writePool when a spoofed chrome sender reports lifecycle cleared', async () => {
    stubProductionWallet();
    const listeners: Array<(message: unknown, sender: unknown) => void> = [];
    (globalThis as { chrome: { runtime: { onMessage: { addListener: (fn: (message: unknown, sender: unknown) => void) => void } } } }).chrome.runtime.onMessage.addListener = (fn) => {
      listeners.push(fn);
    };
    const handles = installSppHostBridgeListener();
    try {
      const spoofed = {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_POOL_LIFECYCLE',
        generation: 1,
        state: 'cleared',
      };
      for (const listener of listeners) {
        listener(spoofed, { id: WEB_ID, url: WEB_URL });
      }
      expect(mocks.clearPool).not.toHaveBeenCalled();
    } finally {
      handles.dispose();
    }
  });

  it('keeps extension disconnect on chrome.runtime.sendMessage', async () => {
    const sendMessage = vi.fn(async () => undefined);
    vi.stubGlobal('chrome', {
      runtime: { id: 'test-extension-id', sendMessage },
    });
    await createNymDisconnectHandler()({} as never);
    expect(sendMessage).toHaveBeenCalledWith(expect.objectContaining({
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_POOL_LIFECYCLE',
      state: 'cleared',
      message: 'Nym disconnected',
    }));
  });
});

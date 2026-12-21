import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('webextension-polyfill', () => {
  return {
    default: {
      runtime: {
        id: 'astrym-android-webapp',
        getURL: (path: string) => {
          const normalized = path.startsWith('/') ? path : `/${path}`;
          return `https://astrym-wallet.vercel.app${normalized}`;
        },
      },
    },
  };
});

import { MessageRouter } from '../../src/background/MessageRouter.js';
import { installEmbeddedReceiver, sendSppInternal } from '../../src/shared/sppEmbeddedTransport.js';
import { isSppHostDocumentSender, isTrustedWalletPageUrl } from '../../src/background/trustedWalletOrigin.js';

const WEB_URL = 'https://astrym-wallet.vercel.app/webapp.html';

const nymSnapshot = {
  state: 'disconnected' as const,
  lastError: null,
  connected: false,
  implementation: 'test',
  mode: 'direct' as const,
  preferenceHydrated: false,
  egressBlocked: false,
  privacyPreference: null,
  preferenceDurable: false,
  documentReady: false,
};

function stubProductionWallet() {
  const page = { location: { href: WEB_URL }, isSecureContext: true, top: {} as unknown };
  page.top = page;
  vi.stubGlobal('window', page);
  vi.stubGlobal('chrome', { runtime: { id: 'astrym-android-webapp', sendMessage: vi.fn() } });
}

afterEach(() => vi.unstubAllGlobals());

describe('MessageRouter classifies the embedded host before trusted wallet pages', () => {
  it('keeps a host-role sender on host-only routes even when its URL matches webapp.html', async () => {
    stubProductionWallet();
    expect(isTrustedWalletPageUrl(WEB_URL)).toBe(true);

    const router = new MessageRouter();
    const mode = vi.fn(async () => nymSnapshot);
    const reveal = vi.fn(async () => ({ recoveryPhrase: ['never'] }));
    const status = vi.fn(async () => nymSnapshot);
    router.registerHandler('NYM_SET_MODE', mode);
    router.registerHandler('REVEAL_RECOVERY_PHRASE', reveal);
    router.registerHandler('NYM_STATUS', status);

    const dispose = installEmbeddedReceiver('worker', async (_message, sender) => {
      expect(isSppHostDocumentSender(sender)).toBe(true);
      const deniedMode = await router.routeMessage(
        { id: 'host-mode', type: 'NYM_SET_MODE', payload: { mode: 'direct' } },
        sender as never,
      );
      const deniedReveal = await router.routeMessage(
        { id: 'host-reveal', type: 'REVEAL_RECOVERY_PHRASE', payload: {} },
        sender as never,
      );
      const allowed = await router.routeMessage(
        { id: 'host-status', type: 'NYM_STATUS', payload: {} },
        sender as never,
      );
      return { deniedMode, deniedReveal, allowed };
    });

    try {
      const result = await sendSppInternal('host', { type: 'SPP_HOST_NYM_FETCH' }) as {
        deniedMode: { error?: { name?: string } };
        deniedReveal: { error?: { name?: string } };
        allowed: { error?: unknown; payload?: unknown };
      };
      expect(result.deniedMode.error?.name).toBe('UnauthorizedSenderError');
      expect(result.deniedReveal.error?.name).toBe('UnauthorizedSenderError');
      expect(mode).not.toHaveBeenCalled();
      expect(reveal).not.toHaveBeenCalled();
      expect(result.allowed.error).toBeUndefined();
      expect(result.allowed.payload).toEqual(nymSnapshot);
      expect(status).toHaveBeenCalledOnce();
    } finally {
      dispose();
    }
  });

  it('still lets the wallet webapp page call full internal routes', async () => {
    stubProductionWallet();
    const router = new MessageRouter();
    const mode = vi.fn(async () => nymSnapshot);
    router.registerHandler('NYM_SET_MODE', mode);
    const webapp = { id: 'astrym-android-webapp', url: WEB_URL };
    expect(isSppHostDocumentSender(webapp)).toBe(false);
    const result = await router.routeMessage(
      { id: 'webapp-mode', type: 'NYM_SET_MODE', payload: { mode: 'direct' } },
      webapp as never,
    );
    expect(result.error).toBeUndefined();
    expect(mode).toHaveBeenCalledOnce();
  });
});

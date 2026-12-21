import { afterEach, expect, it, vi } from 'vitest';
import { embeddedRole, installEmbeddedReceiver, sendSppInternal } from '../../src/shared/sppEmbeddedTransport.js';

const url = 'https://astrym-wallet.vercel.app/webapp.html';
function setup(href = url, framed = false) {
  const page = { location: { href }, isSecureContext: true, top: {} };
  if (!framed) page.top = page;
  vi.stubGlobal('window', page);
  const sendMessage = vi.fn();
  vi.stubGlobal('chrome', { runtime: { id: 'astrym-android-webapp', sendMessage } });
  return sendMessage;
}
afterEach(() => vi.unstubAllGlobals());

it('routes only internal calls and expires sender identity after delivery', async () => {
  const send = setup();
  let saved: object | undefined;
  const dispose = installEmbeddedReceiver('worker', (_, sender) => {
    saved = sender;
    expect(embeddedRole(sender)).toBe('host');
    expect(embeddedRole({ ...sender })).toBeUndefined();
    return { delivered: true };
  });
  const release = installEmbeddedReceiver('host', (_, sender) => embeddedRole(sender));
  try {
    expect(await sendSppInternal('host', { type: 'SPP_HOST_NYM_FETCH' })).toEqual({ delivered: true });
    expect(embeddedRole(saved)).toBeUndefined();
    expect(await sendSppInternal('worker', { type: 'SPP_HOST_ACCOUNT_QUERY' })).toBe('worker');
    expect(await sendSppInternal('worker', {
      type: 'SPP_HOST_POOL_LIFECYCLE',
      state: 'cleared',
    })).toBe('worker');
    await expect(sendSppInternal('worker', {
      type: 'SPP_HOST_POOL_LIFECYCLE',
      state: 'write_pool_ready',
    })).rejects.toThrow(/BRIDGE/);
    await expect(sendSppInternal('worker', { type: 'SPP_HOST_SIGN' })).rejects.toThrow(/BRIDGE/);
    expect(send).not.toHaveBeenCalled();
  } finally {
    dispose();
    release();
  }
  await expect(sendSppInternal('host', { type: 'SPP_HOST_SIGN' })).rejects.toThrow(/BRIDGE/);
});

it('refuses framed pages and alternate deployments without a runtime fallback', async () => {
  for (const href of [url, url + '/other', 'https://preview.vercel.app/webapp.html']) {
    const send = setup(href, href === url);
    await expect(sendSppInternal('host', { type: 'SPP_HOST_SIGN' })).rejects.toThrow(/WEB_ORIGIN/);
    expect(send).not.toHaveBeenCalled();
  }
});

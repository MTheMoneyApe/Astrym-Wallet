import { describe, expect, it, vi } from 'vitest';

const startSppAutoPrepareAfterNymConnect = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) =>
        `chrome-extension://test-extension-id${path.startsWith('/') ? path : `/${path}`}`,
    },
  },
}));

vi.mock('../../../src/background/spp/sppAutoPrepare.js', () => ({
  startSppAutoPrepareAfterNymConnect: () => startSppAutoPrepareAfterNymConnect(),
}));

import { createSppRetryPrepareHandler } from '../../../src/background/handlers/sppRetryPrepareHandler.js';

const popup = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup.html',
};

describe('SPP_RETRY_PREPARE', () => {
  it('runs setup in the service worker for the trusted popup', async () => {
    startSppAutoPrepareAfterNymConnect.mockClear();
    const handler = createSppRetryPrepareHandler();
    await expect(handler({}, popup)).resolves.toEqual({ started: true });
    expect(startSppAutoPrepareAfterNymConnect).toHaveBeenCalledTimes(1);
  });

  it('refuses a sender that is not the wallet UI', async () => {
    startSppAutoPrepareAfterNymConnect.mockClear();
    const handler = createSppRetryPrepareHandler();
    await expect(handler({}, { id: 'test-extension-id', url: 'https://evil.example/' })).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    });
    expect(startSppAutoPrepareAfterNymConnect).not.toHaveBeenCalled();
  });
});

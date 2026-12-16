import { describe, expect, it, vi } from 'vitest';

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) =>
        `chrome-extension://test-extension-id${path.startsWith('/') ? path : `/${path}`}`,
    },
  },
}));

vi.mock('@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js', () => ({
  isSppTestnetBroadcastAuthorized: () => {
    throw new Error('broadcast gate must stay untouched');
  },
}));

vi.mock('@solanym/wallet-core/src/stellar/spp/sppSignGate.js', () => ({
  assertSppPoolPaymentEconomicsBound: () => {
    throw new Error('economics gate must stay untouched');
  },
  mintSppSignApproval: () => {
    throw new Error('sign approval must stay untouched');
  },
  revokeSppSignApprovals: () => {
    throw new Error('sign revocation must stay untouched');
  },
}));

import { createSppPrivatePaymentHandler } from '../../../src/background/handlers/sppPrivatePaymentHandler.js';

const popup = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup.html',
};

describe('SPP_PRIVATE_PAYMENT availability', () => {
  it('rejects enabled requests while private payments are off and does not touch gates', async () => {
    const handler = createSppPrivatePaymentHandler({ keyManager: {} as never });
    await expect(
      handler(
        {
          enabled: true,
          operation: 'transfer',
          poolContract: 'C'.padEnd(56, 'A'),
          amountStroops: '1',
          authorizationFingerprint: 'transfer|pool|1|',
        },
        popup,
      ),
    ).rejects.toMatchObject({ code: 'PAYMENTS_UNAVAILABLE' });
  });
});

import { describe, expect, it, vi } from 'vitest';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../../../src/shared/sppPrivatePayments.js';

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
  isSppTestnetBroadcastAuthorized: () => false,
}));

vi.mock('../../../src/background/spp/sppBoundAccount.js', () => ({
  resolveActiveStellarAddress: async () => ({
    index: 0,
    address: 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
  }),
}));

vi.mock('@solanym/wallet-core/src/stellar/spp/sppSignGate.js', () => ({
  assertSppPoolPaymentEconomicsBound: () => {
    throw new Error('economics gate must stay untouched');
  },
  mintSppSignApproval: () => {
    throw new Error('sign approval must stay untouched');
  },
  revokeSppSignApprovals: () => undefined,
}));

import { createSppPrivatePaymentHandler } from '../../../src/background/handlers/sppPrivatePaymentHandler.js';

const popup = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup.html',
};

describe('SPP_PRIVATE_PAYMENT availability', () => {
  it('enables the Testnet app gate and still fail-closes broadcast without authorization', async () => {
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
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
    ).rejects.toMatchObject({ code: 'BROADCAST_AWAITING_APPROVAL' });
  });
});

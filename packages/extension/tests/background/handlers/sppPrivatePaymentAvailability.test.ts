import { describe, expect, it, vi } from 'vitest';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../../../src/shared/sppPrivatePayments.js';

const spies = vi.hoisted(() => ({
  broadcastAuthorized: vi.fn((): boolean => {
    throw new Error('broadcast gate must stay untouched');
  }),
  economicsBound: vi.fn((): void => {
    throw new Error('economics gate must stay untouched');
  }),
  mintSignApproval: vi.fn((): void => {
    throw new Error('sign approval must stay untouched');
  }),
  revokeSignApprovals: vi.fn((): void => {
    throw new Error('sign revocation must stay untouched');
  }),
}));

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) =>
        `chrome-extension://test-extension-id${path.startsWith('/') ? path : `/${path}`}`,
    },
  },
}));

vi.mock('@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js')>();
  return {
    ...actual,
    isSppTestnetBroadcastAuthorized: () => spies.broadcastAuthorized(),
    isSppBroadcastOpenForTarget: () => spies.broadcastAuthorized(),
    isSppAstrymTestnetPinnedTarget: () => false,
    astrymTestnetPinInputForPool: (poolContract: string | null | undefined) => ({
      poolContract: poolContract ?? null,
    }),
  };
});

vi.mock('../../../src/background/spp/sppBoundAccount.js', () => ({
  resolveActiveStellarAddress: async () => ({
    index: 0,
    address: 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
  }),
}));

vi.mock('@solanym/wallet-core/src/stellar/spp/sppSignGate.js', () => ({
  assertSppPoolPaymentEconomicsBound: () => spies.economicsBound(),
  mintSppSignApproval: () => spies.mintSignApproval(),
  revokeSppSignApprovals: () => spies.revokeSignApprovals(),
}));

import { createSppPrivatePaymentHandler } from '../../../src/background/handlers/sppPrivatePaymentHandler.js';

const popup = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup.html',
};

const enabledTransfer = {
  enabled: true as const,
  operation: 'transfer' as const,
  poolContract: 'C'.padEnd(56, 'A'),
  amountStroops: '1',
  authorizationFingerprint: 'transfer|pool|1|',
};

describe('SPP_PRIVATE_PAYMENT availability', () => {
  it('rejects enabled requests while private payments are off and does not touch gates', async () => {
    spies.broadcastAuthorized.mockClear();
    spies.economicsBound.mockClear();
    spies.mintSignApproval.mockClear();
    spies.revokeSignApprovals.mockClear();
    const handler = createSppPrivatePaymentHandler({
      keyManager: {} as never,
      paymentsAvailable: false,
    });
    await expect(handler(enabledTransfer, popup)).rejects.toMatchObject({
      code: 'PAYMENTS_UNAVAILABLE',
    });
    expect(spies.broadcastAuthorized).not.toHaveBeenCalled();
    expect(spies.economicsBound).not.toHaveBeenCalled();
    expect(spies.mintSignApproval).not.toHaveBeenCalled();
    expect(spies.revokeSignApprovals).not.toHaveBeenCalled();
  });

  it('holds Testnet requests at BROADCAST_AWAITING_APPROVAL when private payments are enabled by default', async () => {
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
    spies.broadcastAuthorized.mockReset();
    spies.broadcastAuthorized.mockImplementation(() => false);
    spies.economicsBound.mockClear();
    spies.mintSignApproval.mockClear();
    spies.revokeSignApprovals.mockReset();
    spies.revokeSignApprovals.mockImplementation(() => undefined);
    const handler = createSppPrivatePaymentHandler({ keyManager: {} as never });
    await expect(handler(enabledTransfer, popup)).rejects.toMatchObject({
      code: 'BROADCAST_AWAITING_APPROVAL',
    });
    expect(spies.broadcastAuthorized).toHaveBeenCalled();
    expect(spies.economicsBound).not.toHaveBeenCalled();
    expect(spies.mintSignApproval).not.toHaveBeenCalled();
  });
});

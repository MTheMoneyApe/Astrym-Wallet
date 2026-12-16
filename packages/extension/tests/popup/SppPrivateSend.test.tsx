/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NETHERMIND_PUBLIC_XLM_POOL_CONTRACT } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';

const sendIpcMessage = vi.hoisted(() => vi.fn());

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { sendMessage: vi.fn() } },
}));

vi.mock('../../src/popup/ipc.js', () => ({
  sendIpcMessage: (...args: unknown[]) => sendIpcMessage(...args),
}));

import { SppPrivateSend } from '../../src/popup/SppPrivateSend.js';

const RECIPIENT = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';

describe('SppPrivateSend', () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    sendIpcMessage.mockReset();
  });

  async function render(props: Partial<React.ComponentProps<typeof SppPrivateSend>> = {}) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <SppPrivateSend
          poolContract={NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}
          preparePhase="ready"
          nymConnected
          amount="1"
          destination={RECIPIENT}
          {...props}
        />,
      );
    });
  }

  const senderAddress = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
  const synced = {
    synced: true, rpcRoutedViaNym: true,
    snapshot: {
      userAddress: senderAddress, poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
      registered: true, privateBalanceStroops: '20000000', poolFeeStroops: '10000', maxSpendStroops: '19990000',
    },
  };
  const lookup = {
    address: RECIPIENT, found: true, registryFullySynced: true,
    noteKeyPresent: true, encryptionKeyPresent: true, rpcRoutedViaNym: true,
  };
  async function check() {
    await act(async () => { host.querySelector<HTMLButtonElement>('[data-testid="spp-check"]')!.click(); });
  }

  it('checks private funds and recipient without authorizing or submitting', async () => {
    sendIpcMessage.mockResolvedValueOnce(synced).mockResolvedValueOnce(lookup);
    await render({ senderAddress });
    await check();
    expect(host.textContent).toContain('Pool fee per step · 0.001 XLM');
    expect(host.textContent).toContain('Recipient keys found');
    expect(sendIpcMessage.mock.calls).toEqual([['SPP_ACCOUNT_SYNC', {}], ['SPP_RECIPIENT_LOOKUP', { address: RECIPIENT }]]);
  });

  it('stops before lookup for a spend above the SDK maximum', async () => {
    sendIpcMessage.mockResolvedValueOnce(synced);
    await render({ senderAddress, amount: '2' });
    await check();
    expect(host.textContent).toContain('exceeds');
    expect(sendIpcMessage).toHaveBeenCalledTimes(1);
  });

  it('does not trust an incomplete registry', async () => {
    sendIpcMessage.mockResolvedValueOnce(synced).mockResolvedValueOnce({ ...lookup, registryFullySynced: null });
    await render({ senderAddress });
    await check();
    expect(host.textContent).toContain('Registry check incomplete');
    expect(host.textContent).not.toContain('Recipient keys found');
  });

  it('disables private send with a coming-soon notice instead of a blocked economics error', async () => {
    await render();
    const button = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    expect(host.getAttribute('data-spp-payments') ?? host.querySelector('[data-spp-payments]')?.getAttribute('data-spp-payments')).toBe('soon');
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Coming soon');
    expect(host.textContent).toContain('Private payments are not available yet.');
    expect(host.textContent).not.toContain('SPP_POOL_ECONOMICS_NOT_VERIFIED');
    expect(host.textContent).not.toContain('public_amount');
    await act(async () => {
      button.click();
    });
    expect(sendIpcMessage).not.toHaveBeenCalled();
    expect(host.textContent).not.toContain('BLOCKED');
  });

  it('shows preparing, proof, and ready steps with a spinner while setup is in flight', async () => {
    await render({
      preparePhase: 'initializing_session',
      prepareMessage: 'Construyendo sesión SPP (Nethermind)…',
      prepareUpdatedAt: Date.now() - 4000,
    });
    expect(host.querySelector('[data-step="preparing"]')?.getAttribute('data-state')).toBe('current');
    expect(host.querySelector('[data-step="proving"]')?.getAttribute('data-state')).toBe('upcoming');
    expect(host.querySelector('[data-testid="spp-spinner"]')).not.toBeNull();
    expect(host.textContent).toContain('Preparing private send');
    expect(host.textContent).not.toContain('Construyendo');
  });

  it('offers retry after a cancelled storage approval', async () => {
    const onRetryPrepare = vi.fn();
    await render({
      preparePhase: 'failed',
      prepareMessage: 'SPP storage unlock cancelled by the user.',
      onRetryPrepare,
    });
    expect(host.textContent).toContain('Storage approval was cancelled. You can try again.');
    expect(host.textContent).not.toContain('cancelled by the user');
    const retry = host.querySelector('[data-testid="spp-retry-prepare"]') as HTMLButtonElement;
    await act(async () => {
      retry.click();
    });
    expect(onRetryPrepare).toHaveBeenCalledTimes(1);
  });

  it('tracks proving in flight and passes ledger confirmation and hashes', async () => {
    let resolveSend: (value: unknown) => void = () => {};
    sendIpcMessage.mockImplementation(
      () => new Promise((resolve) => {
        resolveSend = resolve;
      }),
    );
    await render({ paymentsAvailable: true });
    const button = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Review private send');

    await act(async () => {
      button.click();
    });
    expect(sendIpcMessage).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="spp-private-auth-summary"]')).not.toBeNull();
    expect(host.textContent).not.toContain('public_amount');

    await act(async () => {
      button.click();
    });
    expect(host.querySelector('[data-step="proving"]')?.getAttribute('data-state')).toBe('current');
    expect(host.querySelector('[data-testid="spp-spinner"]')).not.toBeNull();
    expect(button.textContent).toContain('Generating proof');
    expect(sendIpcMessage).toHaveBeenCalledTimes(1);
    const payload = sendIpcMessage.mock.calls[0]?.[1] as { authorizationFingerprint: string; amountStroops: string };
    expect(payload.amountStroops).toBe('10000000');
    expect(payload.authorizationFingerprint).toContain('transfer');

    await act(async () => {
      resolveSend({
        operation: 'transfer',
        txHash: 'hash-1',
        txHashes: ['hash-1'],
        rpcRoutedViaNym: true,
        confirmation: 'confirmed',
      });
    });
    expect(host.querySelector('[data-testid="spp-private-route-status"]')?.getAttribute('data-status')).toBe('confirmed');
    expect(host.textContent).toContain('hash-1');
    expect(host.querySelector('[data-testid="spp-spinner"]')).toBeNull();
  });
});

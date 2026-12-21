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
const SENDER = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const PAYMENT_APPROVAL_ID = '11111111-1111-4111-8111-111111111111';
const OPERATOR_APPROVAL_ID = '22222222-2222-4222-8222-222222222222';

describe('SppPrivateSend', () => {
  let host: HTMLDivElement;
  let root: Root;
  let reconcileResult: {
    submissions: Array<{
      fingerprint: string;
      locked: boolean;
      pending: boolean;
      confirmation: 'confirmed' | 'failed' | 'unknown';
    }>;
    failure: { name: string; message: string } | null;
  } | undefined;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    sendIpcMessage.mockReset();
    reconcileResult = undefined;
  });

  function ipcCalls() {
    return sendIpcMessage.mock.calls.filter((call) => call[0] !== 'SPP_RECONCILE_SUBMISSIONS');
  }

  async function render(props: Partial<React.ComponentProps<typeof SppPrivateSend>> = {}) {
    if (!reconcileResult) reconcileResult = { submissions: [], failure: null };
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return reconcileResult ?? { submissions: [], failure: null };
      return {};
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <SppPrivateSend
          poolContract={NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}
          preparePhase="ready"
          prepareGeneration={11}
          nymConnected
          amount="1"
          destination={RECIPIENT}
          {...(props.senderAddress === undefined && !('senderAddress' in props)
            ? { senderAddress: SENDER }
            : {})}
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
    await render({ senderAddress, paymentsAvailable: false });
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return reconcileResult ?? { submissions: [], failure: null };
      if (type === 'SPP_ACCOUNT_SYNC') return synced;
      if (type === 'SPP_RECIPIENT_LOOKUP') return lookup;
      return {};
    });
    await check();
    expect(host.textContent).toContain('Pool fee per step · 0.001 XLM');
    expect(host.textContent).toContain('Recipient keys found');
    expect(ipcCalls()).toEqual([['SPP_ACCOUNT_SYNC', {}], ['SPP_RECIPIENT_LOOKUP', { address: RECIPIENT }]]);
  });

  it('stops before lookup for a spend above the SDK maximum', async () => {
    await render({ senderAddress, amount: '2', paymentsAvailable: false });
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return reconcileResult ?? { submissions: [], failure: null };
      if (type === 'SPP_ACCOUNT_SYNC') return synced;
      return {};
    });
    await check();
    expect(host.textContent).toContain('exceeds');
    expect(ipcCalls()).toEqual([['SPP_ACCOUNT_SYNC', {}]]);
  });

  it('does not trust an incomplete registry', async () => {
    await render({ senderAddress, paymentsAvailable: false });
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return reconcileResult ?? { submissions: [], failure: null };
      if (type === 'SPP_ACCOUNT_SYNC') return synced;
      if (type === 'SPP_RECIPIENT_LOOKUP') return { ...lookup, registryFullySynced: null };
      return {};
    });
    await check();
    expect(host.textContent).toContain('Registry check incomplete');
    expect(host.textContent).not.toContain('Recipient keys found');
  });

  it('disables private send with a coming-soon notice instead of a blocked economics error', async () => {
    await render({ senderAddress: '', paymentsAvailable: false });
    const button = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    expect(host.querySelector('[data-spp-payments]')?.getAttribute('data-spp-payments')).toBe('soon');
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Private send is unavailable');
    expect(host.textContent).toContain('Private payments are not available yet. Nothing is signed or sent.');
    expect(host.textContent).not.toContain('SPP_POOL_ECONOMICS_NOT_VERIFIED');
    expect(host.textContent).not.toContain('public_amount');
    await act(async () => {
      button.click();
    });
    expect(ipcCalls()).toEqual([]);
    expect(host.querySelector('[data-testid="spp-payments-blocked"]')?.textContent).toContain(
      'Nothing was signed or sent',
    );
    expect(host.textContent).not.toContain('BLOCKED');
  });

  it('enables Testnet private send review by default on this branch', async () => {
    await render({ senderAddress: SENDER });
    const button = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    expect(host.querySelector('[data-spp-payments]')?.getAttribute('data-spp-payments')).toBe('ready');
    expect(button.textContent).toContain('Review private send');
    expect(host.textContent).not.toContain('Private payments are not available yet');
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

  it('shows an explicit Testnet confirmation and mints a single-use operator approval', async () => {
    await render({ paymentsAvailable: true });
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return reconcileResult ?? { submissions: [], failure: null };
      if (type === 'SPP_MINT_PAYMENT_APPROVAL') {
        return { approvalId: PAYMENT_APPROVAL_ID, broadcastAuthorized: false, paymentsAvailable: false };
      }
      if (type === 'SPP_MINT_OPERATOR_APPROVAL') {
        return {
          approvalId: OPERATOR_APPROVAL_ID,
          challengeHex: 'ab'.repeat(32),
          expiresAtMs: Date.now() + 60_000,
          broadcastAuthorized: false,
          paymentsAvailable: false,
        };
      }
      if (type === 'SPP_PRIVATE_PAYMENT') {
        return {
          operation: 'transfer',
          txHash: 'hash-1',
          txHashes: ['hash-1'],
          rpcRoutedViaNym: true,
          confirmation: 'confirmed',
        };
      }
      return {};
    });
    const button = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Review private send');

    await act(async () => {
      button.click();
    });
    expect(ipcCalls()).toEqual([]);
    expect(host.querySelector('[data-testid="spp-private-auth-summary"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="spp-private-testnet-badge"]')?.textContent).toContain('Testnet');
    expect(host.textContent).toContain('Network fee cap');
    expect(host.textContent).not.toContain('public_amount');

    await act(async () => {
      button.click();
    });
    const mintCall = ipcCalls().find((call) => call[0] === 'SPP_MINT_OPERATOR_APPROVAL');
    expect(mintCall?.[1]).toMatchObject({
      userConfirmed: true,
      paymentApprovalId: PAYMENT_APPROVAL_ID,
    });
    const payCall = ipcCalls().find((call) => call[0] === 'SPP_PRIVATE_PAYMENT');
    expect(payCall?.[1]).toMatchObject({
      operatorApprovalId: OPERATOR_APPROVAL_ID,
      paymentApprovalId: PAYMENT_APPROVAL_ID,
    });
    expect(host.querySelector('[data-testid="spp-private-route-status"]')?.getAttribute('data-status')).toBe('confirmed');
    expect(host.textContent).toContain('hash-1');
    expect(host.querySelector('[data-testid="spp-spinner"]')).toBeNull();
  });

  it('tracks proving in flight and passes ledger confirmation and hashes', async () => {
    let resolveSend: (value: unknown) => void = () => {};
    await render({ paymentsAvailable: true });
    sendIpcMessage.mockImplementation((type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return Promise.resolve(reconcileResult ?? { submissions: [], failure: null });
      if (type === 'SPP_MINT_PAYMENT_APPROVAL') {
        return Promise.resolve({ approvalId: PAYMENT_APPROVAL_ID, broadcastAuthorized: false, paymentsAvailable: false });
      }
      if (type === 'SPP_MINT_OPERATOR_APPROVAL') {
        return Promise.resolve({
          approvalId: OPERATOR_APPROVAL_ID,
          challengeHex: 'ab'.repeat(32),
          expiresAtMs: Date.now() + 60_000,
          broadcastAuthorized: false,
          paymentsAvailable: false,
        });
      }
      if (type === 'SPP_PRIVATE_PAYMENT') {
        return new Promise((resolve) => {
          resolveSend = resolve;
        });
      }
      return Promise.resolve({});
    });
    const button = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    await act(async () => {
      button.click();
    });
    await act(async () => {
      button.click();
    });
    expect(host.querySelector('[data-step="proving"]')?.getAttribute('data-state')).toBe('current');
    expect(host.querySelector('[data-testid="spp-spinner"]')).not.toBeNull();
    expect(button.textContent).toContain('Generating proof');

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
  });

  it('renders reconcile pending, confirmed, failed, and retryable states without a dead end', async () => {
    reconcileResult = {
      submissions: [{
        fingerprint: `transfer|${NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}|10000000|${RECIPIENT}`,
        locked: true,
        pending: true,
        confirmation: 'unknown',
      }],
      failure: null,
    };
    await render({ senderAddress: '', paymentsAvailable: false });
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return reconcileResult ?? { submissions: [], failure: null };
      return {};
    });
    await act(async () => {
      root.render(
        <SppPrivateSend
          poolContract={NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}
          preparePhase="ready"
          prepareGeneration={11}
          nymConnected
          amount="1"
          destination={RECIPIENT}
          paymentsAvailable={false}
        />,
      );
    });
    expect(host.querySelector('[data-testid="spp-reconcile-row"]')?.getAttribute('data-pending')).toBe('yes');
    expect(host.textContent).toContain('Pending');
    expect(host.textContent).toContain('transfer ·');
    expect(host.textContent).not.toContain(`${NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}|10000000`);

    reconcileResult = {
      submissions: [{
        fingerprint: 'fp-failed-01',
        locked: false,
        pending: false,
        confirmation: 'failed',
      }],
      failure: null,
    };
    await act(async () => {
      host.querySelector('[data-testid="spp-private-submit"]')?.dispatchEvent(new Event('click'));
    });
    await act(async () => {
      root.render(
        <SppPrivateSend
          poolContract={NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}
          preparePhase="ready"
          prepareGeneration={11}
          nymConnected
          amount="1"
          destination={RECIPIENT}
          paymentsAvailable={false}
          key="failed"
        />,
      );
    });
    expect(host.textContent).toContain('Failed');
    const retry = host.querySelector('[data-testid="spp-reconcile-retry"]') as HTMLButtonElement;
    expect(retry).not.toBeNull();
    expect(retry.disabled).toBe(false);

    reconcileResult = {
      submissions: [{
        fingerprint: 'fp-confirmed-01',
        locked: false,
        pending: false,
        confirmation: 'confirmed',
      }],
      failure: null,
    };
    await act(async () => {
      retry.click();
    });
    expect(host.textContent).toContain('Confirmed');
    expect(host.querySelector('[data-testid="spp-private-submit"]')).not.toBeNull();
  });
});

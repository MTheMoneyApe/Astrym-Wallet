/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NETHERMIND_PUBLIC_XLM_POOL_CONTRACT } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import { isSppTestnetBroadcastAuthorized } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../../src/shared/sppPrivatePayments.js';
import {
  privateBalanceActionLabel,
  privateBalanceCopyContainsJargon,
  privateBalanceCopyKeys,
  privateBalanceErrorCopy,
  privateBalanceReadinessLabel,
  privateBalanceRouteCopy,
  resolveSppPanelNetwork,
  STELLAR_TESTNET_PASSPHRASE,
} from '../../src/shared/privateBalanceCopy.js';

const sendIpcMessage = vi.hoisted(() => vi.fn());

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { sendMessage: vi.fn() } },
}));

vi.mock('../../src/popup/ipc.js', () => ({
  sendIpcMessage: (...args: unknown[]) => sendIpcMessage(...args),
}));

import { PrivateBalancePanel } from '../../src/popup/PrivateBalancePanel.js';

const SENDER = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';

const readyProps = {
  network: 'testnet',
  preparePhase: 'ready',
  prepareGeneration: 3,
  nymConnected: true,
  senderAddress: SENDER,
  poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
  paymentsAvailable: true,
} as const;

describe('PrivateBalancePanel', () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    sendIpcMessage.mockReset();
  });

  function ipcTypes() {
    return sendIpcMessage.mock.calls.map((call) => call[0]);
  }

  async function render(props: Partial<React.ComponentProps<typeof PrivateBalancePanel>> = {}) {
    sendIpcMessage.mockImplementation(async (type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') return { submissions: [], failure: null };
      if (type === 'SPP_ACCOUNT_SNAPSHOT') {
        return {
          userAddress: SENDER,
          poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
          registered: true,
          privateBalanceStroops: '25000000',
          noteCount: 1,
        };
      }
      return {};
    });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(<PrivateBalancePanel {...readyProps} {...props} />);
    });
  }

  it('keeps the production private-payments gate off', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    const markup = renderToStaticMarkup(
      React.createElement(PrivateBalancePanel, {
        network: 'mainnet',
        preparePhase: 'ready',
        nymConnected: true,
        senderAddress: SENDER,
        poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
      }),
    );
    expect(markup).toBe('');
  });

  it('renders nothing by default while the gate is off', () => {
    const markup = renderToStaticMarkup(
      React.createElement(PrivateBalancePanel, {
        network: 'testnet',
        preparePhase: 'ready',
        nymConnected: true,
        senderAddress: SENDER,
        poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
        paymentsAvailable: false,
      }),
    );
    expect(markup).toBe('');
  });

  it('enables the Testnet private-payments UX flag on dev', () => {
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
  });

  it('renders Testnet private balance actions by default when the gate is on', () => {
    const markup = renderToStaticMarkup(
      React.createElement(PrivateBalancePanel, {
        network: 'testnet',
        preparePhase: 'ready',
        nymConnected: true,
        senderAddress: SENDER,
        poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
      }),
    );
    expect(markup).toContain('data-testid="private-balance-panel"');
    expect(markup).toContain('Add to private');
    expect(markup).toContain('Send privately');
    expect(markup).toContain('Withdraw');
  });

  it('hides the panel when the kill-switch prop is off', () => {
    const markup = renderToStaticMarkup(
      React.createElement(PrivateBalancePanel, {
        network: 'testnet',
        preparePhase: 'ready',
        nymConnected: true,
        senderAddress: SENDER,
        poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
        paymentsAvailable: false,
      }),
    );
    expect(markup).toBe('');
  });

  it('fails closed on mainnet, empty, or unknown networks even if the test prop enables availability', () => {
    for (const network of ['mainnet', '', 'unknown', 'public']) {
      const markup = renderToStaticMarkup(
        React.createElement(PrivateBalancePanel, {
          ...readyProps,
          network,
        }),
      );
      expect(markup, network).toBe('');
      const productionMarkup = renderToStaticMarkup(
        React.createElement(PrivateBalancePanel, {
          network,
          preparePhase: 'ready',
          nymConnected: true,
          senderAddress: SENDER,
          poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
        }),
      );
      expect(productionMarkup, network).toBe('');
    }
  });

  it('resolves the panel network only from the Testnet passphrase', () => {
    expect(resolveSppPanelNetwork(STELLAR_TESTNET_PASSPHRASE)).toBe('testnet');
    for (const passphrase of ['', 'unknown', 'Public Global Stellar Network ; September 2015', null, undefined]) {
      expect(resolveSppPanelNetwork(passphrase), String(passphrase)).toBe('');
      const markup = renderToStaticMarkup(
        React.createElement(PrivateBalancePanel, {
          ...readyProps,
          network: resolveSppPanelNetwork(passphrase),
        }),
      );
      expect(markup, String(passphrase)).toBe('');
    }
  });

  it('shows the private balance, Ready status, and Add to private / Send privately / Withdraw on Testnet', async () => {
    await render();
    expect(host.querySelector('[data-testid="private-balance-panel"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="private-balance-status"]')?.textContent).toContain('Ready');
    expect(host.querySelector('[data-testid="private-balance-amount"]')?.textContent).toContain('2.5 XLM');
    expect(host.querySelector('[data-testid="private-balance-deposit"]')?.textContent).toContain('Add to private');
    expect(host.querySelector('[data-testid="private-balance-transfer"]')?.textContent).toContain('Send privately');
    expect(host.querySelector('[data-testid="private-balance-withdraw"]')?.textContent).toContain('Withdraw');
    expect(host.textContent).not.toMatch(/ZK|XDR|Soroban|stroops|ASP|relayer|prover|WASM|KDF|nullifier|UTXO|Merkle/i);
  });

  it('opens the matching private operation without a public-send fallback', async () => {
    await render();
    const cases: Array<{ testId: string; operation: string; label: string }> = [
      { testId: 'private-balance-deposit', operation: 'deposit', label: 'Add to private' },
      { testId: 'private-balance-transfer', operation: 'transfer', label: 'Send privately' },
      { testId: 'private-balance-withdraw', operation: 'withdraw', label: 'Withdraw' },
    ];
    for (const item of cases) {
      await act(async () => {
        host.querySelector<HTMLButtonElement>(`[data-testid="${item.testId}"]`)!.click();
      });
      const select = host.querySelector('[data-testid="spp-private-operation"]') as HTMLSelectElement;
      expect(select).not.toBeNull();
      expect(select.value).toBe(item.operation);
      expect(select.selectedOptions[0]?.textContent).toContain(item.label);
      expect(host.querySelector('[data-testid="spp-private-send"]')).not.toBeNull();
      expect(host.textContent).not.toContain('Standard (Horizon)');
      expect(ipcTypes()).not.toContain('SEND_STELLAR_PAYMENT');
      expect(ipcTypes()).not.toContain('SUBMIT_STELLAR_PAYMENT');
    }
  });

  it('shows Setting up privacy and disables actions while setup is not ready', async () => {
    await render({ preparePhase: 'initializing_session' });
    expect(host.querySelector('[data-testid="private-balance-status"]')?.textContent).toContain(
      'Setting up privacy',
    );
    expect(host.querySelector<HTMLButtonElement>('[data-testid="private-balance-deposit"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="private-balance-transfer"]')?.disabled).toBe(true);
    expect(host.querySelector<HTMLButtonElement>('[data-testid="private-balance-withdraw"]')?.disabled).toBe(true);
    expect(host.querySelector('[data-testid="spp-private-send"]')).toBeNull();
  });

  it('shows Unavailable and disables actions when setup failed or Nym is disconnected', async () => {
    await render({ preparePhase: 'failed' });
    expect(host.querySelector('[data-testid="private-balance-status"]')?.getAttribute('data-readiness')).toBe(
      'unavailable',
    );
    expect(host.querySelector('[data-testid="private-balance-status"]')?.textContent).toContain('Unavailable');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="private-balance-transfer"]')?.disabled).toBe(true);

    await act(async () => {
      root.render(<PrivateBalancePanel {...readyProps} nymConnected={false} />);
    });
    expect(host.querySelector('[data-testid="private-balance-status"]')?.textContent).toContain('Unavailable');
    expect(host.querySelector<HTMLButtonElement>('[data-testid="private-balance-deposit"]')?.disabled).toBe(true);
  });

  it('disables actions while a private operation is in flight', async () => {
    await render();
    sendIpcMessage.mockImplementation((type: unknown) => {
      if (type === 'SPP_RECONCILE_SUBMISSIONS') {
        return Promise.resolve({ submissions: [], failure: null });
      }
      if (type === 'SPP_ACCOUNT_SNAPSHOT') {
        return Promise.resolve({
          userAddress: SENDER,
          poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
          registered: true,
          privateBalanceStroops: '25000000',
          noteCount: 1,
        });
      }
      if (type === 'SPP_MINT_PAYMENT_APPROVAL' || type === 'SPP_MINT_OPERATOR_APPROVAL') {
        return new Promise(() => undefined);
      }
      return Promise.resolve({});
    });
    await act(async () => {
      host.querySelector<HTMLButtonElement>('[data-testid="private-balance-transfer"]')!.click();
    });
    const inputs = host.querySelectorAll('[data-testid="spp-private-send"] input');
    const amountInput = inputs[0] as HTMLInputElement;
    const recipientInput = inputs[1] as HTMLInputElement;
    const setNativeValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    await act(async () => {
      setNativeValue?.call(amountInput, '1');
      amountInput.dispatchEvent(new Event('input', { bubbles: true }));
      setNativeValue?.call(recipientInput, SENDER);
      recipientInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const submit = host.querySelector('[data-testid="spp-private-submit"]') as HTMLButtonElement;
    await act(async () => {
      submit.click();
    });
    await act(async () => {
      submit.click();
    });
    expect(host.querySelector<HTMLButtonElement>('[data-testid="private-balance-deposit"]')?.disabled).toBe(true);
  });

  it('keeps privateBalanceCopy free of protocol jargon', () => {
    expect(privateBalanceActionLabel('deposit')).toBe('Add to private');
    expect(privateBalanceActionLabel('transfer')).toBe('Send privately');
    expect(privateBalanceActionLabel('withdraw')).toBe('Withdraw');
    expect(privateBalanceReadinessLabel('setting_up')).toBe('Setting up privacy…');
    for (const key of privateBalanceCopyKeys()) {
      expect(privateBalanceCopyContainsJargon(key), key).toBe(false);
    }
    for (const status of [
      'idle',
      'initializing',
      'ready',
      'awaiting_authorization',
      'sending',
      'submitted',
      'confirmed',
      'failed',
      'unknown',
    ] as const) {
      expect(privateBalanceCopyContainsJargon(privateBalanceRouteCopy(status).key)).toBe(false);
    }
    expect(privateBalanceCopyContainsJargon(privateBalanceErrorCopy('SPP_POOL_ECONOMICS_NOT_VERIFIED').key)).toBe(
      false,
    );
  });
});

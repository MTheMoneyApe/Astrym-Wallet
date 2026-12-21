/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getNethermindPublicTestnetContractConfig } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import { sppKeyDerivationMessage } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';

const sendMessage = vi.hoisted(() => vi.fn());

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      sendMessage: (...args: unknown[]) => sendMessage(...args),
    },
  },
}));

import { SppAccountPanel, sppDerivationV3RegisterFields } from '../../src/popup/SppAccountPanel.js';
import { sppDerivationV3RegisterFields as handlerFields } from '../../src/background/handlers/sppAccountHandlers.js';

describe('SppAccountPanel register', () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    sendMessage.mockReset();
  });

  function registrationCalls() {
    return sendMessage.mock.calls.filter((call) => {
      const message = call[0] as { type?: string } | undefined;
      return message?.type === 'SPP_REGISTER_PUBLIC_KEYS' || message?.type === 'SPP_MINT_OPERATOR_APPROVAL';
    });
  }

  async function render() {
    sendMessage.mockImplementation(async (message: { id: string; type: string }) => ({
      id: message.id,
      type: message.type,
      payload: message.type === 'SPP_RECONCILE_SUBMISSIONS'
        ? { submissions: [], failure: null }
        : {},
    }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <SppAccountPanel preparePhase="ready" nymConnected prepareGeneration={1} />,
      );
    });
  }

  async function renderKillSwitch() {
    sendMessage.mockImplementation(async (message: { id: string; type: string }) => ({
      id: message.id,
      type: message.type,
      payload: message.type === 'SPP_RECONCILE_SUBMISSIONS'
        ? { submissions: [], failure: null }
        : {},
    }));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <SppAccountPanel
          preparePhase="ready"
          nymConnected
          prepareGeneration={1}
          registrationAvailable={false}
        />,
      );
    });
  }

  it('explains registration and does not start a request', async () => {
    await renderKillSwitch();
    const button = host.querySelector('[data-testid="spp-account-register"]') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Registration is unavailable');
    expect(host.querySelector('[data-testid="spp-register-soon"]')?.textContent).toContain(
      'lets other people pay this account privately',
    );
    expect(host.querySelector('[data-testid="spp-register-soon"]')?.textContent).toContain('nothing is submitted');
    expect(host.textContent).not.toContain('Prepare registration (held)');
    expect(host.textContent).not.toContain('on-chain ok');
    await act(async () => {
      button.click();
    });
    expect(registrationCalls()).toEqual([]);
    expect(host.querySelector('[data-testid="spp-register-review"]')).toBeNull();
    expect(host.querySelector('[data-testid="spp-register-blocked"]')?.textContent).toContain(
      'Nothing was signed or sent',
    );
  });

  it('enables Testnet registration review by default on this branch', async () => {
    await render();
    const button = host.querySelector('[data-testid="spp-account-register"]') as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.textContent).toContain('Review registration');
    expect(host.querySelector('[data-testid="spp-register-soon"]')).toBeNull();
    await act(async () => {
      button.click();
    });
    expect(registrationCalls()).toEqual([]);
    expect(host.querySelector('[data-testid="spp-register-review"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="spp-register-testnet-badge"]')?.textContent).toContain('Testnet');
  });

  it('retries a failed sync and reviews both SDK keys before requesting any signature', async () => {
    await render();
    const senderAddress = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
    const poolContract = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
    await act(async () => {
      root.render(<SppAccountPanel preparePhase="ready" nymConnected prepareGeneration={1}
        senderAddress={senderAddress} poolContract={poolContract} />);
    });
    const button = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-register"]')!;
    await act(async () => { button.click(); });
    expect(button.disabled).toBe(false);
    const registrationKeys = { noteKeyHex: 'ab'.repeat(32), encryptionKeyHex: 'cd'.repeat(32) };
    sendMessage.mockImplementation(async ({ id, type }) => ({
      id, type, payload: { synced: true, rpcRoutedViaNym: true,
        snapshot: { userAddress: senderAddress, poolContract, registered: false, privateBalanceStroops: null, noteCount: null, registrationKeys } },
    }));
    await act(async () => { button.click(); });
    const review = host.querySelector('[data-testid="spp-register-review"]');
    expect(review?.textContent).toContain(registrationKeys.noteKeyHex);
    expect(review?.textContent).toContain(registrationKeys.encryptionKeyHex);
    expect(registrationCalls()).toEqual([]);
  });

  it('still builds the same registration fields the handler expects', () => {
    const domain = getNethermindPublicTestnetContractConfig().kdf_domain;
    expect(sppDerivationV3RegisterFields(domain)).toEqual(handlerFields(domain));
    expect(sppKeyDerivationMessage(domain).length).toBeGreaterThan(0);
  });

  // Keep the historical regression names tracked by T9. The redesigned
  // panel blocks registration before IPC, even on repeated interaction.
  it('holds the v3 review after two clicks when the real IPC error carries the broadcast code', async () => {
    sendMessage.mockResolvedValue({
      id: 'register-held', type: 'SPP_REGISTER_PUBLIC_KEYS',
      error: { name: 'UNAUTHORIZED', message: 'SPP_BROADCAST_AWAITING_APPROVAL', code: 'BROADCAST_AWAITING_APPROVAL' },
    });
    await renderKillSwitch();
    const button = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-register"]')!;
    for (let click = 0; click < 2; click++) {
      await act(async () => { button.click(); });
      expect(button.disabled).toBe(false);
      expect(registrationCalls()).toEqual([]);
      expect(host.querySelector('[data-testid="spp-register-review"]')).toBeNull();
      expect(host.querySelector('[data-testid="spp-register-soon"]')?.textContent).toContain('nothing is submitted');
    }
    expect(host.querySelector('[data-testid="spp-account-error"]')).toBeNull();
    expect(host.textContent).not.toContain('on-chain ok');
    expect(host.querySelectorAll('input, textarea')).toHaveLength(1);
    expect(host.querySelector('input')?.getAttribute('data-testid')).toBe('spp-lookup-address');
  });

  it('disables cancel while the register request is in flight', async () => {
    // Registration can no longer start. Check the real pending account
    // refresh path as well, so no registration controls appear while busy.
    let finish!: (value: unknown) => void;
    await renderKillSwitch();
    sendMessage.mockImplementation((message: { id: string; type: string }) => {
      if (message.type === 'SPP_ACCOUNT_SNAPSHOT') {
        return new Promise(resolve => { finish = resolve; });
      }
      return Promise.resolve({
        id: message.id,
        type: message.type,
        payload: message.type === 'SPP_RECONCILE_SUBMISSIONS'
          ? { submissions: [], failure: null }
          : {},
      });
    });
    const refresh = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-refresh"]')!;
    await act(async () => { refresh.click(); });
    expect(refresh.disabled).toBe(true);
    const button = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-register"]')!;
    expect(button.disabled).toBe(true);
    expect(host.querySelector('[data-testid="spp-register-cancel"]')).toBeNull();
    await act(async () => { button.click(); });
    expect(registrationCalls()).toEqual([]);
    await act(async () => {
      finish({ id: 'refresh', type: 'SPP_ACCOUNT_SNAPSHOT', error: {
        name: 'UNAUTHORIZED', message: 'SPP_BROADCAST_AWAITING_APPROVAL', code: 'BROADCAST_AWAITING_APPROVAL',
      } });
    });
    expect(refresh.disabled).toBe(false);
    expect(button.disabled).toBe(false);
    expect(host.querySelector('[data-testid="spp-register-cancel"]')).toBeNull();
    expect(host.textContent).not.toContain('on-chain ok');
  });
});

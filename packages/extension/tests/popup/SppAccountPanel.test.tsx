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

  async function render() {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root.render(
        <SppAccountPanel preparePhase="ready" nymConnected prepareGeneration={1} />,
      );
    });
  }

  it('explains registration and does not start a request', async () => {
    await render();
    const button = host.querySelector('[data-testid="spp-account-register"]') as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain('Registration coming soon');
    expect(host.querySelector('[data-testid="spp-register-soon"]')?.textContent).toContain(
      'lets other people pay this account privately',
    );
    expect(host.querySelector('[data-testid="spp-register-soon"]')?.textContent).toContain('nothing is submitted');
    expect(host.textContent).not.toContain('Prepare registration (held)');
    expect(host.textContent).not.toContain('on-chain ok');
    await act(async () => {
      button.click();
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(host.querySelector('[data-testid="spp-register-review"]')).toBeNull();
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
    await render();
    const button = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-register"]')!;
    for (let click = 0; click < 2; click++) {
      await act(async () => { button.click(); });
      expect(button.disabled).toBe(true);
      expect(sendMessage).not.toHaveBeenCalled();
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
    sendMessage.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    await render();
    const refresh = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-refresh"]')!;
    await act(async () => { refresh.click(); });
    expect(refresh.disabled).toBe(true);
    const button = host.querySelector<HTMLButtonElement>('[data-testid="spp-account-register"]')!;
    expect(button.disabled).toBe(true);
    expect(host.querySelector('[data-testid="spp-register-cancel"]')).toBeNull();
    await act(async () => { button.click(); });
    expect(sendMessage).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish({ id: 'refresh', type: 'SPP_ACCOUNT_SNAPSHOT', error: {
        name: 'UNAUTHORIZED', message: 'SPP_BROADCAST_AWAITING_APPROVAL', code: 'BROADCAST_AWAITING_APPROVAL',
      } });
    });
    expect(refresh.disabled).toBe(false);
    expect(button.disabled).toBe(true);
    expect(host.querySelector('[data-testid="spp-register-cancel"]')).toBeNull();
    expect(host.textContent).not.toContain('on-chain ok');
  });
});

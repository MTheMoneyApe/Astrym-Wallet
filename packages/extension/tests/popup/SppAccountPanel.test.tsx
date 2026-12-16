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
});

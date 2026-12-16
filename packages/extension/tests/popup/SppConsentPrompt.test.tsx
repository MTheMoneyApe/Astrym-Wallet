/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPP_STORAGE_UNLOCK_TTL_MS } from '@solanym/wallet-core/src/stellar/spp/sppStorageUnlockGate.js';
import { SppConsentPrompt } from '../../src/popup/SppConsentPrompt.js';

describe('SppConsentPrompt', () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    vi.useRealTimers();
  });

  async function render(phase: string, updatedAt: number | null, handlers?: { onFocusHost?: () => void; onRetry?: () => void }) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    const promptProps: {
      phase: string;
      updatedAt: number | null;
      onFocusHost?: () => void;
      onRetry?: () => void;
    } = { phase, updatedAt };
    if (handlers?.onFocusHost) promptProps.onFocusHost = handlers.onFocusHost;
    if (handlers?.onRetry) promptProps.onRetry = handlers.onRetry;
    await act(async () => {
      root.render(<SppConsentPrompt {...promptProps} />);
    });
  }

  it('asks for storage approval in the popup and focuses the host page', async () => {
    const onFocusHost = vi.fn();
    await render('initializing_session', Date.now(), { onFocusHost });
    expect(host.querySelector('[data-consent="storage"]')).not.toBeNull();
    expect(host.textContent).toContain('Approve private storage');
    expect(host.textContent).toMatch(/Time left: \d+s/);
    const focus = host.querySelector('[data-testid="spp-focus-host"]') as HTMLButtonElement;
    await act(async () => {
      focus.click();
    });
    expect(onFocusHost).toHaveBeenCalledTimes(1);
  });

  it('asks for key derivation in this window and offers retry after the timer', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const onRetry = vi.fn();
    await render('initializing_write_pool', Date.now() - SPP_STORAGE_UNLOCK_TTL_MS, { onRetry });
    expect(host.querySelector('[data-consent="kdf"]')).not.toBeNull();
    expect(host.textContent).toContain('Approve key derivation');
    expect(host.textContent).toContain('That approval expired');
    const retry = host.querySelector('[data-testid="spp-consent-retry"]') as HTMLButtonElement;
    await act(async () => {
      retry.click();
    });
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('stays hidden once setup is ready', async () => {
    await render('ready', Date.now());
    expect(host.querySelector('[data-testid="spp-consent-prompt"]')).toBeNull();
  });
});

/**
 * @vitest-environment jsdom
 */
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SPP_STORAGE_UNLOCK_TTL_MS } from '@solanym/wallet-core/src/stellar/spp/sppStorageUnlockGate.js';
import { SPP_CONSENT_DIALOG_OPENED_AT_KEY } from '../../src/shared/sppConsentDialog.js';
import { SppConsentPrompt } from '../../src/popup/SppConsentPrompt.js';

function installDialogClock(record: { kind: 'storage' | 'kdf'; openedAt: number } | null): void {
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: (_keys: unknown, callback: (items: Record<string, unknown>) => void) => {
          callback(record ? { [SPP_CONSENT_DIALOG_OPENED_AT_KEY]: record } : {});
        },
        set: vi.fn((_items: unknown, callback?: () => void) => callback?.()),
      },
      onChanged: {
        addListener: () => undefined,
        removeListener: () => undefined,
      },
    },
  });
}

describe('SppConsentPrompt', () => {
  let host: HTMLDivElement;
  let root: Root;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  async function render(
    phase: string,
    updatedAt: number | null,
    handlers?: { onFocusHost?: () => void; onRetry?: () => void },
  ) {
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

  it('asks for storage approval and counts from when the dialog opened', async () => {
    const onFocusHost = vi.fn();
    const phaseUpdatedAt = Date.now() - 100_000;
    installDialogClock({ kind: 'storage', openedAt: Date.now() - 5_000 });
    await render('initializing_session', phaseUpdatedAt, { onFocusHost });
    expect(host.querySelector('[data-consent="storage"]')).not.toBeNull();
    expect(host.textContent).toContain('Approve private storage');
    expect(host.textContent).toMatch(/Time left: 11[0-5]s/);
    const focus = host.querySelector('[data-testid="spp-focus-host"]') as HTMLButtonElement;
    await act(async () => {
      focus.click();
    });
    expect(onFocusHost).toHaveBeenCalledTimes(1);
  });

  it('asks for key derivation and expires from the dialog open time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
    const onRetry = vi.fn();
    installDialogClock({ kind: 'kdf', openedAt: Date.now() - SPP_STORAGE_UNLOCK_TTL_MS });
    await render('initializing_write_pool', Date.now(), { onRetry });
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

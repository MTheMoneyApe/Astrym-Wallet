/**
 * Popup prompt for the two timed approvals that otherwise live only on the
 * private-send page (storage) or behind a zero generation (key derivation).
 * The countdown starts when that dialog opens, not when the prepare phase was published.
 */

import React, { useEffect, useState } from 'react';
import {
  SPP_CONSENT_DIALOG_OPENED_AT_KEY,
  consentSecondsLeft,
  parseSppConsentDialogOpen,
  type SppConsentDialogKind,
  type SppConsentDialogOpen,
} from '../shared/sppConsentDialog.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';

const STORAGE_PHASES = new Set([
  'opening_host',
  'probing_assets',
  'assets_ready',
  'initializing_session',
]);

function useDialogOpenedAt(kind: SppConsentDialogKind | null): number | null {
  const [openedAt, setOpenedAt] = useState<number | null>(null);
  useEffect(() => {
    if (!kind) {
      setOpenedAt(null);
      return undefined;
    }
    let cancelled = false;
    const apply = (raw: unknown) => {
      if (cancelled) return;
      const parsed = parseSppConsentDialogOpen(raw);
      setOpenedAt(parsed?.kind === kind ? parsed.openedAt : null);
    };
    const storage = globalThis.chrome?.storage?.local;
    if (storage?.get) {
      storage.get([SPP_CONSENT_DIALOG_OPENED_AT_KEY], (items: Record<string, unknown> | undefined) => {
        const current = items?.[SPP_CONSENT_DIALOG_OPENED_AT_KEY];
        const parsed = parseSppConsentDialogOpen(current);
        if (kind === 'kdf' && parsed?.kind !== 'kdf' && storage.set) {
          const record: SppConsentDialogOpen = { kind: 'kdf', openedAt: Date.now() };
          void storage.set({ [SPP_CONSENT_DIALOG_OPENED_AT_KEY]: record });
          apply(record);
          return;
        }
        apply(current);
      });
    }
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes[SPP_CONSENT_DIALOG_OPENED_AT_KEY]) return;
      apply(changes[SPP_CONSENT_DIALOG_OPENED_AT_KEY].newValue);
    };
    globalThis.chrome?.storage?.onChanged?.addListener(onChanged);
    return () => {
      cancelled = true;
      globalThis.chrome?.storage?.onChanged?.removeListener(onChanged);
    };
  }, [kind]);
  return openedAt;
}

export type SppConsentPromptProps = {
  phase: string;
  /** Kept for callers. The clock uses the dialog open record, not this phase time. */
  updatedAt?: number | null;
  onFocusHost?: () => void;
  onRetry?: () => void;
};

export function SppConsentPrompt({
  phase,
  updatedAt: _updatedAt = null,
  onFocusHost,
  onRetry,
}: SppConsentPromptProps) {
  useI18n();
  void _updatedAt;
  const storage = STORAGE_PHASES.has(phase);
  const derivation = phase === 'initializing_write_pool';
  const kind: SppConsentDialogKind | null = storage ? 'storage' : derivation ? 'kdf' : null;
  const openedAt = useDialogOpenedAt(kind);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (openedAt == null) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [openedAt]);
  if (!kind) return null;

  const seconds = openedAt == null ? null : consentSecondsLeft(openedAt, now);
  const expired = seconds === 0;
  const storageCopy = seconds == null
    ? t('Approve private storage on the private send page. You have about 2 minutes.')
    : t('Approve private storage on the private send page. Time left: {seconds}s.', { seconds });
  const derivationCopy = seconds == null
    ? t('Approve key derivation in this window. You have about 2 minutes.')
    : t('Approve key derivation in this window. Time left: {seconds}s.', { seconds });

  return (
    <div
      className="spp-notice"
      data-testid="spp-consent-prompt"
      data-consent={storage ? 'storage' : 'kdf'}
      role="status"
    >
      <p>{storage ? storageCopy : derivationCopy}</p>
      {expired ? <p>{t('That approval expired. Try the setup again.')}</p> : null}
      <div className="spp-actions">
        {storage ? (
          <button type="button" className="btn-secondary" data-testid="spp-focus-host" onClick={() => onFocusHost?.()}>
            {t('Show the private send page')}
          </button>
        ) : null}
        {expired ? (
          <button type="button" className="btn-secondary" data-testid="spp-consent-retry" onClick={() => onRetry?.()}>
            {t('Retry preparation')}
          </button>
        ) : null}
      </div>
    </div>
  );
}

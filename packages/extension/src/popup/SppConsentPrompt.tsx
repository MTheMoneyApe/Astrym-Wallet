/**
 * Popup prompt for the two timed approvals that otherwise live only on the
 * private-send page (storage) or behind a zero generation (key derivation).
 */

import React, { useEffect, useState } from 'react';
import { SPP_STORAGE_UNLOCK_TTL_MS } from '@solanym/wallet-core/src/stellar/spp/sppStorageUnlockGate.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';

const STORAGE_PHASES = new Set([
  'opening_host',
  'probing_assets',
  'assets_ready',
  'initializing_session',
]);

function useSecondsLeft(updatedAt: number | null, active: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active || updatedAt == null) return undefined;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [active, updatedAt]);
  if (!active || updatedAt == null) return null;
  return Math.max(0, Math.ceil((updatedAt + SPP_STORAGE_UNLOCK_TTL_MS - now) / 1000));
}

export type SppConsentPromptProps = {
  phase: string;
  updatedAt?: number | null;
  onFocusHost?: () => void;
  onRetry?: () => void;
};

export function SppConsentPrompt({
  phase,
  updatedAt = null,
  onFocusHost,
  onRetry,
}: SppConsentPromptProps) {
  useI18n();
  const storage = STORAGE_PHASES.has(phase);
  const derivation = phase === 'initializing_write_pool';
  const active = storage || derivation;
  const seconds = useSecondsLeft(active ? updatedAt : null, active);
  if (!active) return null;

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

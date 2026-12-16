/**
 * Applies the wallet locale to the private-send page and hides lab controls
 * unless a dev build or VITE_SPP_HOST_DIAGNOSTICS=true asks for them.
 */

import { explainSppStatus } from '../shared/sppStatusText.js';
import {
  SPP_PREPARE_STATUS_KEY,
  type SppPrepareStatus,
} from '../shared/sppPrepareStatus.js';
import {
  chromeLocaleStore,
  getLocale,
  restoreLocale,
  subscribeLocale,
  t,
} from '../popup/i18n/locale.js';

export function sppHostLabEnabled(): boolean {
  return import.meta.env['DEV'] === true || import.meta.env['VITE_SPP_HOST_DIAGNOSTICS'] === 'true';
}

export function applyHostStaticCopy(): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = getLocale();
  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((node) => {
    const key = node.dataset['i18n'];
    if (!key) return;
    node.textContent = t(key);
  });
}

export function paintHostUserStatus(message: string | null | undefined): void {
  const node = document.getElementById('spp-user-status');
  if (!node) return;
  const explained = explainSppStatus(message ?? null);
  node.textContent = message ? t(explained.key, explained.vars) : t('Waiting to prepare private send.');
}

export async function prepareSppHostLocale(): Promise<void> {
  // A partial document (tests, or a page whose lab nodes were stripped) cannot
  // apply copy. Returning here keeps auto-prepare from waiting on locale I/O.
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const language = typeof navigator !== 'undefined' ? navigator.language : undefined;
  await restoreLocale(chromeLocaleStore(), language);
  applyHostStaticCopy();
  subscribeLocale(() => applyHostStaticCopy());
  if (sppHostLabEnabled()) {
    document.getElementById('spp-lab')?.removeAttribute('hidden');
  }
  if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
    chrome.storage.local.get([SPP_PREPARE_STATUS_KEY], (res) => {
      const status = (res as Record<string, unknown>)[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
      if (status?.message) paintHostUserStatus(status.message);
    });
  }
}

/**
 * Wallet UI locale. Presentation only: chrome.storage.local (webapp shim
 * persists that area in localStorage). Does not touch vault or network state.
 */

import { translate } from './messages.js';

export const WALLET_LOCALES = ['en', 'es', 'zh-CN'] as const;

export type WalletLocale = (typeof WALLET_LOCALES)[number];

export const WALLET_LOCALE_STORAGE_KEY = 'astrym.ui.locale.v1';

export type LocaleStore = {
  read: () => Promise<unknown>;
  write: (locale: WalletLocale) => Promise<void>;
};

let current: WalletLocale = 'en';
const listeners = new Set<() => void>();

export function isWalletLocale(value: unknown): value is WalletLocale {
  return value === 'en' || value === 'es' || value === 'zh-CN';
}

/**
 * Saved choice wins. Otherwise match navigator.language.
 * Traditional Chinese and any other tag fall back to English.
 */
export function resolveLocale(saved: unknown, navigatorLanguage: string | undefined): WalletLocale {
  if (isWalletLocale(saved)) return saved;
  return matchNavigatorLanguage(navigatorLanguage) ?? 'en';
}

export function matchNavigatorLanguage(language: string | undefined): WalletLocale | null {
  if (!language) return null;
  const tag = language.trim().toLowerCase().replace(/_/g, '-');
  if (!tag) return null;
  if (tag === 'zh' || tag === 'zh-cn' || tag.startsWith('zh-hans')) return 'zh-CN';
  if (tag.startsWith('es')) return 'es';
  if (tag.startsWith('en')) return 'en';
  return null;
}

export function getLocale(): WalletLocale {
  return current;
}

export function subscribeLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function applyLocale(locale: WalletLocale): void {
  current = locale;
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = locale;
  }
  for (const listener of listeners) listener();
}

export function t(key: string, vars?: Record<string, string | number>): string {
  return translate(current, key, vars);
}

export async function restoreLocale(
  store: LocaleStore,
  navigatorLanguage: string | undefined,
): Promise<WalletLocale> {
  let saved: unknown;
  try {
    saved = await store.read();
  } catch {
    saved = undefined;
  }
  const locale = resolveLocale(saved, navigatorLanguage);
  applyLocale(locale);
  return locale;
}

export async function persistLocale(locale: WalletLocale, store: LocaleStore): Promise<void> {
  applyLocale(locale);
  await store.write(locale);
}

function chromeLocal(): { get: Function; set: Function } | null {
  const storage = globalThis.chrome?.storage?.local;
  if (!storage || typeof storage.get !== 'function' || typeof storage.set !== 'function') return null;
  return storage as { get: Function; set: Function };
}

export function chromeLocaleStore(): LocaleStore {
  return {
    read: () =>
      new Promise((resolve) => {
        const storage = chromeLocal();
        if (!storage) {
          resolve(undefined);
          return;
        }
        try {
          storage.get(WALLET_LOCALE_STORAGE_KEY, (items: Record<string, unknown> | undefined) => {
            resolve(items?.[WALLET_LOCALE_STORAGE_KEY]);
          });
        } catch {
          resolve(undefined);
        }
      }),
    write: (locale) =>
      new Promise((resolve, reject) => {
        const storage = chromeLocal();
        if (!storage) {
          resolve();
          return;
        }
        try {
          storage.set({ [WALLET_LOCALE_STORAGE_KEY]: locale }, () => {
            const message = globalThis.chrome?.runtime?.lastError?.message;
            if (message) reject(new Error(message));
            else resolve();
          });
        } catch (cause) {
          reject(cause instanceof Error ? cause : new Error('Could not save language'));
        }
      }),
  };
}

export function readNavigatorLanguage(): string | undefined {
  if (typeof navigator === 'undefined') return undefined;
  return navigator.language;
}

let started = false;

/** Apply navigator language before paint, then replace it with the saved choice. */
export function startLocale(): void {
  if (started) return;
  started = true;
  applyLocale(resolveLocale(undefined, readNavigatorLanguage()));
  void restoreLocale(chromeLocaleStore(), readNavigatorLanguage());
  const onChanged = globalThis.chrome?.storage?.onChanged;
  if (!onChanged || typeof onChanged.addListener !== 'function') return;
  onChanged.addListener((changes: Record<string, { newValue?: unknown }>, area: string) => {
    if (area !== 'local' || !changes[WALLET_LOCALE_STORAGE_KEY]) return;
    const next = changes[WALLET_LOCALE_STORAGE_KEY]?.newValue;
    if (isWalletLocale(next) && next !== getLocale()) applyLocale(next);
  });
}

export async function setLocale(locale: WalletLocale): Promise<void> {
  await persistLocale(locale, chromeLocaleStore());
}

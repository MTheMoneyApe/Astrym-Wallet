import { useSyncExternalStore } from 'react';
import { getLocale, setLocale, subscribeLocale, t, type WalletLocale } from './locale.js';

export function useI18n(): {
  locale: WalletLocale;
  t: typeof t;
  setLocale: (locale: WalletLocale) => Promise<void>;
} {
  const locale = useSyncExternalStore(subscribeLocale, getLocale, getLocale);
  return { locale, t, setLocale };
}

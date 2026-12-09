import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LanguageSelect } from '../../src/popup/i18n/LanguageSelect.js';
import {
  applyLocale,
  getLocale,
  matchNavigatorLanguage,
  persistLocale,
  resolveLocale,
  restoreLocale,
  t,
  WALLET_LOCALES,
  type LocaleStore,
  type WalletLocale,
} from '../../src/popup/i18n/locale.js';
import { messages } from '../../src/popup/i18n/messages.js';

function memoryStore(initial?: unknown): { store: LocaleStore; saved: () => unknown } {
  let value = initial;
  return {
    saved: () => value,
    store: {
      read: async () => value,
      write: async (locale: WalletLocale) => {
        value = locale;
      },
    },
  };
}

function popupSources(): string {
  const root = resolve(__dirname, '../../src/popup');
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts') || entry.name.endsWith('.tsx')) files.push(path);
    }
  };
  walk(root);
  return files
    .filter((path) => !path.endsWith(`${join('i18n', 'messages.ts')}`))
    .map((path) => readFileSync(path, 'utf8'))
    .join('\n');
}

describe('wallet locale', () => {
  afterEach(() => {
    applyLocale('en');
    vi.unstubAllGlobals();
  });

  it('prefers a saved locale, then navigator, then English', () => {
    expect(resolveLocale('es', 'en-US')).toBe('es');
    expect(resolveLocale('zh-CN', 'fr-FR')).toBe('zh-CN');
    expect(resolveLocale('en', 'zh-CN')).toBe('en');
    expect(resolveLocale('fr', 'es-MX')).toBe('es');
    expect(resolveLocale(undefined, 'zh-CN')).toBe('zh-CN');
    expect(resolveLocale(null, 'zh-Hans-CN')).toBe('zh-CN');
    expect(resolveLocale('', 'zh')).toBe('zh-CN');
    expect(resolveLocale(undefined, 'es-419')).toBe('es');
    expect(resolveLocale(undefined, 'en-GB')).toBe('en');
    expect(resolveLocale(undefined, 'zh-TW')).toBe('en');
    expect(resolveLocale(undefined, 'zh-HK')).toBe('en');
    expect(resolveLocale(undefined, 'zh-Hant')).toBe('en');
    expect(resolveLocale(undefined, 'pt-BR')).toBe('en');
    expect(resolveLocale(undefined, undefined)).toBe('en');
    expect(matchNavigatorLanguage('zh_CN')).toBe('zh-CN');
  });

  it('switches language, persists the choice, and sets document lang', async () => {
    const doc = { documentElement: { lang: '' } };
    vi.stubGlobal('document', doc);
    const memory = memoryStore();

    await persistLocale('es', memory.store);
    expect(getLocale()).toBe('es');
    expect(memory.saved()).toBe('es');
    expect(doc.documentElement.lang).toBe('es');
    expect(t('Send')).toBe('Enviar');
    expect(t('Word {n}', { n: 3 })).toBe('Palabra 3');

    await persistLocale('zh-CN', memory.store);
    expect(getLocale()).toBe('zh-CN');
    expect(memory.saved()).toBe('zh-CN');
    expect(doc.documentElement.lang).toBe('zh-CN');
    expect(t('Language')).toBe('语言');
    expect(t('Welcome to Astrym')).toContain('欢迎');

    await persistLocale('en', memory.store);
    expect(t('Unlock')).toBe('Unlock');
    expect(doc.documentElement.lang).toBe('en');
  });

  it('restores a saved locale over the browser language and falls back when storage fails', async () => {
    const saved = memoryStore('zh-CN');
    await expect(restoreLocale(saved.store, 'en-US')).resolves.toBe('zh-CN');
    expect(getLocale()).toBe('zh-CN');

    const spanishBrowser = memoryStore(undefined);
    await expect(restoreLocale(spanishBrowser.store, 'es-ES')).resolves.toBe('es');

    const traditional = memoryStore(undefined);
    await expect(restoreLocale(traditional.store, 'zh-Hant-TW')).resolves.toBe('en');

    const broken: LocaleStore = {
      read: async () => {
        throw new Error('storage unavailable');
      },
      write: async () => {
        throw new Error('storage unavailable');
      },
    };
    await expect(restoreLocale(broken, 'de-DE')).resolves.toBe('en');
  });

  it('gives every locale the same keys, with Simplified Chinese text', () => {
    const keys = Object.keys(messages);
    expect(keys.length).toBeGreaterThan(100);
    const han = /\p{Script=Han}/u;
    for (const key of keys) {
      const row = messages[key];
      expect(row, key).toBeTruthy();
      for (const locale of WALLET_LOCALES) {
        expect(row?.[locale]?.trim().length, `${locale} ${key}`).toBeGreaterThan(0);
      }
      const prose = (row?.en ?? '').replace(/\{[^}]+\}/g, '').replace(/[^A-Za-z]/g, '');
      if (prose.length >= 8) {
        expect(han.test(row?.['zh-CN'] ?? ''), key).toBe(true);
      }
    }
  });

  it('covers every literal passed to t() in the wallet UI', () => {
    const source = popupSources();
    const found = new Set<string>();
    const re = /\bt\(\s*(['"])((?:\\.|(?!\1)[\s\S])*?)\1/g;
    for (const match of source.matchAll(re)) {
      found.add(match[2]?.replace(/\\'/g, "'").replace(/\\"/g, '"') ?? '');
    }
    expect(found.size).toBeGreaterThan(20);
    for (const key of found) {
      expect(messages[key], key).toBeTruthy();
    }
  });

  it('renders the language selector and follows the active locale', () => {
    applyLocale('en');
    const english = renderToStaticMarkup(React.createElement(LanguageSelect));
    expect(english).toContain('data-testid="wallet-language"');
    expect(english).toContain('value="en"');
    expect(english).toContain('English');
    expect(english).toContain('Español');
    expect(english).toContain('简体中文');
    expect(english).toContain('>Language<');

    applyLocale('es');
    const spanish = renderToStaticMarkup(React.createElement(LanguageSelect));
    expect(spanish).toContain('value="es"');
    expect(spanish).toContain('>Idioma<');

    applyLocale('zh-CN');
    const chinese = renderToStaticMarkup(React.createElement(LanguageSelect));
    expect(chinese).toContain('value="zh-CN"');
    expect(chinese).toContain('>语言<');
  });
});

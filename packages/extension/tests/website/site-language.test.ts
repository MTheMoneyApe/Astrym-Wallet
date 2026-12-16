import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const nodeRequire = createRequire(import.meta.url);

type DomWindow = Window & typeof globalThis;

type JsdomConstructor = new (
  html: string,
  options?: { url?: string; runScripts?: 'dangerously' | 'outside-only' },
) => { window: DomWindow };

const script = readFileSync(resolve(__dirname, '../../public/site-language.js'), 'utf8');

const page = `<!doctype html><html lang="es"><body>
<div class="lang" role="group" aria-label="Language">
  <button type="button" data-language="es" aria-pressed="true">ES</button>
  <button type="button" data-language="en" aria-pressed="false">EN</button>
  <button type="button" data-language="zh-CN" aria-pressed="false" lang="zh-CN">简中</button>
</div>
<h1><span data-en="Your money. Your keys. Your privacy.">Tu dinero. Tus claves. Tu privacidad.</span></h1>
</body></html>`;

const copy = {
  es: 'Tu dinero. Tus claves. Tu privacidad.',
  en: 'Your money. Your keys. Your privacy.',
  'zh-CN': '你的钱，你的密钥，你的隐私。',
} as const;

function boot(browserLanguage: string, saved: string | null): DomWindow {
  const { JSDOM } = nodeRequire('jsdom') as { JSDOM: JsdomConstructor };
  const { window } = new JSDOM(page, { url: 'https://astrym.test/', runScripts: 'dangerously' });
  if (saved) window.localStorage.setItem('astrym-site-language', saved);
  Object.defineProperty(window.navigator, 'language', { configurable: true, get: () => browserLanguage });
  Object.defineProperty(window.navigator, 'languages', {
    configurable: true,
    get: () => [browserLanguage],
  });
  const element = window.document.createElement('script');
  element.textContent = script;
  window.document.body.appendChild(element);
  return window;
}

function headline(window: DomWindow): string {
  return window.document.querySelector('h1')?.textContent ?? '';
}

function pressed(window: DomWindow, language: string): string | null {
  return window.document.querySelector(`[data-language="${language}"]`)?.getAttribute('aria-pressed') ?? null;
}

function clickLanguage(window: DomWindow, language: string): void {
  const button = window.document.querySelector(`[data-language="${language}"]`);
  if (!(button instanceof window.HTMLElement)) {
    throw new Error(`missing language button ${language}`);
  }
  button.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
}

describe('site-language.js', () => {
  it('switches Spanish, English, and Simplified Chinese from the browser language', () => {
    const spanish = boot('es-MX', null);
    expect(spanish.document.documentElement.lang).toBe('es');
    expect(headline(spanish)).toBe(copy.es);
    expect(pressed(spanish, 'es')).toBe('true');
    expect(pressed(spanish, 'en')).toBe('false');
    expect(pressed(spanish, 'zh-CN')).toBe('false');
    expect(spanish.localStorage.getItem('astrym-site-language')).toBeNull();

    const english = boot('en-US', null);
    expect(english.document.documentElement.lang).toBe('en');
    expect(headline(english)).toBe(copy.en);
    expect(pressed(english, 'en')).toBe('true');

    const chinese = boot('zh-CN', null);
    expect(chinese.document.documentElement.lang).toBe('zh-CN');
    expect(headline(chinese)).toBe(copy['zh-CN']);
    expect(pressed(chinese, 'zh-CN')).toBe('true');

    const fallback = boot('fr-FR', null);
    expect(fallback.document.documentElement.lang).toBe('en');
    expect(headline(fallback)).toBe(copy.en);
  });

  it('persists the clicked language and restores it over the browser language', () => {
    const window = boot('en-US', null);
    clickLanguage(window, 'es');
    expect(window.document.documentElement.lang).toBe('es');
    expect(headline(window)).toBe(copy.es);
    expect(pressed(window, 'es')).toBe('true');
    expect(window.localStorage.getItem('astrym-site-language')).toBe('es');

    clickLanguage(window, 'zh-CN');
    expect(headline(window)).toBe(copy['zh-CN']);
    expect(pressed(window, 'zh-CN')).toBe('true');
    expect(pressed(window, 'es')).toBe('false');
    expect(window.localStorage.getItem('astrym-site-language')).toBe('zh-CN');

    clickLanguage(window, 'en');
    expect(headline(window)).toBe(copy.en);
    expect(pressed(window, 'en')).toBe('true');
    expect(window.localStorage.getItem('astrym-site-language')).toBe('en');

    const restored = boot('en-GB', 'zh-CN');
    expect(restored.document.documentElement.lang).toBe('zh-CN');
    expect(headline(restored)).toBe(copy['zh-CN']);
    expect(pressed(restored, 'zh-CN')).toBe('true');
    expect(restored.localStorage.getItem('astrym-site-language')).toBe('zh-CN');
  });
});

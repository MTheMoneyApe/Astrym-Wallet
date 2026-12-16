import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const nodeRequire = createRequire(import.meta.url);

type DomWindow = Window & typeof globalThis;

type JsdomConstructor = new (
  html: string,
  options?: { url?: string; runScripts?: 'dangerously' | 'outside-only' },
) => { window: DomWindow };

const languageScript = readFileSync(resolve(__dirname, '../../public/site-language.js'), 'utf8');

const languagePage = `<!doctype html><html lang="es"><body>
<div class="lang">
  <button type="button" data-language="es" aria-pressed="true">ES</button>
  <button type="button" data-language="en" aria-pressed="false">EN</button>
  <button type="button" data-language="zh-CN" aria-pressed="false" lang="zh-CN">简中</button>
</div>
<h1><span data-en="Your money. Your keys. Your privacy.">Tu dinero. Tus claves. Tu privacidad.</span></h1>
</body></html>`;

function bootLanguage(browserLanguage: string, saved: string | null): DomWindow {
  const { JSDOM } = nodeRequire('jsdom') as { JSDOM: JsdomConstructor };
  const { window } = new JSDOM(languagePage, { url: 'https://astrym.test/', runScripts: 'dangerously' });
  if (saved) window.localStorage.setItem('astrym-site-language', saved);
  Object.defineProperty(window.navigator, 'language', { configurable: true, get: () => browserLanguage });
  Object.defineProperty(window.navigator, 'languages', {
    configurable: true,
    get: () => [browserLanguage],
  });
  const element = window.document.createElement('script');
  element.textContent = languageScript;
  window.document.body.appendChild(element);
  return window;
}

const root = resolve(__dirname, '../..');

const localFonts = [
  'public/fonts/instrument-sans/instrument-sans-latin.woff2',
  'public/fonts/instrument-sans/OFL.txt',
  'public/fonts/jetbrains-mono/jetbrains-mono-latin-500.woff2',
  'public/fonts/jetbrains-mono/OFL.txt',
  'public/fonts/orbitron/orbitron-latin.woff2',
  'public/fonts/orbitron/OFL.txt',
];

describe('Astrym landing page', () => {
  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  const css = readFileSync(resolve(root, 'public/website.css'), 'utf8');
  const i18n = readFileSync(resolve(root, 'public/site-language.js'), 'utf8');
  const vercel = readFileSync(resolve(root, '../../vercel.json'), 'utf8');

  it('uses the official brand, honest product copy, and HackMeridian badge', () => {
    for (const marker of ['brand/astrym-logo-transparent.svg','Tu dinero. Tus claves. Tu privacidad.','Abrir Astrym Webapp','href="./webapp.html"','Instalar PWA (Android / iOS)','Stellar Private Payments','No afirma anonimato','data-language="en"','data-language="es"']) expect(html).toContain(marker);
    expect(i18n).toContain('astrym-site-language');
    for (const page of ['wallet','privacy','payments','learn','security','download','docs','about','roadmap','faq']) {
      expect(html).toContain('/' + page + '.html');
      const body = readFileSync(resolve(root, 'public', page + '.html'), 'utf8');
      expect(body).toContain('data-en');
      expect(body).toContain('Testnet');
    }
    expect(readFileSync(resolve(root,'public/about.html'),'utf8')).toContain('HACKMERIDIAN 2026');
    const docs = readFileSync(resolve(root,'public/docs.html'),'utf8');
    expect(docs).not.toContain('spp-host.html');
    expect(docs).not.toContain('href="/spp-host.html"');
  });

  it('ships both languages and toggles the persisted document language', () => {
    const english = bootLanguage('en-US', null);
    expect(english.document.documentElement.lang).toBe('en');
    expect(english.document.querySelector('h1')?.textContent).toBe('Your money. Your keys. Your privacy.');
    const spanishButton = english.document.querySelector('[data-language="es"]');
    if (!(spanishButton instanceof english.HTMLElement)) throw new Error('missing ES button');
    spanishButton.dispatchEvent(new english.MouseEvent('click', { bubbles: true }));
    expect(english.document.documentElement.lang).toBe('es');
    expect(english.document.querySelector('h1')?.textContent).toBe('Tu dinero. Tus claves. Tu privacidad.');
    expect(english.localStorage.getItem('astrym-site-language')).toBe('es');

    const restored = bootLanguage('en-GB', 'zh-CN');
    expect(restored.document.documentElement.lang).toBe('zh-CN');
    expect(restored.document.querySelector('h1')?.textContent).toBe('你的钱，你的密钥，你的隐私。');
    expect(restored.localStorage.getItem('astrym-site-language')).toBe('zh-CN');
  });

  it('uses the Astrym palette and local font fallbacks', () => {
    expect(css).toContain('#191a1c');
    expect(css).toContain('#141416');
    expect(css).toContain('#3ce894');
    expect(css).toContain('#f7cb08');
    expect(css).toContain('.cards');
    expect(html).not.toContain('fonts.googleapis.com');
    expect(html).not.toContain('fonts.gstatic.com');
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toContain('fonts.gstatic.com');
    expect(css).toContain('@font-face');
    expect(css).toContain('./fonts/instrument-sans/instrument-sans-latin.woff2');
    expect(css).toContain('./fonts/jetbrains-mono/jetbrains-mono-latin-500.woff2');
    expect(css).toContain('./fonts/orbitron/orbitron-latin.woff2');
    expect(css).toContain('"Instrument Sans", sans-serif');
    expect(css).toContain('"JetBrains Mono", ui-monospace, monospace');
    expect(css).toContain('Orbitron, sans-serif');
    for (const file of localFonts) {
      expect(existsSync(resolve(root, file)), file).toBe(true);
    }
  });

  it('points Vercel at the webapp build', () => {
    expect(vercel).toContain('pnpm build:webapp');
    expect(vercel).toContain('packages/extension/dist-webapp');
    expect(vercel).toContain('application/wasm');
  });
});

describe('beginner-friendly multilingual site', () => {
  it('offers Simplified Chinese and explains Nym without claiming anonymity', () => {
    const html = readFileSync(resolve(root, 'index.html'), 'utf8');
    const privacy = readFileSync(resolve(root, 'public/privacy.html'), 'utf8');
    const js = readFileSync(resolve(root, 'public/site-language.js'), 'utf8');
    for (const page of [html, privacy]) {
      expect(page).toContain('data-language="zh-CN"');
      expect(page).toContain('id="how-nym"');
      expect(page).toContain('Modo Normal');
      expect(page).toContain('Modo Privado Nym');
      expect(page).toContain('Un pago público de Stellar sigue siendo visible');
    }
    expect(js).toContain('简中');
    expect(js).toContain('你的钱，你的密钥，你的隐私。');
    expect(js).toContain('astrym-site-language');
  });
});

 it('publishes crawler-readable social previews on the official domain', () => {
 const html = readFileSync(resolve(root,'index.html'),'utf8');
 expect(html).toContain('property="og:image" content="https://astrym-wallet.vercel.app/brand/astrym-social-v2.png"');
 expect(html).toContain('name="twitter:card" content="summary_large_image"');
 const png = readFileSync(resolve(root,'public/brand/astrym-social-v2.png'));
 expect(png.readUInt32BE(16)).toBe(1200);
 expect(png.readUInt32BE(20)).toBe(630);
 });

it('uses English sharing metadata and detects Spanish and Chinese browser languages with English fallback', () => {
 const html = readFileSync(resolve(root,'index.html'),'utf8');
 const js = readFileSync(resolve(root,'public/site-language.js'),'utf8');
 expect(html).toContain('property="og:locale" content="en_US"');
 expect(html).toContain('property="og:title" content="Astrym Wallet — Your money. Your keys. Your privacy."');
 expect(js).toContain("return primary === 'zh' ? 'zh-CN' : primary === 'es' ? 'es' : 'en'");
 expect(js).toContain('navigator.languages?.[0] || navigator.language');
 expect(js).toContain('setLanguage(button.dataset.language, true)');
});

describe('landing stays compatible with style-src self', () => {
  const pages = ['index.html', ...['wallet','privacy','payments','learn','security','download','docs','about','roadmap','faq'].map((page) => `public/${page}.html`)];

  it('keeps marketing pages free of inline styles and inline scripts', () => {
    for (const page of pages) {
      const html = readFileSync(resolve(root, page), 'utf8');
      expect(html, page).not.toMatch(/<style[\s>]/i);
      expect(html, page).not.toMatch(/\sstyle=/i);
      expect(html, page).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    }
    const css = readFileSync(resolve(root, 'public/website.css'), 'utf8');
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toContain('fonts.gstatic.com');
  });
});

describe('localized social cards', () => {
  it('declares crawlable social previews and locale links', () => {
    const source = readFileSync(resolve(root, 'index.html'), 'utf8');
    for (const language of ['en', 'es', 'zh']) {
      expect(source).toContain('https://astrym-wallet.vercel.app/' + language + '.html');
    }
    expect(source).toContain('property="og:image:width" content="1200"');
    expect(source).toContain('property="og:image:height" content="630"');
  });

  it('renders localized social previews in the delivered HTML before any JavaScript runs', () => {
    const result = execFileSync(process.execPath, ['--input-type=module', '-e', `
      import { readFileSync } from 'node:fs';
      import { renderLocalizedLanding } from './scripts/render-localized-landing.mjs';
      const source = readFileSync('index.html', 'utf8');
      console.log(JSON.stringify(['/', '/es.html', '/zh.html', '/en.html'].map(path =>
        renderLocalizedLanding(source, path.slice(1,3) || 'en', path))));
    `], { cwd: root, encoding: 'utf8' });
    const pages = JSON.parse(result) as string[];
    const { JSDOM } = nodeRequire('jsdom') as { JSDOM: JsdomConstructor };
    expect(pages).toHaveLength(4);
    pages.forEach((page, i) => {
      const doc = new JSDOM(page).window.document;
      const meta = (key: string) => doc.querySelector<HTMLMetaElement>('meta[property="' + key + '"],meta[name="' + key + '"]')?.content;
      expect(meta('og:locale')).toBe(['en_US', 'es_ES', 'zh_CN', 'en_US'][i]);
      expect(meta('og:description')).toBe(meta('description'));
      expect(meta('twitter:description')).toBe(meta('description'));
      expect(meta('description')).toMatch([/Experimental Stellar/, /Wallet Stellar experimental/, /测试|实验性/, /Experimental Stellar/][i]!);
      expect(meta('og:title')).toBe(meta('twitter:title'));
      expect(meta('og:url')).toBe('https://astrym-wallet.vercel.app' + ['/', '/es.html', '/zh.html', '/en.html'][i]);
      expect(doc.querySelector('h1')?.textContent).toBe(['Your money. Your keys. Your privacy.', 'Tu dinero. Tus claves. Tu privacidad.', '你的钱，你的密钥，你的隐私。', 'Your money. Your keys. Your privacy.'][i]);
    });
  }, 20000);
});

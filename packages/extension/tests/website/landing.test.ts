import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyLanguage, initSiteLanguage, resolveInitialLanguage, languageFromPath, pageMeta, translations } from '../../src/website/i18n';

const nodeRequire = createRequire(import.meta.url);

type JsdomWindow = {
  document: Document;
  localStorage: Storage;
};

type JsdomConstructor = new (
  html: string,
  options?: { url?: string },
) => { window: JsdomWindow };

function mountLanding(html: string): JsdomWindow {
  const jsdom = nodeRequire('jsdom') as { JSDOM: JsdomConstructor };
  return new jsdom.JSDOM(html, { url: 'http://127.0.0.1/index.html' }).window;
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
  const i18n = readFileSync(resolve(root, 'src/website/i18n.ts'), 'utf8');
  const vercel = readFileSync(resolve(root, '../../vercel.json'), 'utf8');

  it('uses the official brand, honest product copy, and HackMeridian badge', () => {
    expect(html).toContain('brand/astrym-logo.png');
    expect(html).toContain('STELLAR · PRIVACY · SELF-CUSTODY');
    expect(html).toContain('Abrir Astrym Webapp');
    expect(html).toContain('href="./webapp.html"');
    expect(html).toContain('Instalar PWA (Android / iOS)');
    expect(html).toContain('Privacidad con ingeniería cuidadosa.');
    expect(html).toContain('no solicita claves');
    expect(html).toContain('data-language="es"');
    expect(html).toContain('data-language="en"');
    expect(html).not.toMatch(/<style[\s>]/i);
    expect(html).not.toMatch(/\sstyle=/i);
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(i18n).toContain('Privacy, engineered with care.');
    expect(i18n).toContain('does not request keys or enable transactions');
    expect(i18n).toContain("localStorage.setItem('astrym-site-language'");
    expect(i18n).toContain('navigator.language');
    expect(i18n).toContain('document.documentElement.lang');
  });

  it('uses the Astrym palette and local font fallbacks', () => {
    expect(css).toContain('#191a1c');
    expect(css).toContain('#141416');
    expect(css).toContain('#3ce894');
    expect(css).toContain('#f7cb08');
    expect(css).toContain('.status-board');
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

  it('declares crawlable social previews and locale links', () => {
    const page = mountLanding(html);
    const head = page.document.head;
    expect(head.querySelector<HTMLMetaElement>('meta[property="og:image"]')?.content)
      .toBe('https://astrym-wallet.vercel.app/brand/astrym-social-preview.jpg');
    expect(head.querySelector<HTMLMetaElement>('meta[property="og:image:width"]')?.content).toBe('1200');
    expect(head.querySelector<HTMLMetaElement>('meta[property="og:image:height"]')?.content).toBe('630');
    expect(head.querySelector<HTMLMetaElement>('meta[name="twitter:card"]')?.content).toBe('summary_large_image');
    expect(existsSync(resolve(root, 'public/brand/astrym-social-preview.jpg'))).toBe(true);
    for (const language of ['en', 'es', 'zh']) {
      expect(html).toContain(`https://astrym-wallet.vercel.app/${language}.html`);
    }
  });

  it('renders localized social previews in the delivered HTML before any JavaScript runs', () => {
    for (const [language, pathname] of [['en', '/'], ['en', '/en.html'], ['es', '/es.html'], ['zh', '/zh.html']] as const) {
      const rendered = execFileSync(process.execPath, [
        '--input-type=module', '-e',
        "import { readFileSync } from 'node:fs'; import { renderLocalizedLanding } from './scripts/render-localized-landing.mjs'; process.stdout.write(renderLocalizedLanding(readFileSync('index.html', 'utf8'), process.argv[1], process.argv[2]));",
        language, pathname,
      ], { cwd: root, encoding: 'utf8' });
      const { document } = mountLanding(rendered);
      const meta = pageMeta(language);
      expect(document.documentElement.lang).toBe(language);
      expect(document.title).toBe(meta.title);
      expect(document.querySelector<HTMLMetaElement>('meta[property="og:description"]')?.content).toBe(meta.description);
      expect(document.querySelector<HTMLMetaElement>('meta[property="og:locale"]')?.content).toBe(meta.locale);
      expect(document.querySelector<HTMLMetaElement>('meta[property="og:url"]')?.content).toBe('https://astrym-wallet.vercel.app' + pathname);
      expect(document.querySelector<HTMLMetaElement>('meta[name="twitter:description"]')?.content).toBe(meta.description);
      expect(document.querySelector('h1')?.textContent).toBe(translations[language]['hero_title']);
      expect(document.querySelector('[data-language="' + language + '"]')?.getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelector('[data-i18n="extension_step2"] code')?.textContent).toBe('pnpm install');
    }
  });

  it('points Vercel at the webapp build', () => {
    expect(vercel).toContain('pnpm build:webapp');
    expect(vercel).toContain('packages/extension/dist-webapp');
    expect(vercel).toContain('application/wasm');
  });

  it('ships three languages and toggles the persisted document language', () => {
    expect(resolveInitialLanguage(null, 'en-US')).toBe('en');
    expect(resolveInitialLanguage(null, 'es-MX')).toBe('es');
    expect(resolveInitialLanguage('es', 'en-GB')).toBe('es');
    expect(resolveInitialLanguage('en', 'es')).toBe('en');
    expect(resolveInitialLanguage(null, '')).toBe('en');
    expect(resolveInitialLanguage(null, 'fr-FR')).toBe('en');
    expect(resolveInitialLanguage(null, 'ja-JP')).toBe('en');
    expect(resolveInitialLanguage(null, 'zh-Hans-CN')).toBe('zh');
    expect(resolveInitialLanguage(null, 'zh-TW')).toBe('zh');
    expect(resolveInitialLanguage('en', 'en-US', languageFromPath('/zh.html'))).toBe('zh');
    expect(languageFromPath('/webapp.html')).toBeUndefined();

    const keys = new Set<string>();
    for (const match of html.matchAll(/data-i18n(?:-aria)?="([^"]+)"/g)) {
      const key = match[1];
      if (key) keys.add(key);
    }
    expect(keys.size).toBeGreaterThan(10);
    for (const key of keys) {
      expect(translations.es[key], `es:${key}`).toBeTruthy();
      expect(translations.en[key], `en:${key}`).toBeTruthy();
      expect(translations.zh[key], `zh:${key}`).toBeTruthy();
    }
    expect(translations.es['hero_title']).not.toBe(translations.en['hero_title']);

    const page = mountLanding(html);
    const scope = globalThis as unknown as { document: Document; localStorage: Storage };
    const previous = { document: scope.document, localStorage: scope.localStorage };
    scope.document = page.document;
    scope.localStorage = page.localStorage;
    try {
      localStorage.setItem('astrym-site-language', 'es');
      initSiteLanguage();
      expect(document.documentElement.lang).toBe('es');
      expect(document.querySelector('h1')?.textContent).toBe(translations.es['hero_title']);
      const english = document.querySelector<HTMLButtonElement>('[data-language="en"]');
      english?.click();
      expect(document.documentElement.lang).toBe('en');
      expect(document.querySelector('h1')?.textContent).toBe('Privacy, engineered with care.');
      expect(localStorage.getItem('astrym-site-language')).toBe('en');
      expect(english?.getAttribute('aria-pressed')).toBe('true');
      expect(document.querySelector('[data-i18n="extension_step2"]')?.innerHTML).toContain('<code>pnpm install</code>');
      expect(document.querySelector('#site-nav')?.getAttribute('aria-label')).toBe('Main');
      const chinese = document.querySelector<HTMLButtonElement>('[data-language="zh"]');
      chinese?.click();
      expect(document.documentElement.lang).toBe('zh');
      expect(document.title).toBe(pageMeta('zh').title);
      expect(document.querySelector<HTMLMetaElement>('meta[property="og:description"]')?.content).toBe(pageMeta('zh').description);
      expect(document.querySelector<HTMLMetaElement>('meta[name="twitter:title"]')?.content).toBe(pageMeta('zh').title);
      expect(chinese?.getAttribute('aria-pressed')).toBe('true');
      applyLanguage('es');
      expect(document.documentElement.lang).toBe('es');
      expect(localStorage.getItem('astrym-site-language')).toBe('es');
      expect(document.querySelector('[data-language="es"]')?.classList.contains('is-active')).toBe(true);
    } finally {
      scope.document = previous.document;
      scope.localStorage = previous.localStorage;
    }
  });
});

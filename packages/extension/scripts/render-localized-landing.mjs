import { readFileSync } from 'node:fs';
import { Script } from 'node:vm';
import { JSDOM } from 'jsdom';

// Execute only the version-controlled language module. Page scripts and
// network resources stay disabled. Preserve Spanish originals for switching.
const languageScript = new Script(readFileSync(new URL('../public/site-language.js', import.meta.url), 'utf8'));
export function renderLocalizedLanding(template, language, pathname) {
  const url = 'https://astrym-wallet.vercel.app' + pathname;
  const dom = new JSDOM(template, { url, runScripts: 'outside-only' });
  try {
    const { document, navigator } = dom.window;
    Object.defineProperty(navigator, 'languages', { value: [language] });
    languageScript.runInContext(dom.getInternalVMContext());
    const expected = { en: 'en_US', es: 'es_ES', zh: 'zh_CN' }[language];
    const description = document.querySelector('meta[name="description"]').content;
    if (!expected || !description || document.documentElement.lang.split('-')[0] !== language ||
        document.querySelector('meta[property="og:locale"]').content !== expected ||
        document.querySelector('meta[property="og:url"]').content !== url ||
        document.querySelector('meta[property="og:description"]').content !== description ||
        document.querySelector('meta[name="twitter:description"]').content !== description ||
        !document.querySelector('script[type="module"][src]')) {
      throw new Error('Invalid localized landing for ' + pathname);
    }
    return dom.serialize();
  } finally {
    dom.window.close();
  }
}

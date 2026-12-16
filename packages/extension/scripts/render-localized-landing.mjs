// Static rendering of the trusted, canonical landing template. No browser
// JavaScript is needed for localized metadata or the initial landing copy.
import { HTML_KEYS, SITE_ORIGIN, pageMeta, translations } from '../src/website/i18n.ts';

const escapeHtml = (value) => value
  .replaceAll('&', '&amp;')
  .replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;');

export function renderLocalizedLanding(template, language, pathname) {
  const dictionary = translations[language];
  const meta = pageMeta(language);
  const localUrl = SITE_ORIGIN + pathname;
  let html = template.replace(/<html lang="[^"]+">/, '<html lang="' + language + '">');

  const fields = {
    description: meta.description,
    'og:title': meta.title,
    'og:description': meta.description,
    'og:url': localUrl,
    'og:locale': meta.locale,
    'og:image:alt': meta.imageAlt,
    'twitter:title': meta.title,
    'twitter:description': meta.description,
    'twitter:image:alt': meta.imageAlt,
  };
  const replaced = new Set();
  html = html.replace(/(<meta (?:name|property)="([^"]+)" content=")[^"]*(" \/>)/g,
    (tag, start, key, end) => {
      if (!Object.hasOwn(fields, key)) return tag;
      if (replaced.has(key)) throw new Error('Duplicate landing metadata: ' + key);
      replaced.add(key);
      return start + escapeHtml(fields[key]) + end;
    });
  if (replaced.size !== Object.keys(fields).length) {
    throw new Error('Missing localized landing metadata');
  }
  const alternates = ['en_US', 'es_ES', 'zh_CN'].filter((locale) => locale !== meta.locale);
  let alternateIndex = 0;
  html = html.replace(/(<meta property="og:locale:alternate" content=")[^"]*(" \/>)/g,
    (_tag, start, end) => start + alternates[alternateIndex++] + end);
  if (alternateIndex !== alternates.length) throw new Error('Invalid locale alternates');
  html = html.replace(/<title>[^<]*<\/title>/, '<title>' + escapeHtml(meta.title) + '</title>');
  html = html.replace(/(<link rel="canonical" href=")[^"]*(" \/>)/, '$1' + localUrl + '$2');

  html = html.replace(/<([a-z][\w-]*)([^>]*\bdata-i18n="([^"]+)"[^>]*)>[\s\S]*?<\/\1>/gi,
    (_tag, tagName, attributes, key) => {
      const value = dictionary[key];
      if (value === undefined) throw new Error('Missing translation: ' + language + ':' + key);
      // Only the existing trusted code snippets may contain markup.
      return '<' + tagName + attributes + '>' + (HTML_KEYS.has(key) ? value : escapeHtml(value)) + '</' + tagName + '>';
    });
  html = html.replace(/(data-i18n-aria="([^"]+)"\s+aria-label=")[^"]*(")/g,
    (_tag, start, key, end) => {
      const value = dictionary[key];
      if (value === undefined) throw new Error('Missing aria translation: ' + language + ':' + key);
      return start + escapeHtml(value) + end;
    });
  html = html.replace(/<button class="language-button(?: is-active)?" type="button" data-language="(en|es|zh)" aria-pressed="(?:true|false)"/g,
    (_tag, buttonLanguage) => {
      const active = buttonLanguage === language;
      return '<button class="language-button' + (active ? ' is-active' : '') + '" type="button" data-language="' + buttonLanguage + '" aria-pressed="' + active + '"';
    });
  return html;
}

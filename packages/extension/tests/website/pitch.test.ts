import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = resolve(__dirname, '../..');

describe('Astrym pitch deck', () => {
  const html = readFileSync(resolve(root, 'pitch.html'), 'utf8');
  const css = readFileSync(resolve(root, 'public/pitch.css'), 'utf8');
  const script = readFileSync(resolve(root, 'src/website/pitch.ts'), 'utf8');

  it('ships ten branded slides with wallet-first narrative and testing label', () => {
    expect(html).toContain('brand/astrym-logo.png');
    expect(html).toContain('data-slide="10"');
    expect(html).toContain('La wallet que protege tu red cada día');
    expect(html).toContain('Nym MixFetch');
    expect(html).toContain('En fase de Testing');
    expect(html).toContain('href="./pitch.css"');
    expect(html).toContain('/src/website/pitch.ts');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('style=');
  });

  it('self-hosts fonts and keeps 16:9 print export without Google/CDN hosts', () => {
    expect(css).toContain('@font-face');
    expect(css).toContain('./fonts/instrument-sans/instrument-sans-latin.woff2');
    expect(css).toContain('./fonts/orbitron/orbitron-latin.woff2');
    expect(css).toContain('--mint: #3ce894');
    expect(css).toContain('--bg: #191a1c');
    expect(css).toContain('aspect-ratio: 16 / 9');
    expect(css).toContain('@media print');
    expect(css).not.toContain('fonts.googleapis.com');
    expect(css).not.toContain('fonts.gstatic.com');
    expect(html).not.toContain('fonts.googleapis.com');
  });

  it('navigates with keyboard and hash without inline handlers', () => {
    expect(script).toContain("case 'ArrowRight'");
    expect(script).toContain("case 'ArrowLeft'");
    expect(script).toContain('window.print()');
    expect(script).toContain('history.replaceState');
  });
});

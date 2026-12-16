import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { stripSppLabHtml } from '../../src/spp-host/stripSppLabHtml.js';

const html = readFileSync(resolve(__dirname, '../../spp-host.html'), 'utf8');

describe('spp-host presentation', () => {
  it('speaks plain language and hides lab controls unless a dev build reveals them', () => {
    expect(html).toContain('<html lang="en">');
    expect(html).toContain('data-i18n="Private send"');
    expect(html).toContain('id="spp-lab" class="spp-lab" hidden');
    expect(html).not.toMatch(/\sstyle="/);
    expect(html).not.toContain('Comprobar SDK');
    expect(html).not.toContain('Volver a la wallet');
  });

  it('strips the lab block from production HTML', () => {
    const built = stripSppLabHtml(html);
    expect(built).not.toContain('spp-lab');
    expect(built).not.toContain('spp-probe-btn');
    expect(built).toContain('id="spp-user-status"');
    expect(built).toContain('Private send');
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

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
});

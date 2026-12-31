/**
 * Built extension pages and workers that use import must load as modules.
 * A classic script or classic worker fails with
 * "Cannot use import statement outside a module".
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const EXT_ROOT = resolve(__dirname, '../..');
const DIST = join(EXT_ROOT, 'dist');

function scriptTags(html: string): Array<{ src: string; module: boolean }> {
  const tags: Array<{ src: string; module: boolean }> = [];
  const pattern = /<script\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(html))) {
    const attrs = match[1] ?? '';
    const src = /\bsrc=["']([^"']+)["']/.exec(attrs)?.[1];
    if (!src) continue;
    tags.push({ src, module: /\btype=["']module["']/.test(attrs) });
  }
  return tags;
}

function usesImport(source: string): boolean {
  return /^\s*import[\s{'"]/m.test(source) || /\bimport\s*\(/.test(source);
}

const requireDist = process.env['SPP_REQUIRE_BUILT_MANIFEST'] === '1';

function builtDistReady(): boolean {
  if (existsSync(DIST)) return true;
  if (requireDist) throw new Error(`missing ${DIST}`);
  return false;
}

describe('SPP module packaging', () => {
  it('loads every built HTML script that uses import as a module', () => {
    if (!builtDistReady()) return;
    const htmlFiles = readdirSync(DIST).filter((name) => name.endsWith('.html'));
    expect(htmlFiles.length).toBeGreaterThan(0);
    for (const name of htmlFiles) {
      const html = readFileSync(join(DIST, name), 'utf8');
      for (const tag of scriptTags(html)) {
        const file = join(DIST, tag.src.replace(/^\//, ''));
        if (!existsSync(file)) continue;
        const source = readFileSync(file, 'utf8');
        if (!usesImport(source)) continue;
        expect(tag.module, `${name} loads ${tag.src} without type=module`).toBe(true);
      }
    }
  });

  it('loads packaged SPP workers that use import as module workers', () => {
    const workers = [
      'spp/dist/workers/prover-worker.js',
      'spp/dist/workers/storage-worker.js',
      'spp-prover-openings-worker.js',
    ];
    const host = readFileSync(join(EXT_ROOT, 'src/spp-host/sppHostProverOpenings.ts'), 'utf8');
    expect(host).toContain("type: 'module'");
    expect(host).toContain("pathname === '/spp/dist/workers/prover-worker.js'");
    expect(host).toContain("pathname === '/spp/dist/workers/storage-worker.js'");
    expect(host).toContain('parsed.origin !== origin');
    const openings = readFileSync(join(EXT_ROOT, 'public/spp-prover-openings-worker.js'), 'utf8');
    expect(openings).toContain('sourceUrl.origin !== self.location.origin');
    for (const rel of workers) {
      const built = join(DIST, rel);
      const sourcePath = existsSync(built) ? built : join(EXT_ROOT, 'public', rel);
      expect(existsSync(sourcePath), `missing ${rel}`).toBe(true);
      expect(usesImport(readFileSync(sourcePath, 'utf8')), `${rel} should be an ES module`).toBe(true);
    }
  });

  it('ships the manifest content script as a classic script', () => {
    const manifest = JSON.parse(readFileSync(join(EXT_ROOT, 'public/manifest.json'), 'utf8')) as {
      content_scripts: Array<{ js: string[]; type?: string }>;
    };
    const entry = manifest.content_scripts[0];
    expect(entry?.js).toEqual(['content.js']);
    if (!builtDistReady()) return;
    const built = join(DIST, 'content.js');
    expect(existsSync(built), `missing ${built}`).toBe(true);
    if (entry?.type === 'module') return;
    expect(usesImport(readFileSync(built, 'utf8'))).toBe(false);
  });
});

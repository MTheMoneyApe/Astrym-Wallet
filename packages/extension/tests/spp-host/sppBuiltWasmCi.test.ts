/**
 * E6 — exercise the compiled SPP WASM runtime produced by
 * scripts/prepare-spp-runtime.sh. Fail closed when the artifact is missing.
 * Does not sign, broadcast, or open a network client.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  listCircuitIds,
  parseCircuitLock,
} from '@solanym/wallet-core/src/stellar/spp/sppProvingKeys.js';
import { sppFieldPublicAmount } from '@solanym/wallet-core/src/stellar/spp/sppEconomicsBinding.js';

const SOURCE_COMMIT = 'e6ce95c2a71ed6313f78bb19cfdd0de1d9663120';
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
const BUILT_WASM = [
  'dist/stellar_private_payments_web_bg.wasm',
  'dist/workers/prover-worker-module_bg.wasm',
  'dist/workers/storage-worker-module_bg.wasm',
] as const;

function sdkRoot(): string {
  const root = process.env['SPP_SDK_ROOT'];
  if (!root) {
    throw new Error('SPP_SDK_ROOT is required. Run scripts/prepare-spp-runtime.sh and point it at sdk/web.');
  }
  return root;
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function readManifest(): {
  sourceCommit: string;
  files: Record<string, { sha256: string; size: number }>;
} {
  const here = dirname(fileURLToPath(import.meta.url));
  return JSON.parse(readFileSync(join(
    here,
    '../../../wallet-core/src/stellar/spp/nethermind/spp-runtime-manifest.json',
  ), 'utf8')) as {
    sourceCommit: string;
    files: Record<string, { sha256: string; size: number }>;
  };
}

describe('E6 built-WASM SPP runtime', () => {
  it('fails closed unless the compiled WASM artifacts are present and pin-matched', () => {
    const root = sdkRoot();
    const provenancePath = join(root, 'SPP_SOURCE_PROVENANCE.json');
    expect(existsSync(provenancePath)).toBe(true);
    const provenance = JSON.parse(readFileSync(provenancePath, 'utf8')) as { sourceCommit: string };
    expect(provenance.sourceCommit).toBe(SOURCE_COMMIT);

    const manifest = readManifest();
    expect(manifest.sourceCommit).toBe(SOURCE_COMMIT);
    for (const rel of BUILT_WASM) {
      const path = join(root, rel);
      expect(existsSync(path), rel).toBe(true);
      const bytes = readFileSync(path);
      expect(bytes.subarray(0, 4).equals(WASM_MAGIC), rel).toBe(true);
      const pin = manifest.files[rel];
      expect(pin, rel).toBeTruthy();
      expect(sha256(bytes)).toBe(pin!.sha256);
      expect(bytes.length).toBe(pin!.size);
    }
  });

  it('compiles the built main, prover, and storage WASM modules', async () => {
    const root = sdkRoot();
    for (const rel of BUILT_WASM) {
      const bytes = readFileSync(join(root, rel));
      const compiled = await WebAssembly.compile(Uint8Array.from(bytes));
      expect(WebAssembly.Module.exports(compiled).some((entry) => entry.name === 'memory')).toBe(true);
      expect(WebAssembly.Module.imports(compiled).length).toBeGreaterThan(0);
    }
  });

  it('loads the built main WASM and serializes token amounts plus ASP leaves', async () => {
    const root = sdkRoot();
    const wasm = readFileSync(join(root, 'dist/stellar_private_payments_web_bg.wasm'));
    const mod = await import(pathToFileURL(join(root, 'dist/stellar_private_payments_web.js')).href) as {
      default: (opts: { module_or_path: Buffer }) => Promise<unknown>;
      parseTokenAmount: (value: string, decimals: number) => bigint;
      deriveAspUserLeaf: (notePublicKey: string, membershipBlinding: string) => string;
    };
    await mod.default({ module_or_path: wasm });

    expect(mod.parseTokenAmount('1.5', 7)).toBe(15_000_000n);
    expect(mod.parseTokenAmount('0.0000001', 7)).toBe(1n);
    expect(() => mod.parseTokenAmount('1.12345678', 7)).toThrow();

    const leaf = mod.deriveAspUserLeaf('0'.repeat(64), '0'.repeat(64));
    expect(leaf).toMatch(/^0x[0-9a-f]{64}$/);
    expect(mod.deriveAspUserLeaf('0'.repeat(64), '0'.repeat(64))).toBe(leaf);
    expect(mod.deriveAspUserLeaf('1'.repeat(64), '1'.repeat(64))).not.toBe(leaf);
    expect(() => mod.deriveAspUserLeaf('', '')).toThrow(/64 hex chars/);
  });

  it('binds packaged Groth16 circuit proving keys and economics field encoding', () => {
    const root = sdkRoot();
    const circuitsDir = join(root, 'dist/circuits');
    const lock = parseCircuitLock(JSON.parse(readFileSync(join(circuitsDir, 'circuits.json'), 'utf8')));
    expect(lock.version).toBe('0.7');
    expect(lock.meta['circom-witness-rs']).toBe('0.3.0');
    const circuitIds = listCircuitIds(lock);
    expect(circuitIds).toEqual(expect.arrayContaining([
      'policy_tx_2_2',
      'keyOwnership',
      'selectiveDisclosure_1',
    ]));
    expect(circuitIds.length).toBe(17);

    for (const circuitId of circuitIds) {
      const entry = lock[circuitId] as {
        r1cs: string;
        'graph.bin': string;
        'proving_key.bin': string;
      };
      const artifacts = [
        [`${circuitId}.r1cs`, entry.r1cs],
        [`${circuitId}.graph.bin`, entry['graph.bin']],
        [`${circuitId}_proving_key.bin`, entry['proving_key.bin']],
      ] as const;
      for (const [name, expected] of artifacts) {
        const path = join(circuitsDir, name);
        expect(existsSync(path), name).toBe(true);
        expect(sha256(readFileSync(path))).toBe(expected);
      }
    }

    expect(sppFieldPublicAmount(0n)).toBe(0n);
    expect(sppFieldPublicAmount(15_000_000n)).toBe(15_000_000n);
    expect(sppFieldPublicAmount(-1n) > 0n).toBe(true);
  });
});

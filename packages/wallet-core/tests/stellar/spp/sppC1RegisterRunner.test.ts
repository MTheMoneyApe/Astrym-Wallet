/**
 * Offline C1 runner tests. No live Testnet, Friendbot, signing, or broadcast.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const RUNNER = join(REPO_ROOT, 'scripts/spp-c1-register-runner.mjs');
const AUTH_ENV = 'SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const REGISTRY = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
const FAKE_SECRET = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FAKE_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function runRunner(
  args: string[],
  env: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string } {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    ...env,
  };
  if (!Object.prototype.hasOwnProperty.call(env, AUTH_ENV)) {
    delete merged[AUTH_ENV];
  }
  if (!Object.prototype.hasOwnProperty.call(env, 'SPP_SDK_ROOT')) {
    delete merged['SPP_SDK_ROOT'];
  }
  const result = spawnSync(process.execPath, [RUNNER, ...args], {
    cwd: REPO_ROOT,
    env: merged,
    encoding: 'utf8',
    timeout: 20000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function combined(result: { stdout: string; stderr: string }): string {
  return `${result.stdout}\n${result.stderr}`;
}

function writeTempWallet(): string {
  const dir = mkdtempSync(join(tmpdir(), 'spp-c1-wallet-'));
  const path = join(dir, 'wallet.json');
  writeFileSync(
    path,
    JSON.stringify({
      publicKey: FAKE_ADDRESS,
      secretKey: FAKE_SECRET,
      mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    }),
  );
  return path;
}

describe('Phase C · C1 register_public_keys runner', () => {
  it('defaults to fail-closed dry-run and prints a sanitized offline plan', () => {
    const result = runRunner([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('mode=dry-run');
    expect(result.stdout).toContain('signed=false');
    expect(result.stdout).toContain('broadcast=false');
    expect(result.stdout).toContain('writeTx=none');
    expect(result.stdout).toContain(`networkPassphrase=${TESTNET_PASSPHRASE}`);
    expect(result.stdout).toContain('rpcUrl=https://soroban-testnet.stellar.org');
    expect(result.stdout).toContain(`registryContractId=${REGISTRY}`);
    expect(result.stdout).toContain('kdfDomain=Nethermind');
    expect(result.stdout).toContain('result=PASS');
    expect(combined(result)).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('refuses --execute without SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1', () => {
    const result = runRunner(['--execute']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/requires SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1/);
    expect(combined(result)).toContain('result=FAIL');
    expect(combined(result)).not.toContain('mode=execute');
  });

  it('refuses SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1 without --execute', () => {
    const result = runRunner(['--dry-run'], { [AUTH_ENV]: '1' });
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/requires --execute/);
    expect(combined(result)).toContain('result=FAIL');
    expect(combined(result)).not.toContain('signed=true');
  });

  it('rejects a non-Testnet passphrase', () => {
    const result = runRunner(['--passphrase', 'Public Global Stellar Network ; September 2015']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not Stellar Testnet/);
  });

  it('rejects a non-Testnet RPC URL', () => {
    const result = runRunner(['--rpc', 'https://soroban.stellar.org']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not the Stellar Testnet Soroban endpoint/);
  });

  it('rejects an unexpected registry contract ID', () => {
    const result = runRunner([
      '--registry',
      'CARXHKOPSGMUMFRDI72KNCRENVOTCJIGXPCPYOW42APDY2NEYF7CLKIL',
    ]);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not the pinned Testnet public_key_registry/);
  });

  it('never prints wallet secrets, seeds, or mnemonics from an explicit wallet file', () => {
    const walletFile = writeTempWallet();
    const result = runRunner(['--dry-run', '--wallet-file', walletFile]);
    const output = combined(result);
    expect(result.status).toBe(0);
    expect(output).toContain(`userAddress=${FAKE_ADDRESS}`);
    expect(output).not.toContain(FAKE_SECRET);
    expect(output).not.toContain('abandon abandon');
    expect(output).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('does not read the default wallets path unless that path is passed explicitly', () => {
    const result = runRunner(['--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('userAddress=unset');
    expect(result.stdout).not.toContain('/tmp/spp-e2e-test-wallets.json');
  });

  it('fails closed when SPP_SDK_ROOT is set but WASM pins do not match', () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), 'spp-c1-empty-sdk-'));
    const result = runRunner(['--dry-run', '--spp-sdk-root', emptyRoot]);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/missing|WASM|pin/i);
  });

  it('refuses dual-authorized execute when circuits are missing, before any write', () => {
    const walletFile = writeTempWallet();
    const emptyRoot = mkdtempSync(join(tmpdir(), 'spp-c1-exec-sdk-'));
    const result = runRunner(
      ['--execute', '--wallet-file', walletFile, '--spp-sdk-root', emptyRoot],
      { [AUTH_ENV]: '1' },
    );
    const output = combined(result);
    expect(result.status).not.toBe(0);
    expect(output).toMatch(/missing|circuits|WASM|pin/i);
    expect(output).not.toContain(FAKE_SECRET);
    expect(output).not.toContain('mode=execute');
  });
});

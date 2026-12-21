import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseSppContractConfig } from '../../../src/stellar/spp/sppContractConfig.js';
import {
  ASTRYM_TESTNET_ASP_MEMBERSHIP,
  ASTRYM_TESTNET_ASP_NON_MEMBERSHIP,
  ASTRYM_TESTNET_BOOTNODE_URL,
  ASTRYM_TESTNET_DEPLOYMENT_LEDGER,
  ASTRYM_TESTNET_DEPLOYMENTS,
  ASTRYM_TESTNET_DEPLOYMENTS_SHA256,
  ASTRYM_TESTNET_KDF_DOMAIN,
  ASTRYM_TESTNET_NETWORK_PASSPHRASE,
  ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
  ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY_VERIFIER,
  ASTRYM_TESTNET_RPC_URL,
  ASTRYM_TESTNET_TOKEN_CONTRACT,
  ASTRYM_TESTNET_VERIFIER_B,
  ASTRYM_TESTNET_XLM_POOL_CONTRACT,
  getAstrymTestnetContractConfig,
  isAstrymTestnetConfig,
  resolveAstrymTestnetBootnodeUrl,
  resolveAstrymTestnetXlmPool,
} from '../../../src/stellar/spp/nethermind/astrymTestnet.js';
import {
  getNethermindPublicTestnetContractConfig,
  NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
} from '../../../src/stellar/spp/nethermind/nethermindPublicTestnet.js';

describe('Astrym Testnet pin', () => {
  it('pins Astrym contract IDs, Testnet passphrase, and blocklist native pool', () => {
    const cfg = getAstrymTestnetContractConfig();
    expect(cfg.kdf_domain).toBe(ASTRYM_TESTNET_KDF_DOMAIN);
    expect(cfg.kdf_domain).toBe('Astrym');
    expect(cfg.network).toBe('testnet');
    expect(cfg.networkPassphrase).toBe(ASTRYM_TESTNET_NETWORK_PASSPHRASE);
    expect(cfg.networkPassphrase).toBe('Test SDF Network ; September 2015');
    expect(cfg.rpcUrl).toBe(ASTRYM_TESTNET_RPC_URL);
    expect(cfg.public_key_registry).toBe(ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY);
    expect(cfg.asp_membership).toBe(ASTRYM_TESTNET_ASP_MEMBERSHIP);
    expect(cfg.asp_non_membership).toBe(ASTRYM_TESTNET_ASP_NON_MEMBERSHIP);
    expect(cfg.verifiers['B']).toBe(ASTRYM_TESTNET_VERIFIER_B);
    expect(ASTRYM_TESTNET_DEPLOYMENTS.public_key_registry_verifier).toBe(
      ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY_VERIFIER,
    );
    expect(resolveAstrymTestnetXlmPool(cfg)).toBe(ASTRYM_TESTNET_XLM_POOL_CONTRACT);
    const pool = cfg.pools.find((entry) => entry.poolContractId === ASTRYM_TESTNET_XLM_POOL_CONTRACT);
    expect(pool?.enabled).toBe(true);
    expect(pool?.deploymentLedger).toBe(ASTRYM_TESTNET_DEPLOYMENT_LEDGER);
    expect(pool?.deploymentLedger).toBe(6364732);
    expect(pool?.tokenContractId).toBe(ASTRYM_TESTNET_TOKEN_CONTRACT);
    expect(pool?.policyFlags).toEqual(['blocklist']);
    expect(pool?.asset.kind).toBe('native');
    expect(isAstrymTestnetConfig(cfg)).toBe(true);
    expect(isAstrymTestnetConfig(getNethermindPublicTestnetContractConfig())).toBe(false);
    expect(ASTRYM_TESTNET_XLM_POOL_CONTRACT).not.toBe(NETHERMIND_PUBLIC_XLM_POOL_CONTRACT);
  });

  it('matches the on-disk astrym-testnet-deployments.json SHA-256 pin', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const pinnedPath = join(here, '../../../src/stellar/spp/nethermind/astrym-testnet-deployments.json');
    const raw = readFileSync(pinnedPath);
    expect(raw.toString('utf8').endsWith('\n')).toBe(true);
    expect(createHash('sha256').update(raw).digest('hex')).toBe(ASTRYM_TESTNET_DEPLOYMENTS_SHA256);
    expect(ASTRYM_TESTNET_DEPLOYMENTS_SHA256).toBe(
      'e3b9b07c4fefcd0f7f288af54b65ebeb8f5d340c8832b920faceb07cc011f862',
    );
    const fromDisk = parseSppContractConfig(JSON.parse(raw.toString('utf8')) as unknown);
    const fromConst = parseSppContractConfig(ASTRYM_TESTNET_DEPLOYMENTS);
    expect(fromConst.public_key_registry).toBe(fromDisk.public_key_registry);
    expect(fromConst.kdf_domain).toBe(fromDisk.kdf_domain);
    expect(fromConst.pools.map((pool) => pool.poolContractId)).toEqual(
      fromDisk.pools.map((pool) => pool.poolContractId),
    );
  });

  it('keeps the default bootnode URL unset', () => {
    expect(ASTRYM_TESTNET_BOOTNODE_URL).toBeNull();
    const missing = resolveAstrymTestnetBootnodeUrl({ bootnodeRequired: true });
    expect(missing.ok).toBe(false);
    expect(missing.bootnodeUrl).toBeNull();
    const loopback = resolveAstrymTestnetBootnodeUrl({
      bootnodeRequired: true,
      configuredBootnodeUrl: 'http://127.0.0.1:8080',
    });
    expect(loopback.ok).toBe(true);
    expect(loopback.bootnodeUrl).toBe('http://127.0.0.1:8080');
  });
});

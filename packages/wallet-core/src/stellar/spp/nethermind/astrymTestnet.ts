/**
 * Pinned Astrym-owned Stellar Testnet SPP deployment.
 *
 * Source (authoritative): `./astrym-testnet-deployments.json`
 * deployed 2026-12-21 and verified with verify-deployment.sh.
 *
 * Do not invent addresses, admin, fees, KDF domain, or pool parameters.
 * This pin is distinct from the Nethermind public Testnet deployment.
 */

import {
  findEnabledPoolContract,
  parseSppContractConfig,
  type SppContractConfigInput,
} from '../sppContractConfig.js';

/**
 * SHA-256 of the exact astrym-testnet-deployments.json bytes pinned in
 * `./astrym-testnet-deployments.json`.
 */
export const ASTRYM_TESTNET_DEPLOYMENTS_SHA256 =
  'e3b9b07c4fefcd0f7f288af54b65ebeb8f5d340c8832b920faceb07cc011f862' as const;

/** Astrym native XLM (blocklist) pool. */
export const ASTRYM_TESTNET_XLM_POOL_CONTRACT =
  'CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN' as const;

export const ASTRYM_TESTNET_TOKEN_CONTRACT =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC' as const;

export const ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY =
  'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6' as const;

export const ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY_VERIFIER =
  'CCV4ARL7M6GRPGZBXU2YDV4OPQLYAAXL44HMIJOFVKTJFPLHHMT7OQGL' as const;

export const ASTRYM_TESTNET_ASP_MEMBERSHIP =
  'CB4DTADHRHMP2PBKVHKXUEABWKYTAVBFKETLZLYRZXZID4S3E5OPKKBS' as const;

export const ASTRYM_TESTNET_ASP_NON_MEMBERSHIP =
  'CAIL5GPPRJJLU67IDJWVEEQSE7JCJV7NOTDK5EN5UCIUX2ZAJ5QJJNA2' as const;

export const ASTRYM_TESTNET_VERIFIER_B =
  'CDZKBKTPBBT5F5ZQRBD76OIFAYZU3H6QYXMKOUPOI3RKERQLB63JP2YK' as const;

export const ASTRYM_TESTNET_DEPLOYMENT_LEDGER = 6364732 as const;

export const ASTRYM_TESTNET_KDF_DOMAIN = 'Astrym' as const;

export const ASTRYM_TESTNET_NETWORK_PASSPHRASE =
  'Test SDF Network ; September 2015' as const;

export const ASTRYM_TESTNET_RPC_URL = 'https://soroban-testnet.stellar.org/' as const;

/**
 * Astrym does not publish a public historical-sync bootnode URL alongside
 * this Testnet pin. Operators must self-host or supply one explicitly
 * (for example `--bootnode http://127.0.0.1:8080`). Never invent a remote URL.
 */
export const ASTRYM_TESTNET_BOOTNODE_URL: string | null = null;

/** Exact Astrym Testnet deployments.json object (pinned). */
export const ASTRYM_TESTNET_DEPLOYMENTS = {
  network: 'testnet',
  kdf_domain: 'Astrym',
  deployer: 'GC7KBOBPP3NFDADV5SBHM6MQXYHTUT4UHFZDKHDM33X7O45GEOVJEGTN',
  admin: 'GC7KBOBPP3NFDADV5SBHM6MQXYHTUT4UHFZDKHDM33X7O45GEOVJEGTN',
  asp_membership: 'CB4DTADHRHMP2PBKVHKXUEABWKYTAVBFKETLZLYRZXZID4S3E5OPKKBS',
  added_asp_memberships: [] as { contractId: string; deploymentLedger: number }[],
  asp_non_membership: 'CAIL5GPPRJJLU67IDJWVEEQSE7JCJV7NOTDK5EN5UCIUX2ZAJ5QJJNA2',
  asp_membership_wasm_hash: '8a8705c36ded57c2d6e0623598efe24f05f92f1b438884fa0016fd05acf9f218',
  asp_non_membership_wasm_hash: 'ab6740a266e67cd7436b99a8692cbb8cf2f8b476a5e3223ed2d5781a5b307b56',
  verifiers: {
    B: 'CDZKBKTPBBT5F5ZQRBD76OIFAYZU3H6QYXMKOUPOI3RKERQLB63JP2YK',
  },
  public_key_registry: 'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6',
  public_key_registry_verifier: 'CCV4ARL7M6GRPGZBXU2YDV4OPQLYAAXL44HMIJOFVKTJFPLHHMT7OQGL',
  public_key_registry_verifier_wasm_hash:
    '4ad53f3b69286e21fb0c9d52b85c4f99daacf7b1f97b939c70825bcc6d853d8d',
  pools: [
    {
      poolContractId: 'CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN',
      tokenContractId: 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC',
      deploymentLedger: 6364732,
      enabled: true,
      policyFlags: ['blocklist'],
      asset: { kind: 'native' as const },
    },
  ],
  rpcUrl: 'https://soroban-testnet.stellar.org/',
  networkPassphrase: 'Test SDF Network ; September 2015',
} as const;

/** Parse + validate the pinned Astrym Testnet ContractConfig. */
export function getAstrymTestnetContractConfig(): SppContractConfigInput {
  return parseSppContractConfig(ASTRYM_TESTNET_DEPLOYMENTS);
}

/** Prefer the Astrym native XLM blocklist pool; fall back to first enabled. */
export function resolveAstrymTestnetXlmPool(
  config: SppContractConfigInput = getAstrymTestnetContractConfig(),
): string {
  const preferred = findEnabledPoolContract(config, ASTRYM_TESTNET_XLM_POOL_CONTRACT);
  if (preferred) return preferred;
  const first = findEnabledPoolContract(config);
  if (!first) {
    throw new Error('Astrym Testnet config has no enabled pool');
  }
  return first;
}

export function isAstrymTestnetConfig(config: SppContractConfigInput): boolean {
  return (
    config.kdf_domain === ASTRYM_TESTNET_KDF_DOMAIN &&
    config.admin === ASTRYM_TESTNET_DEPLOYMENTS.admin &&
    config.deployer === ASTRYM_TESTNET_DEPLOYMENTS.deployer &&
    config.asp_membership === ASTRYM_TESTNET_DEPLOYMENTS.asp_membership &&
    config.public_key_registry === ASTRYM_TESTNET_DEPLOYMENTS.public_key_registry &&
    config.pools.some((pool) => pool.poolContractId === ASTRYM_TESTNET_XLM_POOL_CONTRACT)
  );
}

/**
 * Resolve bootnode URL policy for Astrym Testnet.
 * Never invents a URL. Returns null when none configured.
 */
export function resolveAstrymTestnetBootnodeUrl(input: {
  configuredBootnodeUrl?: string | null;
  bootnodeRequired: boolean;
}): { bootnodeUrl: string | null; ok: boolean; message: string } {
  const configured =
    typeof input.configuredBootnodeUrl === 'string' && input.configuredBootnodeUrl.trim()
      ? input.configuredBootnodeUrl.trim()
      : null;

  if (!input.bootnodeRequired) {
    return {
      bootnodeUrl: configured,
      ok: true,
      message: configured
        ? 'Bootnode opcional configurado (RPC no lo exige ahora).'
        : 'Bootnode no requerido por el RPC actual.',
    };
  }

  if (!configured) {
    return {
      bootnodeUrl: null,
      ok: false,
      message:
        'bootnodeRequired=true y no hay bootnodeUrl. Astrym no publica uno; auto-hospeda o pégalo en Ajustes. Sin inventar URL.',
    };
  }

  return {
    bootnodeUrl: configured,
    ok: true,
    message: 'Bootnode requerido y configurado por el operador.',
  };
}

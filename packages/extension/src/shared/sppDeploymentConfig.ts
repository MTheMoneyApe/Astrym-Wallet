/**
 * Extension-side SPP deployment resolution for Astrym-owned Testnet and
 * Nethermind public Testnet. Defaults to `astrym-testnet`. `nethermind` remains
 * an explicit pinned Testnet target. Fail-closed on non-Testnet passphrases
 * and invalid bootnode URLs. Never invents a remote bootnode.
 */

import {
  parseSppContractConfig,
  type SppContractConfigInput,
} from '@solanym/wallet-core/src/stellar/spp/sppContractConfig.js';
import {
  getAstrymTestnetContractConfig,
  isAstrymTestnetConfig,
  resolveAstrymTestnetBootnodeUrl,
  resolveAstrymTestnetXlmPool,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import {
  getNethermindPublicTestnetContractConfig,
  isNethermindPublicTestnetConfig,
  resolveNethermindPublicXlmPool,
  resolveSppBootnodeUrl,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';

export type SppDeploymentTarget = 'nethermind' | 'astrym-testnet';

export const DEFAULT_SPP_DEPLOYMENT_TARGET: SppDeploymentTarget = 'astrym-testnet';

export const SPP_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

/** Hosted Astrym Testnet historical-sync bootnode. Public RPC no longer serves the deploy ledger. */
export const ASTRYM_TESTNET_DEFAULT_BOOTNODE_URL =
  'https://astrym-testnet-bootnode-astrym.vercel.app';

export type SppResolvedDeploymentConfig = {
  target: SppDeploymentTarget;
  contractConfig: SppContractConfigInput;
  xlmPoolContract: string;
  kdfDomain: string;
  deploymentLedger: number;
  publicKeyRegistry: string;
  bootnodeUrl: string | null;
};

export type ResolveSppDeploymentConfigOptions = {
  target?: SppDeploymentTarget;
  passphrase?: string;
  bootnodeUrl?: string | null;
};

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const CONTROL_OR_WHITESPACE = /[\u0000-\u001F\u007F\s]/;

export function isSppDeploymentTarget(value: unknown): value is SppDeploymentTarget {
  return value === 'nethermind' || value === 'astrym-testnet';
}

/** True only for the exact Stellar Testnet passphrase. */
export function isTestnetPassphrase(
  passphrase: unknown,
): passphrase is typeof SPP_TESTNET_PASSPHRASE {
  return passphrase === SPP_TESTNET_PASSPHRASE;
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
}

function hostnameWithoutBrackets(hostname: string): string {
  return hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

/** Private, link-local, or unspecified IP literals are not allowed on https bootnodes. */
function isBlockedHttpsIpLiteral(hostname: string): boolean {
  const host = hostnameWithoutBrackets(hostname);
  if (host === '0.0.0.0' || host === '::' || host === '::0') return true;
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!ipv4) return false;
  const octets = ipv4.slice(1).map((part) => Number(part));
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
    return true;
  }
  const a = octets[0]!;
  const b = octets[1]!;
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function hasQueryOrFragment(url: URL): boolean {
  return url.search !== '' || url.hash !== '';
}

/**
 * Fail-closed bootnode URL validator.
 * Accepts https with a hostname and no credentials, or http only on loopback.
 */
export function validateSppBootnodeUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  if (CONTROL_OR_WHITESPACE.test(rawUrl)) return null;
  if (rawUrl.length === 0) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }

  if (parsed.username !== '' || parsed.password !== '') return null;
  if (!parsed.hostname) return null;
  if (hasQueryOrFragment(parsed)) return null;

  if (parsed.protocol === 'https:') {
    if (isBlockedHttpsIpLiteral(parsed.hostname)) return null;
  } else if (parsed.protocol === 'http:') {
    if (!isLoopbackHostname(parsed.hostname)) return null;
  } else {
    return null;
  }

  const normalized = stripTrailingSlashes(rawUrl);
  if (!normalized) return null;
  try {
    const again = new URL(normalized);
    if (again.username !== '' || again.password !== '' || !again.hostname) return null;
    if (again.protocol !== parsed.protocol) return null;
    if (hasQueryOrFragment(again)) return null;
    if (again.protocol === 'https:' && isBlockedHttpsIpLiteral(again.hostname)) return null;
  } catch {
    return null;
  }
  return normalized;
}

function deploymentLedgerForPool(
  config: SppContractConfigInput,
  poolContract: string,
): number | null {
  const pool = config.pools.find((entry) => entry.poolContractId === poolContract);
  return typeof pool?.deploymentLedger === 'number' ? pool.deploymentLedger : null;
}

function defaultBootnodeUrl(target: SppDeploymentTarget): string | null {
  switch (target) {
    case 'astrym-testnet': {
      const resolved = resolveAstrymTestnetBootnodeUrl({
        bootnodeRequired: false,
        configuredBootnodeUrl: ASTRYM_TESTNET_DEFAULT_BOOTNODE_URL,
      });
      if (!resolved.bootnodeUrl) return null;
      return validateSppBootnodeUrl(resolved.bootnodeUrl);
    }
    case 'nethermind': {
      const resolved = resolveSppBootnodeUrl({ bootnodeRequired: false });
      if (!resolved.bootnodeUrl) return null;
      return validateSppBootnodeUrl(resolved.bootnodeUrl);
    }
    default: {
      const unexpected: never = target;
      return unexpected;
    }
  }
}

/**
 * Resolve a pinned SPP deployment. Returns null (fail-closed) when the
 * passphrase is not Testnet or an explicit bootnode URL is invalid.
 */
export function resolveSppDeploymentConfig(
  options: ResolveSppDeploymentConfigOptions = {},
): SppResolvedDeploymentConfig | null {
  const target = options.target ?? DEFAULT_SPP_DEPLOYMENT_TARGET;
  if (!isSppDeploymentTarget(target)) return null;

  if (options.passphrase !== undefined && !isTestnetPassphrase(options.passphrase)) {
    return null;
  }

  let bootnodeUrl: string | null;
  if (options.bootnodeUrl !== undefined && options.bootnodeUrl !== null) {
    const validated = validateSppBootnodeUrl(options.bootnodeUrl);
    if (!validated) return null;
    bootnodeUrl = validated;
  } else {
    bootnodeUrl = defaultBootnodeUrl(target);
  }

  const contractConfig =
    target === 'astrym-testnet'
      ? getAstrymTestnetContractConfig()
      : getNethermindPublicTestnetContractConfig();

  if (!isTestnetPassphrase(contractConfig.networkPassphrase)) return null;

  const xlmPoolContract =
    target === 'astrym-testnet'
      ? resolveAstrymTestnetXlmPool(contractConfig)
      : resolveNethermindPublicXlmPool(contractConfig);

  const deploymentLedger = deploymentLedgerForPool(contractConfig, xlmPoolContract);
  if (deploymentLedger === null) return null;

  return {
    target,
    contractConfig,
    xlmPoolContract,
    kdfDomain: contractConfig.kdf_domain,
    deploymentLedger,
    publicKeyRegistry: contractConfig.public_key_registry,
    bootnodeUrl,
  };
}

/** Default pinned deployment (`astrym-testnet`). Throws only if the pin itself is invalid. */
export function getDefaultSppDeploymentConfig(): SppResolvedDeploymentConfig {
  const resolved = resolveSppDeploymentConfig();
  if (!resolved) {
    throw new Error('Default SPP Testnet deployment failed closed');
  }
  return resolved;
}

export function inferSppDeploymentTargetFromConfig(
  config: SppContractConfigInput,
): SppDeploymentTarget {
  if (isAstrymTestnetConfig(config)) return 'astrym-testnet';
  if (isNethermindPublicTestnetConfig(config)) return 'nethermind';
  return DEFAULT_SPP_DEPLOYMENT_TARGET;
}

export function resolveSppXlmPoolForConfig(config: SppContractConfigInput): string {
  if (isAstrymTestnetConfig(config)) return resolveAstrymTestnetXlmPool(config);
  return resolveNethermindPublicXlmPool(config);
}

/**
 * Contract config that owns `poolContractId`, preferring the Astrym pin when
 * the pool matches, then the explicit Nethermind pin. Falls back to the default
 * Astrym Testnet pin.
 */
export function resolveSppContractConfigForPool(
  poolContractId: string,
): SppContractConfigInput {
  const astrym = resolveSppDeploymentConfig({ target: 'astrym-testnet' });
  if (
    astrym &&
    astrym.contractConfig.pools.some(
      (pool) => pool.enabled && pool.poolContractId === poolContractId,
    )
  ) {
    return astrym.contractConfig;
  }
  const nethermind = resolveSppDeploymentConfig({ target: 'nethermind' });
  if (
    nethermind &&
    nethermind.contractConfig.pools.some(
      (pool) => pool.enabled && pool.poolContractId === poolContractId,
    )
  ) {
    return nethermind.contractConfig;
  }
  return getDefaultSppDeploymentConfig().contractConfig;
}

export function resolveSppRegistryForKdfDomain(kdfDomain: string): string {
  const astrym = resolveSppDeploymentConfig({ target: 'astrym-testnet' });
  if (astrym && kdfDomain === astrym.kdfDomain) return astrym.publicKeyRegistry;
  const nethermind = resolveSppDeploymentConfig({ target: 'nethermind' });
  if (nethermind && kdfDomain === nethermind.kdfDomain) return nethermind.publicKeyRegistry;
  return getDefaultSppDeploymentConfig().publicKeyRegistry;
}

export function isPinnedSppTestnetConfig(config: SppContractConfigInput): boolean {
  return isNethermindPublicTestnetConfig(config) || isAstrymTestnetConfig(config);
}

/**
 * Parse a stored ContractConfig. Returns the default Astrym Testnet pin when empty.
 * Returns null when the stored value is present but unpinned, missing an
 * explicit Testnet passphrase, or otherwise invalid.
 */
export function resolveStoredSppContractConfig(
  raw: unknown,
): SppContractConfigInput | null {
  if (raw == null || raw === '') {
    return getDefaultSppDeploymentConfig().contractConfig;
  }
  try {
    const parsed =
      typeof raw === 'string'
        ? parseSppContractConfig(JSON.parse(raw) as unknown)
        : parseSppContractConfig(raw);
    if (!isTestnetPassphrase(parsed.networkPassphrase)) return null;
    if (!isPinnedSppTestnetConfig(parsed)) return null;
    return parsed;
  } catch {
    return null;
  }
}

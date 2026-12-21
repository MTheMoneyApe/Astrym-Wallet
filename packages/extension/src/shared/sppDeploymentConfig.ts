/**
 * Extension-side SPP deployment resolution for Nethermind public Testnet and
 * Astrym-owned Testnet. Defaults to `nethermind` so existing callers stay
 * unchanged. Fail-closed on non-Testnet passphrases and invalid bootnode URLs.
 * Never invents a remote bootnode.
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

export const DEFAULT_SPP_DEPLOYMENT_TARGET: SppDeploymentTarget = 'nethermind';

export const SPP_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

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
export function isTestnetPassphrase(passphrase: unknown): boolean {
  return passphrase === SPP_TESTNET_PASSPHRASE;
}

function isLoopbackHostname(hostname: string): boolean {
  return LOOPBACK_HOSTS.has(hostname.toLowerCase());
}

function stripTrailingSlashes(url: string): string {
  return url.replace(/\/+$/, '');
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

  if (parsed.protocol === 'https:') {
    // https with a hostname is allowed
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
      const resolved = resolveAstrymTestnetBootnodeUrl({ bootnodeRequired: false });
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

/** Default pinned deployment (`nethermind`). Throws only if the pin itself is invalid. */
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
  return DEFAULT_SPP_DEPLOYMENT_TARGET;
}

export function resolveSppXlmPoolForConfig(config: SppContractConfigInput): string {
  if (isAstrymTestnetConfig(config)) return resolveAstrymTestnetXlmPool(config);
  return resolveNethermindPublicXlmPool(config);
}

/**
 * Contract config that owns `poolContractId`, preferring the Astrym pin when
 * the pool matches. Falls back to the default Nethermind pin.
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
  return getDefaultSppDeploymentConfig().contractConfig;
}

export function resolveSppRegistryForKdfDomain(kdfDomain: string): string {
  const astrym = resolveSppDeploymentConfig({ target: 'astrym-testnet' });
  if (astrym && kdfDomain === astrym.kdfDomain) return astrym.publicKeyRegistry;
  return getDefaultSppDeploymentConfig().publicKeyRegistry;
}

/**
 * Parse a stored ContractConfig. Returns the default Nethermind pin when empty.
 * Returns null when the stored value is present but invalid or not Testnet.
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
    const passphrase = parsed.networkPassphrase ?? SPP_TESTNET_PASSPHRASE;
    if (!isTestnetPassphrase(passphrase)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function isPinnedSppTestnetConfig(config: SppContractConfigInput): boolean {
  return isNethermindPublicTestnetConfig(config) || isAstrymTestnetConfig(config);
}

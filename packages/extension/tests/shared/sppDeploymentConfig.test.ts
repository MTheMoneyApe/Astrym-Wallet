import { describe, expect, it } from 'vitest';
import { isSppTestnetBroadcastAuthorized } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import {
  getAstrymTestnetContractConfig,
  resolveAstrymTestnetXlmPool,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import {
  getNethermindPublicTestnetContractConfig,
  NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
  resolveNethermindPublicXlmPool,
  STALE_NETHERMIND_PUBLIC_KEY_REGISTRY,
  STALE_NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../../src/shared/sppPrivatePayments.js';
import {
  DEFAULT_SPP_DEPLOYMENT_TARGET,
  getDefaultSppDeploymentConfig,
  inferSppDeploymentTargetFromConfig,
  isTestnetPassphrase,
  resolveSppContractConfigForPool,
  resolveSppRegistryForKdfDomain,
  resolveSppDeploymentConfig,
  resolveSppXlmPoolForConfig,
  isPinnedSppTestnetConfig,
  resolveStoredSppContractConfig,
  SPP_TESTNET_PASSPHRASE,
  validateSppBootnodeUrl,
} from '../../src/shared/sppDeploymentConfig.js';

const ASTRYM_POOL = 'CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN';
const ASTRYM_REGISTRY = 'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6';
const MAINNET_PASSPHRASE = 'Public Global Stellar Network ; September 2015';

describe('sppDeploymentConfig', () => {
  it('keeps private payments gated off', () => {
    expect(resolveSppDeploymentConfig({ passphrase: MAINNET_PASSPHRASE })).toBeNull();
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
  });

  it('enables the Testnet private-payments UX flag on dev', () => {
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
  });

  it('accepts only the exact Testnet passphrase', () => {
    expect(isTestnetPassphrase(SPP_TESTNET_PASSPHRASE)).toBe(true);
    expect(isTestnetPassphrase('Public Global Stellar Network ; September 2015')).toBe(false);
    expect(isTestnetPassphrase('')).toBe(false);
    expect(isTestnetPassphrase(null)).toBe(false);
    expect(isTestnetPassphrase(undefined)).toBe(false);
  });

  it('defaults to the pinned Nethermind public Testnet deployment', () => {
    const resolved = resolveSppDeploymentConfig({ target: 'nethermind' });
    expect(resolved).not.toBeNull();
    const nethermind = getNethermindPublicTestnetContractConfig();
    expect(resolved?.target).toBe('nethermind');
    expect(resolved?.contractConfig).toEqual(nethermind);
    expect(resolved?.xlmPoolContract).toBe(NETHERMIND_PUBLIC_XLM_POOL_CONTRACT);
    expect(resolved?.xlmPoolContract).toBe(resolveNethermindPublicXlmPool(nethermind));
    expect(resolved?.kdfDomain).toBe(nethermind.kdf_domain);
    expect(resolved?.publicKeyRegistry).toBe(nethermind.public_key_registry);
    expect(resolved?.bootnodeUrl).toBeNull();
  });

  it('defaults to the pinned Astrym Testnet deployment when target is omitted', () => {
    expect(DEFAULT_SPP_DEPLOYMENT_TARGET).toBe('astrym-testnet');
    const resolved = resolveSppDeploymentConfig();
    expect(resolved).not.toBeNull();
    const astrym = getAstrymTestnetContractConfig();
    expect(resolved?.target).toBe('astrym-testnet');
    expect(resolved?.contractConfig).toEqual(astrym);
    expect(resolved?.xlmPoolContract).toBe(ASTRYM_POOL);
    expect(resolved?.xlmPoolContract).toBe(resolveAstrymTestnetXlmPool(astrym));
    expect(resolved?.kdfDomain).toBe('Astrym');
    expect(resolved?.publicKeyRegistry).toBe(ASTRYM_REGISTRY);
    expect(resolved?.deploymentLedger).toBe(6364732);
    expect(resolved?.bootnodeUrl).toBe('https://astrym-testnet-bootnode-astrym.vercel.app');
    expect(getDefaultSppDeploymentConfig().xlmPoolContract).toBe(ASTRYM_POOL);
    expect(getDefaultSppDeploymentConfig().kdfDomain).toBe('Astrym');
  });

  it('keeps nethermind available as an explicit pinned Testnet target', () => {
    const resolved = resolveSppDeploymentConfig({
      target: 'nethermind',
      passphrase: SPP_TESTNET_PASSPHRASE,
    });
    expect(resolved).not.toBeNull();
    const nethermind = getNethermindPublicTestnetContractConfig();
    expect(resolved?.target).toBe('nethermind');
    expect(resolved?.contractConfig).toEqual(nethermind);
    expect(resolved?.xlmPoolContract).toBe(NETHERMIND_PUBLIC_XLM_POOL_CONTRACT);
    expect(resolved?.xlmPoolContract).toBe(resolveNethermindPublicXlmPool(nethermind));
    expect(resolved?.kdfDomain).toBe(nethermind.kdf_domain);
    expect(resolved?.publicKeyRegistry).toBe(nethermind.public_key_registry);
    expect(inferSppDeploymentTargetFromConfig(nethermind)).toBe('nethermind');
    expect(resolveSppContractConfigForPool(NETHERMIND_PUBLIC_XLM_POOL_CONTRACT).kdf_domain).toBe(
      nethermind.kdf_domain,
    );
    expect(resolveSppRegistryForKdfDomain(nethermind.kdf_domain)).toBe(nethermind.public_key_registry);
  });

  it('resolves the exact Astrym Testnet pin', () => {
    const resolved = resolveSppDeploymentConfig({
      target: 'astrym-testnet',
      passphrase: SPP_TESTNET_PASSPHRASE,
    });
    expect(resolved).not.toBeNull();
    const astrym = getAstrymTestnetContractConfig();
    expect(resolved?.target).toBe('astrym-testnet');
    expect(resolved?.contractConfig).toEqual(astrym);
    expect(resolved?.xlmPoolContract).toBe(ASTRYM_POOL);
    expect(resolved?.xlmPoolContract).toBe(resolveAstrymTestnetXlmPool(astrym));
    expect(resolved?.publicKeyRegistry).toBe(ASTRYM_REGISTRY);
    expect(resolved?.kdfDomain).toBe('Astrym');
    expect(resolved?.deploymentLedger).toBe(6364732);
    expect(resolved?.bootnodeUrl).toBe('https://astrym-testnet-bootnode-astrym.vercel.app');
    expect(inferSppDeploymentTargetFromConfig(astrym)).toBe('astrym-testnet');
    expect(resolveSppXlmPoolForConfig(astrym)).toBe(ASTRYM_POOL);
    expect(resolveSppContractConfigForPool(ASTRYM_POOL).public_key_registry).toBe(ASTRYM_REGISTRY);
  });

  it('accepts a validated bootnode override for astrym-testnet', () => {
    const resolved = resolveSppDeploymentConfig({
      target: 'astrym-testnet',
      bootnodeUrl: 'https://bootnode.astrym.xyz/',
    });
    expect(resolved?.bootnodeUrl).toBe('https://bootnode.astrym.xyz');
  });

  it('fails closed on non-Testnet, empty passphrase, or invalid bootnode', () => {
    expect(
      resolveSppDeploymentConfig({
        passphrase: 'Public Global Stellar Network ; September 2015',
      }),
    ).toBeNull();
    expect(
      resolveSppDeploymentConfig({
        target: 'nethermind',
        passphrase: 'Public Global Stellar Network ; September 2015',
      }),
    ).toBeNull();
    expect(resolveSppDeploymentConfig({ passphrase: '' })).toBeNull();
    expect(
      resolveSppDeploymentConfig({
        target: 'astrym-testnet',
        bootnodeUrl: 'http://evil.com',
      }),
    ).toBeNull();
    expect(
      resolveSppDeploymentConfig({
        target: 'nethermind',
        bootnodeUrl: 'javascript:alert(1)',
      }),
    ).toBeNull();
  });

  it('validates bootnode URLs fail-closed', () => {
    expect(validateSppBootnodeUrl('https://bootnode.astrym.xyz')).toBe(
      'https://bootnode.astrym.xyz',
    );
    expect(validateSppBootnodeUrl('https://astrym-testnet-bootnode-astrym.vercel.app')).toBe(
      'https://astrym-testnet-bootnode-astrym.vercel.app',
    );
    expect(validateSppBootnodeUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080');
    expect(validateSppBootnodeUrl('http://localhost:8080')).toBe('http://localhost:8080');
    expect(validateSppBootnodeUrl('http://[::1]:8080')).toBe('http://[::1]:8080');
    expect(validateSppBootnodeUrl('http://evil.com')).toBeNull();
    expect(validateSppBootnodeUrl('javascript:alert(1)')).toBeNull();
    expect(validateSppBootnodeUrl('https://user:pass@host')).toBeNull();
    expect(validateSppBootnodeUrl('file:///etc/passwd')).toBeNull();
    expect(validateSppBootnodeUrl('data:text/plain,hi')).toBeNull();
    expect(validateSppBootnodeUrl('')).toBeNull();
    expect(validateSppBootnodeUrl('not a url')).toBeNull();
    expect(validateSppBootnodeUrl(' https://bootnode.astrym.xyz')).toBeNull();
    expect(validateSppBootnodeUrl(null)).toBeNull();
    expect(validateSppBootnodeUrl('https://bootnode.astrym.xyz/?x=1')).toBeNull();
    expect(validateSppBootnodeUrl('https://bootnode.astrym.xyz/#frag')).toBeNull();
    expect(validateSppBootnodeUrl('https://192.168.1.1')).toBeNull();
    expect(validateSppBootnodeUrl('https://169.254.169.254')).toBeNull();
    expect(validateSppBootnodeUrl('https://10.0.0.1')).toBeNull();
    expect(validateSppBootnodeUrl('https://172.16.0.1')).toBeNull();
    expect(validateSppBootnodeUrl('https://0.0.0.0')).toBeNull();
    expect(validateSppBootnodeUrl('https://[::]')).toBeNull();
  });

  it('parses stored config and fail-closes unknown networks', () => {
    const stored = resolveStoredSppContractConfig(null);
    expect(stored?.kdf_domain).toBe('Astrym');
    expect(resolveStoredSppContractConfig(getNethermindPublicTestnetContractConfig())?.kdf_domain).toBe(
      getNethermindPublicTestnetContractConfig().kdf_domain,
    );
    const astrym = resolveStoredSppContractConfig(getAstrymTestnetContractConfig());
    expect(astrym?.kdf_domain).toBe('Astrym');
    expect(isPinnedSppTestnetConfig(getNethermindPublicTestnetContractConfig())).toBe(true);
    expect(isPinnedSppTestnetConfig(getAstrymTestnetContractConfig())).toBe(true);
    expect(
      resolveStoredSppContractConfig({
        ...getNethermindPublicTestnetContractConfig(),
        networkPassphrase: 'Public Global Stellar Network ; September 2015',
      }),
    ).toBeNull();
    expect(
      resolveStoredSppContractConfig({
        ...getAstrymTestnetContractConfig(),
        networkPassphrase: 'Public Global Stellar Network ; September 2015',
      }),
    ).toBeNull();
    expect(
      resolveStoredSppContractConfig({
        ...getAstrymTestnetContractConfig(),
        networkPassphrase: '',
      }),
    ).toBeNull();
  });

  it('rejects stored configs with unpinned registry or pool contracts', () => {
    const pinned = getNethermindPublicTestnetContractConfig();
    expect(
      resolveStoredSppContractConfig({
        ...pinned,
        public_key_registry: STALE_NETHERMIND_PUBLIC_KEY_REGISTRY,
      }),
    ).toBeNull();
    expect(
      resolveStoredSppContractConfig({
        ...pinned,
        pools: pinned.pools.map((pool, index) =>
          index === 0
            ? { ...pool, poolContractId: STALE_NETHERMIND_PUBLIC_XLM_POOL_CONTRACT }
            : pool,
        ),
      }),
    ).toBeNull();
  });

  it('rejects stored configs with missing, empty, or non-Testnet passphrase', () => {
    const pinned = getNethermindPublicTestnetContractConfig();
    const withoutPassphrase = { ...pinned };
    delete withoutPassphrase.networkPassphrase;
    expect(resolveStoredSppContractConfig(withoutPassphrase)).toBeNull();
    expect(resolveStoredSppContractConfig({ ...pinned, networkPassphrase: '' })).toBeNull();
    expect(
      resolveStoredSppContractConfig({
        ...pinned,
        networkPassphrase: 'Public Global Stellar Network ; September 2015',
      }),
    ).toBeNull();
  });
});

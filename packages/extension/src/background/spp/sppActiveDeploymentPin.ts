/**
 * Load the deployment config in use and record it for the broadcast pin check.
 * Ledger and KDF come from that config, not from a contract-id lookup.
 */

import browser from 'webextension-polyfill';
import { setSppActiveDeploymentPin } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { SPP_CONTRACT_CONFIG_KEY, SPP_POOL_CONTRACT_KEY } from '../../shared/sppPrepareStatus.js';
import {
  resolveSppXlmPoolForConfig,
  resolveStoredSppContractConfig,
} from '../../shared/sppDeploymentConfig.js';

export async function hydrateSppActiveDeploymentPin(): Promise<void> {
  try {
    if (!browser.storage?.local) {
      setSppActiveDeploymentPin(null);
      return;
    }
    const stored = await browser.storage.local.get([SPP_CONTRACT_CONFIG_KEY, SPP_POOL_CONTRACT_KEY]);
    const config = resolveStoredSppContractConfig(stored[SPP_CONTRACT_CONFIG_KEY] ?? null);
    if (!config) {
      setSppActiveDeploymentPin(null);
      return;
    }
    const selected = stored[SPP_POOL_CONTRACT_KEY];
    const pool = typeof selected === 'string' ? selected : resolveSppXlmPoolForConfig(config);
    const entry = config.pools.find((item) => item.poolContractId === pool);
    setSppActiveDeploymentPin({
      poolContract: pool,
      registryContractId: config.public_key_registry,
      deploymentLedger: entry?.deploymentLedger ?? null,
      kdfDomain: config.kdf_domain,
    });
  } catch {
    setSppActiveDeploymentPin(null);
  }
}

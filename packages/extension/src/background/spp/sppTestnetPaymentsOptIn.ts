/**
 * Persisted one-time opt-in for Astrym Testnet private payments.
 * Empty storage leaves broadcasts closed.
 */

import browser from 'webextension-polyfill';
import { setSppAstrymTestnetPaymentsOptIn } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { SPP_TESTNET_PAYMENTS_OPT_IN_KEY } from '../../shared/sppPrepareStatus.js';

export async function hydrateSppTestnetPaymentsOptIn(): Promise<boolean> {
  try {
    if (!browser.storage?.local) return false;
    const stored = await browser.storage.local.get(SPP_TESTNET_PAYMENTS_OPT_IN_KEY);
    const enabled = stored[SPP_TESTNET_PAYMENTS_OPT_IN_KEY] === true;
    setSppAstrymTestnetPaymentsOptIn(enabled);
    return enabled;
  } catch {
    setSppAstrymTestnetPaymentsOptIn(false);
    return false;
  }
}

export function installSppTestnetPaymentsOptInSync(): void {
  void hydrateSppTestnetPaymentsOptIn();
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) return;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !(SPP_TESTNET_PAYMENTS_OPT_IN_KEY in changes)) return;
    setSppAstrymTestnetPaymentsOptIn(changes[SPP_TESTNET_PAYMENTS_OPT_IN_KEY]?.newValue === true);
  });
}

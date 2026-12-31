/**
 * Popup opt-in for Astrym Testnet private payments.
 * Only the service worker writes the stored flag.
 */

import browser from 'webextension-polyfill';
import { setSppAstrymTestnetPaymentsOptIn } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { SPP_TESTNET_PAYMENTS_OPT_IN_KEY } from '../../shared/sppPrepareStatus.js';
import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import { isTrustedWalletPageUrl } from '../trustedWalletOrigin.js';

export function createSppSetTestnetPaymentsOptInHandler() {
  return async (
    payload: ValidatedRequestPayload<'SPP_SET_TESTNET_PAYMENTS_OPT_IN'>,
    sender?: browser.Runtime.MessageSender,
  ): Promise<ValidatedResponsePayload<'SPP_SET_TESTNET_PAYMENTS_OPT_IN'>> => {
    if (!sender || sender.id !== browser.runtime.id || !isTrustedWalletPageUrl(sender.url)) {
      throw Object.assign(
        new Error('Testnet private-payment opt-in must originate from trusted wallet UI'),
        { name: 'UNAUTHORIZED', code: 'UNAUTHORIZED' },
      );
    }
    const enabled = payload.enabled === true;
    if (enabled) {
      await browser.storage.local.set({ [SPP_TESTNET_PAYMENTS_OPT_IN_KEY]: true });
    } else {
      await browser.storage.local.remove(SPP_TESTNET_PAYMENTS_OPT_IN_KEY);
    }
    setSppAstrymTestnetPaymentsOptIn(enabled);
    return { enabled };
  };
}

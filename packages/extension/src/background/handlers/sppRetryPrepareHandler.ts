import browser from 'webextension-polyfill';
import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import { startSppAutoPrepareAfterNymConnect } from '../spp/sppAutoPrepare.js';
import { isTrustedWalletPageUrl } from '../trustedWalletOrigin.js';

/** Popup asks the service worker to run setup again and focus the host page. */
export function createSppRetryPrepareHandler() {
  return async (
    _payload: ValidatedRequestPayload<'SPP_RETRY_PREPARE'>,
    sender?: browser.Runtime.MessageSender,
  ): Promise<ValidatedResponsePayload<'SPP_RETRY_PREPARE'>> => {
    if (!sender || sender.id !== browser.runtime.id || !isTrustedWalletPageUrl(sender.url)) {
      throw Object.assign(
        new Error('Private send retry must originate from trusted wallet UI'),
        { name: 'UNAUTHORIZED', code: 'UNAUTHORIZED' },
      );
    }
    await startSppAutoPrepareAfterNymConnect();
    return { started: true };
  };
}

/**
 * Trusted-UI IPC for E2 payment approvals bound to verified E1 economics.
 * Minting never opens broadcast, signing, or private-payment gates.
 */

import type { KeyManager } from '@solanym/wallet-core/src/keyManager/KeyManager.js';
import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import { mintTrustedSppPaymentApproval } from '../spp/sppPaymentApprovalMint.js';
import { sppSignIntentFromIpc } from '../../shared/sppSignIntentIpc.js';
import type browser from 'webextension-polyfill';

export function createSppMintPaymentApprovalHandler(deps: { keyManager: KeyManager }) {
  return async (
    payload: ValidatedRequestPayload<'SPP_MINT_PAYMENT_APPROVAL'>,
    sender?: browser.Runtime.MessageSender,
  ): Promise<ValidatedResponsePayload<'SPP_MINT_PAYMENT_APPROVAL'>> => {
    if (payload.userConfirmed !== true) {
      throw Object.assign(
        new Error('SPP payment approval requires explicit user confirmation'),
        { name: 'UNAUTHORIZED', code: 'UNAUTHORIZED' },
      );
    }
    const minted = await mintTrustedSppPaymentApproval(
      { intent: sppSignIntentFromIpc(payload.intent), prepareGeneration: payload.prepareGeneration },
      sender,
      deps.keyManager,
    );
    return {
      approvalId: minted.approvalId,
      broadcastAuthorized: false,
      paymentsAvailable: false,
    };
  };
}

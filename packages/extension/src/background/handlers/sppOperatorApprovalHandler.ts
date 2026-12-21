/**
 * Trusted-UI IPC for E3 Testnet-only per-tx operator approvals.
 * Minting never opens broadcast, signing, or private-payment gates.
 */

import type { KeyManager } from '@solanym/wallet-core/src/keyManager/KeyManager.js';
import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import {
  mintTrustedSppOperatorApproval,
  type SppOperatorApprovalMintRequest,
} from '../spp/sppOperatorApprovalMint.js';
import type { SppOperatorApprovalBinding } from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import type { SppSignIntent } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import type browser from 'webextension-polyfill';

function bindingFromPayload(
  payload: ValidatedRequestPayload<'SPP_MINT_OPERATOR_APPROVAL'>,
): SppOperatorApprovalBinding {
  return {
    action: payload.action,
    account: payload.account,
    networkPassphrase: payload.networkPassphrase,
    generation: payload.prepareGeneration,
    registryContractId: payload.registryContractId ?? null,
    poolContractId: payload.poolContractId ?? null,
    amountStroops: payload.amountStroops ?? null,
    recipient: payload.recipient ?? null,
    maxFeeStroops: payload.maxFeeStroops,
    paymentApprovalId: payload.paymentApprovalId ?? null,
    economicsDigestHex: payload.economicsDigestHex ?? null,
    registerNoteKeyHex: payload.registerNoteKeyHex ?? null,
    registerEncryptionKeyHex: payload.registerEncryptionKeyHex ?? null,
  };
}

export function createSppMintOperatorApprovalHandler(deps: { keyManager: KeyManager }) {
  return async (
    payload: ValidatedRequestPayload<'SPP_MINT_OPERATOR_APPROVAL'>,
    sender?: browser.Runtime.MessageSender,
  ): Promise<ValidatedResponsePayload<'SPP_MINT_OPERATOR_APPROVAL'>> => {
    const request: SppOperatorApprovalMintRequest = {
      userConfirmed: payload.userConfirmed,
      binding: bindingFromPayload(payload),
    };
    if (payload.paymentIntent) {
      request.paymentIntent = payload.paymentIntent as SppSignIntent;
    }
    const minted = await mintTrustedSppOperatorApproval(
      request,
      sender,
      deps.keyManager,
    );
    return {
      approvalId: minted.approvalId,
      challengeHex: minted.challengeHex,
      expiresAtMs: minted.expiresAtMs,
      broadcastAuthorized: false,
      paymentsAvailable: false,
    };
  };
}

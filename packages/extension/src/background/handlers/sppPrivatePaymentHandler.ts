import { Networks } from '@stellar/stellar-sdk';
import browser from 'webextension-polyfill';
import {
  STELLAR_SOROBAN_TESTNET_RPC,
  executeSppPrivatePayment,
} from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  assertSppPoolPaymentEconomicsBound,
  mintSppSignApproval,
  revokeSppSignApprovals,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  astrymTestnetPinInputForPool,
  isSppAstrymTestnetPinnedTarget,
  isSppBroadcastOpenForTarget,
  isSppTestnetBroadcastAuthorized,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { assertSppTestnetPaymentAmountBound } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { assertSppOperatorApprovalTestnetOnly } from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import { tokenContractIdForEnabledPool } from '@solanym/wallet-core/src/stellar/spp/sppContractConfig.js';
import { resolveSppContractConfigForPool } from '../../shared/sppDeploymentConfig.js';
import type { KeyManager } from '@solanym/wallet-core/src/keyManager/KeyManager.js';
import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import { getNymRuntimeController } from '../nym/NymRuntimeController.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../../shared/sppPrivatePayments.js';
import { isTrustedWalletPageUrl } from '../trustedWalletOrigin.js';
import { resolveActiveStellarAddress } from '../spp/sppBoundAccount.js';
import { consumeTrustedSppOperatorApproval } from '../spp/sppOperatorApprovalMint.js';
import { sppSignIntentFromIpc } from '../../shared/sppSignIntentIpc.js';
import {
  createChromeRuntimeSppHostSender,
  createSppHostPoolProxy,
} from '../spp/sppHostPoolProxy.js';
import { getSppPrivatePool, getSppHostLifecycle } from '../spp/sppPrivatePoolRegistry.js';
import { readAllowlistedGetTransactionStatus } from '../spp/sppSubmissionReconcile.js';
import { hydrateSppTestnetPaymentsOptIn } from '../spp/sppTestnetPaymentsOptIn.js';
import { hydrateSppActiveDeploymentPin } from '../spp/sppActiveDeploymentPin.js';

export function createSppPrivatePaymentHandler(deps: {
  keyManager: KeyManager;
  paymentsAvailable?: boolean;
}) {
  const paymentsAvailable = deps.paymentsAvailable ?? SPP_PRIVATE_PAYMENTS_AVAILABLE;
  return async (
    payload: ValidatedRequestPayload<'SPP_PRIVATE_PAYMENT'>,
    sender?: browser.Runtime.MessageSender,
  ): Promise<ValidatedResponsePayload<'SPP_PRIVATE_PAYMENT'>> => {
    if (!sender || sender.id !== browser.runtime.id || !isTrustedWalletPageUrl(sender.url)) {
      throw Object.assign(
        new Error('SPP payment approval must originate from trusted wallet UI'),
        { name: 'UNAUTHORIZED' },
      );
    }
    if (payload.operatorApprovalId) {
      if (
        payload.prepareGeneration == null
        || !payload.paymentIntent
        || !payload.paymentApprovalId
      ) {
        throw Object.assign(
          new Error('SPP_OPERATOR_APPROVAL_REQUIRED: private payment requires a single-use Testnet operator approval.'),
          { name: 'UNAUTHORIZED', code: 'BROADCAST_AWAITING_APPROVAL' },
        );
      }
      const maxFeeStroops = payload.maxFeeStroops ?? maxFeeStroopsForOperation(payload.operation);
      const paymentIntent = sppSignIntentFromIpc(payload.paymentIntent);
      await consumeTrustedSppOperatorApproval(
        payload.operatorApprovalId,
        {
          userConfirmed: true,
          binding: {
            action: payload.operation,
            account: paymentIntent.account,
            networkPassphrase: paymentIntent.networkPassphrase,
            generation: payload.prepareGeneration,
            registryContractId: paymentIntent.registryContractId,
            poolContractId: payload.poolContract,
            amountStroops: payload.amountStroops,
            recipient: payload.operation === 'deposit' ? null : (payload.recipient ?? null),
            maxFeeStroops,
            paymentApprovalId: payload.paymentApprovalId,
            economicsDigestHex: paymentIntent.economicsDigestHex ?? null,
            registerNoteKeyHex: null,
            registerEncryptionKeyHex: null,
          },
          paymentIntent,
        },
        sender,
        deps.keyManager,
      );
    }
    if (!paymentsAvailable) {
      throw Object.assign(new Error('Private payments are not available yet.'), {
        name: 'PAYMENTS_UNAVAILABLE',
        code: 'PAYMENTS_UNAVAILABLE',
      });
    }
    assertSppOperatorApprovalTestnetOnly(Networks.TESTNET);
    await hydrateSppTestnetPaymentsOptIn();
    await hydrateSppActiveDeploymentPin();
    const { address } = await resolveActiveStellarAddress(deps.keyManager);
    if (
      !isSppTestnetBroadcastAuthorized()
      && !isSppBroadcastOpenForTarget(astrymTestnetPinInputForPool(payload.poolContract))
    ) {
      revokeSppSignApprovals(address);
      throw Object.assign(
        new Error(
          'SPP_BROADCAST_AWAITING_APPROVAL: private payment is disabled. No approval was minted.',
        ),
        { name: 'BROADCAST_AWAITING_APPROVAL', code: 'BROADCAST_AWAITING_APPROVAL' },
      );
    }
    if (!payload.operatorApprovalId) {
      throw Object.assign(
        new Error('SPP_OPERATOR_APPROVAL_REQUIRED: private payment requires a single-use Testnet operator approval.'),
        { name: 'UNAUTHORIZED', code: 'BROADCAST_AWAITING_APPROVAL' },
      );
    }
    if (isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(payload.poolContract))) {
      assertSppTestnetPaymentAmountBound(payload.operation, payload.amountStroops);
    } else {
      // Non-Astrym pools stay fail-closed until a quote binds recipient and fee.
      assertSppPoolPaymentEconomicsBound(payload.operation);
    }
    const maxFeeStroops = payload.maxFeeStroops ?? maxFeeStroopsForOperation(payload.operation);
    const tokenContractId = tokenContractIdForEnabledPool(
      resolveSppContractConfigForPool(payload.poolContract),
      payload.poolContract,
    );
    mintSppSignApproval({
      operation: payload.operation,
      amountStroops: payload.amountStroops,
      recipient: payload.operation === 'deposit' ? null : (payload.recipient ?? null),
      networkPassphrase: Networks.TESTNET,
      poolContractId: payload.poolContract,
      registryContractId: null,
      tokenContractId,
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
      registerNoteKeyProofHex: null,
      registerEncryptionKeySignatureHex: null,
      registerOwnerSignatureHex: null,
      maxFeeStroops,
      minResourceFeeStroops: null,
      account: address,
      exactMessage: null,
    });
    const ctrl = getNymRuntimeController();
    const snap = ctrl.getSnapshot();
    const rpcUrl = payload.rpcUrl ?? STELLAR_SOROBAN_TESTNET_RPC;
    const request: {
      operation: typeof payload.operation;
      poolContract: string;
      amountStroops: string;
      recipient?: string;
    } = {
      operation: payload.operation,
      poolContract: payload.poolContract,
      amountStroops: payload.amountStroops,
    };
    if (payload.recipient) request.recipient = payload.recipient;

    const gate = {
      mode: snap.mode,
      connected: snap.connected,
      selected: payload.enabled,
    };

    // Prefer an explicitly registered local/test pool; otherwise proxy only when
    // the host announced write_pool_ready (RO session alone cannot execute).
    let pool = getSppPrivatePool();
    if (!pool) {
      const host = getSppHostLifecycle();
      if (host.state === 'write_pool_ready') {
        pool = createSppHostPoolProxy({
          rpcUrl,
          nymMode: snap.mode,
          nymConnected: snap.connected,
          poolContract: payload.poolContract,
          send: createChromeRuntimeSppHostSender(),
          ...(payload.signingAccount ? { signingAccount: payload.signingAccount } : {}),
          ...(payload.freshSequence ? { freshSequence: payload.freshSequence } : {}),
          ...(payload.nextFreshSequence
            ? { nextFreshSequence: payload.nextFreshSequence }
            : {}),
          operationFingerprint: payload.authorizationFingerprint,
        });
      }
    }

    const payment = await executeSppPrivatePayment({
      gate,
      request,
      rpcUrl,
      nymFetch: ctrl.getStellarFetch(),
      pool,
      preferInjectedTransport: true,
      authorizationFingerprint: payload.authorizationFingerprint,
      maxFeeStroops,
      confirmTransaction: (hash) =>
        readAllowlistedGetTransactionStatus(hash, ctrl.getStellarFetch(), rpcUrl),
    });
    return {
      operation: payment.operation,
      txHash: payment.txHash,
      txHashes: [...payment.txHashes],
      rpcRoutedViaNym: payment.rpcRoutedViaNym,
      confirmation: payment.confirmation,
    };
  };
}

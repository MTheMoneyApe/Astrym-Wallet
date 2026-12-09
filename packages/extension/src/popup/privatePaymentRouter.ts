/**
 * UI router for Stellar Private Payments inside Send.
 * Maps protocol outcomes to explicit wallet states; never falls back to public send.
 */

import type { SppPrivateOperation } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';

export type PrivatePaymentUiStatus =
  | 'idle'
  | 'initializing'
  | 'ready'
  | 'insufficient_balance'
  | 'awaiting_authorization'
  | 'sending'
  | 'sent'
  | 'submitted'
  | 'confirmed'
  | 'failed'
  | 'unknown';

export type PrivatePaymentRouteInput = {
  nymConnected: boolean;
  nymMode: 'direct' | 'nym';
  sppSelected: boolean;
  preparePhase: string;
  operation: SppPrivateOperation;
  hasDestination: boolean;
  hasAmount: boolean;
  authorized: boolean;
  inFlight: boolean;
  lastTxHash: string | null;
  /** Every hash from one execute. More than one is an ambiguous submission. */
  lastTxHashes?: readonly string[] | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  /**
   * Ledger outcome of lastTxHash. A hash alone stays submitted until
   * getTransaction reports SUCCESS.
   */
  ledgerConfirmation?: 'submitted' | 'confirmed' | 'failed' | null;
};

export type PrivatePaymentRoute = {
  status: PrivatePaymentUiStatus;
  canAuthorize: boolean;
  canSubmit: boolean;
  /** True when UI must not offer a silent clearnet retry for this failure. */
  blockPublicFallback: boolean;
  message: string;
};

export function routePrivatePayment(input: PrivatePaymentRouteInput): PrivatePaymentRoute {
  const blockPublicFallback = true;

  if (!(input.nymMode === 'nym' && input.nymConnected && input.sppSelected)) {
    return {
      status: 'idle',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: 'Connect Nym and turn on private payments to continue.',
    };
  }

  if (input.preparePhase === 'failed') {
    return {
      status: 'failed',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: input.lastErrorMessage ?? 'SPP preparation failed. It will not be sent over clearnet.',
    };
  }

  if (
    input.preparePhase === 'missing_configuration' ||
    input.preparePhase === 'missing_proving_keys' ||
    input.preparePhase === 'awaiting_pool_config'
  ) {
    return {
      status: 'failed',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message:
        input.preparePhase === 'missing_proving_keys'
          ? 'Packaged proving keys are missing. There is no write path without them.'
          : input.preparePhase === 'missing_configuration'
            ? 'A verified ContractConfig (deployments.json) is missing. Addresses are not invented.'
            : 'A valid pool contract C… is missing from the configuration.',
    };
  }

  if (input.preparePhase === 'read_only') {
    return {
      status: 'initializing',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: 'SPP session is read-only. The write pool is not ready yet.',
    };
  }

  if (input.preparePhase !== 'ready') {
    return {
      status: 'initializing',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: 'Preparing Stellar Private Payments in the background…',
    };
  }

  if (
    input.lastErrorCode === 'unknown' ||
    input.lastErrorCode === 'SUBMISSION_UNKNOWN' ||
    (input.lastTxHashes?.length ?? 0) > 1
  ) {
    return {
      status: 'unknown',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message:
        input.lastErrorMessage ??
        'Unknown result. Check the transaction status before retrying.',
    };
  }

  if (input.lastTxHash && !input.inFlight && !input.lastErrorCode) {
    if (input.ledgerConfirmation === 'failed') {
      return {
        status: 'failed',
        canAuthorize: false,
        canSubmit: false,
        blockPublicFallback,
        message: 'Private payment failed on the ledger (getTransaction FAILED).',
      };
    }
    const confirmed = input.ledgerConfirmation === 'confirmed';
    return {
      status: confirmed ? 'confirmed' : 'submitted',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: confirmed
        ? 'Private payment confirmed on the ledger (getTransaction SUCCESS).'
        : 'Private payment submitted. It stays submitted until getTransaction SUCCESS.',
    };
  }

  if (input.inFlight) {
    return {
      status: input.authorized ? 'sending' : 'awaiting_authorization',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: input.authorized
        ? 'Sending over Nym (Soroban). No fallback to public Horizon.'
        : 'Waiting for authorization…',
    };
  }

  if (input.lastErrorCode) {
    const insufficient =
      /insufficient|saldo/i.test(input.lastErrorMessage ?? '') ||
      input.lastErrorCode === 'INSUFFICIENT_BALANCE';
    return {
      status: insufficient ? 'insufficient_balance' : 'failed',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message:
        input.lastErrorMessage ??
        'The private payment failed. It will not automatically become a public payment.',
    };
  }

  const needsRecipient = input.operation === 'transfer' || input.operation === 'withdraw';
  const formOk =
    input.hasAmount && (!needsRecipient || input.hasDestination || input.operation === 'withdraw');

  if (!formOk) {
    return {
      status: 'ready',
      canAuthorize: false,
      canSubmit: false,
      blockPublicFallback,
      message: 'Enter an amount and, if needed, a recipient.',
    };
  }

  if (!input.authorized) {
    return {
      status: 'awaiting_authorization',
      canAuthorize: true,
      canSubmit: false,
      blockPublicFallback,
      message: 'Review and authorize the private funds movement.',
    };
  }

  return {
    status: 'ready',
    canAuthorize: false,
    canSubmit: true,
    blockPublicFallback,
    message: 'Authorized. Confirm to run the private payment.',
  };
}

/**
 * Plain-language copy for the Private Balance panel.
 * Maps router states, setup phases, and known error codes to i18n keys.
 * User-facing strings stay free of protocol jargon.
 */

import type { SppPrivateOperation } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import type { PrivatePaymentUiStatus } from '../popup/privatePaymentRouter.js';

export type PrivateBalanceReadiness = 'setting_up' | 'ready' | 'unavailable';

export type PrivateBalanceCopy = {
  key: string;
  vars?: Record<string, string | number>;
};

const JARGON = /ZK|XDR|Soroban|stroops|ASP|relayer|prover|WASM|KDF|nullifier|UTXO|Merkle|pool contract/i;

/** Stellar Testnet passphrase. Any other value fails closed. */
export const STELLAR_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export function resolveSppPanelNetwork(passphrase: string | null | undefined): 'testnet' | '' {
  return passphrase === STELLAR_TESTNET_PASSPHRASE ? 'testnet' : '';
}

export function privateBalanceActionLabel(operation: SppPrivateOperation): string {
  switch (operation) {
    case 'deposit':
      return 'Add to private';
    case 'transfer':
      return 'Send privately';
    case 'withdraw':
      return 'Withdraw';
    default: {
      const unexpected: never = operation;
      return unexpected;
    }
  }
}

export function privateBalanceReadiness(input: {
  preparePhase: string;
  nymConnected: boolean;
}): PrivateBalanceReadiness {
  if (!input.nymConnected) return 'unavailable';
  if (input.preparePhase === 'ready') return 'ready';
  if (
    input.preparePhase === 'failed' ||
    input.preparePhase === 'missing_configuration' ||
    input.preparePhase === 'missing_proving_keys' ||
    input.preparePhase === 'awaiting_pool_config'
  ) {
    return 'unavailable';
  }
  return 'setting_up';
}

export function privateBalanceReadinessLabel(readiness: PrivateBalanceReadiness): string {
  switch (readiness) {
    case 'setting_up':
      return 'Setting up privacy…';
    case 'ready':
      return 'Ready';
    case 'unavailable':
      return 'Unavailable';
    default: {
      const unexpected: never = readiness;
      return unexpected;
    }
  }
}

export function privateBalanceRouteCopy(status: PrivatePaymentUiStatus): PrivateBalanceCopy {
  switch (status) {
    case 'idle':
      return { key: 'Connect Nym to use your private balance.' };
    case 'initializing':
      return { key: 'Setting up privacy…' };
    case 'ready':
      return { key: 'Ready' };
    case 'insufficient_balance':
      return { key: 'There is not enough private balance for this send.' };
    case 'awaiting_authorization':
      return { key: 'Review this private payment before it is sent.' };
    case 'sending':
      return { key: 'Sending privately…' };
    case 'sent':
      return { key: 'Sent. Waiting for confirmation.' };
    case 'submitted':
      return { key: 'Sent. Waiting for confirmation.' };
    case 'confirmed':
      return { key: 'Confirmed.' };
    case 'failed':
      return { key: 'Could not complete this private payment. Try again.' };
    case 'unknown':
      return { key: 'Check the result before trying again.' };
    default: {
      const unexpected: never = status;
      return unexpected;
    }
  }
}

export function privateBalanceErrorCopy(code: string | null | undefined): PrivateBalanceCopy {
  switch (code) {
    case 'PAYMENTS_UNAVAILABLE':
    case 'SPP_POOL_ECONOMICS_NOT_VERIFIED':
    case 'BROADCAST_AWAITING_APPROVAL':
      return { key: 'Private payments are not available yet.' };
    case 'INSUFFICIENT_BALANCE':
      return { key: 'There is not enough private balance for this send.' };
    case 'NYM_REQUIRED':
    case 'NOT_SELECTED':
      return { key: 'Connect Nym to use your private balance.' };
    case 'SESSION_NOT_READY':
    case 'NOT_READY':
      return { key: 'Finish setting up privacy before continuing.' };
    case 'SUBMISSION_UNKNOWN':
    case 'unknown':
      return { key: 'Check the result before trying again.' };
    case 'UNLOCK_CANCELLED':
    case 'unlock-cancelled':
      return { key: 'Storage approval was cancelled. You can try again.' };
    case 'INVALID_REQUEST':
      return { key: 'Enter a valid amount and recipient.' };
    case 'HOST_UNAVAILABLE':
    case 'RPC_FAILED':
    case 'EXECUTION_FAILED':
    case 'UNAUTHORIZED':
    case 'DUPLICATE_EXECUTION':
      return { key: 'Could not complete this private payment. Try again.' };
    case null:
    case undefined:
    case '':
      return { key: 'Could not complete this private payment. Try again.' };
    default:
      return { key: 'Could not complete this private payment. Try again.' };
  }
}

export function privateBalanceStatusCopy(input: {
  routeStatus: PrivatePaymentUiStatus;
  preparePhase: string;
  nymConnected: boolean;
  errorCode?: string | null;
}): PrivateBalanceCopy {
  if (input.errorCode) return privateBalanceErrorCopy(input.errorCode);
  const readiness = privateBalanceReadiness({
    preparePhase: input.preparePhase,
    nymConnected: input.nymConnected,
  });
  if (readiness !== 'ready') return { key: privateBalanceReadinessLabel(readiness) };
  return privateBalanceRouteCopy(input.routeStatus);
}

export function formatPrivateBalanceXlm(stroops: string | null | undefined): string {
  if (!stroops) return '—';
  try {
    const n = BigInt(stroops);
    const whole = n / 10_000_000n;
    const frac = (n % 10_000_000n).toString().padStart(7, '0').replace(/0+$/, '');
    return frac.length > 0 ? `${whole.toString()}.${frac} XLM` : `${whole.toString()} XLM`;
  } catch {
    return '—';
  }
}

/** All user-facing English keys this helper can emit. Used by copy-hygiene tests. */
export function privateBalanceCopyKeys(): string[] {
  const keys = [
    privateBalanceActionLabel('deposit'),
    privateBalanceActionLabel('transfer'),
    privateBalanceActionLabel('withdraw'),
    privateBalanceReadinessLabel('setting_up'),
    privateBalanceReadinessLabel('ready'),
    privateBalanceReadinessLabel('unavailable'),
    'Private balance',
    'No private balance yet.',
    'Reading private balance…',
    ...([
      'idle',
      'initializing',
      'ready',
      'insufficient_balance',
      'awaiting_authorization',
      'sending',
      'sent',
      'submitted',
      'confirmed',
      'failed',
      'unknown',
    ] as const).map((status) => privateBalanceRouteCopy(status).key),
    privateBalanceErrorCopy('PAYMENTS_UNAVAILABLE').key,
    privateBalanceErrorCopy('INSUFFICIENT_BALANCE').key,
    privateBalanceErrorCopy('NYM_REQUIRED').key,
    privateBalanceErrorCopy('SESSION_NOT_READY').key,
    privateBalanceErrorCopy('SUBMISSION_UNKNOWN').key,
    privateBalanceErrorCopy('UNLOCK_CANCELLED').key,
    privateBalanceErrorCopy('INVALID_REQUEST').key,
    privateBalanceErrorCopy('RPC_FAILED').key,
    privateBalanceErrorCopy(null).key,
  ];
  return keys;
}

export function privateBalanceCopyContainsJargon(text: string): boolean {
  return JARGON.test(text);
}

/**
 * Private send form embedded in Send.
 * Payments stay off until the economics binding ships. The submit path is
 * wired so that flag can turn the action on without a dead-end error.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { StrKey } from '@solanym/wallet-core';
import { privatePaymentFingerprint } from '@solanym/wallet-core/src/stellar/spp/sppExecutionGuard.js';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  xlmToStroops,
  type SppPrivateOperation,
} from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../shared/sppPrivatePayments.js';
import {
  explainSppStatus,
  sppSendSteps,
  sppStatusLooksCancelled,
} from '../shared/sppStatusText.js';
import { sendIpcMessage } from './ipc.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';
import { SppTransferCheck } from './SppTransferCheck.js';
import { routePrivatePayment } from './privatePaymentRouter.js';

const OPERATIONS: readonly SppPrivateOperation[] = ['deposit', 'transfer', 'withdraw'];

export { SPP_PRIVATE_PAYMENTS_AVAILABLE };

function operationLabel(operation: SppPrivateOperation): string {
  switch (operation) {
    case 'deposit':
      return 'Deposit to the pool';
    case 'transfer':
      return 'Transfer privately';
    case 'withdraw':
      return 'Withdraw from the pool';
    default: {
      const unexpected: never = operation;
      return unexpected;
    }
  }
}

function errorCodeOf(cause: unknown): string | null {
  if (typeof cause !== 'object' || cause === null) return null;
  if ('code' in cause && typeof cause.code === 'string' && cause.code.length > 0) return cause.code;
  if (cause instanceof Error && cause.name !== 'Error') return cause.name;
  return null;
}

export type SppPrivateSendProps = {
  senderAddress?: string;
  poolContract: string;
  preparePhase: string;
  prepareMessage?: string | null;
  prepareUpdatedAt?: number | null;
  nymConnected: boolean;
  destination?: string;
  amount?: string;
  onDestinationChange?: (value: string) => void;
  onAmountChange?: (value: string) => void;
  /**
   * Vitest only. Production builds ignore this and use SPP_PRIVATE_PAYMENTS_AVAILABLE.
   */
  paymentsAvailable?: boolean;
  onRetryPrepare?: () => void;
};

export function SppPrivateSend({
  senderAddress,
  poolContract,
  preparePhase,
  prepareMessage = null,
  prepareUpdatedAt = null,
  nymConnected,
  destination = '',
  amount = '',
  onDestinationChange,
  onAmountChange,
  paymentsAvailable: paymentsAvailableProp,
  onRetryPrepare,
}: SppPrivateSendProps) {
  useI18n();
  const paymentsAvailable = import.meta.env['MODE'] === 'test'
    ? (paymentsAvailableProp ?? SPP_PRIVATE_PAYMENTS_AVAILABLE)
    : SPP_PRIVATE_PAYMENTS_AVAILABLE;
  const [operation, setOperation] = useState<SppPrivateOperation>('transfer');
  const [localAmount, setLocalAmount] = useState(amount);
  const [localRecipient, setLocalRecipient] = useState(destination);
  const [authorized, setAuthorized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [txHashes, setTxHashes] = useState<readonly string[] | null>(null);
  const [ledgerConfirmation, setLedgerConfirmation] = useState<'submitted' | 'confirmed' | 'failed' | null>(null);
  const [busy, setBusy] = useState(false);
  const [proveStartedAt, setProveStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const checking = !paymentsAvailable && nymConnected && preparePhase === 'ready' && !!senderAddress;
  const amountValue = onAmountChange ? amount : localAmount;
  const recipientValue = onDestinationChange ? destination : localRecipient;
  const steps = sppSendSteps({ preparePhase, proving: busy });
  const spinning = steps.preparing === 'current' || steps.proving === 'current';

  useEffect(() => {
    if (!spinning) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [spinning]);

  const route = useMemo(
    () =>
      routePrivatePayment({
        nymConnected,
        nymMode: nymConnected ? 'nym' : 'direct',
        sppSelected: true,
        preparePhase,
        operation,
        hasDestination: recipientValue.trim().length > 0,
        hasAmount: amountValue.trim().length > 0,
        authorized,
        inFlight: busy,
        lastTxHash: txHash,
        lastTxHashes: txHashes,
        lastErrorCode: errorCode,
        lastErrorMessage: error,
        ledgerConfirmation,
      }),
    [
      nymConnected,
      preparePhase,
      operation,
      recipientValue,
      amountValue,
      authorized,
      busy,
      txHash,
      txHashes,
      errorCode,
      error,
      ledgerConfirmation,
    ],
  );

  const status = useMemo(() => {
    if (error || preparePhase === 'failed') {
      return explainSppStatus(error ?? prepareMessage ?? route.message, errorCode);
    }
    if (preparePhase !== 'ready') return explainSppStatus(prepareMessage ?? route.message, null);
    if (!paymentsAvailable) return explainSppStatus(null, 'SPP_POOL_ECONOMICS_NOT_VERIFIED');
    return explainSppStatus(route.message, errorCode);
  }, [error, errorCode, paymentsAvailable, prepareMessage, preparePhase, route.message]);

  const showRetry =
    (preparePhase === 'failed' && !/^SPPMSG:(WEB_ORIGIN|LOCKS_REQUIRED|STORAGE_OWNER|BRIDGE_UNAVAILABLE)$/.test(prepareMessage ?? '')) ||
    sppStatusLooksCancelled(prepareMessage, errorCode) ||
    sppStatusLooksCancelled(error, errorCode);

  const elapsedAnchor = steps.proving === 'current' ? proveStartedAt : prepareUpdatedAt;
  const elapsedSeconds = elapsedAnchor == null ? null : Math.max(0, Math.floor((now - elapsedAnchor) / 1000));

  const clearOutcome = () => {
    setAuthorized(false);
    setError(null);
    setErrorCode(null);
    setTxHash(null);
    setTxHashes(null);
    setLedgerConfirmation(null);
  };

  const validate = (): boolean => {
    if (!StrKey.isValidContract(poolContract.trim())) {
      setError('Set a valid pool contract C… in Settings.');
      setErrorCode('INVALID_REQUEST');
      return false;
    }
    try {
      xlmToStroops(amountValue);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invalid amount');
      setErrorCode(errorCodeOf(cause) ?? 'INVALID_REQUEST');
      return false;
    }
    if (operation === 'transfer' && !StrKey.isValidEd25519PublicKey(recipientValue.trim())) {
      setError('A private transfer needs a recipient G…');
      setErrorCode('INVALID_REQUEST');
      return false;
    }
    return true;
  };

  const runPayment = async () => {
    const amountStroops = xlmToStroops(amountValue);
    const recipient = operation === 'deposit' ? undefined : recipientValue.trim() || undefined;
    setBusy(true);
    setProveStartedAt(Date.now());
    try {
      const result = await sendIpcMessage('SPP_PRIVATE_PAYMENT', {
        enabled: true,
        operation,
        poolContract: poolContract.trim(),
        amountStroops,
        ...(recipient ? { recipient } : {}),
        authorizationFingerprint: privatePaymentFingerprint({
          operation,
          poolContract: poolContract.trim(),
          amountStroops,
          recipient: recipient ?? null,
        }),
        maxFeeStroops: maxFeeStroopsForOperation(operation),
      });
      const hashes = result.txHashes ?? (result.txHash ? [result.txHash] : []);
      setTxHashes(hashes);
      const confirmation = result.confirmation;
      if (confirmation === 'unknown' || hashes.length !== 1) {
        setTxHash(null);
        setLedgerConfirmation(null);
        setErrorCode(hashes.length > 1 ? 'SUBMISSION_UNKNOWN' : 'unknown');
        setError('Check the private send page before trying again.');
        return;
      }
      setError(null);
      setErrorCode(null);
      switch (confirmation) {
        case 'submitted':
        case 'confirmed':
          setTxHash(result.txHash);
          setLedgerConfirmation(confirmation);
          break;
        case 'failed':
          setTxHash(result.txHash);
          setLedgerConfirmation(confirmation);
          break;
        default: {
          const unexpected: never = confirmation;
          setLedgerConfirmation(unexpected);
        }
      }
    } catch (cause) {
      setTxHash(null);
      setTxHashes(null);
      setLedgerConfirmation(null);
      setErrorCode(errorCodeOf(cause));
      setError(cause instanceof Error ? cause.message : 'Private send could not continue. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    if (!paymentsAvailable || busy) return;
    setError(null);
    setErrorCode(null);
    setTxHash(null);
    setTxHashes(null);
    setLedgerConfirmation(null);
    if (!validate()) return;
    if (!authorized) {
      setAuthorized(true);
      return;
    }
    void runPayment();
  };

  return (
    <section className="card spp-stack" data-testid="spp-private-send" data-spp-payments={paymentsAvailable ? 'ready' : 'soon'}>
      <p className="text-secondary spp-note">
        {t('Private send moves funds without a public Horizon payment. A failure stays private.')}
      </p>
      <ol className="spp-stepper" data-testid="spp-phase-stepper">
        <li data-step="preparing" data-state={steps.preparing} aria-current={steps.preparing === 'current' ? 'step' : undefined}>
          {t('Preparing')}
        </li>
        <li data-step="proving" data-state={steps.proving} aria-current={steps.proving === 'current' ? 'step' : undefined}>
          {t('Generating proof')}
        </li>
        <li data-step="ready" data-state={steps.ready} aria-current={steps.ready === 'current' ? 'step' : undefined}>
          {t('Ready')}
        </li>
      </ol>
      {spinning ? (
        <div className="spp-progress" data-testid="spp-progress" aria-live="polite">
          <span className="spp-spinner" data-testid="spp-spinner" role="status" aria-label={t(steps.proving === 'current' ? 'Generating proof…' : 'Preparing private send…')} />
          <span>
            {t(steps.proving === 'current' ? 'Generating proof…' : 'Preparing private send…')}
            {elapsedSeconds != null ? ` ${t('{seconds}s', { seconds: elapsedSeconds })}` : ''}
          </span>
        </div>
      ) : null}
      <p data-testid="spp-private-route-status" data-status={route.status} className="spp-status">
        {t(status.key, status.vars)}
      </p>
      {!paymentsAvailable && preparePhase === 'ready' ? (
        <p className="spp-notice" data-testid="spp-payments-soon" role="status">
          {t('Private payments are not available yet.')}
        </p>
      ) : null}
      {paymentsAvailable && authorized && !busy ? (
        <div className="card spp-summary" data-testid="spp-private-auth-summary">
          <strong>{t('Review this private send')}</strong>
          <span>{t('Operation: {value}', { value: t(operationLabel(operation)) })}</span>
          <span className="address-wrap">{t('Pool: {value}', { value: poolContract })}</span>
          <span>{t('Amount: {value} XLM', { value: amountValue })}</span>
          {operation !== 'deposit' ? (
            <span className="address-wrap">{t('Recipient: {value}', { value: recipientValue || t('(active account)') })}</span>
          ) : null}
          <details>
            <summary>{t('Details')}</summary>
            <span className="text-secondary spp-fine">
              {t('Network fee cap: {value}', { value: maxFeeStroopsForOperation(operation) })}
            </span>
          </details>
        </div>
      ) : null}
      <label className="spp-field">
        {t('Operation')}
        <select
          className="input-field"
          value={operation}
          data-testid="spp-private-operation"
          disabled={!paymentsAvailable || busy || route.status === 'confirmed' || route.status === 'submitted' || route.status === 'unknown'}
          onChange={(event) => {
            setOperation(event.target.value as SppPrivateOperation);
            clearOutcome();
          }}
        >
          {OPERATIONS.map((item) => (
            <option key={item} value={item}>{t(operationLabel(item))}</option>
          ))}
        </select>
      </label>
      <label className="spp-field">
        {t('Amount (XLM)')}
        <input
          className="input-field"
          value={amountValue}
          disabled={(!paymentsAvailable && !checking) || busy}
          onChange={(event) => {
            const next = event.target.value;
            if (onAmountChange) onAmountChange(next);
            else setLocalAmount(next);
            setAuthorized(false);
          }}
        />
      </label>
      {operation !== 'deposit' ? (
        <label className="spp-field">
          {t('Recipient G…')}
          <input
            className="input-field address-wrap"
            value={recipientValue}
            disabled={(!paymentsAvailable && !checking) || busy}
            onChange={(event) => {
              const next = event.target.value;
              if (onDestinationChange) onDestinationChange(next);
              else setLocalRecipient(next);
              setAuthorized(false);
            }}
          />
        </label>
      ) : null}
      {checking && senderAddress ? (
        <SppTransferCheck
          key={JSON.stringify([senderAddress, poolContract, amountValue, recipientValue])}
          sender={senderAddress}
          pool={poolContract}
          amount={amountValue}
          recipient={recipientValue.trim()}
        />
      ) : null}
      {error ? (
        <p className="error-text" role="alert" data-testid="spp-private-error">
          {t(explainSppStatus(error, errorCode).key, explainSppStatus(error, errorCode).vars)}
        </p>
      ) : null}
      {txHash ? <p className="tx-hash" data-testid="spp-private-tx">{t('Submitted. Reference: {value}', { value: txHash })}</p> : null}
      {route.status === 'unknown' ? (
        <p className="text-secondary spp-fine">
          {t('Do not retry yet: check the hash or status in the explorer or the SPP host.')}
        </p>
      ) : null}
      {showRetry ? (
        <button
          type="button"
          className="btn-secondary"
          data-testid="spp-retry-prepare"
          onClick={() => onRetryPrepare?.()}
        >
          {t('Retry preparation')}
        </button>
      ) : null}
      {!checking && <button
        type="button"
        className="btn-primary"
        data-testid="spp-private-submit"
        disabled={
          !paymentsAvailable ||
          busy ||
          route.status === 'initializing' ||
          route.status === 'confirmed' ||
          route.status === 'submitted' ||
          route.status === 'unknown' ||
          (!route.canAuthorize && !route.canSubmit && route.status !== 'awaiting_authorization')
        }
        onClick={submit}
      >
        {!paymentsAvailable
          ? t('Coming soon')
          : busy
            ? t('Generating proof…')
            : !authorized
              ? t('Review private send')
              : t('Send privately')}
      </button>}
    </section>
  );
}

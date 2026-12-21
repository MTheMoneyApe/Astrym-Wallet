/**
 * Private send form embedded in Send.
 * Default gates stay off: submit stays fail-closed with a clear notice.
 * When a Testnet confirmation is requested, the UI mints E2/E3 approvals
 * and then calls the private-payment handler. Nothing is signed or broadcast
 * while the default gates remain off.
 */

import React, { useEffect, useMemo, useState } from 'react';
import { StrKey } from '@solanym/wallet-core';
import { privatePaymentFingerprint } from '@solanym/wallet-core/src/stellar/spp/sppExecutionGuard.js';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  xlmToStroops,
  type SppPrivateOperation,
} from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { tokenContractIdForEnabledPool } from '@solanym/wallet-core/src/stellar/spp/sppContractConfig.js';
import { getNethermindPublicTestnetContractConfig } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import type { SppSignIntent } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../shared/sppPrivatePayments.js';
import { privateBalanceActionLabel } from '../shared/privateBalanceCopy.js';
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
import { useSppSubmissionReconcile } from './useSppSubmissionReconcile.js';

const OPERATIONS: readonly SppPrivateOperation[] = ['deposit', 'transfer', 'withdraw'];
const STELLAR_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export { SPP_PRIVATE_PAYMENTS_AVAILABLE };

function operationLabel(operation: SppPrivateOperation): string {
  return privateBalanceActionLabel(operation);
}

function errorCodeOf(cause: unknown): string | null {
  if (typeof cause !== 'object' || cause === null) return null;
  if ('code' in cause && typeof cause.code === 'string' && cause.code.length > 0) return cause.code;
  if (cause instanceof Error && cause.name !== 'Error') return cause.name;
  return null;
}

function paymentIntentOf(input: {
  operation: SppPrivateOperation;
  amountStroops: string;
  recipient: string | null;
  poolContract: string;
  account: string;
}): SppSignIntent {
  const config = getNethermindPublicTestnetContractConfig();
  return {
    operation: input.operation,
    amountStroops: input.amountStroops,
    recipient: input.recipient,
    networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
    poolContractId: input.poolContract,
    registryContractId: null,
    tokenContractId: input.operation === 'deposit'
      ? tokenContractIdForEnabledPool(config, input.poolContract)
      : null,
    registerNoteKeyHex: null,
    registerEncryptionKeyHex: null,
    registerNoteKeyProofHex: null,
    registerEncryptionKeySignatureHex: null,
    registerOwnerSignatureHex: null,
    maxFeeStroops: maxFeeStroopsForOperation(input.operation),
    minResourceFeeStroops: null,
    account: input.account,
    exactMessage: null,
    economics: null,
  };
}

function shortSppId(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 4)}…${trimmed.slice(-4)}`;
}

function formatSppFingerprint(fingerprint: string): string {
  const [operation, pool, amount, recipient] = fingerprint.split('|');
  if (!operation || !pool || !amount) return fingerprint.slice(0, 16);
  const parts = [operation, shortSppId(pool), amount];
  if (recipient) parts.push(shortSppId(recipient));
  return parts.join(' · ');
}

function reconcileLabel(
  confirmation: 'confirmed' | 'failed' | 'unknown',
  pending: boolean,
  locked: boolean,
): string {
  if (pending || locked) return 'Pending';
  switch (confirmation) {
    case 'confirmed':
      return 'Confirmed';
    case 'failed':
      return 'Failed';
    case 'unknown':
      return 'Unknown';
    default: {
      const unexpected: never = confirmation;
      return unexpected;
    }
  }
}

export type SppPrivateSendProps = {
  senderAddress?: string;
  poolContract: string;
  preparePhase: string;
  prepareGeneration?: number;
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
  /** Optional controlled operation from PrivateBalancePanel. */
  operation?: SppPrivateOperation;
  initialOperation?: SppPrivateOperation;
  onOperationChange?: (operation: SppPrivateOperation) => void;
  onBusyChange?: (busy: boolean) => void;
};

export function SppPrivateSend({
  senderAddress,
  poolContract,
  preparePhase,
  prepareGeneration = 0,
  prepareMessage = null,
  prepareUpdatedAt = null,
  nymConnected,
  destination = '',
  amount = '',
  onDestinationChange,
  onAmountChange,
  paymentsAvailable: paymentsAvailableProp,
  onRetryPrepare,
  operation: operationProp,
  initialOperation,
  onOperationChange,
  onBusyChange,
}: SppPrivateSendProps) {
  useI18n();
  const paymentsAvailable = import.meta.env['MODE'] === 'test'
    ? (paymentsAvailableProp ?? SPP_PRIVATE_PAYMENTS_AVAILABLE)
    : SPP_PRIVATE_PAYMENTS_AVAILABLE;
  const reconcile = useSppSubmissionReconcile();
  const [uncontrolledOperation, setUncontrolledOperation] = useState<SppPrivateOperation>(
    initialOperation ?? 'transfer',
  );
  const operation = operationProp ?? uncontrolledOperation;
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
  const [gateNotice, setGateNotice] = useState(false);

  const checking = !paymentsAvailable && nymConnected && preparePhase === 'ready' && !!senderAddress;
  const amountValue = onAmountChange ? amount : localAmount;
  const recipientValue = onDestinationChange ? destination : localRecipient;
  const reconciling = reconcile.reconciling;
  const inFlight = busy || reconciling;

  useEffect(() => {
    onBusyChange?.(inFlight);
  }, [inFlight, onBusyChange]);
  const steps = sppSendSteps({ preparePhase, proving: busy });
  const spinning = steps.preparing === 'current' || steps.proving === 'current' || reconciling;

  useEffect(() => {
    if (!spinning) return;
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [spinning]);

  useEffect(() => {
    setAuthorized(false);
    setGateNotice(false);
  }, [senderAddress, poolContract, prepareGeneration, nymConnected]);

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
        inFlight,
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
      inFlight,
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
    if (reconciling) return { key: 'Checking private send status…', vars: undefined };
    return explainSppStatus(route.message, errorCode);
  }, [error, errorCode, paymentsAvailable, prepareMessage, preparePhase, reconciling, route.message]);

  const showRetry =
    (preparePhase === 'failed' && !/^SPPMSG:(WEB_ORIGIN|LOCKS_REQUIRED|STORAGE_OWNER|BRIDGE_UNAVAILABLE)$/.test(prepareMessage ?? '')) ||
    sppStatusLooksCancelled(prepareMessage, errorCode) ||
    sppStatusLooksCancelled(error, errorCode);

  const elapsedAnchor = steps.proving === 'current' ? proveStartedAt : prepareUpdatedAt;
  const elapsedSeconds = elapsedAnchor == null ? null : Math.max(0, Math.floor((now - elapsedAnchor) / 1000));
  const retryableSubmission = reconcile.submissions.some((row) => row.confirmation === 'failed' && !row.pending);

  const clearOutcome = () => {
    setAuthorized(false);
    setError(null);
    setErrorCode(null);
    setTxHash(null);
    setTxHashes(null);
    setLedgerConfirmation(null);
    setGateNotice(false);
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
    const account = senderAddress?.trim() ?? '';
    if (!StrKey.isValidEd25519PublicKey(account) || prepareGeneration <= 0) {
      setError('Private send needs the active account and a ready Testnet session.');
      setErrorCode('INVALID_REQUEST');
      return;
    }
    setBusy(true);
    setProveStartedAt(Date.now());
    try {
      const intent = paymentIntentOf({
        operation,
        amountStroops,
        recipient: recipient ?? null,
        poolContract: poolContract.trim(),
        account,
      });
      const paymentApproval = await sendIpcMessage('SPP_MINT_PAYMENT_APPROVAL', {
        userConfirmed: true,
        prepareGeneration,
        intent,
      });
      const operatorApproval = await sendIpcMessage('SPP_MINT_OPERATOR_APPROVAL', {
        userConfirmed: true,
        prepareGeneration,
        action: operation,
        account,
        networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
        maxFeeStroops: maxFeeStroopsForOperation(operation),
        poolContractId: poolContract.trim(),
        amountStroops,
        recipient: recipient ?? null,
        paymentApprovalId: paymentApproval.approvalId,
        paymentIntent: intent,
      });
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
        operatorApprovalId: operatorApproval.approvalId,
        paymentApprovalId: paymentApproval.approvalId,
        prepareGeneration,
        paymentIntent: intent,
      });
      await reconcile.refresh();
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
    if (busy || reconciling) return;
    setError(null);
    setErrorCode(null);
    setTxHash(null);
    setTxHashes(null);
    setLedgerConfirmation(null);
    if (!paymentsAvailable) {
      setGateNotice(true);
      return;
    }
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
          <span className="spp-spinner" data-testid="spp-spinner" role="status" aria-label={t(busy ? 'Generating proof…' : reconciling ? 'Checking private send status…' : 'Preparing private send…')} />
          <span>
            {t(busy ? 'Generating proof…' : reconciling ? 'Checking private send status…' : 'Preparing private send…')}
            {elapsedSeconds != null ? ` ${t('{seconds}s', { seconds: elapsedSeconds })}` : ''}
          </span>
        </div>
      ) : null}
      <p data-testid="spp-private-route-status" data-status={route.status} className="spp-status">
        {t(status.key, status.vars)}
      </p>
      {!paymentsAvailable && preparePhase === 'ready' ? (
        <p className="spp-notice" data-testid="spp-payments-soon" role="status">
          {t('Private payments are not available yet. Nothing is signed or sent.')}
        </p>
      ) : null}
      {gateNotice && !paymentsAvailable ? (
        <p className="spp-notice" data-testid="spp-payments-blocked" role="status">
          {t('Private send is turned off. Nothing was signed or sent.')}
        </p>
      ) : null}
      {paymentsAvailable && authorized && !busy ? (
        <div className="card spp-summary" data-testid="spp-private-auth-summary">
          <strong>{t('Review this private send')}</strong>
          <span data-testid="spp-private-testnet-badge">{t('Testnet')}</span>
          <span>{t('Operation: {value}', { value: t(operationLabel(operation)) })}</span>
          <span className="address-wrap">{t('Pool: {value}', { value: poolContract })}</span>
          <span>{t('Amount: {value} XLM', { value: amountValue })}</span>
          <span>{t('Network fee cap: {value}', { value: maxFeeStroopsForOperation(operation) })}</span>
          {operation !== 'deposit' ? (
            <span className="address-wrap">{t('Recipient: {value}', { value: recipientValue || t('(active account)') })}</span>
          ) : null}
          <details>
            <summary>{t('Details')}</summary>
            <span className="text-secondary spp-fine">
              {t('This confirmation is for Testnet only. It does not turn private payments on.')}
            </span>
          </details>
        </div>
      ) : null}
      <div className="spp-reconcile" data-testid="spp-reconcile-status" data-reconciling={reconciling ? 'yes' : 'no'}>
        {reconciling ? (
          <p className="text-secondary spp-fine" role="status">{t('Checking private send status…')}</p>
        ) : null}
        {reconcile.failure ? (
          <p className="error-text" role="alert" data-testid="spp-reconcile-failure">
            {t('Could not check private send status. Try again.')}
          </p>
        ) : null}
        {reconcile.submissions.map((row) => (
          <p
            key={row.fingerprint}
            className="text-secondary spp-fine"
            data-testid="spp-reconcile-row"
            data-confirmation={row.confirmation}
            data-pending={row.pending ? 'yes' : 'no'}
          >
            {t('Private send {fingerprint}: {state}', {
              fingerprint: formatSppFingerprint(row.fingerprint),
              state: t(reconcileLabel(row.confirmation, row.pending, row.locked)),
            })}
          </p>
        ))}
        {retryableSubmission || reconcile.failure ? (
          <button
            type="button"
            className="btn-secondary"
            data-testid="spp-reconcile-retry"
            disabled={busy || reconciling}
            onClick={() => {
              void reconcile.refresh();
            }}
          >
            {t('Check status again')}
          </button>
        ) : null}
      </div>
      <label className="spp-field">
        {t('Operation')}
        <select
          className="input-field"
          value={operation}
          data-testid="spp-private-operation"
          disabled={!paymentsAvailable || busy || reconciling || route.status === 'confirmed' || route.status === 'submitted' || route.status === 'unknown'}
          onChange={(event) => {
            const next = event.target.value as SppPrivateOperation;
            if (operationProp === undefined) setUncontrolledOperation(next);
            onOperationChange?.(next);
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
          disabled={(!paymentsAvailable && !checking) || busy || reconciling}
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
            disabled={(!paymentsAvailable && !checking) || busy || reconciling}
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
          busy ||
          reconciling ||
          (paymentsAvailable && (
            route.status === 'initializing' ||
            route.status === 'confirmed' ||
            route.status === 'submitted' ||
            route.status === 'unknown' ||
            (!route.canAuthorize && !route.canSubmit && route.status !== 'awaiting_authorization')
          ))
        }
        onClick={submit}
      >
        {!paymentsAvailable
          ? t('Private send is unavailable')
          : busy
            ? t('Generating proof…')
            : reconciling
              ? t('Checking private send status…')
              : !authorized
                ? t('Review private send')
                : t('Confirm Testnet private send')}
      </button>}
    </section>
  );
}

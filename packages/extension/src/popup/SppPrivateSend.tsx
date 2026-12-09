/**
 * Private SPP form embedded in Send. Never falls back to public Horizon send.
 */

import React, { useMemo, useState } from 'react';
import { StrKey } from '@solanym/wallet-core';
import {
  xlmToStroops,
  type SppPrivateOperation,
} from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { routePrivatePayment } from './privatePaymentRouter.js';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';

const OPERATIONS: readonly SppPrivateOperation[] = ['deposit', 'transfer', 'withdraw'];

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

export type SppPrivateSendProps = {
  poolContract: string;
  preparePhase: string;
  nymConnected: boolean;
  destination?: string;
  amount?: string;
  onDestinationChange?: (value: string) => void;
  onAmountChange?: (value: string) => void;
};

export function SppPrivateSend({
  poolContract,
  preparePhase,
  nymConnected,
  destination = '',
  amount = '',
  onDestinationChange,
  onAmountChange,
}: SppPrivateSendProps) {
  useI18n();
  const [operation, setOperation] = useState<SppPrivateOperation>('transfer');
  const [localAmount, setLocalAmount] = useState(amount);
  const [localRecipient, setLocalRecipient] = useState(destination);
  const [authorized, setAuthorized] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const busy = false;

  const amountValue = onAmountChange ? amount : localAmount;
  const recipientValue = onDestinationChange ? destination : localRecipient;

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
        lastErrorCode: errorCode,
        lastErrorMessage: error,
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
      errorCode,
      error,
    ],
  );

  const submit = () => {
    setError(null);
    setErrorCode(null);
    setTxHash(null);
    if (!StrKey.isValidContract(poolContract.trim())) {
      setError('Set a valid pool contract C… in Settings.');
      setErrorCode('INVALID_REQUEST');
      return;
    }
    try {
      xlmToStroops(amountValue);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Invalid amount');
      setErrorCode('INVALID_REQUEST');
      return;
    }
    if (operation === 'transfer' && !StrKey.isValidEd25519PublicKey(recipientValue.trim())) {
      setError('A private transfer needs a recipient G…');
      setErrorCode('INVALID_REQUEST');
      return;
    }
    setAuthorized(false);
    setErrorCode('SPP_POOL_ECONOMICS_NOT_VERIFIED');
    setError(
      'BLOCKED SPP_POOL_ECONOMICS_NOT_VERIFIED: the amount and the tx.fee cap do not set public_amount = ext_amount - pool fee, the private recipient commitments, or the steps. No fee is estimated and no beneficiary is named. Approval is blocked.',
    );
  };

  return (
    <section className="card" style={{ display: 'grid', gap: 10 }} data-testid="spp-private-send">
      <p className="text-secondary" style={{ margin: 0, fontSize: '0.8rem' }}>
        {t('Private SPP payment. Soroban goes over Nym. A failure does not become a public Horizon send.')}
      </p>
      <p data-testid="spp-private-route-status" data-status={route.status} style={{ margin: 0, fontSize: '0.78rem' }}>
        {t('Status: {status} — {message}', { status: route.status, message: t(route.message) })}
      </p>
      {authorized && !busy ? (
        <div
          className="card"
          data-testid="spp-private-auth-summary"
          style={{ padding: 12, fontSize: '0.78rem', display: 'grid', gap: 6 }}
        >
          <strong>{t('Authorize exactly (Testnet):')}</strong>
          <span>{t('Operation: {value}', { value: t(operationLabel(operation)) })}</span>
          <span className="address-wrap">{t('Pool: {value}', { value: poolContract })}</span>
          <span>{t('Amount: {value} XLM', { value: amountValue })}</span>
          {operation !== 'deposit' ? (
            <span className="address-wrap">{t('Recipient: {value}', { value: recipientValue || t('(active account)') })}</span>
          ) : null}
          <span>
            {t('maxFee cap: {value} stroops (centralized policy, not unbounded)', { value: maxFeeStroopsForOperation(operation) })}
          </span>
          <span className="text-secondary" data-testid="spp-pool-economics">
            {t('BLOCKED. The cap is tx.fee, not the pool fee. public_amount = ext_amount - fee is not part of this approval. The pool admin chooses the claim recipient. There is no Astrym fee and no fixed beneficiary.')}
          </span>
        </div>
      ) : null}
      {errorCode === 'BROADCAST_AWAITING_APPROVAL' ||
      (error && error.includes('SPP_BROADCAST_AWAITING_APPROVAL')) ? (
        <p className="text-secondary" data-testid="spp-broadcast-awaiting" style={{ fontSize: '0.75rem' }}>
          {t('Payment prepared and held. No Testnet transaction has been broadcast.')}
        </p>
      ) : null}
      <label>
        {t('SPP operation')}
        <select
          className="input-field"
          style={{ width: '100%', marginTop: 4 }}
          value={operation}
          data-testid="spp-private-operation"
          disabled={busy || route.status === 'confirmed' || route.status === 'submitted' || route.status === 'unknown'}
          onChange={(event) => {
            setOperation(event.target.value as SppPrivateOperation);
            setAuthorized(false);
            setError(null);
            setErrorCode(null);
            setTxHash(null);
          }}
        >
          {OPERATIONS.map((item) => (
            <option key={item} value={item}>{t(operationLabel(item))}</option>
          ))}
        </select>
      </label>
      <label>
        {t('Amount (XLM)')}
        <input
          className="input-field"
          style={{ width: '100%', marginTop: 4 }}
          value={amountValue}
          disabled={busy}
          onChange={(event) => {
            const next = event.target.value;
            if (onAmountChange) onAmountChange(next);
            else setLocalAmount(next);
            setAuthorized(false);
          }}
        />
      </label>
      {operation !== 'deposit' ? (
        <label>
          {t('Recipient G…')}
          <input
            className="input-field address-wrap"
            style={{ width: '100%', marginTop: 4 }}
            value={recipientValue}
            disabled={busy}
            onChange={(event) => {
              const next = event.target.value;
              if (onDestinationChange) onDestinationChange(next);
              else setLocalRecipient(next);
              setAuthorized(false);
            }}
          />
        </label>
      ) : null}
      {error ? <p className="error-text" role="alert">{t(error)}</p> : null}
      {txHash ? <p className="tx-hash">Tx: {txHash}</p> : null}
      {route.status === 'unknown' ? (
        <p className="text-secondary" style={{ fontSize: '0.75rem' }}>
          {t('Do not retry yet: check the hash or status in the explorer or the SPP host.')}
        </p>
      ) : null}
      <button
        type="button"
        className="btn-primary"
        data-testid="spp-private-submit"
        disabled={
          busy ||
          route.status === 'initializing' ||
          route.status === 'confirmed' ||
          route.status === 'submitted' ||
          route.status === 'unknown' ||
          (!route.canAuthorize && !route.canSubmit && route.status !== 'awaiting_authorization')
        }
        onClick={submit}
      >
        {busy
          ? t('Sending over Nym…')
          : !authorized
            ? t('Authorize private payment')
            : t(operationLabel(operation))}
      </button>
    </section>
  );
}

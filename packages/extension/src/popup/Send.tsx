import React, { useEffect, useRef, useState } from 'react';
import { isAddress } from '@solana/kit';
import { StrKey } from '@solanym/wallet-core';
import { sendIpcMessage } from './ipc.js';
import type { 
  EstimateTransferResponse, 
  ReviewTransferResponse,
  EstimateStellarTransferResponse,
  ReviewStellarTransferResponse,
} from '../shared/ipcTypes.js';
import { parseSolToLamports } from '../shared/solToLamports.js';
import { SppPrivateSend } from './SppPrivateSend.js';
import { SppAccountPanel } from './SppAccountPanel.js';
import { SppConsentPrompt } from './SppConsentPrompt.js';
import { focusSppHost, retrySppPrepare } from './sppHostActions.js';
import { recordTxTransport, type TxTransportKind } from '../shared/txTransportHistory.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';

type SendStatus = 'idle' | 'preparing' | 'ready' | 'sending' | 'pending' | 'confirmed' | 'failed' | 'unknown';

export function formatLamportsAsSol(lamports: bigint): string {
  const whole = lamports / 1_000_000_000n;
  const fraction = (lamports % 1_000_000_000n).toString().padStart(9, '0').replace(/0+$/, '');
  return fraction ? `${whole}.${fraction}` : whole.toString();
}

export function calculateTransferTotals(amountLamports: string, feeLamports: string, balanceLamports: string) {
  const amount = BigInt(amountLamports);
  const fee = BigInt(feeLamports);
  const balance = BigInt(balanceLamports);
  return { amount, fee, total: amount + fee, balance, sufficient: amount + fee <= balance };
}

export function validateSolTransferInput(destination: string, amount: string): string | null {
  if (!destination.trim()) return 'Enter the destination address.';
  if (!isAddress(destination.trim())) return 'That destination address is not valid.';
  try {
    parseSolToLamports(amount);
  } catch {
    return 'Enter a positive SOL amount with up to 9 decimal places.';
  }
  return null;
}

export function validateXlmTransferInput(destination: string, amount: string, sourceAddress?: string): string | null {
  const destTrim = destination.trim();
  if (!destTrim) return 'Enter the Stellar destination address.';
  if (!StrKey.isValidEd25519PublicKey(destTrim)) return 'That Stellar address is not valid (it must be a 56-character G... StrKey).';
  if (sourceAddress && destTrim === sourceAddress) return 'The destination cannot be the same as the source account.';
  const amtTrim = amount.trim();
  if (!amtTrim) return 'Enter an XLM amount.';
  if (!/^\d+(\.\d{1,7})?$/.test(amtTrim)) return 'Enter a positive XLM amount with up to 7 decimal places.';
  const num = Number(amtTrim);
  if (isNaN(num) || num <= 0) return 'The amount must be greater than zero.';
  return null;
}

export function validateStellarMemo(memo: string): string | null {
  if (!memo) return null;
  const trimmed = memo.trim();
  if (!trimmed) return null;
  const byteLength = new TextEncoder().encode(trimmed).length;
  if (byteLength > 28) return t('Memo cannot exceed 28 bytes (current: {bytes} bytes).', { bytes: byteLength });
  return null;
}

export function createSendOperationGate() {
  let busy = false;
  return {
    acquire: () => {
      if (busy) return false;
      busy = true;
      return true;
    },
    release: () => { busy = false; },
  };
}

/** Pure UI policy for Stellar SEND failures — keeps fee-changed handling testable without mounting Send. */
export function resolveStellarSendFailure(error: unknown): {
  clearStellarReview: boolean;
  status: 'idle' | 'unknown';
  errorMessage: string;
} {
  const e = error as { name?: string; message?: string } | null | undefined;
  if (e?.name === 'StellarFeeChangedError') {
    return {
      clearStellarReview: true,
      status: 'idle',
      errorMessage: 'The network fee changed. Review the operation again.',
    };
  }
  return {
    clearStellarReview: false,
    status: 'unknown',
    errorMessage:
      (e && typeof e.message === 'string' && e.message) ||
      'The connection to Stellar Horizon was lost. Check the network before sending again.',
  };
}

export function Send({
  onBack,
  accountIndex,
  accountAddress,
  onComplete,
  privatePaymentsEnabled = false,
  privatePreparePhase = 'idle',
  privatePrepareMessage = null,
  privatePrepareUpdatedAt = null,
  privatePrepareGeneration = 0,
  privateKdfDomain,
  privatePoolContract = '',
  paymentMode = 'clear',
  onPaymentModeChange,
  transportMode = 'direct',
  onStellarSent,
}: {
  onBack: () => void;
  accountIndex: number;
  accountAddress: string;
  onComplete: () => void;
  /** @deprecated Prefer paymentMode + privatePaymentsEnabled */
  onUsePrivatePayment?: () => void;
  privatePaymentsEnabled?: boolean;
  privatePreparePhase?: string;
  privatePrepareMessage?: string | null;
  privatePrepareUpdatedAt?: number | null;
  privatePrepareGeneration?: number;
  privateKdfDomain?: string;
  privatePoolContract?: string;
  paymentMode?: 'clear' | 'private';
  onPaymentModeChange?: (mode: 'clear' | 'private') => void;
  transportMode?: TxTransportKind;
  onStellarSent?: (tx: {
    txHash: string;
    amountXlm: string;
    createdAt: string;
    transport: TxTransportKind;
  }) => void;
}) {
  useI18n();
  const safeAccountAddress = typeof accountAddress === 'string' ? accountAddress : '';
  const isStellar = safeAccountAddress.startsWith('G') && safeAccountAddress.length === 56;
  const privateMode = paymentMode === 'private' && privatePaymentsEnabled && isStellar;

  const [destination, setDestination] = useState('');
  const [amountSol, setAmountSol] = useState('');
  const [memo, setMemo] = useState('');
  const [error, setError] = useState<string | null>(null);

  // Balance state (Stellar XLM or Solana SOL)
  const [balanceLamports, setBalanceLamports] = useState<string | null>(null);
  // Stellar Balance state
  const [balanceXlm, setBalanceXlm] = useState<string | null>(null);

  const [balanceError, setBalanceError] = useState('');
  const [balanceLoading, setBalanceLoading] = useState(true);

  // Solana-path estimation & review (Stellar uses stellarReview)
  const [estimate, setEstimate] = useState<EstimateTransferResponse | null>(null);
  const [review, setReview] = useState<ReviewTransferResponse | null>(null);

  // Stellar estimation & review
  const [stellarEstimate, setStellarEstimate] = useState<EstimateStellarTransferResponse | null>(null);
  const [stellarReview, setStellarReview] = useState<ReviewStellarTransferResponse | null>(null);

  const [estimateError, setEstimateError] = useState('');
  const [estimating, setEstimating] = useState(false);
  const [status, setStatus] = useState<SendStatus>('idle');
  const [signature, setSignature] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const estimateRequestId = useRef(0);
  const balanceRequestId = useRef(0);
  const operationGate = useRef<ReturnType<typeof createSendOperationGate> | null>(null);
  if (!operationGate.current) operationGate.current = createSendOperationGate();

  const memoError = isStellar && memo ? validateStellarMemo(memo) : null;
  const currentInputError = memoError || (isStellar
    ? validateXlmTransferInput(destination, amountSol, accountAddress)
    : validateSolTransferInput(destination, amountSol));

  const isEstimateCurrent = isStellar
    ? Boolean(
        stellarEstimate &&
        stellarEstimate.sourceAddress === accountAddress &&
        stellarEstimate.destinationAddress === destination.trim() &&
        stellarEstimate.amountXlm === amountSol.trim()
      )
    : Boolean(
        estimate &&
        estimate.sourceAddress === accountAddress &&
        estimate.destinationAddress === destination.trim() &&
        estimate.lamports === (() => {
          try { return parseSolToLamports(amountSol); } catch { return ''; }
        })()
      );

  const totals = !isStellar && isEstimateCurrent && estimate
    ? calculateTransferTotals(estimate.lamports, estimate.feeLamports, estimate.balanceLamports)
    : null;

  useEffect(() => {
    const requestId = ++balanceRequestId.current;
    setBalanceLoading(true);
    setBalanceError('');

    if (isStellar) {
      sendIpcMessage('GET_STELLAR_BALANCE', { address: accountAddress }).then((response) => {
        if (balanceRequestId.current !== requestId) return;
        setBalanceXlm(response.balance);
      }).catch((err: unknown) => {
        if (balanceRequestId.current !== requestId) return;
        setBalanceXlm(null);
        setBalanceError(err instanceof Error ? err.message : 'Could not load the XLM balance.');
      }).finally(() => {
        if (balanceRequestId.current === requestId) setBalanceLoading(false);
      });
    } else {
      sendIpcMessage('GET_BALANCE', { address: accountAddress }).then((response) => {
        if (balanceRequestId.current !== requestId) return;
        setBalanceLamports(response.lamports);
      }).catch((err: unknown) => {
        if (balanceRequestId.current !== requestId) return;
        setBalanceLamports(null);
        setBalanceError(err instanceof Error ? err.message : 'Could not load the balance.');
      }).finally(() => {
        if (balanceRequestId.current === requestId) setBalanceLoading(false);
      });
    }

    return () => { balanceRequestId.current += 1; };
  }, [accountIndex, accountAddress, isStellar]);

  useEffect(() => {
    const requestId = ++estimateRequestId.current;
    setEstimate(null);
    setStellarEstimate(null);
    setEstimateError('');
    setEstimating(false);
    setReview(null);
    setStellarReview(null);
    setStatus((current) => current === 'sending' || current === 'pending' ? current : 'idle');

    if (privateMode || currentInputError || balanceLoading || balanceError) return;

    const timeout = window.setTimeout(() => {
      setEstimating(true);
      if (isStellar) {
        sendIpcMessage('ESTIMATE_STELLAR_TRANSFER', {
          accountIndex,
          destination: destination.trim(),
          amountXlm: amountSol.trim(),
          memo: memo.trim() || undefined,
        }).then((response) => {
          if (estimateRequestId.current !== requestId) return;
          if (response.sourceAddress !== accountAddress || response.destinationAddress !== destination.trim()) {
            throw new Error('The account or destination changed. Review the operation again.');
          }
          setStellarEstimate(response);
          setBalanceXlm(response.balanceXlm);
        }).catch((err: unknown) => {
          if (estimateRequestId.current !== requestId) return;
          setEstimateError(err instanceof Error ? err.message : 'Fee unavailable.');
        }).finally(() => {
          if (estimateRequestId.current === requestId) setEstimating(false);
        });
      } else {
        sendIpcMessage('ESTIMATE_TRANSFER', {
          accountIndex,
          destination: destination.trim(),
          lamports: parseSolToLamports(amountSol),
        }).then((response) => {
          if (estimateRequestId.current !== requestId) return;
          if (response.sourceAddress !== accountAddress || response.destinationAddress !== destination.trim()) {
            throw new Error('The account or destination changed. Review the operation again.');
          }
          setEstimate(response);
          setBalanceLamports(response.balanceLamports);
        }).catch((err: unknown) => {
          if (estimateRequestId.current !== requestId) return;
          setEstimateError(err instanceof Error ? err.message : 'Fee unavailable.');
        }).finally(() => {
          if (estimateRequestId.current === requestId) setEstimating(false);
        });
      }
    }, 450);

    return () => {
      window.clearTimeout(timeout);
      estimateRequestId.current += 1;
    };
  }, [accountIndex, accountAddress, destination, amountSol, memo, currentInputError, balanceLoading, balanceError, isStellar, privateMode]);

  const handleReview = async () => {
    if (!operationGate.current!.acquire()) return;
    if (isSubmitting || status === 'preparing' || currentInputError) {
      operationGate.current!.release();
      return;
    }

    setError(null);
    setStatus('preparing');

    if (isStellar) {
      try {
        const res = await sendIpcMessage('REVIEW_STELLAR_TRANSFER', {
          accountIndex,
          destination: destination.trim(),
          amountXlm: amountSol.trim(),
          memo: memo.trim() || undefined,
        });
        if (res.sourceAddress !== accountAddress) throw new Error('The source account changed.');
        setStellarReview(res);
        setBalanceXlm(res.balanceXlm);
        setStatus('ready');
      } catch (e: any) {
        setError(e.message || 'Could not prepare the Stellar transfer.');
        setStatus('idle');
      } finally {
        operationGate.current!.release();
      }
      return;
    }

    if (balanceLamports === null || !isEstimateCurrent || !totals?.sufficient) {
      operationGate.current!.release();
      return;
    }

    try {
      const lamports = parseSolToLamports(amountSol);
      const res = await sendIpcMessage('REVIEW_TRANSFER', {
        accountIndex,
        destination: destination.trim(),
        lamports
      });
      if (res.sourceAddress !== accountAddress) throw new Error('The source account changed. Open send again.');
      const finalTotals = calculateTransferTotals(res.lamports, res.feeLamports, res.balanceLamports);
      if (!finalTotals.sufficient) throw new Error('Insufficient balance for the amount and the estimated fee.');
      setReview(res);
      setBalanceLamports(res.balanceLamports);
      setStatus('ready');
    } catch (e: any) {
      setError(e.message || 'Could not prepare the transfer.');
      setStatus('idle');
    } finally {
      operationGate.current!.release();
    }
  };

  const handleSend = async () => {
    if (!operationGate.current!.acquire()) return;

    if (isStellar) {
      if (!stellarReview || isSubmitting) {
        operationGate.current!.release();
        return;
      }
      setError(null);
      setIsSubmitting(true);
      setStatus('sending');
      try {
        const res = await sendIpcMessage('SEND_STELLAR_TRANSFER', { id: stellarReview.id });
        const actualTransport: TxTransportKind = transportMode === 'nym' ? 'nym' : 'direct';
        if (typeof res?.txHash === 'string' && res.txHash.length > 0) {
          void recordTxTransport(res.txHash, actualTransport).catch(() => undefined);
          onStellarSent?.({
            txHash: res.txHash,
            amountXlm: stellarReview.amountXlm,
            createdAt: new Date().toISOString(),
            transport: actualTransport,
          });
        }
        setSignature(res.txHash);
        setStatus('pending');
        const confirmation = await sendIpcMessage('CONFIRM_STELLAR_TRANSFER', { txHash: res.txHash });
        setStatus(confirmation.status === 'CONFIRMED' ? 'confirmed' : confirmation.status === 'FAILED' ? 'failed' : 'unknown');
        if (confirmation.status === 'FAILED') setError('The Stellar network rejected the transaction.');
        if (confirmation.status === 'UNKNOWN') setError('Could not determine the immediate result. Check the status on Stellar Testnet.');
      } catch (e: unknown) {
        const failure = resolveStellarSendFailure(e);
        if (failure.clearStellarReview) {
          setStellarReview(null);
        }
        setStatus(failure.status);
        setError(failure.errorMessage);
      } finally {
        setIsSubmitting(false);
        operationGate.current!.release();
      }
      return;
    }

    if (!review || isSubmitting) {
      operationGate.current!.release();
      return;
    }
    setError(null);
    setIsSubmitting(true);
    setStatus('sending');
    try {
      const res = await sendIpcMessage('SEND_TRANSFER', { id: review.id });
      setSignature(res.signature);
      setStatus('pending');
      const confirmation = await sendIpcMessage('CONFIRM_TRANSFER', { signature: res.signature });
      setStatus(confirmation.status === 'CONFIRMED' ? 'confirmed' : confirmation.status === 'FAILED' ? 'failed' : 'unknown');
      if (confirmation.status === 'FAILED') setError('The network rejected the transaction.');
      if (confirmation.status === 'UNKNOWN') setError('Could not determine the result. Check the signature on the network before sending again.');
    } catch (e: any) {
      setStatus('unknown');
      setError(e.message || 'The connection dropped before the result was confirmed. Check the network before sending again.');
    } finally {
      setIsSubmitting(false);
      operationGate.current!.release();
    }
  };

  const handleMax = () => {
    if (isStellar) {
      if (!balanceXlm) return;
      const bal = Number(balanceXlm);
      // Leave 1.0 XLM minimum reserve + 0.00001 fee
      const max = Math.max(0, bal - 1.00001);
      if (max <= 0) {
        setError('The available balance does not cover the Stellar minimum reserve (1 XLM) and the network fee.');
        return;
      }
      setError(null);
      const maxFloored = Math.floor(max * 10_000_000) / 10_000_000;
      const formattedMax = maxFloored.toFixed(7).replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '');
      setAmountSol(formattedMax);
      return;
    }

    if (!totals || !isEstimateCurrent) return;
    const maxLamports = totals.balance - totals.fee;
    if (maxLamports <= 0n) {
      setError('The available balance does not cover the network fee.');
      return;
    }
    setError(null);
    setAmountSol(formatLamportsAsSol(maxLamports));
  };

  const statusText: Record<SendStatus, string> = {
    idle: '',
    preparing: t('Preparing transfer…'),
    ready: t('Review ready'),
    sending: isStellar ? t('Sending to Stellar Horizon…') : t('Sending to the RPC…'),
    pending: t('Waiting for network confirmation…'),
    confirmed: isStellar ? t('Transaction confirmed on Stellar Testnet') : t('Transaction confirmed'),
    failed: t('Transaction failed'),
    unknown: t('Unknown status'),
  };

  if (status === 'confirmed' || status === 'failed' || status === 'unknown' || status === 'sending' || status === 'pending') {
    return (
      <div className="view-container" style={{ overflowY: 'auto' }}>
        <div className="header">
          <button onClick={onBack} className="btn-icon" disabled={isSubmitting}>&larr; {t('Back')}</button>
          <h2>{t('Send')}</h2>
          <span style={{ width: 52 }} />
        </div>
        <section className="card" aria-live="polite">
          <h3 style={{ marginTop: 0 }}>{statusText[status]}</h3>
          <p className="text-secondary" style={{ fontSize: '0.88rem' }}>
            {status === 'confirmed' && (isStellar ? t('Stellar Testnet confirmed this transfer.') : t('The network confirmed this transfer.'))}
            {status === 'failed' && (isStellar ? t('Stellar Horizon reported that the transfer failed.') : t('The network reported that the transfer failed.'))}
            {status === 'unknown' && t('Do not send again yet: the result may still be unknown.')}
            {status === 'sending' && (isStellar ? t('The request is being signed and submitted to Stellar Testnet.') : t('The request is being sent through the wallet transaction service.'))}
            {status === 'pending' && t('Transaction submitted. Waiting for Stellar Testnet ledger confirmation…')}
          </p>
          {signature && (
            <div style={{ marginTop: 10 }}>
              <span className="text-secondary" style={{ fontSize: '0.72rem' }}>{isStellar ? t('Transaction hash') : t('Transaction signature')}:</span>
              <p className="tx-hash" style={{ fontSize: '0.74rem', margin: '4px 0 8px' }}>{signature}</p>
              {isStellar && (
                <a
                  href={`https://stellar.expert/explorer/testnet/tx/${signature}`}
                  target="_blank"
                  rel="noreferrer"
                  className="btn-outline"
                  style={{ display: 'inline-block', textAlign: 'center', width: '100%', padding: '6px 10px', fontSize: '0.78rem', textDecoration: 'none', color: 'var(--accent-color)' }}
                >
                  {t('View on Stellar Expert Testnet')}
                </a>
              )}
            </div>
          )}
          {error && <p role="alert" className="error-text" style={{ marginTop: 10 }}>{t(error)}</p>}
          {(status === 'confirmed' || status === 'failed' || status === 'unknown') && (
            <button onClick={onComplete} className="btn-primary" style={{ width: '100%', marginTop: 12 }}>{t('Done')}</button>
          )}
        </section>
      </div>
    );
  }

  if (isStellar && stellarReview) {
    const totalXlm = (Number(stellarReview.amountXlm) + Number(stellarReview.feeXlm)).toFixed(7);
    return (
      <div className="view-container" style={{ overflowY: 'auto' }}>
        <div className="header">
          <button onClick={() => { setStellarReview(null); setStatus('idle'); }} className="btn-icon" disabled={isSubmitting}>&larr; {t('Back')}</button>
          <h2>{t('Review XLM send')}</h2>
          <span style={{ width: 52 }} />
        </div>
        {error && <p role="alert" className="error-text">{t(error)}</p>}
        <section className="card" style={{ display: 'grid', gap: 12 }}>
          <div><span className="text-secondary">{t('Network')}</span><div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--accent-color)' }}>{t('Stellar Testnet')}</div></div>
          <div><span className="text-secondary">{t('Operation')}</span><div style={{ fontSize: '0.82rem' }}>{stellarReview.operationType === 'createAccount' ? t('Create and fund account (new destination)') : t('Native XLM payment')}</div></div>
          <div><span className="text-secondary">{t('From')}</span><div className="address-wrap" style={{ fontSize: '0.76rem' }}>{stellarReview.sourceAddress}</div></div>
          <div><span className="text-secondary">{t('To')}</span><div className="address-wrap" style={{ fontSize: '0.76rem' }}>{stellarReview.destinationAddress}</div></div>
          {stellarReview.memo && (
            <div><span className="text-secondary">{t('Memo')}</span><div style={{ fontFamily: 'monospace', fontSize: '0.8rem' }}>{stellarReview.memo}</div></div>
          )}
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Amount')}</span><strong>{stellarReview.amountXlm} XLM</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Network fee (XLM)')}</span><strong>{stellarReview.feeXlm} XLM</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingTop: 10, borderTop: '1px solid var(--border-dark)' }}><strong>{t('Estimated total')}</strong><strong>{totalXlm} XLM</strong></div>
          <p className="text-secondary" style={{ margin: 0, fontSize: '0.74rem' }}>{t('The transaction will be signed securely with your Stellar Testnet secret key before it is sent to Horizon.')}</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => { setStellarReview(null); setStatus('idle'); }} disabled={isSubmitting} className="btn-secondary" style={{ flex: 1 }}>{t('Cancel')}</button>
            <button onClick={handleSend} disabled={isSubmitting} className="btn-primary" style={{ flex: 1 }}>
              {isSubmitting ? t('Sending…') : t('Confirm send')}
            </button>
          </div>
        </section>
      </div>
    );
  }

  if (!isStellar && review) {
    const reviewTotals = calculateTransferTotals(review.lamports, review.feeLamports, review.balanceLamports);
    return (
      <div className="view-container" style={{ overflowY: 'auto' }}>
        <div className="header">
          <button onClick={() => { setReview(null); setStatus('idle'); }} className="btn-icon" disabled={isSubmitting}>&larr; {t('Back')}</button>
          <h2>{t('Review send')}</h2>
          <span style={{ width: 52 }} />
        </div>
        {error && <p role="alert" className="error-text">{t(error)}</p>}
        <section className="card" style={{ display: 'grid', gap: 12 }}>
          <div><span className="text-secondary">{t('From')}</span><div className="address-wrap" style={{ fontSize: '0.78rem' }}>{review.sourceAddress}</div></div>
          <div><span className="text-secondary">{t('To')}</span><div className="address-wrap" style={{ fontSize: '0.78rem' }}>{review.destinationAddress}</div></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Amount')}</span><strong>{formatLamportsAsSol(BigInt(review.lamports))} SOL</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Estimated fee (SOL)')}</span><strong>{formatLamportsAsSol(BigInt(review.feeLamports))} SOL</strong></div>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingTop: 10, borderTop: '1px solid var(--border-dark)' }}><strong>{t('Estimated total')}</strong><strong>{formatLamportsAsSol(reviewTotals.total)} SOL</strong></div>
          <p className="text-secondary" style={{ margin: 0, fontSize: '0.76rem' }}>{t('The fee can change before the network processes the transaction. The balance is checked again before signing.')}</p>
          {!reviewTotals.sufficient && <p role="alert" className="error-text">{t('Insufficient balance for the amount and the fee.')}</p>}
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => { setReview(null); setStatus('idle'); }} disabled={isSubmitting} className="btn-secondary" style={{ flex: 1 }}>{t('Cancel')}</button>
            <button onClick={handleSend} disabled={isSubmitting || !reviewTotals.sufficient} className="btn-primary" style={{ flex: 1 }}>
              {isSubmitting ? t('Sending…') : t('Confirm send')}
            </button>
          </div>
        </section>
      </div>
    );
  }

  const isFormReady = isStellar
    ? Boolean(!currentInputError && !balanceLoading && balanceXlm && !estimating && isEstimateCurrent && !isSubmitting && status !== 'preparing')
    : Boolean(!currentInputError && !balanceLoading && balanceLamports !== null && !estimating && isEstimateCurrent && totals?.sufficient && !isSubmitting && status !== 'preparing');

  return (
    <div className="view-container" style={{ overflowY: 'auto' }}>
      <div className="header">
        <button onClick={onBack} className="btn-icon" disabled={status === 'preparing'}>&larr; {t('Back')}</button>
        <h2>{t('Send {asset}', { asset: isStellar ? 'XLM' : 'SOL' })}</h2>
        <span style={{ width: 52 }} />
      </div>

      <div style={{ display: 'grid', gap: 12, overflowY: 'auto', minHeight: 0 }}>
        <section className="card" style={{ padding: 14, display: 'grid', gap: 12 }}>
          <label style={{ display: 'grid', gap: 6, fontSize: '0.85rem' }}>
            {t('Asset')}
            <div className="input-field" aria-label={t('Selected asset')}>
              {isStellar ? (
                <>XLM <span className="text-secondary" style={{ float: 'right' }}>{t('Stellar Testnet')}</span></>
              ) : (
                <>SOL <span className="text-secondary" style={{ float: 'right' }}>{t('SPL is not available')}</span></>
              )}
            </div>
          </label>
          {privatePaymentsEnabled && isStellar ? (
            <div
              style={{ display: 'flex', gap: 8 }}
              role="group"
              aria-label={t('Transfer type')}
              data-testid="send-payment-mode"
            >
              <button
                type="button"
                className={paymentMode === 'clear' ? 'btn-primary' : 'btn-secondary'}
                style={{ flex: 1 }}
                data-testid="send-mode-standard"
                onClick={() => onPaymentModeChange?.('clear')}
              >
                {t('Standard (Horizon)')}
              </button>
              <button
                type="button"
                className={paymentMode === 'private' ? 'btn-primary' : 'btn-secondary'}
                style={{ flex: 1 }}
                data-testid="send-mode-private"
                onClick={() => onPaymentModeChange?.('private')}
              >
                {t('Private send')}
              </button>
            </div>
          ) : null}
          {privateMode ? (
            <>
              <SppConsentPrompt
                phase={privatePreparePhase}
                updatedAt={privatePrepareUpdatedAt}
                onFocusHost={focusSppHost}
                onRetry={retrySppPrepare}
              />
              <SppPrivateSend
                key={JSON.stringify([accountAddress, privatePrepareGeneration, privatePoolContract])}
                senderAddress={accountAddress}
                poolContract={privatePoolContract}
                preparePhase={privatePreparePhase}
                prepareGeneration={privatePrepareGeneration}
                prepareMessage={privatePrepareMessage}
                prepareUpdatedAt={privatePrepareUpdatedAt}
                nymConnected={privatePaymentsEnabled}
                onRetryPrepare={retrySppPrepare}
              />
              <SppAccountPanel
                preparePhase={privatePreparePhase}
                prepareGeneration={privatePrepareGeneration}
                nymConnected={privatePaymentsEnabled}
                senderAddress={accountAddress}
                poolContract={privatePoolContract}
                {...(privateKdfDomain ? { kdfDomain: privateKdfDomain } : {})}
              />
            </>
          ) : null}
          {!privateMode ? (
          <label style={{ display: 'grid', gap: 6, fontSize: '0.85rem' }}>
            {t('To')}
            <input
              type="text"
              autoComplete="off"
              spellCheck={false}
              inputMode="text"
              placeholder={isStellar ? t('Stellar address (G...)') : t('Solana address')}
              value={destination}
              aria-invalid={Boolean(destination) && Boolean(currentInputError)}
              onChange={(event) => { setDestination(event.target.value); setError(null); }}
              disabled={status === 'preparing'}
              className="input-field address-wrap"
              style={{ width: '100%', minWidth: 0 }}
            />
          </label>
          ) : null}
          {!privateMode ? (
          <label style={{ display: 'grid', gap: 6, fontSize: '0.85rem' }}>
            {t('Amount ({asset})', { asset: isStellar ? 'XLM' : 'SOL' })}
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                type="text"
                inputMode="decimal"
                autoComplete="off"
                placeholder="0.00"
                value={amountSol}
                aria-invalid={Boolean(amountSol) && Boolean(currentInputError)}
                onChange={(event) => { setAmountSol(event.target.value); setError(null); }}
                disabled={status === 'preparing'}
                className="input-field"
                style={{ width: '100%', minWidth: 0 }}
              />
              <button
                type="button"
                onClick={handleMax}
                disabled={balanceLoading || estimating || isSubmitting || status === 'preparing'}
                className="btn-secondary"
                style={{ padding: '8px 10px' }}
              >
                {t('Max')}
              </button>
            </div>
          </label>
          ) : null}
          {!privateMode && isStellar ? (
            <label style={{ display: 'grid', gap: 6, fontSize: '0.85rem' }}>
              {t('Memo (optional, max 28 bytes)')}
              <input
                type="text"
                autoComplete="off"
                spellCheck={false}
                maxLength={28}
                placeholder={t('Optional text')}
                value={memo}
                onChange={(event) => setMemo(event.target.value)}
                disabled={status === 'preparing'}
                className="input-field"
                style={{ width: '100%', minWidth: 0 }}
              />
            </label>
          ) : null}
          <div style={{ minHeight: 18, display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: '0.76rem' }}>
            <span className="text-secondary">{t('Available balance')}</span>
            <span>
              {balanceLoading
                ? t('Checking balance…')
                : isStellar
                  ? balanceXlm === null ? t('Unavailable') : `${balanceXlm} XLM`
                  : balanceLamports === null ? t('Unavailable') : `${formatLamportsAsSol(BigInt(balanceLamports))} SOL`}
            </span>
          </div>
          {balanceError && <p role="alert" className="error-text" style={{ margin: 0, fontSize: '0.8rem' }}>{t('Could not verify the balance: {error}', { error: balanceError })}</p>}
        </section>

        {!privateMode && error ? <p role="alert" className="error-text" style={{ margin: 0 }}>{t(error)}</p> : null}
        {!privateMode && currentInputError && (destination || amountSol) ? (
          <p role="alert" className="error-text" style={{ margin: 0, fontSize: '0.8rem' }}>{t(currentInputError)}</p>
        ) : null}

        {!privateMode ? (
        <section className="card" aria-live="polite" style={{ padding: 14, display: 'grid', gap: 8 }}>
          <h3 style={{ margin: 0, fontSize: '0.94rem' }}>{t('Estimated summary')}</h3>
          {estimating ? (
            <p className="text-secondary" style={{ margin: 0 }}>{t('Calculating amount and fee…')}</p>
          ) : isStellar && stellarEstimate ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Amount')}</span><span>{stellarEstimate.amountXlm} XLM</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Network fee')}</span><span>{stellarEstimate.feeXlm} XLM</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                <span>{t('Operation type')}</span>
                <span style={{ color: 'var(--accent-color)' }}>
                  {stellarEstimate.destinationExists ? t('Existing payment') : t('Create account (new)')}
                </span>
              </div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border-dark)', fontWeight: 700 }}>
                <span>{t('Estimated total')}</span>
                <span>{(Number(stellarEstimate.amountXlm) + Number(stellarEstimate.feeXlm)).toFixed(7)} XLM</span>
              </div>
              <p className="text-secondary" style={{ margin: 0, fontSize: '0.72rem' }}>{t('Minimum account reserve: 1 XLM. This operation is on Stellar Testnet.')}</p>
            </>
          ) : !isStellar && totals ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Amount')}</span><span>{formatLamportsAsSol(totals.amount)} SOL</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}><span>{t('Network fee (SOL)')}</span><span>{formatLamportsAsSol(totals.fee)} SOL</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, paddingTop: 6, borderTop: '1px solid var(--border-dark)', fontWeight: 700 }}><span>{t('Estimated total')}</span><span>{formatLamportsAsSol(totals.total)} SOL</span></div>
              {!totals.sufficient && <p role="alert" className="error-text" style={{ margin: 0 }}>{t('Insufficient balance for the amount and the estimated fee.')}</p>}
            </>
          ) : (
            <p className="text-secondary" style={{ margin: 0 }}>{estimateError ? t(estimateError) : (currentInputError ? t('Enter a valid destination and amount.') : t('The fee is unavailable until the details are complete.'))}</p>
          )}
        </section>
        ) : null}

        {!privateMode ? (
          <>
            <div aria-live="polite" className="text-secondary" style={{ minHeight: 18, fontSize: '0.76rem' }}>{status !== 'idle' ? statusText[status] : ''}</div>
            <button
              type="button"
              onClick={handleReview}
              disabled={!isFormReady}
              className="btn-primary"
              style={{ width: '100%' }}
            >
              {status === 'preparing' ? t('Preparing…') : t('Review send')}
            </button>
            {estimateError && <p role="alert" className="error-text" style={{ margin: 0, fontSize: '0.76rem' }}>{t('Cannot send without a reliable fee: {error}', { error: t(estimateError) })}</p>}
          </>
        ) : null}
      </div>
    </div>
  );
}

import React, { useEffect, useState } from 'react';
import { sendIpcMessage } from './ipc.js';
import { DappTransactionReview } from '../shared/ipcTypes.js';
import { useI18n } from './i18n/useI18n.js';

export function ApproveSign({ onComplete }: { onComplete: () => void }) {
  const { t } = useI18n();
  const [review, setReview] = useState<DappTransactionReview | null>(null);

  useEffect(() => {
    sendIpcMessage('GET_PENDING_APPROVALS', {}).then(res => {
      if (res.signRequest) {
        setReview(res.signRequest);
      }
    });
  }, []);

  const handleApprove = async () => {
    if (!review) return;
    await sendIpcMessage('APPROVE_DAPP_REQUEST', { id: review.internalRequestId, approved: true });
    onComplete();
  };

  const handleReject = async () => {
    if (!review) return;
    await sendIpcMessage('APPROVE_DAPP_REQUEST', { id: review.internalRequestId, approved: false });
    onComplete();
  };

  if (!review) return <div className="view-container">{t('Loading request...')}</div>;

  const lamportsToSol = (lamports: string) => (BigInt(lamports) / 1_000_000_000n).toString();

  return (
    <div style={{ padding: 20 }}>
      <h2 style={{ textAlign: 'center' }}>{t('Signature Request')}</h2>
      <p style={{ textAlign: 'center' }}><strong>{review.origin}</strong></p>
      
      <div style={{ background: '#f5f5f5', padding: 15, borderRadius: 8, margin: '20px 0' }}>
        <p><strong>{t('Action:')}</strong> {review.program}</p>
        <p><strong>{t('From:')}</strong> {review.account.slice(0, 4)}...{review.account.slice(-4)}</p>
        <p><strong>{t('To:')}</strong> {review.destination.slice(0, 4)}...{review.destination.slice(-4)}</p>
        <p><strong>{t('Amount:')}</strong> {lamportsToSol(review.amountLamports)} SOL</p>
        <p><strong>{t('Network Fee:')}</strong> {lamportsToSol(review.estimatedFeeLamports)} SOL</p>
      </div>

      <div style={{ display: 'flex', gap: 10 }}>
        <button type="button" className="btn-outline" onClick={handleReject}>{t('Reject')}</button>
        <button type="button" className="btn-primary" onClick={handleApprove}>{t('Approve')}</button>
      </div>
    </div>
  );
}

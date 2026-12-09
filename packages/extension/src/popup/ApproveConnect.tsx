import React, { useEffect, useState } from 'react';
import { sendIpcMessage } from './ipc.js';
import { useI18n } from './i18n/useI18n.js';

export function ApproveConnect({ onComplete }: { onComplete: () => void }) {
  const { t } = useI18n();
  const [origin, setOrigin] = useState<string | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);

  useEffect(() => {
    sendIpcMessage('GET_PENDING_APPROVALS', {}).then(res => {
      if (res.connectRequest) {
        setOrigin(res.connectRequest.origin);
        setRequestId(res.connectRequest.internalRequestId);
      }
    });
  }, []);

  const handleApprove = async () => {
    if (!requestId) return;
    await sendIpcMessage('APPROVE_DAPP_REQUEST', { id: requestId, approved: true });
    onComplete();
  };

  const handleReject = async () => {
    if (!requestId) return;
    await sendIpcMessage('APPROVE_DAPP_REQUEST', { id: requestId, approved: false });
    onComplete();
  };

  if (!origin) return <div className="view-container">{t('Loading request...')}</div>;

  return (
    <div className="view-container">
      <h2>{t('Connect Request')}</h2>
      <p><strong>{origin}</strong> {t('would like to connect to your Astrym wallet.')}</p>
      <p className="text-secondary">
        {t('This will allow the app to view your public key and request signatures. It cannot sign without your approval.')}
      </p>
      <div className="action-grid">
        <button type="button" className="btn-outline" onClick={handleReject}>{t('Reject')}</button>
        <button type="button" className="btn-primary" onClick={handleApprove}>{t('Connect')}</button>
      </div>
    </div>
  );
}

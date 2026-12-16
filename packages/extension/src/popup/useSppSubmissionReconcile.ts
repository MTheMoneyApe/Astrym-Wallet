import { useEffect, useState } from 'react';
import type { ValidatedResponsePayload } from '../shared/ipcTypes.js';
import { sendIpcMessage } from './ipc.js';

export type SppSubmissionLockState =
  ValidatedResponsePayload<'SPP_RECONCILE_SUBMISSIONS'>['submissions'][number];

/** Read-only reconcile on open. Returns locked/pending rows; no UI copy. */
export function useSppSubmissionReconcile(): SppSubmissionLockState[] {
  const [submissions, setSubmissions] = useState<SppSubmissionLockState[]>([]);

  useEffect(() => {
    let cancelled = false;
    void sendIpcMessage('SPP_RECONCILE_SUBMISSIONS', {})
      .then((result) => {
        if (!cancelled) setSubmissions(result.submissions);
      })
      .catch(() => {
        if (!cancelled) setSubmissions([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return submissions;
}

/** Mounted once when the popup document opens. Renders nothing. */
export function SppSubmissionReconcileOnOpen(): null {
  useSppSubmissionReconcile();
  return null;
}

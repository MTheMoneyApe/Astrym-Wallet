import { useEffect, useState } from 'react';
import type { ValidatedResponsePayload } from '../shared/ipcTypes.js';
import { sendIpcMessage } from './ipc.js';

export type SppSubmissionLockState =
  ValidatedResponsePayload<'SPP_RECONCILE_SUBMISSIONS'>['submissions'][number];

export type SppSubmissionLockSnapshot = {
  submissions: SppSubmissionLockState[];
  failure: { name: string; message: string } | null;
};

const emptySnapshot: SppSubmissionLockSnapshot = { submissions: [], failure: null };
let published: SppSubmissionLockSnapshot = emptySnapshot;

/** Latest reconcile snapshot for a later UI ticket. This hook draws nothing. */
export function readSppSubmissionLock(): SppSubmissionLockSnapshot {
  return published;
}

/** Read-only reconcile on open. Returns locked/pending rows and a failure, if any. */
export function useSppSubmissionReconcile(): SppSubmissionLockSnapshot {
  const [snapshot, setSnapshot] = useState<SppSubmissionLockSnapshot>(published);

  useEffect(() => {
    let cancelled = false;
    void sendIpcMessage('SPP_RECONCILE_SUBMISSIONS', {})
      .then((result) => {
        const next: SppSubmissionLockSnapshot = {
          submissions: result.submissions,
          failure: result.failure ?? null,
        };
        published = next;
        if (!cancelled) setSnapshot(next);
      })
      .catch((error: unknown) => {
        const next: SppSubmissionLockSnapshot = {
          submissions: published.submissions,
          failure: {
            name: error instanceof Error && error.name ? error.name.slice(0, 80) : 'Error',
            message: error instanceof Error ? error.message.slice(0, 180) : 'Reconcile failed',
          },
        };
        published = next;
        if (!cancelled) setSnapshot(next);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return snapshot;
}

/**
 * Mounted once for popup.html and webapp.html.
 * webapp/main.ts imports the popup entry, so the full-page wallet runs this
 * same read. The snapshot is published; this component draws nothing.
 */
export function SppSubmissionReconcileOnOpen(): null {
  const snapshot = useSppSubmissionReconcile();
  void snapshot.submissions;
  void snapshot.failure;
  return null;
}

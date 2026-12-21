import { useCallback, useEffect, useState } from 'react';
import type { ValidatedResponsePayload } from '../shared/ipcTypes.js';
import { sendIpcMessage } from './ipc.js';

export type SppSubmissionLockState =
  ValidatedResponsePayload<'SPP_RECONCILE_SUBMISSIONS'>['submissions'][number];

export type SppSubmissionLockSnapshot = {
  submissions: SppSubmissionLockState[];
  failure: { name: string; message: string } | null;
  reconciling: boolean;
};

const emptySnapshot: SppSubmissionLockSnapshot = {
  submissions: [],
  failure: null,
  reconciling: false,
};
let published: SppSubmissionLockSnapshot = emptySnapshot;
const listeners = new Set<(snapshot: SppSubmissionLockSnapshot) => void>();

function publish(next: SppSubmissionLockSnapshot): void {
  published = next;
  for (const listener of listeners) listener(next);
}

async function reconcileNow(): Promise<SppSubmissionLockSnapshot> {
  publish({ ...published, reconciling: true });
  try {
    const result = await sendIpcMessage('SPP_RECONCILE_SUBMISSIONS', {});
    const next: SppSubmissionLockSnapshot = {
      submissions: result.submissions,
      failure: result.failure ?? null,
      reconciling: false,
    };
    publish(next);
    return next;
  } catch (error: unknown) {
    const next: SppSubmissionLockSnapshot = {
      submissions: published.submissions,
      failure: {
        name: error instanceof Error && error.name ? error.name.slice(0, 80) : 'Error',
        message: error instanceof Error ? error.message.slice(0, 180) : 'Reconcile failed',
      },
      reconciling: false,
    };
    publish(next);
    return next;
  }
}

/** Latest reconcile snapshot for UI that is not currently mounted on the hook. */
export function readSppSubmissionLock(): SppSubmissionLockSnapshot {
  return published;
}

/** Read-only reconcile on open. Returns locked/pending rows, reconciling, and a failure. */
export function useSppSubmissionReconcile(): SppSubmissionLockSnapshot & {
  refresh: () => Promise<SppSubmissionLockSnapshot>;
} {
  const [snapshot, setSnapshot] = useState<SppSubmissionLockSnapshot>(published);

  useEffect(() => {
    listeners.add(setSnapshot);
    void reconcileNow();
    return () => {
      listeners.delete(setSnapshot);
    };
  }, []);

  const refresh = useCallback(() => reconcileNow(), []);

  return { ...snapshot, refresh };
}

/**
 * Mounted once for popup.html and webapp.html.
 * webapp/main.ts imports the popup entry, so the full-page wallet runs this
 * same read. The snapshot is published for SPP UI.
 */
export function SppSubmissionReconcileOnOpen(): null {
  useSppSubmissionReconcile();
  return null;
}

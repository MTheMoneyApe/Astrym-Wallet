import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import { getNymRuntimeController } from '../nym/NymRuntimeController.js';
import { reconcileStoredUnresolvedSubmissions } from '../spp/sppSubmissionReconcile.js';

type FetchRead = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Read-only reconcile. getTransaction goes through the caller's Nym/transport
 * fetch, which is the existing Soroban read allowlist. No broadcast.
 */
export function createSppReconcileSubmissionsHandler(deps?: { fetchRead?: FetchRead }) {
  return async (
    _payload: ValidatedRequestPayload<'SPP_RECONCILE_SUBMISSIONS'>,
  ): Promise<ValidatedResponsePayload<'SPP_RECONCILE_SUBMISSIONS'>> => {
    const fetchRead = deps?.fetchRead ?? getNymRuntimeController().getStellarFetch();
    const submissions = await reconcileStoredUnresolvedSubmissions({ fetchRead });
    return { submissions };
  };
}

import { openSppHostInternal } from '../spp-host/openSppHost.js';
import { sendIpcMessage } from './ipc.js';

/** Bring the private-send page forward so its storage approval can be seen. */
export function focusSppHost(): void {
  void openSppHostInternal({ active: true });
}

/** Ask the service worker to start setup again and focus the private-send page. */
export function retrySppPrepare(): void {
  void sendIpcMessage('SPP_RETRY_PREPARE', {}).catch(() => {
    // The worker publishes a failed prepare status when the host cannot open.
  });
}

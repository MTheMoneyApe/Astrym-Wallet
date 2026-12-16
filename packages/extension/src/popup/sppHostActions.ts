import { startSppAutoPrepareAfterNymConnect } from '../background/spp/sppAutoPrepare.js';
import { openSppHostInternal } from '../spp-host/openSppHost.js';

/** Bring the private-send page forward so its storage approval can be seen. */
export function focusSppHost(): void {
  void openSppHostInternal({ active: true });
}

/** Start setup again and focus the private-send page. */
export function retrySppPrepare(): void {
  void startSppAutoPrepareAfterNymConnect();
}

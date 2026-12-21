import { SPP_WEB_ORIGIN } from '@solanym/wallet-core/src/stellar/spp/sppStorageUnlockGate.js';

type Sender = { id: string; url: string };
type Receiver = (message: unknown, sender: Sender) => unknown;
const WEB_ID = 'astrym-android-webapp';
const roles = new WeakMap<object, 'host' | 'worker'>();
let background: Receiver | undefined;
let host: Receiver | undefined;

export function isProductionWallet(): boolean {
  if (typeof chrome === 'undefined' || chrome.runtime?.id !== WEB_ID ||
      typeof window === 'undefined' || window.top !== window || !window.isSecureContext) return false;
  const url = new URL(window.location.href);
  return url.origin === SPP_WEB_ORIGIN && url.pathname === '/webapp.html' &&
    !url.username && !url.password;
}

// These references never cross runtime.sendMessage, postMessage or storage.
// A page-supplied object with the same fields has no role.
export function embeddedRole(sender: object | undefined): 'host' | 'worker' | undefined {
  return sender && isProductionWallet() ? roles.get(sender) : undefined;
}

export function installEmbeddedReceiver(role: 'host' | 'worker', receive: Receiver): () => void {
  if (!isProductionWallet()) return () => {};
  if (role === 'host') {
    if (host) throw new Error('SPP host already bound');
    host = receive;
  } else {
    if (background) throw new Error('SPP background already bound');
    background = receive;
  }
  return () => {
    if (host === receive) host = undefined;
    if (background === receive) background = undefined;
  };
}

export async function sendSppInternal<T extends { type: string }>(from: 'host' | 'worker', message: T): Promise<unknown> {
  if (chrome.runtime.id !== WEB_ID) return chrome.runtime.sendMessage(message);
  if (!isProductionWallet()) throw new Error('SPPMSG:WEB_ORIGIN');
  const receiver = from === 'host' ? background : host;
  const data = structuredClone(message);
  const allowed = from === 'host'
    ? ['SPP_AUTHORIZE_STORAGE_UNLOCK', 'SPP_HOST_SIGN', 'SPP_HOST_NYM_FETCH', 'SPP_HOST_POOL_LIFECYCLE']
    : ['SPP_HOST_ACCOUNT_QUERY', 'SPP_HOST_EXECUTE_PRIVATE_PAYMENT', 'SPP_HOST_POOL_LIFECYCLE'];
  if (!receiver || !allowed.includes(data.type)) throw new Error('SPPMSG:BRIDGE_UNAVAILABLE');
  if (from === 'worker' && data.type === 'SPP_HOST_POOL_LIFECYCLE'
      && (data as { state?: unknown }).state !== 'cleared') {
    throw new Error('SPPMSG:BRIDGE_UNAVAILABLE');
  }
  const sender = Object.freeze({ id: WEB_ID, url: SPP_WEB_ORIGIN + '/webapp.html' });
  roles.set(sender, from);
  try {
    return structuredClone(await receiver(data, sender));
  } finally {
    roles.delete(sender);
  }
}

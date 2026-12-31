import { sendSppInternal } from '../shared/sppEmbeddedTransport.js';
/**
 * Temporarily route same-origin Soroban RPC fetch through the SW Nym transport.
 * Fail-closed: non-Soroban origins keep the previous fetch; Nym failures propagate.
 */

import {
  SPP_HOST_BRIDGE_CHANNEL,
  parseSppHostNymFetchResult,
  type SppHostNymFetchRequest,
} from '../shared/sppHostBridge.js';

export type SppHostNymFetchSender = (message: SppHostNymFetchRequest) => Promise<unknown>;

async function defaultSend(message: SppHostNymFetchRequest): Promise<unknown> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('chrome.runtime.sendMessage unavailable for SPP Nym fetch proxy');
  }
  return sendSppInternal('host', message);
}

function asUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function sameOrigin(url: string, rpcUrl: string): boolean {
  return new URL(url, globalThis.location?.href).origin === new URL(rpcUrl).origin;
}

// Compare parsed URLs: the deployment config uses a trailing slash on the
// root Testnet RPC URL, while the payment handler default omits it.
function sameRpcUrl(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return new URL(a).href === new URL(b).href;
  } catch {
    return false;
  }
}

let active: { rpcUrl: string; send: SppHostNymFetchSender; count: number; restore: () => void } | undefined;

function releaseProxy() {
  if (active && --active.count === 0) {
    active.restore();
    active = undefined;
  }
}

/**
 * Run `fn` while same-origin Soroban requests use the SW Nym fetch proxy.
 * Restores globalThis.fetch in finally. Does not mutate fetch for other origins.
 */
export async function withSppHostNymFetchProxy<T>(
  rpcUrl: string,
  fn: () => Promise<T>,
  send: SppHostNymFetchSender = defaultSend,
): Promise<T> {
  if (active) {
    if (!sameRpcUrl(active.rpcUrl, rpcUrl) || active.send !== send) throw new Error('Conflicting Nym proxy scope');
    active.count++;
    try { return await fn(); } finally { releaseProxy(); }
  }
  const previous = globalThis.fetch;
  const routed: typeof fetch = async (input, init) => {
    const url = asUrl(input);
    if (!sameOrigin(url, rpcUrl)) {
      return previous.call(globalThis, input, init);
    }
    const original = typeof Request !== 'undefined' && input instanceof Request ? input : undefined;
    const id = crypto.randomUUID();
    const headers: Record<string, string> = {};
    if (init?.headers || original) {
      const h = new Headers(init?.headers ?? original?.headers);
      h.forEach((value, key) => {
        headers[key] = value;
      });
    }
    let body: string | undefined;
    if (init?.body != null && typeof init.body === 'string') {
      body = init.body;
    } else if (init?.body != null) {
      if (!(init.body instanceof ArrayBuffer || ArrayBuffer.isView(init.body))) throw new Error('Unsupported RPC body');
      body = new TextDecoder('utf-8', { fatal: true }).decode(init.body);
    } else if (original?.body) {
      body = await original.clone().text();
    }
    const request: SppHostNymFetchRequest = {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH',
      id,
      payload: {
        rpcUrl,
        url,
        method: (init?.method ?? original?.method ?? 'GET').toUpperCase(),
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
        ...(body !== undefined ? { body } : {}),
      },
    };
    const raw = await send(request);
    const result = parseSppHostNymFetchResult(raw);
    if (!result || result.id !== id) {
      throw new Error('SPP Nym fetch proxy: invalid SW response');
    }
    if (!result.ok) {
      throw new Error(`SPP Nym fetch proxy failed (${result.code}): ${result.message}`);
    }
    const response = new Response(result.bodyText, {
      status: result.status,
      statusText: result.statusText,
      headers: result.headers,
    });
    Object.defineProperty(response, 'url', {
      value: new URL(url, globalThis.location?.href).href,
      configurable: true,
    });
    return response;
  };

  active = { rpcUrl, send, count: 1, restore: () => { globalThis.fetch = previous; } };
  globalThis.fetch = routed;
  try {
    return await fn();
  } finally {
    releaseProxy();
  }
}

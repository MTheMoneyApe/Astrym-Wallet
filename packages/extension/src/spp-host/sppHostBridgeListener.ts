import { sendSppInternal, installEmbeddedReceiver, embeddedRole } from '../shared/sppEmbeddedTransport.js';
/**
 * Install spp-host runtime message listeners for the SW bridge.
 * Safe to call once from main.ts after the controller is constructed.
 */

import {
  isSppHostBridgeMessage,
  parseSppHostAccountQueryRequest,
  parseSppHostExecuteRequest,
  type SppHostLifecycleEvent,
} from '../shared/sppHostBridge.js';
import { executeSppHostAccountQuery } from './sppHostAccountQuery.js';
import {
  clearSppHostWritePool,
  executeSppHostWritePool,
  setSppHostLifecyclePublisher,
} from './sppHostWritePool.js';

export type SppHostBridgeListenerHandles = {
  dispose: () => void;
};

/**
 * Execute, account-query, and lifecycle-clear are accepted only from the
 * MV3 service worker: same extension id, no tab, and either no URL or
 * `chrome-extension://<id>/background.js`. A page path, including
 * `/webapp.html`, is not a worker. The Android shim shares one document
 * and is not treated as a service worker here.
 */
export function isSppServiceWorkerSender(
  sender: { id?: string | undefined; url?: string | undefined; tab?: unknown } | undefined,
  runtimeId: string | undefined,
): boolean {
  if (!runtimeId || !sender?.id || sender.id !== runtimeId) return false;
  if (sender.tab != null) return false;
  if (runtimeId === 'astrym-android-webapp') return embeddedRole(sender) === 'worker';
  if (!sender.url) return true;
  let parsed: URL;
  try {
    parsed = new URL(sender.url);
  } catch {
    return false;
  }
  return parsed.protocol === 'chrome-extension:'
    && parsed.host === runtimeId
    && parsed.pathname === '/background.js';
}

function publishLifecycleToBackground(event: SppHostLifecycleEvent): void {
  try {
    if (typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function') {
      void sendSppInternal('host', event).catch(() => undefined);
    }
  } catch {
    // Host may outlive the SW briefly; lifecycle is best-effort.
  }
}

/**
 * Listen for execute requests from the SW and publish lifecycle events back.
 * Also clears the write pool when the SW broadcasts a disconnect lifecycle clear
 * is not required here — host clears on its own when told via custom event.
 */
export function installSppHostBridgeListener(): SppHostBridgeListenerHandles {
  setSppHostLifecyclePublisher(publishLifecycleToBackground);

  const onMessage = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: unknown) => void,
  ): boolean => {
    if (!isSppHostBridgeMessage(message)) return false;
    if (!isSppServiceWorkerSender(sender, chrome.runtime?.id)) return false;

    const accountQuery = parseSppHostAccountQueryRequest(message);
    if (accountQuery) {
      void executeSppHostAccountQuery(accountQuery)
        .then((result) => sendResponse(result))
        .catch((cause: unknown) => {
          const messageText = cause instanceof Error ? cause.message : 'host account query failed';
          sendResponse({
            channel: accountQuery.channel,
            type: 'SPP_HOST_ACCOUNT_QUERY_RESULT',
            id: accountQuery.id,
            ok: false,
            code: 'EXECUTION_FAILED',
            message: messageText.slice(0, 500),
          });
        });
      return true;
    }

    const request = parseSppHostExecuteRequest(message);
    if (!request) return false;

    void executeSppHostWritePool(request)
      .then((result) => sendResponse(result))
      .catch((cause: unknown) => {
        const messageText = cause instanceof Error ? cause.message : 'host execute failed';
        sendResponse({
          channel: request.channel,
          type: 'SPP_HOST_EXECUTE_PRIVATE_PAYMENT_RESULT',
          id: request.id,
          ok: false,
          code: 'EXECUTION_FAILED',
          message: messageText.slice(0, 500),
        });
      });
    // Keep the message channel open for the async response.
    return true;
  };

  const onDisconnectClear = (
    message: unknown,
    sender: chrome.runtime.MessageSender,
  ): void => {
    if (!isSppHostBridgeMessage(message)) return;
    if (!isSppServiceWorkerSender(sender, chrome.runtime?.id)) return;
    const maybe = message as { type?: string; state?: string };
    if (maybe.type === 'SPP_HOST_POOL_LIFECYCLE' && maybe.state === 'cleared') {
      clearSppHostWritePool('background cleared lifecycle');
    }
  };

  if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
    chrome.runtime.onMessage.addListener(onMessage);
    chrome.runtime.onMessage.addListener(onDisconnectClear);
  }

  const release = installEmbeddedReceiver('host', (message, sender) => {
    const maybe = message as { type?: string; state?: string } | null;
    if (maybe && typeof maybe === 'object' && maybe.type === 'SPP_HOST_POOL_LIFECYCLE') {
      if (!isSppServiceWorkerSender(sender, chrome.runtime?.id) || maybe.state !== 'cleared') {
        return Promise.reject(new Error('SPPMSG:BRIDGE_UNAVAILABLE'));
      }
      onDisconnectClear(message, sender);
      return Promise.resolve({ ok: true });
    }
    return new Promise((resolve, reject) => {
      if (!onMessage(message, sender, resolve)) reject(new Error('SPPMSG:BRIDGE_UNAVAILABLE'));
    });
  });
  return {
    dispose: () => {
      release();
      setSppHostLifecyclePublisher(null);
      if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
        chrome.runtime.onMessage.removeListener(onMessage);
        chrome.runtime.onMessage.removeListener(onDisconnectClear);
      }
      clearSppHostWritePool('listener disposed');
    },
  };
}

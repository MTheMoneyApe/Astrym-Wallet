import { describe, expect, it, vi } from 'vitest';

const sendIpcMessage = vi.hoisted(() => vi.fn(async () => ({ started: true as const })));

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { sendMessage: vi.fn() } },
}));

vi.mock('../../src/popup/ipc.js', () => ({
  sendIpcMessage: (...args: unknown[]) => sendIpcMessage(...args),
}));

vi.mock('../../src/spp-host/openSppHost.js', () => ({
  openSppHostInternal: vi.fn(async () => undefined),
}));

import { retrySppPrepare } from '../../src/popup/sppHostActions.js';

describe('retrySppPrepare', () => {
  it('asks the service worker to retry instead of running setup in the popup', () => {
    retrySppPrepare();
    expect(sendIpcMessage).toHaveBeenCalledWith('SPP_RETRY_PREPARE', {});
  });
});

// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import path from 'node:path';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const sendIpcMessage = vi.hoisted(() => vi.fn());

vi.mock('webextension-polyfill', () => ({
  default: { runtime: { sendMessage: vi.fn() } },
}));

vi.mock('../../src/popup/ipc.js', () => ({
  sendIpcMessage,
}));

import {
  readSppSubmissionLock,
  useSppSubmissionReconcile,
} from '../../src/popup/useSppSubmissionReconcile.js';

function Probe() {
  const snapshot = useSppSubmissionReconcile();
  return React.createElement('pre', { 'data-testid': 'locks' }, JSON.stringify(snapshot));
}

describe('useSppSubmissionReconcile', () => {
  afterEach(() => {
    sendIpcMessage.mockReset();
    document.body.innerHTML = '';
  });

  it('asks the service worker to reconcile when the popup opens and returns the lock state', async () => {
    sendIpcMessage.mockResolvedValue({
      submissions: [{
        fingerprint: 'fp-popup-01',
        locked: true,
        pending: true,
        confirmation: 'unknown',
      }],
      failure: null,
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(Probe));
    });
    const snapshot = {
      submissions: [{
        fingerprint: 'fp-popup-01',
        locked: true,
        pending: true,
        confirmation: 'unknown',
      }],
      failure: null,
      reconciling: false,
    };
    expect(sendIpcMessage).toHaveBeenCalledWith('SPP_RECONCILE_SUBMISSIONS', {});
    expect(container.querySelector('[data-testid="locks"]')?.textContent).toBe(JSON.stringify(snapshot));
    expect(readSppSubmissionLock()).toEqual(snapshot);
    await act(async () => {
      root.unmount();
    });
  });

  it('documents that webapp.html mounts the same popup reconcile hook', () => {
    const webapp = readFileSync(path.resolve('src/webapp/main.ts'), 'utf8');
    const popup = readFileSync(path.resolve('src/popup/index.tsx'), 'utf8');
    expect(webapp).toContain("import('../popup/index.js')");
    expect(popup).toContain('SppSubmissionReconcileOnOpen');
  });
});

// @vitest-environment jsdom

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

import { useSppSubmissionReconcile } from '../../src/popup/useSppSubmissionReconcile.js';

function Probe() {
  const submissions = useSppSubmissionReconcile();
  return React.createElement('pre', { 'data-testid': 'locks' }, JSON.stringify(submissions));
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
    });
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(React.createElement(Probe));
    });
    expect(sendIpcMessage).toHaveBeenCalledWith('SPP_RECONCILE_SUBMISSIONS', {});
    expect(container.querySelector('[data-testid="locks"]')?.textContent).toBe(JSON.stringify([{
      fingerprint: 'fp-popup-01',
      locked: true,
      pending: true,
      confirmation: 'unknown',
    }]));
    await act(async () => {
      root.unmount();
    });
  });
});

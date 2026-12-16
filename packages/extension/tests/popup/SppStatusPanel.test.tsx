/**
 * Fase 5F — presentational SPP status panel (no SDK / IPC).
 */

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

// The panel renders SppAccountPanel, which imports ipc.ts. That module
// imports webextension-polyfill at load time, and the polyfill throws unless
// chrome.runtime.id exists. This file renders markup only, so both the
// browser API and the IPC client stay mocked.
vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: { sendMessage: vi.fn() },
  },
}));

vi.mock('../../src/popup/ipc.js', () => ({
  sendIpcMessage: vi.fn(async () => ({ success: false })),
}));

import { SppStatusPanel } from '../../src/popup/SppStatusPanel.js';
import type { SppIntegrationSnapshot } from '@solanym/wallet-core/src/stellar/spp/SppIntegrationStatus.js';

function snap(partial: Partial<SppIntegrationSnapshot>): SppIntegrationSnapshot {
  return {
    availability: 'not_initialized',
    facadePackaged: true,
    sessionState: null,
    error: null,
    capabilities: {
      read_only_session: false,
      private_payments: false,
      storage_lab_host: false,
    },
    ...partial,
  };
}

describe('SppStatusPanel', () => {
  it('shows not-initialized packaged state without payment actions', () => {
    const markup = renderToStaticMarkup(
      React.createElement(SppStatusPanel, { snapshot: snap({}) }),
    );
    expect(markup).toContain('data-testid="spp-status-panel"');
    expect(markup).toContain('data-spp-availability="not_initialized"');
    expect(markup).toContain('Private send is installed, but not set up yet');
    expect(markup).toContain('Private send: unavailable');
    expect(markup).not.toContain('write_pool_ready');
    expect(markup).toContain('data-testid="spp-prepare-phase"');
    expect(markup).toContain('data-spp-session="none"');
    expect(markup).not.toContain('Preparar sesión SPP');
    expect(markup).not.toContain('spp-host.html');
    expect(markup).not.toContain('Client.new');
    expect(markup).not.toContain('Deposit');
  });

  it('shows probing label without inventing readiness', () => {
    const markup = renderToStaticMarkup(
      React.createElement(SppStatusPanel, { snapshot: snap({}), probing: true }),
    );
    expect(markup).toContain('data-spp-availability="probing"');
    expect(markup).toContain('Checking private send files');
  });

  it('shows unavailable and error copy when provided', () => {
    const unavailable = renderToStaticMarkup(
      React.createElement(SppStatusPanel, {
        snapshot: snap({
          availability: 'unavailable',
          facadePackaged: false,
          error: { code: 'FACADE_UNAVAILABLE', message: 'SPP facade is not packaged for this surface' },
        }),
      }),
    );
    expect(unavailable).toContain('Private send is unavailable');
    expect(unavailable).toContain('data-spp-error="FACADE_UNAVAILABLE"');

    const errored = renderToStaticMarkup(
      React.createElement(SppStatusPanel, {
        snapshot: snap({
          availability: 'error',
          error: { code: 'SESSION_ERROR', message: 'session failed' },
        }),
      }),
    );
    expect(errored).toContain('Private send needs attention');
    expect(errored).toContain('Private send could not continue. Try again.');
    expect(errored).not.toContain('session failed');
  });

  it('does not advertise private payments even when read-only is active', () => {
    const markup = renderToStaticMarkup(
      React.createElement(SppStatusPanel, {
        snapshot: snap({
          availability: 'ready',
          sessionState: 'ready',
          capabilities: {
            read_only_session: true,
            private_payments: false,
            storage_lab_host: false,
          },
        }),
      }),
    );
    expect(markup).toContain('Private send is ready to view');
    expect(markup).toContain('Read-only session: active');
    expect(markup).toContain('Private send: unavailable');
  });

  it('keeps the private-payments option closed until Nym is connected', () => {
    const closed = renderToStaticMarkup(
      React.createElement(SppStatusPanel, {
        snapshot: snap({}),
        nymMode: 'direct',
        nymConnected: false,
        sppSelected: true,
        onToggleSpp: () => undefined,
      }),
    );
    expect(closed).toContain('data-spp-nym-gate="closed"');
    expect(closed).toContain('needs Nym to be connected');
    expect(closed).toContain('disabled');

    const open = renderToStaticMarkup(
      React.createElement(SppStatusPanel, {
        snapshot: snap({
          availability: 'ready',
          sessionState: 'ready',
          capabilities: {
            read_only_session: true,
            private_payments: true,
            storage_lab_host: false,
          },
        }),
        nymMode: 'nym',
        nymConnected: true,
        sppSelected: true,
        onToggleSpp: () => undefined,
      }),
    );
    expect(open).toContain('data-spp-nym-gate="open"');
    expect(open).toContain('data-testid="spp-option-toggle"');
    expect(open).toContain('checked');
    expect(open).toContain('data-testid="spp-pool-contract"');
    expect(open).not.toContain('Preparar sesión SPP');
    expect(open).toContain('Private send: available');
    expect(open).toContain('Use private send');
  });

  it('labels uninitialized session as constructed not initialized', () => {
    const markup = renderToStaticMarkup(
      React.createElement(SppStatusPanel, {
        snapshot: snap({
          availability: 'not_initialized',
          sessionState: 'uninitialized',
        }),
        sessionGeneration: 3,
      }),
    );
    expect(markup).toContain('data-spp-session-state="uninitialized"');
    expect(markup).toContain('built, not initialized');
    expect(markup).toContain('data-spp-generation="3"');
    expect(markup).toContain('Private send: unavailable');
  });
});

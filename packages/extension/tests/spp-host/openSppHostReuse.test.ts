import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import {
  openSppHostInternal,
  resetSppHostOpenLockForTests,
} from '../../src/spp-host/openSppHost.js';

const tabs = {
  query: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  get: vi.fn(),
  reload: vi.fn(),
};
const runtime = {
  getContexts: vi.fn(),
};
const windows = { update: vi.fn() };

beforeEach(() => {
  resetSppHostOpenLockForTests();
  tabs.query.mockReset();
  tabs.create.mockReset();
  tabs.update.mockReset();
  tabs.get.mockReset();
  tabs.reload.mockReset();
  runtime.getContexts.mockReset();
  windows.update.mockReset();
  (globalThis as { chrome?: unknown }).chrome = {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) => `chrome-extension://test-extension-id/${path}`,
      getContexts: runtime.getContexts,
    },
    tabs: {
      ...tabs,
      create: tabs.create,
      query: tabs.query,
      update: tabs.update,
      get: tabs.get,
      reload: tabs.reload,
    },
    windows,
  };
});

afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

describe('openSppHostInternal tab reuse', () => {
  it('focuses an existing spp-host tab instead of creating another', async () => {
    runtime.getContexts.mockResolvedValue([{ tabId: 42 }]);
    tabs.get.mockResolvedValue({ id: 42, windowId: 7 });
    tabs.update.mockResolvedValue({});
    windows.update.mockResolvedValue({});
    await openSppHostInternal({ active: true });
    expect(tabs.create).not.toHaveBeenCalled();
    expect(tabs.update).toHaveBeenCalledWith(42, { active: true });
    expect(tabs.reload).not.toHaveBeenCalled();
  });

  it('reloads an existing spp-host tab when prepare starts again', async () => {
    runtime.getContexts.mockResolvedValue([{ tabId: 42 }]);
    tabs.get.mockResolvedValue({ id: 42, windowId: 7 });
    tabs.update.mockResolvedValue({});
    tabs.reload.mockResolvedValue(undefined);
    windows.update.mockResolvedValue({});
    await openSppHostInternal({ active: true, reload: true });
    expect(tabs.create).not.toHaveBeenCalled();
    expect(tabs.reload).toHaveBeenCalledWith(42);
  });

  it('coalesces concurrent open requests while the host lookup is pending', async () => {
    let resolveContexts!: (contexts: Array<{ tabId?: number }>) => void;
    runtime.getContexts.mockImplementation(
      () => new Promise((resolve) => {
        resolveContexts = resolve;
      }),
    );
    tabs.create.mockResolvedValue({ id: 99 });

    const first = openSppHostInternal({ active: false });
    const second = openSppHostInternal({ active: false });

    // Let the serialized lookup begin, then release it and await both callers.
    expect(runtime.getContexts).toHaveBeenCalledTimes(1);
    resolveContexts([]);
    await Promise.all([first, second]);
    const coalescedUrl = tabs.create.mock.calls[0]?.[0]?.url;
    expect(coalescedUrl).toEqual(expect.stringContaining('spp-host.html'));
  });

  it('creates a tab when none exists', async () => {
    runtime.getContexts.mockResolvedValue([]);
    tabs.create.mockResolvedValue({ id: 1 });
    await openSppHostInternal({ active: false });
    const createdUrl = tabs.create.mock.calls[0]?.[0]?.url;
    expect(createdUrl).toEqual(expect.stringContaining('spp-host.html'));
  });
});

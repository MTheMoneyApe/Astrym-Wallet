import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const EXT_ROOT = join(__dirname, '../..');
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import {
  installSppHostProverOpeningCapture,
  readSppHostProverCapturesForTests,
  rememberSppHostProverCaptureForTests,
  resetSppHostProverOpeningsForTests,
} from '../../src/spp-host/sppHostProverOpenings.js';

function leKey(byte: number): string {
  const bytes = Buffer.alloc(32);
  bytes[0] = byte;
  return bytes.toString('hex');
}

function commit(amount: bigint, key: string, blinding: string): string {
  return sppNoteCommitment(amount, Buffer.from(key, 'hex'), Buffer.from(blinding, 'hex'))
    .toString(16)
    .padStart(64, '0');
}

describe('SPP prover opening capture', () => {
  it('keeps a captured prover plan available for the signing path', () => {
    resetSppHostProverOpeningsForTests();
    const blinding = leKey(3);
    rememberSppHostProverCaptureForTests({
      outputAmounts: ['25', '7'],
      recipientNoteKeys: [`0x${leKey(5)}`, null],
      samples: [Array.from(Buffer.from(blinding, 'hex'))],
    });
    const stored = readSppHostProverCapturesForTests();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.outputAmounts).toEqual(['25', '7']);
    expect(stored[0]?.recipientNoteKeys[0]).toBe(`0x${leKey(5)}`);
    expect(commit(25n, leKey(5), blinding)).toMatch(/^[0-9a-f]{64}$/);
    expect(commit(25n, leKey(5), blinding)).not.toBe(commit(25n, leKey(6), blinding));
  });
});

describe('SPP prover opening delivery to the service worker', () => {
  const read = (rel: string) => readFileSync(join(EXT_ROOT, rel), 'utf8');

  it('publishes openings from the worker over BroadcastChannel instead of chrome.runtime', () => {
    const worker = read('public/spp-prover-openings-worker.js');
    expect(worker).not.toContain('chrome.runtime.sendMessage');
    expect(worker).not.toContain('BroadcastChannel');
    expect(worker).toContain("const PORT_HANDSHAKE = 'astrym-spp-openings-port'");
    expect(worker).toContain('capturePort.postMessage({');
    expect(worker).toContain('return originalPost(message, transfer);');
    expect(worker).toContain('samples: samplesForVerification(plan, samples),');
  });

  it('relays host-received openings to the service worker over the host bridge', () => {
    const host = read('src/spp-host/sppHostProverOpenings.ts');
    expect(host).toContain('relaySppProverCaptureToServiceWorker(data);');
    expect(host).toContain("type: 'SPP_HOST_PROVER_CAPTURE'");
    expect(host).toContain("channel: 'astrym-spp-host-bridge'");
  });

  it('accepts relayed opening captures only from the openings worker or the spp-host document', () => {
    const background = read('src/background/index.ts');
    expect(background).toContain('!(fromOpeningsWorker || isSppHostDocumentSender(sender))');
    expect(background).toContain("workerPath === '/spp-prover-openings-worker.js'");
  });
});

describe('SPP prover opening private port', () => {
  it('relays a capture only from the openings worker port owned by this host', async () => {
    const savedWorker = globalThis.Worker;
    const savedLocation = globalThis.location;
    const savedChrome = (globalThis as { chrome?: unknown }).chrome;
    const sendMessage = vi.fn(async () => ({ ok: true }));
    class FakeWorker {
      readonly url: string;
      posted: Array<{ message: unknown; transfer?: Transferable[] | undefined }> = [];
      constructor(url: string | URL) {
        this.url = String(url);
      }
      postMessage(message: unknown, transfer?: Transferable[]): void {
        this.posted.push({ message, transfer });
      }
      addEventListener(): void {}
      terminate(): void {}
    }
    Object.defineProperty(globalThis, 'location', {
      configurable: true,
      value: { href: 'https://extension.test/spp-host.html', origin: 'https://extension.test' },
    });
    Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: FakeWorker });
    Object.defineProperty(globalThis, 'chrome', {
      configurable: true,
      value: { runtime: { sendMessage } },
    });
    try {
      resetSppHostProverOpeningsForTests();
      installSppHostProverOpeningCapture();
      const worker = new Worker('https://extension.test/spp/dist/workers/prover-worker.js') as unknown as FakeWorker;
      const handshake = worker.posted[0];
      expect(handshake?.message).toEqual({ type: 'astrym-spp-openings-port' });
      const ownedPort = handshake?.transfer?.[0] as MessagePort;
      expect(ownedPort).toBeTruthy();
      const capture = {
        outputAmounts: ['25', '7'] as [string, string],
        recipientNoteKeys: [`0x${leKey(5)}`, null] as [string | null, string | null],
        samples: [Array.from(Buffer.from(leKey(3), 'hex'))],
      };
      ownedPort.postMessage(capture);
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      expect(sendMessage).toHaveBeenCalledWith({
        channel: 'astrym-spp-host-bridge',
        type: 'SPP_HOST_PROVER_CAPTURE',
        payload: capture,
      });
      expect(readSppHostProverCapturesForTests()).toEqual([capture]);

      const foreign = new MessageChannel();
      foreign.port1.start();
      foreign.port2.postMessage({
        outputAmounts: ['1', '2'],
        recipientNoteKeys: [null, null],
        samples: [Array.from(Buffer.alloc(32, 9))],
      });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(sendMessage).toHaveBeenCalledOnce();
      expect(readSppHostProverCapturesForTests()).toHaveLength(1);
      foreign.port1.close();
      foreign.port2.close();
      ownedPort.close();
    } finally {
      resetSppHostProverOpeningsForTests();
      Object.defineProperty(globalThis, 'Worker', { configurable: true, writable: true, value: savedWorker });
      Object.defineProperty(globalThis, 'location', { configurable: true, value: savedLocation });
      Object.defineProperty(globalThis, 'chrome', { configurable: true, value: savedChrome });
    }
  });
});

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const EXT_ROOT = join(__dirname, '../..');
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import {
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
    expect(worker).toContain('new BroadcastChannel(CHANNEL)');
    expect(worker).toContain("const CHANNEL = 'astrym-spp-prover-openings'");
    expect(worker).toContain('return originalPost(message, transfer);');
    expect(worker).toContain('samples: plan.outputBlindings.concat(samples.slice()),');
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

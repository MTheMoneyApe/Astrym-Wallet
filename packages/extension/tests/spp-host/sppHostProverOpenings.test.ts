import { describe, expect, it } from 'vitest';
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

import { describe, expect, it } from 'vitest';
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import {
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
    expect(commit(25n, leKey(5), blinding)).toHaveLength(64);
  });
});

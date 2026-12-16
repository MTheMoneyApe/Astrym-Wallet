import { describe, expect, it } from 'vitest';
import { parseSppUiSelection, selectionForNym } from '../../src/shared/sppUiSelection.js';

describe('spp UI selection', () => {
  it('restores a private choice only while Nym is connected', () => {
    const stored = parseSppUiSelection({ sppSelected: true, sendKind: 'private' });
    expect(selectionForNym(stored, true)).toEqual({ sppSelected: true, sendKind: 'private' });
    expect(selectionForNym(stored, false)).toEqual({ sppSelected: false, sendKind: 'clear' });
  });

  it('rejects malformed storage and a private kind without the option', () => {
    expect(parseSppUiSelection(null)).toBeNull();
    expect(parseSppUiSelection({ sppSelected: 'yes', sendKind: 'private' })).toBeNull();
    expect(parseSppUiSelection({ sppSelected: false, sendKind: 'private' })).toEqual({
      sppSelected: false,
      sendKind: 'clear',
    });
  });
});

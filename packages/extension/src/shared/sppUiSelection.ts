/** Popup choice for private send. Survives the popup closing. */

export const SPP_UI_SELECTION_KEY = 'astrym_spp_ui_selection_v1' as const;

export type SppUiSelection = {
  sppSelected: boolean;
  sendKind: 'clear' | 'private';
};

export function parseSppUiSelection(raw: unknown): SppUiSelection | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { sppSelected?: unknown; sendKind?: unknown };
  if (typeof value.sppSelected !== 'boolean') return null;
  if (value.sendKind !== 'clear' && value.sendKind !== 'private') return null;
  if (!value.sppSelected && value.sendKind === 'private') return { sppSelected: false, sendKind: 'clear' };
  return { sppSelected: value.sppSelected, sendKind: value.sendKind };
}

/**
 * Restore a saved private-send choice only while Nym is connected.
 * A disconnect clears the in-memory choice and leaves storage untouched.
 */
export function selectionForNym(stored: SppUiSelection | null, nymConnected: boolean): SppUiSelection {
  if (!nymConnected || !stored?.sppSelected) return { sppSelected: false, sendKind: 'clear' };
  return stored;
}

import { SPP_STORAGE_UNLOCK_TTL_MS } from '@solanym/wallet-core/src/stellar/spp/sppStorageUnlockGate.js';

/** When the storage or key-derivation dialog actually opened. Not the prepare phase time. */
export const SPP_CONSENT_DIALOG_OPENED_AT_KEY = 'astrym_spp_consent_dialog_opened_at_v1' as const;

export type SppConsentDialogKind = 'storage' | 'kdf';

export type SppConsentDialogOpen = {
  kind: SppConsentDialogKind;
  openedAt: number;
};

export function parseSppConsentDialogOpen(raw: unknown): SppConsentDialogOpen | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as { kind?: unknown; openedAt?: unknown };
  if (value.kind !== 'storage' && value.kind !== 'kdf') return null;
  if (typeof value.openedAt !== 'number' || !Number.isFinite(value.openedAt)) return null;
  return { kind: value.kind, openedAt: value.openedAt };
}

export function consentSecondsLeft(openedAt: number, now: number): number {
  return Math.max(0, Math.ceil((openedAt + SPP_STORAGE_UNLOCK_TTL_MS - now) / 1000));
}

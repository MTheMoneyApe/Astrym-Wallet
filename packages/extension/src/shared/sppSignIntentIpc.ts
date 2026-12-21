import type { SppSignIntent } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import type { SppSignIntentSchema } from './ipcSchemas.js';
import type { z } from 'zod';

type SppSignIntentIpc = z.infer<typeof SppSignIntentSchema>;

/** Copy a validated IPC intent onto SppSignIntent without optional `undefined` fields. */
export function sppSignIntentFromIpc(intent: SppSignIntentIpc): SppSignIntent {
  const mapped: SppSignIntent = {
    operation: intent.operation,
    amountStroops: intent.amountStroops,
    recipient: intent.recipient,
    networkPassphrase: intent.networkPassphrase,
    poolContractId: intent.poolContractId,
    registryContractId: intent.registryContractId,
    tokenContractId: intent.tokenContractId,
    registerNoteKeyHex: intent.registerNoteKeyHex,
    registerEncryptionKeyHex: intent.registerEncryptionKeyHex,
    registerNoteKeyProofHex: intent.registerNoteKeyProofHex,
    registerEncryptionKeySignatureHex: intent.registerEncryptionKeySignatureHex,
    registerOwnerSignatureHex: intent.registerOwnerSignatureHex,
    maxFeeStroops: intent.maxFeeStroops,
    minResourceFeeStroops: intent.minResourceFeeStroops,
    account: intent.account,
    exactMessage: intent.exactMessage,
  };
  if (intent.economics !== undefined) mapped.economics = intent.economics;
  if (intent.economicsDigestHex !== undefined) mapped.economicsDigestHex = intent.economicsDigestHex;
  return mapped;
}

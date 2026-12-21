import { describe, expect, it } from 'vitest';
import { MessageSchemas, SppSignIntentSchema } from '../../src/shared/ipcSchemas.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const POOL = 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';

const validIntent = {
  operation: 'transfer' as const,
  amountStroops: '25',
  recipient: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H',
  networkPassphrase: 'Test SDF Network ; September 2015',
  poolContractId: POOL,
  registryContractId: null,
  tokenContractId: null,
  registerNoteKeyHex: null,
  registerEncryptionKeyHex: null,
  registerNoteKeyProofHex: null,
  registerEncryptionKeySignatureHex: null,
  registerOwnerSignatureHex: null,
  maxFeeStroops: '8000000',
  minResourceFeeStroops: null,
  account: ACCOUNT,
  exactMessage: null,
};

describe('SPP operator approval IPC schema', () => {
  it('accepts a strict SppSignIntent paymentIntent', () => {
    expect(SppSignIntentSchema.parse(validIntent)).toMatchObject({ operation: 'transfer', amountStroops: '25' });
    expect(MessageSchemas.SPP_MINT_OPERATOR_APPROVAL.request.parse({
      userConfirmed: true,
      prepareGeneration: 11,
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: 'Test SDF Network ; September 2015',
      maxFeeStroops: '8000000',
      paymentIntent: validIntent,
    }).paymentIntent).toMatchObject({ account: ACCOUNT });
  });

  it('rejects malformed paymentIntent instead of accepting unknown values', () => {
    expect(() => SppSignIntentSchema.parse({ ...validIntent, extra: true })).toThrow();
    expect(() => SppSignIntentSchema.parse({ ...validIntent, amountStroops: 25 })).toThrow();
    expect(() => SppSignIntentSchema.parse({ ...validIntent, operation: 'swap' })).toThrow();
    expect(() => MessageSchemas.SPP_MINT_OPERATOR_APPROVAL.request.parse({
      userConfirmed: true,
      prepareGeneration: 11,
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: 'Test SDF Network ; September 2015',
      maxFeeStroops: '8000000',
      paymentIntent: { operation: 'transfer' },
    })).toThrow();
    expect(() => MessageSchemas.SPP_MINT_OPERATOR_APPROVAL.request.parse({
      userConfirmed: true,
      prepareGeneration: 11,
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: 'Test SDF Network ; September 2015',
      maxFeeStroops: '8000000',
      paymentIntent: 'not-an-intent',
    })).toThrow();
  });
});

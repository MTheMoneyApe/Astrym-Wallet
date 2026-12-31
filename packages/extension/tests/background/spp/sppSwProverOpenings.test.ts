import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { sppFieldPublicAmount } from '@solanym/wallet-core/src/stellar/spp/sppEconomicsBinding.js';
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import { SPP_POOL_APPLICATION_FEE_STROOPS } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  mintSppSignApproval,
  resetSppSignApprovalsForTests,
  type SppSignIntent,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  resetSppBroadcastGateForTests,
  setSppAstrymTestnetPaymentsOptIn,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import {
  ASTRYM_TESTNET_TOKEN_CONTRACT,
  ASTRYM_TESTNET_XLM_POOL_CONTRACT,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import {
  openingsForSwSign,
  rememberSppProverCapture,
  resetSppProverCapturesForTests,
} from '../../../src/background/spp/sppSwProverOpenings.js';

const OWN_NOTE_KEY = '02'.repeat(32);
const registry = vi.hoisted(() => ({ noteKey: '02'.repeat(32) }));

vi.mock('../../../src/background/spp/sppAstrymRegistryLookup.js', () => ({
  fetchAstrymRegistryNoteKey: async () => registry.noteKey,
}));

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const FEE = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);

function leBytes(hex: string): number[] {
  return Array.from(Buffer.from(hex, 'hex'));
}

function commit(amount: bigint, key: string, blinding: string): bigint {
  return sppNoteCommitment(amount, Buffer.from(key, 'hex'), Buffer.from(blinding, 'hex'));
}

function scMap(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  return xdr.ScVal.scvMap(entries.map(([key, val]) => new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(key),
    val,
  })));
}

function depositXdr(commitment0: bigint, commitment1: bigint): string {
  const sender = Address.fromString(ACCOUNT).toScVal();
  const extAmount = FEE + 25n;
  const ext = scMap([
    ['encrypted_output0', xdr.ScVal.scvBytes(Buffer.from([4]))],
    ['encrypted_output1', xdr.ScVal.scvBytes(Buffer.from([5]))],
    ['ext_amount', nativeToScVal(extAmount, { type: 'i256' })],
    ['recipient', Address.fromString(ASTRYM_TESTNET_XLM_POOL_CONTRACT).toScVal()],
  ]);
  const proof = scMap([
    ['asp_membership_root', nativeToScVal(5n, { type: 'u256' })],
    ['asp_non_membership_root', nativeToScVal(6n, { type: 'u256' })],
    ['ext_data_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 9))],
    ['input_nullifiers', xdr.ScVal.scvVec([
      nativeToScVal(3n, { type: 'u256' }),
      nativeToScVal(4n, { type: 'u256' }),
    ])],
    ['output_commitment0', nativeToScVal(commitment0, { type: 'u256' })],
    ['output_commitment1', nativeToScVal(commitment1, { type: 'u256' })],
    ['proof', scMap([
      ['a', xdr.ScVal.scvBytes(Buffer.alloc(64, 1))],
      ['b', xdr.ScVal.scvBytes(Buffer.alloc(128, 2))],
      ['c', xdr.ScVal.scvBytes(Buffer.alloc(64, 3))],
    ])],
    ['public_amount', nativeToScVal(sppFieldPublicAmount(extAmount - FEE), { type: 'u256' })],
    ['root', nativeToScVal(7n, { type: 'u256' })],
  ]);
  return new TransactionBuilder(new Account(ACCOUNT, '10'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({
    contract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
    function: 'transact',
    args: [proof, ext, sender],
  })).setTimeout(30).build().toXDR();
}

function depositIntent(): SppSignIntent {
  return {
    operation: 'deposit',
    amountStroops: (FEE + 25n).toString(),
    recipient: null,
    networkPassphrase: Networks.TESTNET,
    poolContractId: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
    registryContractId: null,
    tokenContractId: ASTRYM_TESTNET_TOKEN_CONTRACT,
    registerNoteKeyHex: null,
    registerEncryptionKeyHex: null,
    registerNoteKeyProofHex: null,
    registerEncryptionKeySignatureHex: null,
    registerOwnerSignatureHex: null,
    maxFeeStroops: '15000000',
    minResourceFeeStroops: null,
    account: ACCOUNT,
    exactMessage: null,
  };
}

const blinding0 = '03'.repeat(32);
const blinding1 = '04'.repeat(32);
const matchingCapture = {
  outputAmounts: ['25', '7'] as [string, string],
  recipientNoteKeys: [null, null] as [string | null, string | null],
  samples: [leBytes(blinding0), leBytes(blinding1)],
};

describe('SW prover openings verification', () => {
  beforeEach(() => {
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
    resetSppProverCapturesForTests();
    setSppAstrymTestnetPaymentsOptIn(true);
    registry.noteKey = OWN_NOTE_KEY;
    mintSppSignApproval(depositIntent());
  });

  afterEach(() => {
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
    resetSppProverCapturesForTests();
  });

  it('lets a matching capture open the payment commitments', async () => {
    const tx = depositXdr(
      commit(25n, OWN_NOTE_KEY, blinding0),
      commit(7n, OWN_NOTE_KEY, blinding1),
    );
    rememberSppProverCapture(matchingCapture);
    const opened = await openingsForSwSign('transaction', tx, ACCOUNT);
    expect(opened.output0.blindingHex).toBe(blinding0);
    expect(opened.output1.blindingHex).toBe(blinding1);
    expect(opened.ownNoteKeyHex).toBe(OWN_NOTE_KEY);
  });

  it('fails closed when the capture is missing, forged, stale, or mismatched', async () => {
    const tx = depositXdr(
      commit(25n, OWN_NOTE_KEY, blinding0),
      commit(7n, OWN_NOTE_KEY, blinding1),
    );
    await expect(openingsForSwSign('transaction', tx, ACCOUNT))
      .rejects.toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);

    rememberSppProverCapture({
      ...matchingCapture,
      samples: [leBytes('09'.repeat(32)), leBytes(blinding1)],
    });
    await expect(openingsForSwSign('transaction', tx, ACCOUNT))
      .rejects.toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);

    resetSppProverCapturesForTests();
    rememberSppProverCapture({
      ...matchingCapture,
      outputAmounts: ['24', '7'],
    });
    await expect(openingsForSwSign('transaction', tx, ACCOUNT))
      .rejects.toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);

    resetSppProverCapturesForTests();
    rememberSppProverCapture(matchingCapture);
    await openingsForSwSign('transaction', tx, ACCOUNT);
    await expect(openingsForSwSign('transaction', tx, ACCOUNT))
      .rejects.toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED: missing note opening/);
  });
});

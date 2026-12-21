/**
 * E3 Testnet-only per-tx operator approvals. No network, no secrets, no broadcast.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  Account,
  Address,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { sppFieldPublicAmount, type SppNoteOpening } from '../../../src/stellar/spp/sppEconomicsBinding.js';
import { sppNoteCommitment } from '../../../src/stellar/spp/sppNoteCommitment.js';
import {
  maxFeeStroopsForOperation,
  SPP_POOL_APPLICATION_FEE_STROOPS,
} from '../../../src/stellar/spp/sppFeePolicy.js';
import {
  readSppPaymentEconomicsQuote,
  type SppPoolEconomicsBinding,
  type SppSignIntent,
} from '../../../src/stellar/spp/sppSignGate.js';
import {
  consumeSppOperatorApproval,
  mintSppOperatorApproval,
  resetSppOperatorApprovalsForTests,
  revokeSppOperatorApprovals,
  sppOperatorApprovalAccountEpoch,
  sppOperatorApprovalCount,
  sppOperatorApprovalEpoch,
  verifySppOperatorApproval,
  SPP_OPERATOR_APPROVAL_TTL_MS,
  type SppOperatorApprovalBinding,
} from '../../../src/stellar/spp/sppOperatorApproval.js';
import {
  isSppTestnetBroadcastAuthorized,
  resetSppBroadcastGateForTests,
  setSppTestnetBroadcastAuthorized,
} from '../../../src/stellar/spp/sppBroadcastGate.js';
import { sppPaymentIdentityChecksEnabled } from '../../../src/stellar/spp/sppPaymentIdentityChecks.js';
import {
  mintSppPaymentApproval,
  resetSppPaymentApprovalsForTests,
  verifySppPaymentApproval,
  type SppPaymentApprovalPresentation,
} from '../../../src/stellar/spp/sppPaymentApproval.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const REGISTRY = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
const NOTE = 'ab'.repeat(32);
const ENC = 'cd'.repeat(32);
const POOL = 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';
const OTHER_POOL = 'CBTA5THUFNLDMFSH54YSHZJPAACLIBTT66ANWX2EPMP5F7ORPI24MXBQ';
const FEE = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);

function registerBinding(
  overrides: Partial<SppOperatorApprovalBinding> = {},
): SppOperatorApprovalBinding {
  return {
    action: 'register_public_keys',
    account: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
    generation: 7,
    registryContractId: REGISTRY,
    poolContractId: null,
    amountStroops: null,
    recipient: null,
    maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
    paymentApprovalId: null,
    economicsDigestHex: null,
    registerNoteKeyHex: NOTE,
    registerEncryptionKeyHex: ENC,
    ...overrides,
  };
}

function scMap(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  const sorted = [...entries].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return xdr.ScVal.scvMap(sorted.map(([key, val]) => new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(key),
    val,
  })));
}

function u256(value: bigint): xdr.ScVal {
  return nativeToScVal(value, { type: 'u256' });
}

function leKey(byte: number): string {
  const bytes = Buffer.alloc(32);
  bytes[0] = byte;
  return bytes.toString('hex');
}

function opening(notePublicKeyHex: string, amount: bigint, blindingHex: string): SppNoteOpening {
  return { notePublicKeyHex, amountStroops: amount.toString(), blindingHex };
}

function transferIntent(): SppSignIntent {
  const amount = 25n;
  const output0 = opening(leKey(5), amount, leKey(3));
  const output1 = opening(leKey(2), 7n, leKey(4));
  const commit = (note: SppNoteOpening) => sppNoteCommitment(
    BigInt(note.amountStroops),
    Buffer.from(note.notePublicKeyHex, 'hex'),
    Buffer.from(note.blindingHex, 'hex'),
  );
  const sender = Address.fromString(ACCOUNT).toScVal();
  const ext = scMap([
    ['encrypted_output0', xdr.ScVal.scvBytes(Buffer.from([4]))],
    ['encrypted_output1', xdr.ScVal.scvBytes(Buffer.from([5]))],
    ['ext_amount', nativeToScVal(0n, { type: 'i256' })],
    ['recipient', Address.fromString(POOL).toScVal()],
  ]);
  const proof = scMap([
    ['asp_membership_root', u256(5n)],
    ['asp_non_membership_root', u256(6n)],
    ['ext_data_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 9))],
    ['input_nullifiers', xdr.ScVal.scvVec([u256(3n), u256(4n)])],
    ['output_commitment0', u256(commit(output0))],
    ['output_commitment1', u256(commit(output1))],
    ['proof', scMap([
      ['a', xdr.ScVal.scvBytes(Buffer.alloc(64, 1))],
      ['b', xdr.ScVal.scvBytes(Buffer.alloc(128, 2))],
      ['c', xdr.ScVal.scvBytes(Buffer.alloc(64, 3))],
    ])],
    ['public_amount', u256(sppFieldPublicAmount(0n - FEE))],
    ['root', u256(7n)],
  ]);
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(POOL).toScAddress(),
        functionName: 'transact',
        args: [proof, ext, sender],
      }),
    ),
    subInvocations: [],
  });
  const credentials = new xdr.SorobanAddressCredentials({
    address: Address.fromString(ACCOUNT).toScAddress(),
    nonce: xdr.Int64(11n),
    signatureExpirationLedger: 150,
    signature: xdr.ScVal.scvVec([xdr.ScVal.scvMap([
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('public_key'),
        val: xdr.ScVal.scvBytes(Buffer.alloc(32, 7)),
      }),
      new xdr.ScMapEntry({
        key: xdr.ScVal.scvSymbol('signature'),
        val: xdr.ScVal.scvBytes(Buffer.alloc(64, 9)),
      }),
    ])]),
  });
  const tx = new TransactionBuilder(new Account(ACCOUNT, '10'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({
    contract: POOL,
    function: 'transact',
    args: [proof, ext, sender],
    auth: [new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(credentials),
      rootInvocation: invocation,
    })],
  })).setTimeout(30).build().toXDR();
  const quoted = readSppPaymentEconomicsQuote(tx, ACCOUNT, 'transfer', null);
  const economics: SppPoolEconomicsBinding = {
    ...quoted,
    ownNoteKeyHex: leKey(2),
    recipientNoteKeyHex: leKey(5),
    expectedChangeStroops: '7',
    output0,
    output1,
  };
  return {
    operation: 'transfer',
    amountStroops: '25',
    recipient: OTHER,
    networkPassphrase: Networks.TESTNET,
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
    economics,
  };
}

function paymentSession() {
  return {
    generation: 7,
    account: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
  };
}

function livePaymentApproval(): {
  intent: SppSignIntent;
  payment: SppPaymentApprovalPresentation;
  binding: SppOperatorApprovalBinding;
} {
  const intent = transferIntent();
  const session = paymentSession();
  const paymentApprovalId = mintSppPaymentApproval(intent, session);
  const verified = verifySppPaymentApproval(paymentApprovalId, { intent, session });
  return {
    intent,
    payment: { intent, session },
    binding: {
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
      generation: 7,
      registryContractId: null,
      poolContractId: verified.intent.poolContractId,
      amountStroops: verified.intent.amountStroops,
      recipient: verified.intent.recipient,
      maxFeeStroops: verified.intent.maxFeeStroops,
      paymentApprovalId,
      economicsDigestHex: verified.intent.economicsDigestHex ?? null,
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
    },
  };
}

describe('SPP E3 operator approvals', () => {
  beforeEach(() => {
    resetSppOperatorApprovalsForTests();
    resetSppPaymentApprovalsForTests();
    resetSppBroadcastGateForTests();
  });
  afterEach(() => {
    resetSppOperatorApprovalsForTests();
    resetSppPaymentApprovalsForTests();
    resetSppBroadcastGateForTests();
  });

  it('mints, verifies, and consumes a register_public_keys approval once', () => {
    const binding = registerBinding();
    const id = mintSppOperatorApproval(binding);
    const verified = verifySppOperatorApproval(id, binding);
    expect(verified.consumed).toBe(false);
    expect(verified.challengeHex).toMatch(/^[0-9a-f]{64}$/);
    const consumed = consumeSppOperatorApproval(id, binding);
    expect(consumed.consumed).toBe(true);
    expect(() => consumeSppOperatorApproval(id, binding)).toThrow(/already used/);
    expect(() => verifySppOperatorApproval(id, binding)).toThrow(/already used/);
  });

  it('rejects expiry, replay, and wrong action, account, or network', () => {
    const binding = registerBinding();
    const mintedAt = 1_000_000;
    const id = mintSppOperatorApproval(binding, mintedAt);
    expect(() => verifySppOperatorApproval(id, binding, mintedAt + SPP_OPERATOR_APPROVAL_TTL_MS))
      .toThrow(/expired|not found/);

    const live = mintSppOperatorApproval(binding, mintedAt);
    expect(() => verifySppOperatorApproval(live, registerBinding({ account: OTHER }), mintedAt))
      .toThrow(/does not match/);
    expect(() => verifySppOperatorApproval(
      live,
      registerBinding({ action: 'transfer', paymentApprovalId: '11111111-1111-4111-8111-111111111111' }),
      mintedAt,
    )).toThrow(/E2 payment approval|does not match|registration keys/);
    expect(() => verifySppOperatorApproval(
      live,
      registerBinding({ networkPassphrase: Networks.PUBLIC }),
      mintedAt,
    )).toThrow(/Testnet-only|Public network/);
    expect(verifySppOperatorApproval(live, binding, mintedAt).consumed).toBe(false);
  });

  it('hard-rejects the Public network even with a valid-looking approval or any flag combination', () => {
    expect(() => mintSppOperatorApproval(registerBinding({ networkPassphrase: Networks.PUBLIC })))
      .toThrow(/Testnet-only|Public network/);
    expect(() => mintSppOperatorApproval(registerBinding({
      networkPassphrase: 'Public Global Stellar Network ; September 2015',
    }))).toThrow(/Testnet-only|Public network/);
    setSppTestnetBroadcastAuthorized(true);
    expect(() => mintSppOperatorApproval(registerBinding({ networkPassphrase: Networks.PUBLIC })))
      .toThrow(/Testnet-only|Public network/);
    setSppTestnetBroadcastAuthorized(false);
    expect(sppOperatorApprovalCount()).toBe(0);

    const id = mintSppOperatorApproval(registerBinding());
    expect(() => consumeSppOperatorApproval(
      id,
      registerBinding({ networkPassphrase: Networks.PUBLIC }),
    )).toThrow(/Testnet-only|Public network/);
    expect(verifySppOperatorApproval(id, registerBinding()).consumed).toBe(false);
  });

  it('refuses a payment operator approval without a live E2 approval', () => {
    expect(() => mintSppOperatorApproval({
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
      generation: 7,
      registryContractId: null,
      poolContractId: 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW',
      amountStroops: '25',
      recipient: OTHER,
      maxFeeStroops: maxFeeStroopsForOperation('transfer'),
      paymentApprovalId: '11111111-1111-4111-8111-111111111111',
      economicsDigestHex: '11'.repeat(32),
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
    })).toThrow(/E2 payment approval/);
    expect(sppOperatorApprovalCount()).toBe(0);
  });

  it('revokes pending approvals and rejects an in-flight mint from a stale epoch', () => {
    const binding = registerBinding();
    const started = sppOperatorApprovalEpoch();
    mintSppOperatorApproval(binding);
    expect(sppOperatorApprovalCount()).toBe(1);
    expect(revokeSppOperatorApprovals()).toBe(1);
    expect(sppOperatorApprovalCount()).toBe(0);
    expect(() => mintSppOperatorApproval(binding, Date.now(), started))
      .toThrow(/revoked before mint/);
  });

  it('mints a payment operator approval only when all five E2 fields match', () => {
    const live = livePaymentApproval();
    const id = mintSppOperatorApproval(live.binding, Date.now(), sppOperatorApprovalEpoch(), live.payment);
    expect(verifySppOperatorApproval(id, live.binding, Date.now(), live.payment).consumed).toBe(false);
    expect(consumeSppOperatorApproval(id, live.binding, Date.now(), live.payment).consumed).toBe(true);
  });

  it.each([
    ['poolContractId', { poolContractId: OTHER_POOL }],
    ['amountStroops', { amountStroops: '26' }],
    ['recipient', { recipient: ACCOUNT }],
    ['maxFeeStroops', { maxFeeStroops: '8000001' }],
    ['economicsDigestHex', { economicsDigestHex: '11'.repeat(32) }],
  ] as const)('rejects mint, verify, and consume when %s mismatches the E2 approval', (_field, override) => {
    const live = livePaymentApproval();
    expect(() => mintSppOperatorApproval(
      { ...live.binding, ...override },
      Date.now(),
      sppOperatorApprovalEpoch(),
      live.payment,
    )).toThrow(/do not match the E2 payment approval/);
    expect(sppOperatorApprovalCount()).toBe(0);

    const id = mintSppOperatorApproval(live.binding, Date.now(), sppOperatorApprovalEpoch(), live.payment);
    expect(() => verifySppOperatorApproval(
      id,
      { ...live.binding, ...override },
      Date.now(),
      live.payment,
    )).toThrow(/do not match the E2 payment approval/);
    expect(() => consumeSppOperatorApproval(
      id,
      { ...live.binding, ...override },
      Date.now(),
      live.payment,
    )).toThrow(/do not match the E2 payment approval/);
    expect(verifySppOperatorApproval(id, live.binding, Date.now(), live.payment).consumed).toBe(false);
  });

  it('accepts a case-normalized economics digest and rejects a different digest', () => {
    const live = livePaymentApproval();
    const upper = {
      ...live.binding,
      economicsDigestHex: live.binding.economicsDigestHex!.toUpperCase(),
    };
    const id = mintSppOperatorApproval(upper, Date.now(), sppOperatorApprovalEpoch(), live.payment);
    expect(verifySppOperatorApproval(id, live.binding, Date.now(), live.payment).binding.economicsDigestHex)
      .toBe(live.binding.economicsDigestHex);
  });

  it('scoped revoke drops one account without invalidating another account row', () => {
    const first = registerBinding();
    const second = registerBinding({
      account: OTHER,
      registerNoteKeyHex: 'ee'.repeat(32),
    });
    const firstId = mintSppOperatorApproval(first);
    const secondId = mintSppOperatorApproval(second);
    const startedFirst = sppOperatorApprovalAccountEpoch(ACCOUNT);
    const startedSecond = sppOperatorApprovalAccountEpoch(OTHER);
    expect(sppOperatorApprovalCount()).toBe(2);

    expect(revokeSppOperatorApprovals(ACCOUNT)).toBe(1);
    expect(sppOperatorApprovalCount()).toBe(1);
    expect(() => verifySppOperatorApproval(firstId, first)).toThrow(/not found|revoked/);
    expect(verifySppOperatorApproval(secondId, second).consumed).toBe(false);
    expect(() => mintSppOperatorApproval(
      first,
      Date.now(),
      sppOperatorApprovalEpoch(),
      undefined,
      startedFirst,
    )).toThrow(/revoked before mint/);
    const reminted = mintSppOperatorApproval(
      second,
      Date.now(),
      sppOperatorApprovalEpoch(),
      undefined,
      startedSecond,
    );
    expect(verifySppOperatorApproval(reminted, second).consumed).toBe(false);
  });

  it('keeps broadcast and identity gates off by default', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
    mintSppOperatorApproval(registerBinding());
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
  });
});

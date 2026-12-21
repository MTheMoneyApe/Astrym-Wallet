/**
 * E2 payment approvals bound to E1 economics. No network, no secrets, no broadcast.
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
import { SPP_POOL_APPLICATION_FEE_STROOPS } from '../../../src/stellar/spp/sppFeePolicy.js';
import {
  mintSppSignApproval,
  readSppPaymentEconomicsQuote,
  resetSppSignApprovalsForTests,
  sppSignApprovalCount,
  type SppPoolEconomicsBinding,
  type SppSignIntent,
} from '../../../src/stellar/spp/sppSignGate.js';
import {
  consumeSppPaymentApproval,
  mintSppPaymentApproval,
  resetSppPaymentApprovalsForTests,
  sppPaymentApprovalCount,
  verifySppPaymentApproval,
  SPP_PAYMENT_APPROVAL_MAX_PENDING,
  SPP_PAYMENT_APPROVAL_TTL_MS,
  type SppPaymentApprovalSession,
} from '../../../src/stellar/spp/sppPaymentApproval.js';
import { tokenContractIdForEnabledPool } from '../../../src/stellar/spp/sppContractConfig.js';
import { getNethermindPublicTestnetContractConfig } from '../../../src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import {
  isSppTestnetBroadcastAuthorized,
  resetSppBroadcastGateForTests,
} from '../../../src/stellar/spp/sppBroadcastGate.js';
import { sppPaymentIdentityChecksEnabled } from '../../../src/stellar/spp/sppPaymentIdentityChecks.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const POOL = 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';
const OTHER_POOL = 'CBTA5THUFNLDMFSH54YSHZJPAACLIBTT66ANWX2EPMP5F7ORPI24MXBQ';
const FEE = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);
const TOKEN = tokenContractIdForEnabledPool(getNethermindPublicTestnetContractConfig(), POOL);
const OTHER_TOKEN = 'CCUUDM434BMZMYWYDITHFXHDMIVTGGD6T2I5UKNX5BSLXLW7HVR4MCGZ';

type Method = 'deposit' | 'transfer' | 'withdraw';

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

function groth16(): xdr.ScVal {
  return scMap([
    ['a', xdr.ScVal.scvBytes(Buffer.alloc(64, 1))],
    ['b', xdr.ScVal.scvBytes(Buffer.alloc(128, 2))],
    ['c', xdr.ScVal.scvBytes(Buffer.alloc(64, 3))],
  ]);
}

function extOf(amount: bigint, recipient: string, outputByte = 4): xdr.ScVal {
  return scMap([
    ['encrypted_output0', xdr.ScVal.scvBytes(Buffer.from([outputByte]))],
    ['encrypted_output1', xdr.ScVal.scvBytes(Buffer.from([outputByte + 1]))],
    ['ext_amount', nativeToScVal(amount, { type: 'i256' })],
    ['recipient', Address.fromString(recipient).toScVal()],
  ]);
}

function leKey(byte: number): string {
  const bytes = Buffer.alloc(32);
  bytes[0] = byte;
  return bytes.toString('hex');
}

const OWN_NOTE = leKey(2);
const RECIPIENT_NOTE = leKey(5);
const BLIND_RECIPIENT = leKey(3);
const BLIND_CHANGE = leKey(4);
const CHANGE = 7n;

function opening(notePublicKeyHex: string, amount: bigint, blindingHex: string): SppNoteOpening {
  return { notePublicKeyHex, amountStroops: amount.toString(), blindingHex };
}

function noteRoles(method: Method, amount: bigint) {
  const recipientKey = method === 'transfer' ? RECIPIENT_NOTE : OWN_NOTE;
  const recipientAmount = method === 'withdraw' ? 0n : amount;
  const output0 = opening(recipientKey, recipientAmount, BLIND_RECIPIENT);
  const output1 = opening(OWN_NOTE, CHANGE, BLIND_CHANGE);
  const commit = (note: SppNoteOpening) => sppNoteCommitment(
    BigInt(note.amountStroops),
    Buffer.from(note.notePublicKeyHex, 'hex'),
    Buffer.from(note.blindingHex, 'hex'),
  );
  return {
    output0,
    output1,
    commitment0: commit(output0),
    commitment1: commit(output1),
    ownNoteKeyHex: OWN_NOTE,
    recipientNoteKeyHex: recipientKey,
    expectedChangeStroops: CHANGE.toString(),
  };
}

function proofOf(extAmount: bigint, commitment0: bigint, commitment1: bigint): xdr.ScVal {
  return scMap([
    ['asp_membership_root', u256(5n)],
    ['asp_non_membership_root', u256(6n)],
    ['ext_data_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 9))],
    ['input_nullifiers', xdr.ScVal.scvVec([u256(3n), u256(4n)])],
    ['output_commitment0', u256(commitment0)],
    ['output_commitment1', u256(commitment1)],
    ['proof', groth16()],
    ['public_amount', u256(sppFieldPublicAmount(extAmount - FEE))],
    ['root', u256(7n)],
  ]);
}

function methodShape(method: Method, amount = 25n) {
  switch (method) {
    case 'deposit':
      return {
        extAmount: amount + FEE,
        extRecipient: ACCOUNT,
        logical: amount.toString(),
        approvedRecipient: null as string | null,
      };
    case 'transfer':
      return {
        extAmount: 0n,
        extRecipient: POOL,
        logical: amount.toString(),
        approvedRecipient: OTHER,
      };
    case 'withdraw':
      return {
        extAmount: -amount,
        extRecipient: OTHER,
        logical: amount.toString(),
        approvedRecipient: OTHER,
      };
    default: {
      const unexpected: never = method;
      throw new Error(String(unexpected));
    }
  }
}

function built(method: Method, overrides: {
  amount?: bigint;
  extAmount?: bigint;
  extRecipient?: string;
  commitment0?: bigint;
  commitment1?: bigint;
  fee?: string;
  pool?: string;
} = {}): { tx: string; shape: ReturnType<typeof methodShape> } {
  const shape = methodShape(method, overrides.amount ?? 25n);
  const notes = noteRoles(method, overrides.amount ?? 25n);
  const extAmount = overrides.extAmount ?? shape.extAmount;
  const extRecipient = overrides.extRecipient ?? shape.extRecipient;
  const pool = overrides.pool ?? POOL;
  const sender = Address.fromString(ACCOUNT).toScVal();
  const ext = extOf(extAmount, extRecipient);
  const invokeProof = proofOf(
    extAmount,
    overrides.commitment0 ?? notes.commitment0,
    overrides.commitment1 ?? notes.commitment1,
  );
  const subs = method === 'deposit'
    ? [new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(TOKEN).toScAddress(),
          functionName: 'transfer',
          args: [sender, Address.fromString(pool).toScVal(), nativeToScVal(extAmount, { type: 'i128' })],
        }),
      ),
      subInvocations: [],
    })]
    : [];
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(pool).toScAddress(),
        functionName: 'transact',
        args: [invokeProof, ext, sender],
      }),
    ),
    subInvocations: subs,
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
    fee: overrides.fee ?? '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({
    contract: pool,
    function: 'transact',
    args: [invokeProof, ext, sender],
    auth: [new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(credentials),
      rootInvocation: invocation,
    })],
  })).setTimeout(30).build().toXDR();
  return { tx, shape };
}

function quoteFor(method: Method, overrides: Parameters<typeof built>[1] = {}): {
  economics: SppPoolEconomicsBinding;
  shape: ReturnType<typeof methodShape>;
} {
  const packet = built(method, overrides);
  const notes = noteRoles(method, overrides.amount ?? 25n);
  const economics = {
    ...readSppPaymentEconomicsQuote(
      packet.tx,
      ACCOUNT,
      method,
      method === 'deposit' ? TOKEN : null,
    ),
    ownNoteKeyHex: notes.ownNoteKeyHex,
    recipientNoteKeyHex: notes.recipientNoteKeyHex,
    expectedChangeStroops: notes.expectedChangeStroops,
    output0: notes.output0,
    output1: notes.output1,
  };
  return { economics, shape: packet.shape };
}

function intentFor(
  method: Method,
  economics: SppPoolEconomicsBinding,
  shape = methodShape(method),
  overrides: Partial<SppSignIntent> = {},
): SppSignIntent {
  return {
    operation: method,
    amountStroops: shape.logical,
    recipient: shape.approvedRecipient,
    networkPassphrase: Networks.TESTNET,
    poolContractId: POOL,
    registryContractId: null,
    tokenContractId: method === 'deposit' ? TOKEN : null,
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
    ...overrides,
  };
}

function session(overrides: Partial<SppPaymentApprovalSession> = {}): SppPaymentApprovalSession {
  return {
    generation: 7,
    account: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
    ...overrides,
  };
}

describe('SPP E2 payment approvals', () => {
  beforeEach(() => {
    resetSppPaymentApprovalsForTests();
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
  });
  afterEach(() => {
    resetSppPaymentApprovalsForTests();
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
  });

  it.each(['deposit', 'transfer', 'withdraw'] as const)(
    'mints, verifies, and consumes a %s approval bound to E1 economics',
    (method) => {
      const good = quoteFor(method);
      const intent = intentFor(method, good.economics, good.shape);
      const id = mintSppPaymentApproval(intent, session());
      const verified = verifySppPaymentApproval(id, { intent, session: session() });
      expect(verified.consumed).toBe(false);
      expect(verified.intent.economicsDigestHex).toMatch(/^[0-9a-f]{64}$/);
      const consumed = consumeSppPaymentApproval(id, { intent, session: session() });
      expect(consumed.consumed).toBe(true);
      expect(() => consumeSppPaymentApproval(id, { intent, session: session() }))
        .toThrow(/already used/);
      expect(() => verifySppPaymentApproval(id, { intent, session: session() }))
        .toThrow(/already used/);
    },
  );

  it('refuses mint without E1 economics and leaves sign mint fail-closed', () => {
    const unbound = intentFor('transfer', quoteFor('transfer').economics, methodShape('transfer'), {
      economics: null,
    });
    expect(() => mintSppPaymentApproval(unbound, session())).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
    expect(sppPaymentApprovalCount()).toBe(0);
    expect(() => mintSppSignApproval(intentFor('transfer', quoteFor('transfer').economics)))
      .toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
    expect(sppSignApprovalCount()).toBe(0);
  });

  it.each(['deposit', 'transfer', 'withdraw'] as const)(
    'rejects %s verification after amount, fee, recipient, output, asset, or network tampering',
    (method) => {
      const good = quoteFor(method);
      const intent = intentFor(method, good.economics, good.shape);
      const id = mintSppPaymentApproval(intent, session());

      const changedAmount = intentFor(method, good.economics, {
        ...good.shape,
        logical: '26',
      });
      expect(() => verifySppPaymentApproval(id, { intent: changedAmount, session: session() }))
        .toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|approved amount|does not match/);

      const changedFeeQuote = quoteFor(method, { fee: '101' });
      const changedFee = intentFor(method, changedFeeQuote.economics, changedFeeQuote.shape);
      expect(() => verifySppPaymentApproval(id, { intent: changedFee, session: session() }))
        .toThrow(/does not match|SPP_POOL_ECONOMICS_NOT_VERIFIED/);

      const changedRecipient = intentFor(method, good.economics, good.shape, {
        recipient: method === 'deposit' ? OTHER : ACCOUNT,
      });
      expect(() => verifySppPaymentApproval(id, { intent: changedRecipient, session: session() }))
        .toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|recipient|does not match|must not set/);

      const changedOutput = quoteFor(method, { commitment0: 99n });
      expect(() => verifySppPaymentApproval(id, {
        intent: intentFor(method, changedOutput.economics, changedOutput.shape),
        session: session(),
      })).toThrow(/commitment|SPP_POOL_ECONOMICS_NOT_VERIFIED|does not match/);

      if (method === 'deposit') {
        expect(() => verifySppPaymentApproval(id, {
          intent: intentFor(method, good.economics, good.shape, { tokenContractId: OTHER_TOKEN }),
          session: session(),
        })).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|does not match|token/);
      }

      expect(() => verifySppPaymentApproval(id, {
        intent: intentFor(method, good.economics, good.shape, { poolContractId: OTHER_POOL }),
        session: session(),
      })).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|does not match/);

      expect(() => verifySppPaymentApproval(id, {
        intent: intentFor(method, good.economics, good.shape, { networkPassphrase: Networks.PUBLIC }),
        session: session(),
      })).toThrow(/Testnet/);

      expect(() => mintSppPaymentApproval(
        intentFor(method, good.economics, good.shape, { networkPassphrase: Networks.PUBLIC }),
        session(),
      )).toThrow(/Testnet/);
    },
  );

  it('rejects expiry and session mismatch without consuming a later valid use', () => {
    const good = quoteFor('transfer');
    const intent = intentFor('transfer', good.economics, good.shape);
    const mintedAt = 1_000_000;
    const id = mintSppPaymentApproval(intent, session(), mintedAt);
    expect(() => verifySppPaymentApproval(
      id,
      { intent, session: session() },
      mintedAt + SPP_PAYMENT_APPROVAL_TTL_MS,
    )).toThrow(/expired|not found/);

    const live = mintSppPaymentApproval(intent, session(), mintedAt);
    expect(() => verifySppPaymentApproval(live, {
      intent,
      session: session({ generation: 8 }),
    }, mintedAt)).toThrow(/session mismatch/);
    expect(() => consumeSppPaymentApproval(live, {
      intent,
      session: session({ account: OTHER }),
    }, mintedAt)).toThrow(/session|account/);
    expect(() => verifySppPaymentApproval(live, {
      intent,
      session: session({ networkPassphrase: Networks.PUBLIC }),
    }, mintedAt)).toThrow(/Testnet/);
    expect(verifySppPaymentApproval(live, { intent, session: session() }, mintedAt).consumed)
      .toBe(false);
  });

  it('does not let callers mutate stored approval state through the returned view', () => {
    const good = quoteFor('transfer');
    const intent = intentFor('transfer', good.economics, good.shape);
    const id = mintSppPaymentApproval(intent, session());
    const view = verifySppPaymentApproval(id, { intent, session: session() });
    expect(() => {
      (view.session as { generation: number }).generation = 99;
    }).toThrow();
    expect(() => {
      (view.intent as { amountStroops: string | null }).amountStroops = '1';
    }).toThrow();
    expect(() => {
      (view.intent.economics as { extAmountStroops: string }).extAmountStroops = '1';
    }).toThrow();
    expect(() => {
      (view.intent.economics!.output0 as { amountStroops: string }).amountStroops = '1';
    }).toThrow();
    const again = verifySppPaymentApproval(id, { intent, session: session() });
    expect(again.session.generation).toBe(7);
    expect(again.intent.amountStroops).toBe('25');
    expect(again.intent.economics?.extAmountStroops).toBe(good.economics.extAmountStroops);
  });

  it('prunes expired approvals on mint and rejects when the pending cap is full', () => {
    const good = quoteFor('transfer');
    const intent = intentFor('transfer', good.economics, good.shape);
    const mintedAt = 2_000_000;
    mintSppPaymentApproval(intent, session(), mintedAt);
    expect(sppPaymentApprovalCount()).toBe(1);
    mintSppPaymentApproval(intent, session(), mintedAt + SPP_PAYMENT_APPROVAL_TTL_MS);
    expect(sppPaymentApprovalCount()).toBe(1);

    resetSppPaymentApprovalsForTests();
    for (let i = 0; i < SPP_PAYMENT_APPROVAL_MAX_PENDING; i += 1) {
      mintSppPaymentApproval(intent, session(), mintedAt);
    }
    expect(sppPaymentApprovalCount()).toBe(SPP_PAYMENT_APPROVAL_MAX_PENDING);
    expect(() => mintSppPaymentApproval(intent, session(), mintedAt))
      .toThrow(/pending cap exceeded/);
    expect(sppPaymentApprovalCount()).toBe(SPP_PAYMENT_APPROVAL_MAX_PENDING);
  });

  it('keeps broadcast, identity, and sign-mint gates off', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
    const good = quoteFor('deposit');
    mintSppPaymentApproval(intentFor('deposit', good.economics, good.shape), session());
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
    expect(sppSignApprovalCount()).toBe(0);
  });
});

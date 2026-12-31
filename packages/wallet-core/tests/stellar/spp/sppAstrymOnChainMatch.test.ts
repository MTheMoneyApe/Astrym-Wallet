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
  ASTRYM_TESTNET_TOKEN_CONTRACT,
  ASTRYM_TESTNET_XLM_POOL_CONTRACT,
} from '../../../src/stellar/spp/nethermind/astrymTestnet.js';
import {
  assertSppSignatureStillPermitted,
  authorizeSppSignature,
  bindSppAstrymPendingPaymentOpenings,
  mintSppSignApproval,
  signDigestWithSppGate,
  readSppPaymentEconomicsQuote,
  resetSppSignApprovalsForTests,
  sppSignPermissionEpoch,
  type SppSignIntent,
} from '../../../src/stellar/spp/sppSignGate.js';
import {
  resetSppBroadcastGateForTests,
  setSppAstrymTestnetPaymentsOptIn,
} from '../../../src/stellar/spp/sppBroadcastGate.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const POOL = ASTRYM_TESTNET_XLM_POOL_CONTRACT;
const TOKEN = ASTRYM_TESTNET_TOKEN_CONTRACT;
const FEE = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);
const LOGICAL = 25n;

beforeEach(() => {
  resetSppBroadcastGateForTests();
});

afterEach(() => {
  resetSppSignApprovalsForTests();
  resetSppBroadcastGateForTests();
});

function optIn(): void {
  setSppAstrymTestnetPaymentsOptIn(true);
}

function scMap(entries: Array<[string, xdr.ScVal]>): xdr.ScVal {
  const sorted = [...entries].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0));
  return xdr.ScVal.scvMap(sorted.map(([key, val]) => new xdr.ScMapEntry({
    key: xdr.ScVal.scvSymbol(key),
    val,
  })));
}

function proofOf(extAmount: bigint, commitment0 = 11n, commitment1 = 12n): xdr.ScVal {
  return scMap([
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
}

function extOf(amount: bigint, recipient: string): xdr.ScVal {
  return scMap([
    ['encrypted_output0', xdr.ScVal.scvBytes(Buffer.from([4]))],
    ['encrypted_output1', xdr.ScVal.scvBytes(Buffer.from([5]))],
    ['ext_amount', nativeToScVal(amount, { type: 'i256' })],
    ['recipient', Address.fromString(recipient).toScVal()],
  ]);
}

function shape(operation: 'deposit' | 'transfer' | 'withdraw'): {
  extAmount: bigint;
  recipient: string;
  approvedRecipient: string | null;
} {
  switch (operation) {
    case 'deposit':
      return { extAmount: LOGICAL + FEE, recipient: POOL, approvedRecipient: null };
    case 'transfer':
      return { extAmount: 0n, recipient: POOL, approvedRecipient: OTHER };
    case 'withdraw':
      return { extAmount: -LOGICAL, recipient: OTHER, approvedRecipient: OTHER };
    default: {
      const unexpected: never = operation;
      throw new Error(String(unexpected));
    }
  }
}

function leKey(byte: number): string {
  const bytes = Buffer.alloc(32);
  bytes[0] = byte;
  return bytes.toString('hex');
}

function opening(notePublicKeyHex: string, amount: bigint, blindingHex: string): SppNoteOpening {
  return { notePublicKeyHex, amountStroops: amount.toString(), blindingHex };
}

function commit(note: SppNoteOpening): bigint {
  return sppNoteCommitment(
    BigInt(note.amountStroops),
    Buffer.from(note.notePublicKeyHex, 'hex'),
    Buffer.from(note.blindingHex, 'hex'),
  );
}

function txOf(
  operation: 'deposit' | 'transfer' | 'withdraw',
  extAmount: bigint,
  recipient: string,
  commitment0 = 11n,
  commitment1 = 12n,
): string {
  const sender = Address.fromString(ACCOUNT).toScVal();
  const proof = proofOf(extAmount, commitment0, commitment1);
  const ext = extOf(extAmount, recipient);
  const subs = operation === 'deposit'
    ? [new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(TOKEN).toScAddress(),
          functionName: 'transfer',
          args: [sender, Address.fromString(POOL).toScVal(), nativeToScVal(extAmount, { type: 'i128' })],
        }),
      ),
      subInvocations: [],
    })]
    : [];
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(POOL).toScAddress(),
        functionName: 'transact',
        args: [proof, ext, sender],
      }),
    ),
    subInvocations: subs,
  });
  const credentials = new xdr.SorobanAddressCredentials({
    address: Address.fromString(ACCOUNT).toScAddress(),
    nonce: xdr.Int64(11n),
    signatureExpirationLedger: 150,
    signature: xdr.ScVal.scvVec([]),
  });
  return new TransactionBuilder(new Account(ACCOUNT, '10'), {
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
}

function intentOf(operation: 'deposit' | 'transfer' | 'withdraw'): SppSignIntent {
  const built = shape(operation);
  return {
    operation,
    amountStroops: LOGICAL.toString(),
    recipient: built.approvedRecipient,
    networkPassphrase: Networks.TESTNET,
    poolContractId: POOL,
    registryContractId: null,
    tokenContractId: operation === 'deposit' ? TOKEN : null,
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

function authorizeOpened(operation: 'deposit' | 'transfer' | 'withdraw'): void {
  const built = shape(operation);
  const recipientAmount = operation === 'withdraw' ? 0n : LOGICAL;
  const recipientKey = operation === 'transfer' ? leKey(5) : leKey(2);
  const output0 = opening(recipientKey, recipientAmount, leKey(3));
  const output1 = opening(leKey(2), 7n, leKey(4));
  const tx = txOf(operation, built.extAmount, built.recipient, commit(output0), commit(output1));
  const quoted = readSppPaymentEconomicsQuote(
    tx,
    ACCOUNT,
    operation,
    operation === 'deposit' ? TOKEN : null,
  );
  const intent = intentOf(operation);
  intent.economics = {
    ...quoted,
    ownNoteKeyHex: leKey(2),
    recipientNoteKeyHex: recipientKey,
    expectedChangeStroops: '7',
    output0,
    output1,
  };
  optIn();
  mintSppSignApproval(intent);
  authorizeSppSignature({
    kind: 'transaction',
    input: tx,
    boundAccount: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
  });
}

function authorize(operation: 'deposit' | 'transfer' | 'withdraw', tx: string): void {
  optIn();
  mintSppSignApproval(intentOf(operation));
  authorizeSppSignature({
    kind: 'transaction',
    input: tx,
    boundAccount: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
  });
}

describe('Astrym Testnet on-chain approval matching', () => {
  it('matches a deposit approval to ext_amount logical plus pool fee and pool recipient', () => {
    expect(() => authorizeOpened('deposit')).not.toThrow();
  });

  it('rejects a deposit whose ext_amount or recipient does not match the pool effect', () => {
    optIn();
    mintSppSignApproval(intentOf('deposit'));
    expect(() => authorizeSppSignature({
      kind: 'transaction',
      input: txOf('deposit', LOGICAL, POOL),
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    })).toThrow(/no matching prior approval|does not match/);
    resetSppSignApprovalsForTests();
    optIn();
    mintSppSignApproval(intentOf('deposit'));
    expect(() => authorizeSppSignature({
      kind: 'transaction',
      input: txOf('deposit', LOGICAL + FEE, ACCOUNT),
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    })).toThrow(/no matching prior approval|does not match|recipient/);
  });

  it('matches a transfer approval to ext_amount 0 and pool recipient', () => {
    const built = shape('transfer');
    const output0 = opening(leKey(5), LOGICAL, leKey(3));
    const output1 = opening(leKey(2), 7n, leKey(4));
    const tx = txOf('transfer', built.extAmount, built.recipient, commit(output0), commit(output1));
    const quoted = readSppPaymentEconomicsQuote(tx, ACCOUNT, 'transfer', null);
    const intent = intentOf('transfer');
    intent.economics = {
      ...quoted,
      ownNoteKeyHex: leKey(2),
      recipientNoteKeyHex: leKey(5),
      expectedChangeStroops: '7',
      output0,
      output1,
    };
    optIn();
    mintSppSignApproval(intent);
    expect(() => authorizeSppSignature({
      kind: 'transaction',
      input: tx,
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    })).not.toThrow();
  });

  it('rejects a transfer whose output commitment does not match the opened note', () => {
    const built = shape('transfer');
    const output0 = opening(leKey(5), LOGICAL, leKey(3));
    const output1 = opening(leKey(2), 7n, leKey(4));
    const tx = txOf('transfer', built.extAmount, built.recipient, commit(output0), commit(output1));
    const quoted = readSppPaymentEconomicsQuote(tx, ACCOUNT, 'transfer', null);
    const intent = intentOf('transfer');
    intent.economics = {
      ...quoted,
      ownNoteKeyHex: leKey(2),
      recipientNoteKeyHex: leKey(5),
      expectedChangeStroops: '7',
      output0: opening(leKey(5), LOGICAL + 1n, leKey(3)),
      output1,
    };
    expect(() => mintSppSignApproval(intent)).toThrow(/commitment|opening|SPP_POOL_ECONOMICS/);
  });

  it('fails closed on transfer when note openings are missing', () => {
    const built = shape('transfer');
    expect(() => authorize('transfer', txOf('transfer', built.extAmount, built.recipient))).toThrow(/missing note opening/);
  });

  it('binds default-path transfer openings to the signed output commitments', () => {
    const built = shape('transfer');
    const output0 = opening(leKey(5), LOGICAL, leKey(3));
    const output1 = opening(leKey(2), 7n, leKey(4));
    const tx = txOf('transfer', built.extAmount, built.recipient, commit(output0), commit(output1));
    optIn();
    mintSppSignApproval(intentOf('transfer'));
    bindSppAstrymPendingPaymentOpenings({
      account: ACCOUNT,
      kind: 'transaction',
      payload: tx,
      openings: {
        ownNoteKeyHex: leKey(2),
        recipientNoteKeyHex: leKey(5),
        expectedChangeStroops: '7',
        output0,
        output1,
      },
    });
    expect(() => authorizeSppSignature({
      kind: 'transaction',
      input: tx,
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    })).not.toThrow();
  });

  it('rejects default-path openings whose commitment does not match the opened note', () => {
    const built = shape('transfer');
    const output0 = opening(leKey(5), LOGICAL, leKey(3));
    const output1 = opening(leKey(2), 7n, leKey(4));
    const tx = txOf('transfer', built.extAmount, built.recipient, commit(output0), commit(output1));
    optIn();
    mintSppSignApproval(intentOf('transfer'));
    expect(() => bindSppAstrymPendingPaymentOpenings({
      account: ACCOUNT,
      kind: 'transaction',
      payload: tx,
      openings: {
        ownNoteKeyHex: leKey(2),
        recipientNoteKeyHex: leKey(5),
        expectedChangeStroops: '7',
        output0: opening(leKey(5), LOGICAL + 1n, leKey(3)),
        output1,
      },
    })).toThrow(/commitment|opening|SPP_POOL_ECONOMICS/);
  });

  it('rejects a transfer whose recipient is the private G address instead of the pool', () => {
    optIn();
    mintSppSignApproval(intentOf('transfer'));
    expect(() => authorizeSppSignature({
      kind: 'transaction',
      input: txOf('transfer', 0n, OTHER),
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    })).toThrow(/no matching prior approval|does not match|recipient/);
  });

  it('matches a withdraw approval to negative logical ext_amount and the approved public recipient', () => {
    expect(() => authorizeOpened('withdraw')).not.toThrow();
  });

  it('rejects a withdraw whose recipient does not match the approved public address', () => {
    optIn();
    mintSppSignApproval(intentOf('withdraw'));
    expect(() => authorizeSppSignature({
      kind: 'transaction',
      input: txOf('withdraw', -LOGICAL, ACCOUNT),
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    })).toThrow(/no matching prior approval|does not match|recipient/);
  });

  it('fails closed on deposit or withdraw when note openings are missing', () => {
    const deposit = shape('deposit');
    expect(() => authorize('deposit', txOf('deposit', deposit.extAmount, deposit.recipient))).toThrow(/missing note opening/);
    resetSppSignApprovalsForTests();
    const withdraw = shape('withdraw');
    expect(() => authorize('withdraw', txOf('withdraw', withdraw.extAmount, withdraw.recipient))).toThrow(/missing note opening/);
  });

  it('clears the Astrym Testnet sign window after one authorization', async () => {
    const built = shape('withdraw');
    const output0 = opening(leKey(2), 0n, leKey(3));
    const output1 = opening(leKey(2), 7n, leKey(4));
    const tx = txOf('withdraw', built.extAmount, built.recipient, commit(output0), commit(output1));
    const quoted = readSppPaymentEconomicsQuote(tx, ACCOUNT, 'withdraw', null);
    const intent = intentOf('withdraw');
    intent.economics = {
      ...quoted,
      ownNoteKeyHex: leKey(2),
      recipientNoteKeyHex: leKey(2),
      expectedChangeStroops: '7',
      output0,
      output1,
    };
    optIn();
    mintSppSignApproval(intent);
    await signDigestWithSppGate({
      kind: 'transaction',
      input: tx,
      boundAccount: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
      signer: { signDigest: async () => new Uint8Array(64) },
    });
    expect(() => assertSppSignatureStillPermitted(sppSignPermissionEpoch())).toThrow(/execution permission is off/);
  });
});


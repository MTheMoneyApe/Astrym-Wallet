/**
 * Economics binding for deposit, transfer, and withdraw. No network, no secrets.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  Account,
  Address,
  Networks,
  Operation,
  TransactionBuilder,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { sppFieldPublicAmount } from '../../../src/stellar/spp/sppEconomicsBinding.js';
import { SPP_POOL_APPLICATION_FEE_STROOPS } from '../../../src/stellar/spp/sppFeePolicy.js';
import {
  assertSppPoolPaymentEconomicsBound,
  authorizeSppSignature,
  mintSppSignApproval,
  readSppPaymentEconomicsQuote,
  resetSppSignApprovalsForTests,
  type SppPoolEconomicsBinding,
  type SppSignIntent,
} from '../../../src/stellar/spp/sppSignGate.js';
import { tokenContractIdForEnabledPool } from '../../../src/stellar/spp/sppContractConfig.js';
import { getNethermindPublicTestnetContractConfig } from '../../../src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import {
  resetSppBroadcastGateForTests,
  setSppTestnetBroadcastAuthorized,
} from '../../../src/stellar/spp/sppBroadcastGate.js';
import { setSppPaymentIdentityChecksForTests } from './seams/sppPaymentIdentityChecks.js';

vi.mock('../../../src/stellar/spp/sppPaymentIdentityChecks.js', async () => {
  const seam = await import('./seams/sppPaymentIdentityChecks.js');
  return {
    sppPaymentIdentityChecksEnabled: () => seam.sppPaymentIdentityChecks.enabled,
  };
});

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const POOL = 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';
const FEE = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);
const TOKEN = tokenContractIdForEnabledPool(getNethermindPublicTestnetContractConfig(), POOL);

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

function proofOf(extAmount: bigint, commitment0 = 11n, commitment1 = 12n): xdr.ScVal {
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

function methodShape(method: Method, amount = 25n): {
  extAmount: bigint;
  extRecipient: string;
  logical: string;
  approvedRecipient: string | null;
} {
  switch (method) {
    case 'deposit':
      return {
        extAmount: amount + FEE,
        extRecipient: ACCOUNT,
        logical: amount.toString(),
        approvedRecipient: null,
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
  fee?: string;
  extraOp?: boolean;
  authMismatch?: boolean;
} = {}): { tx: string; auth: string; shape: ReturnType<typeof methodShape> } {
  const shape = methodShape(method, overrides.amount ?? 25n);
  const extAmount = overrides.extAmount ?? shape.extAmount;
  const extRecipient = overrides.extRecipient ?? shape.extRecipient;
  const sender = Address.fromString(ACCOUNT).toScVal();
  const ext = extOf(extAmount, extRecipient);
  const invokeProof = proofOf(extAmount, overrides.commitment0 ?? 11n, 12n);
  const authProof = overrides.authMismatch
    ? proofOf(extAmount, (overrides.commitment0 ?? 11n) + 1n, 12n)
    : invokeProof;
  const subs = method === 'deposit'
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
        args: [invokeProof, ext, sender],
      }),
    ),
    subInvocations: subs,
  });
  const authInvocation = overrides.authMismatch
    ? new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(POOL).toScAddress(),
          functionName: 'transact',
          args: [authProof, ext, sender],
        }),
      ),
      subInvocations: subs,
    })
    : invocation;
  const auth = xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(Networks.TESTNET)),
      nonce: xdr.Int64(11n),
      signatureExpirationLedger: 150,
      invocation: authInvocation,
    }),
  ).toXDR('base64');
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
  const builder = new TransactionBuilder(new Account(ACCOUNT, '10'), {
    fee: overrides.fee ?? '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({
    contract: POOL,
    function: 'transact',
    args: [invokeProof, ext, sender],
    auth: [new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(credentials),
      rootInvocation: authInvocation,
    })],
  }));
  if (overrides.extraOp) {
    builder.addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [invokeProof, ext, sender],
    }));
  }
  return { tx: builder.setTimeout(30).build().toXDR(), auth, shape };
}

function approval(method: Method, economics: SppPoolEconomicsBinding, shape = methodShape(method)): SppSignIntent {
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
  };
}

function quoteFor(method: Method, overrides: Parameters<typeof built>[1] = {}): {
  tx: string;
  auth: string;
  economics: SppPoolEconomicsBinding;
  shape: ReturnType<typeof methodShape>;
} {
  const packet = built(method, overrides);
  const economics = readSppPaymentEconomicsQuote(
    packet.tx,
    ACCOUNT,
    method,
    method === 'deposit' ? TOKEN : null,
  );
  return { ...packet, economics };
}

function sign(kind: 'transaction' | 'auth_entry', input: string): void {
  authorizeSppSignature({
    kind,
    input,
    boundAccount: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
  });
}

describe('SPP payment economics binding', () => {
  beforeEach(() => {
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
    setSppTestnetBroadcastAuthorized(true);
    setSppPaymentIdentityChecksForTests(true);
  });
  afterEach(() => {
    setSppPaymentIdentityChecksForTests(false);
    resetSppBroadcastGateForTests();
  });

  it('rejects an unbound payment and ignores register', () => {
    expect(() => assertSppPoolPaymentEconomicsBound('deposit')).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
    expect(() => assertSppPoolPaymentEconomicsBound('transfer')).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
    expect(() => assertSppPoolPaymentEconomicsBound('withdraw')).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
    expect(() => assertSppPoolPaymentEconomicsBound('register_public_keys')).not.toThrow();
  });

  it.each(['deposit', 'transfer', 'withdraw'] as const)(
    'approves %s only when the signed payload matches the quote',
    (method) => {
      const good = quoteFor(method);
      mintSppSignApproval(approval(method, good.economics, good.shape));
      expect(() => sign('transaction', good.tx)).not.toThrow();
      expect(() => sign('auth_entry', good.auth)).not.toThrow();
    },
  );

  it.each(['deposit', 'transfer', 'withdraw'] as const)(
    'rejects a tampered %s amount, recipient, fee, auth entry, or extra operation',
    (method) => {
      const good = quoteFor(method);
      mintSppSignApproval(approval(method, good.economics, good.shape));
      const changedAmount = method === 'transfer'
        ? quoteFor(method, { extAmount: 1n, commitment0: 99n })
        : quoteFor(method, { amount: 26n });
      const changedRecipient = method === 'transfer'
        ? built(method, { extRecipient: OTHER })
        : built(method, { extRecipient: ACCOUNT === good.shape.extRecipient ? OTHER : ACCOUNT });
      const changedFee = built(method, { fee: '101' });
      const changedCommitment = built(method, { commitment0: 99n });
      const changedAuth = built(method, { authMismatch: true });
      const extraOp = built(method, { extraOp: true });

      expect(() => sign('transaction', changedAmount.tx)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|no matching prior approval/);
      expect(() => sign('transaction', changedRecipient.tx)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|no matching prior approval|recipient/);
      expect(() => sign('transaction', changedFee.tx)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
      expect(() => sign('transaction', changedCommitment.tx)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
      expect(() => sign('transaction', changedAuth.tx)).toThrow(/do not match|SPP_POOL_ECONOMICS_NOT_VERIFIED/);
      expect(() => sign('auth_entry', changedCommitment.auth)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|no matching prior approval/);
      expect(() => sign('transaction', extraOp.tx)).toThrow(/exactly one operation/);
    },
  );

  it('accepts a GVK proof map and rejects an unknown proof key', () => {
    const shape = methodShape('deposit');
    const sender = Address.fromString(ACCOUNT).toScVal();
    const ext = extOf(shape.extAmount, shape.extRecipient);
    const ciphertext = (n: bigint) => scMap([
      ['c1', u256(n)],
      ['c2', u256(n + 1n)],
      ['c3', u256(n + 2n)],
      ['r', scMap([['x', u256(n + 3n)], ['y', u256(n + 4n)]])],
    ]);
    const proof = scMap([
      ['asp_membership_root', u256(5n)],
      ['asp_non_membership_root', u256(6n)],
      ['ext_data_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 9))],
      ['input_gvk_ciphertexts', xdr.ScVal.scvVec([ciphertext(20n), ciphertext(30n)])],
      ['input_nullifiers', xdr.ScVal.scvVec([u256(3n), u256(4n)])],
      ['output_commitment0', u256(11n)],
      ['output_commitment1', u256(12n)],
      ['output_gvk_ciphertexts', xdr.ScVal.scvVec([ciphertext(40n), ciphertext(50n)])],
      ['proof', groth16()],
      ['public_amount', u256(sppFieldPublicAmount(shape.extAmount - FEE))],
      ['root', u256(7n)],
    ]);
    const subs = [new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(TOKEN).toScAddress(),
          functionName: 'transfer',
          args: [sender, Address.fromString(POOL).toScVal(), nativeToScVal(shape.extAmount, { type: 'i128' })],
        }),
      ),
      subInvocations: [],
    })];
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
    const tx = new TransactionBuilder(new Account(ACCOUNT, '10'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [proof, ext, sender],
      auth: [new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: invocation,
      })],
    })).setTimeout(30).build().toXDR();
    const economics = readSppPaymentEconomicsQuote(tx, ACCOUNT, 'deposit', TOKEN);
    mintSppSignApproval(approval('deposit', economics, shape));
    expect(() => sign('transaction', tx)).not.toThrow();

    const extra = scMap([
      ...([
        ['asp_membership_root', u256(5n)],
        ['asp_non_membership_root', u256(6n)],
        ['ext_data_hash', xdr.ScVal.scvBytes(Buffer.alloc(32, 9))],
        ['input_nullifiers', xdr.ScVal.scvVec([u256(3n), u256(4n)])],
        ['output_commitment0', u256(11n)],
        ['output_commitment1', u256(12n)],
        ['proof', groth16()],
        ['public_amount', u256(sppFieldPublicAmount(0n - FEE))],
        ['root', u256(7n)],
        ['unexpected', u256(1n)],
      ] as Array<[string, xdr.ScVal]>),
    ]);
    const bad = new TransactionBuilder(new Account(ACCOUNT, '11'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [extra, extOf(0n, POOL), sender],
      auth: [new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: new xdr.SorobanAuthorizedInvocation({
          function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
            new xdr.InvokeContractArgs({
              contractAddress: Address.fromString(POOL).toScAddress(),
              functionName: 'transact',
              args: [extra, extOf(0n, POOL), sender],
            }),
          ),
          subInvocations: [],
        }),
      })],
    })).setTimeout(30).build().toXDR();
    expect(() => readSppPaymentEconomicsQuote(bad, ACCOUNT, 'transfer', null)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
  });

  it('fails closed on an unknown ExtData key and a non-i256 ext_amount', () => {
    const good = built('transfer');
    expect(good.tx.length).toBeGreaterThan(0);
    const sender = Address.fromString(ACCOUNT).toScVal();
    const ext = scMap([
      ['encrypted_output0', xdr.ScVal.scvBytes(Buffer.from([1]))],
      ['encrypted_output1', xdr.ScVal.scvBytes(Buffer.from([2]))],
      ['ext_amount', nativeToScVal(0n, { type: 'i256' })],
      ['note', xdr.ScVal.scvBytes(Buffer.from([3]))],
      ['recipient', Address.fromString(POOL).toScVal()],
    ]);
    const proof = proofOf(0n);
    const weird = new TransactionBuilder(new Account(ACCOUNT, '10'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [proof, ext, sender],
    })).setTimeout(30).build().toXDR();
    expect(() => readSppPaymentEconomicsQuote(weird, ACCOUNT, 'transfer', null)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);

    const i128Ext = scMap([
      ['encrypted_output0', xdr.ScVal.scvBytes(Buffer.from([1]))],
      ['encrypted_output1', xdr.ScVal.scvBytes(Buffer.from([2]))],
      ['ext_amount', nativeToScVal(0n, { type: 'i128' })],
      ['recipient', Address.fromString(POOL).toScVal()],
    ]);
    const badType = new TransactionBuilder(new Account(ACCOUNT, '10'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [xdr.ScVal.scvBytes(Buffer.from([1])), i128Ext, sender],
      auth: [],
    })).setTimeout(30).build().toXDR();
    expect(() => readSppPaymentEconomicsQuote(badType, ACCOUNT, 'transfer', null)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|unexpected ScVal|missing its authorization/);
  });
});

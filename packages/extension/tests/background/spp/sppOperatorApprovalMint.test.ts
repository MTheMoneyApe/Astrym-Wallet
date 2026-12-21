/**
 * Internal E3 operator-approval path. Trusted UI only. Gates stay off.
 */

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
import { sppFieldPublicAmount, type SppNoteOpening } from '@solanym/wallet-core/src/stellar/spp/sppEconomicsBinding.js';
import { sppNoteCommitment } from '@solanym/wallet-core/src/stellar/spp/sppNoteCommitment.js';
import {
  maxFeeStroopsForOperation,
  SPP_POOL_APPLICATION_FEE_STROOPS,
} from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  readSppPaymentEconomicsQuote,
  type SppPoolEconomicsBinding,
  type SppSignIntent,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  mintSppPaymentApproval,
  resetSppPaymentApprovalsForTests,
  verifySppPaymentApproval,
} from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';
import {
  mintSppOperatorApproval,
  resetSppOperatorApprovalsForTests,
  sppOperatorApprovalCount,
  type SppOperatorApprovalBinding,
} from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import {
  isSppTestnetBroadcastAuthorized,
  resetSppBroadcastGateForTests,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { sppPaymentIdentityChecksEnabled } from '@solanym/wallet-core/src/stellar/spp/sppPaymentIdentityChecks.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../../../src/shared/sppPrivatePayments.js';
import {
  SPP_AUTO_PREPARE_INTENT_KEY,
  SPP_PREPARE_STATUS_KEY,
} from '../../../src/shared/sppPrepareStatus.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const REGISTRY = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
const POOL = 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';
const FEE = BigInt(SPP_POOL_APPLICATION_FEE_STROOPS);
const GENERATION = 11;

const storage = new Map<string, unknown>();
const nym = { mode: 'nym' as 'nym' | 'direct', connected: true };
const embedded = vi.hoisted(() => ({ role: undefined as 'host' | 'worker' | undefined }));
const storageDelay = { ms: 0 };

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) =>
        `chrome-extension://test-extension-id${path.startsWith('/') ? path : `/${path}`}`,
    },
    storage: {
      local: {
        get: async (keys: string | string[]) => {
          if (storageDelay.ms > 0) {
            await new Promise((resolve) => setTimeout(resolve, storageDelay.ms));
          }
          const list = Array.isArray(keys) ? keys : [keys];
          const out: Record<string, unknown> = {};
          for (const key of list) {
            if (storage.has(key)) out[key] = storage.get(key);
          }
          return out;
        },
        set: async (items: Record<string, unknown>) => {
          for (const [key, value] of Object.entries(items)) storage.set(key, value);
        },
        remove: async (keys: string | string[]) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const key of list) storage.delete(key);
        },
      },
    },
  },
}));

vi.mock('../../../src/background/nym/NymRuntimeController.js', () => ({
  getNymRuntimeController: () => ({
    getSnapshot: () => ({ mode: nym.mode, connected: nym.connected }),
    disconnect: async () => ({
      state: 'disconnected',
      lastError: null,
      connected: false,
      implementation: 'test',
      selfAddress: null,
      mode: nym.mode,
      preferenceHydrated: true,
      egressBlocked: false,
      privacyPreference: null,
      preferenceDurable: false,
      documentReady: true,
      diagnosticCode: 'OK',
      diagnosticStage: null,
      assetsReady: true,
      gatewayAllowlistConfigured: true,
    }),
    setMode: async () => undefined,
    syncGatewayConfigUi: async () => undefined,
  }),
}));

vi.mock('../../../src/background/spp/sppBoundAccount.js', () => ({
  resolveActiveStellarAddress: async () => ({ index: 0, address: ACCOUNT }),
}));

vi.mock('../../../src/shared/sppEmbeddedTransport.js', () => ({
  embeddedRole: () => embedded.role,
}));

vi.mock('../../../src/background/spp/sppAutoPrepare.js', () => ({
  clearSppAutoPrepareOnNymDisconnect: async () => undefined,
}));

vi.mock('../../../src/background/spp/sppPrivatePoolRegistry.js', () => ({
  clearSppPrivatePool: () => undefined,
}));

import {
  consumeTrustedSppOperatorApproval,
  mintTrustedSppOperatorApproval,
  verifyTrustedSppOperatorApproval,
} from '../../../src/background/spp/sppOperatorApprovalMint.js';
import { stateCoordinator } from '../../../src/background/StateCoordinator.js';
import { createResetWalletHandler } from '../../../src/background/handlers/vaultHandlers.js';
import { createSetActiveAccountHandler } from '../../../src/background/handlers/accountHandlers.js';
import { activeAccountManager } from '../../../src/background/accounts/ActiveAccountManager.js';
import { createSppPrivatePaymentHandler } from '../../../src/background/handlers/sppPrivatePaymentHandler.js';
import { createNymDisconnectHandler, createNymSetModeHandler } from '../../../src/background/handlers/nymHandlers.js';

const POPUP = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup.html',
  frameId: 0,
};
const HOST = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/spp-host.html',
  frameId: 0,
};
const SPOOFED = {
  id: 'other-extension',
  url: 'chrome-extension://test-extension-id/popup.html',
  frameId: 0,
};

function registerBinding(
  overrides: Partial<SppOperatorApprovalBinding> = {},
): SppOperatorApprovalBinding {
  return {
    action: 'register_public_keys',
    account: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
    generation: GENERATION,
    registryContractId: REGISTRY,
    poolContractId: null,
    amountStroops: null,
    recipient: null,
    maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
    paymentApprovalId: null,
    economicsDigestHex: null,
    registerNoteKeyHex: 'ab'.repeat(32),
    registerEncryptionKeyHex: 'cd'.repeat(32),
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

function seedReadySession(generation = GENERATION): void {
  storage.set(SPP_PREPARE_STATUS_KEY, {
    phase: 'ready',
    message: 'ready',
    poolContract: 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW',
    updatedAt: Date.now(),
    generation,
  });
  storage.set(SPP_AUTO_PREPARE_INTENT_KEY, {
    generation,
    requestedAt: Date.now(),
    poolContract: 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW',
    autoRun: true,
  });
}

const keyManager = {} as never;

describe('trusted SPP operator approval path', () => {
  beforeEach(() => {
    storage.clear();
    nym.mode = 'nym';
    nym.connected = true;
    embedded.role = undefined;
    storageDelay.ms = 0;
    seedReadySession();
    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    (stateCoordinator as unknown as { _isResetting: boolean })._isResetting = false;
    (stateCoordinator as unknown as { _lockRequested: boolean })._lockRequested = false;
    (stateCoordinator as unknown as { _lockOperation: Promise<void> | null })._lockOperation = null;
    resetSppOperatorApprovalsForTests();
    resetSppPaymentApprovalsForTests();
    resetSppBroadcastGateForTests();
  });
  afterEach(() => {
    resetSppOperatorApprovalsForTests();
    resetSppPaymentApprovalsForTests();
    resetSppBroadcastGateForTests();
    storageDelay.ms = 0;
    embedded.role = undefined;
  });

  it('mints, verifies, and consumes from trusted wallet UI while gates stay off', async () => {
    const binding = registerBinding();
    const minted = await mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    expect(minted.broadcastAuthorized).toBe(false);
    expect(minted.paymentsAvailable).toBe(false);
    const verified = await verifyTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    expect(verified.consumed).toBe(false);
    const consumed = await consumeTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    expect(consumed.consumed).toBe(true);
    await expect(consumeTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    )).rejects.toThrow(/already used/);
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
  });

  it('rejects host-role, spoofed, subframe, and untrusted senders', async () => {
    const binding = registerBinding();
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      HOST,
      keyManager,
    )).rejects.toThrow(/trusted wallet UI/);
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      SPOOFED,
      keyManager,
    )).rejects.toThrow(/trusted wallet UI/);
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      { ...POPUP, frameId: 1 },
      keyManager,
    )).rejects.toThrow(/subframe/);
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      { id: POPUP.id, url: POPUP.url },
      keyManager,
    )).rejects.toThrow(/subframe/);
    embedded.role = 'host';
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    )).rejects.toThrow(/SPP host/);
    expect(sppOperatorApprovalCount()).toBe(0);
  });

  it('rejects Mainnet, locked vault, disconnected Nym, and missing confirmation', async () => {
    const binding = registerBinding();
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding: registerBinding({ networkPassphrase: Networks.PUBLIC }) },
      POPUP,
      keyManager,
    )).rejects.toThrow(/Testnet-only|Public network/);

    (stateCoordinator as unknown as { _state: string })._state = 'LOCKED';
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    )).rejects.toThrow(/unlocked vault/);
    (stateCoordinator as unknown as { _state: string })._state = 'READY';

    nym.connected = false;
    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    )).rejects.toThrow(/live Nym session/);
    nym.connected = true;

    await expect(mintTrustedSppOperatorApproval(
      { userConfirmed: false as unknown as true, binding },
      POPUP,
      keyManager,
    )).rejects.toThrow(/explicit user confirmation/);
    expect(sppOperatorApprovalCount()).toBe(0);
  });

  it('revokes pending approvals on lock, reset, account switch, and Nym disconnect', async () => {
    const binding = registerBinding();
    mintSppOperatorApproval(binding);
    expect(sppOperatorApprovalCount()).toBe(1);
    await stateCoordinator.runLockOperation(async () => undefined);
    expect(sppOperatorApprovalCount()).toBe(0);

    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    mintSppOperatorApproval(binding);
    await createResetWalletHandler({
      deleteVault: async () => undefined,
    } as never)({ userConfirmed: true }, POPUP as never);
    expect(sppOperatorApprovalCount()).toBe(0);

    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    (stateCoordinator as unknown as { _isResetting: boolean })._isResetting = false;
    (activeAccountManager as unknown as { _isInitialized: boolean; _activeAccountIndex: number })._isInitialized = true;
    (activeAccountManager as unknown as { _activeAccountIndex: number })._activeAccountIndex = 0;
    mintSppOperatorApproval(binding);
    await createSetActiveAccountHandler({
      getAccounts: async () => [
        { index: 0, address: ACCOUNT, label: 'Account 1' },
        { index: 1, address: OTHER, label: 'Account 2' },
      ],
    })({ index: 1 });
    expect(sppOperatorApprovalCount()).toBe(0);

    mintSppOperatorApproval(binding);
    await createNymDisconnectHandler()({} as never);
    expect(sppOperatorApprovalCount()).toBe(0);

    mintSppOperatorApproval(binding);
    await createNymSetModeHandler()({ mode: 'direct' });
    expect(sppOperatorApprovalCount()).toBe(0);
  });

  it('rejects mint if Nym disconnects, the vault locks, or approvals are revoked during session reads', async () => {
    const binding = registerBinding();
    storageDelay.ms = 20;
    const pendingMint = mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    nym.connected = false;
    await expect(pendingMint).rejects.toThrow(/live Nym session/);
    expect(sppOperatorApprovalCount()).toBe(0);

    nym.connected = true;
    const lockingMint = mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    (stateCoordinator as unknown as { _state: string })._state = 'LOCKING';
    await expect(lockingMint).rejects.toThrow(/unlocked vault/);
    expect(sppOperatorApprovalCount()).toBe(0);

    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    const racingMint = mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    await stateCoordinator.runLockOperation(async () => undefined);
    await expect(racingMint).rejects.toThrow(/unlocked vault|revoked before mint/);
    expect(sppOperatorApprovalCount()).toBe(0);
  });

  it('mints and consumes a payment operator approval bound to a live E2 approval', async () => {
    const intent = transferIntent();
    const session = {
      generation: GENERATION,
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    };
    const paymentApprovalId = mintSppPaymentApproval(intent, session);
    const verified = verifySppPaymentApproval(paymentApprovalId, { intent, session });
    const binding: SppOperatorApprovalBinding = {
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
      generation: GENERATION,
      registryContractId: null,
      poolContractId: POOL,
      amountStroops: '25',
      recipient: OTHER,
      maxFeeStroops: '8000000',
      paymentApprovalId,
      economicsDigestHex: verified.intent.economicsDigestHex ?? null,
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
    };
    const minted = await mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding, paymentIntent: intent },
      POPUP,
      keyManager,
    );
    const consumed = await consumeTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding, paymentIntent: intent },
      POPUP,
      keyManager,
    );
    expect(consumed.consumed).toBe(true);
    expect(consumed.binding.paymentApprovalId).toBe(paymentApprovalId);
    expect(consumed.binding.economicsDigestHex).toMatch(/^[0-9a-f]{64}$/);
    await expect(consumeTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding, paymentIntent: intent },
      POPUP,
      keyManager,
    )).rejects.toThrow(/already used/);
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
  });

  it('rejects verify and consume when the binding account does not match the live session', async () => {
    const binding = registerBinding();
    const minted = await mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    const mismatched = { userConfirmed: true as const, binding: registerBinding({ account: OTHER }) };
    await expect(verifyTrustedSppOperatorApproval(
      minted.approvalId,
      mismatched,
      POPUP,
      keyManager,
    )).rejects.toThrow(/account does not match the live session/);
    await expect(consumeTrustedSppOperatorApproval(
      minted.approvalId,
      mismatched,
      POPUP,
      keyManager,
    )).rejects.toThrow(/account does not match the live session/);
    const verified = await verifyTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding },
      POPUP,
      keyManager,
    );
    expect(verified.consumed).toBe(false);
    expect(sppOperatorApprovalCount()).toBe(1);
  });

  it('consumes a presented operator approval and still stays blocked while gates are off', async () => {
    const intent = transferIntent();
    const session = {
      generation: GENERATION,
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    };
    const paymentApprovalId = mintSppPaymentApproval(intent, session);
    const verified = verifySppPaymentApproval(paymentApprovalId, { intent, session });
    const binding: SppOperatorApprovalBinding = {
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
      generation: GENERATION,
      registryContractId: null,
      poolContractId: POOL,
      amountStroops: '25',
      recipient: OTHER,
      maxFeeStroops: '8000000',
      paymentApprovalId,
      economicsDigestHex: verified.intent.economicsDigestHex ?? null,
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
    };
    const minted = await mintTrustedSppOperatorApproval(
      { userConfirmed: true, binding, paymentIntent: intent },
      POPUP,
      keyManager,
    );
    const handler = createSppPrivatePaymentHandler({ keyManager });
    await expect(handler(
      {
        enabled: true,
        operation: 'transfer',
        poolContract: POOL,
        amountStroops: '25',
        recipient: OTHER,
        authorizationFingerprint: 'transfer|pool|25|',
        maxFeeStroops: '8000000',
        operatorApprovalId: minted.approvalId,
        paymentApprovalId,
        prepareGeneration: GENERATION,
        paymentIntent: verified.intent,
      },
      POPUP as never,
    )).rejects.toMatchObject({ code: 'BROADCAST_AWAITING_APPROVAL' });
    await expect(consumeTrustedSppOperatorApproval(
      minted.approvalId,
      { userConfirmed: true, binding, paymentIntent: intent },
      POPUP,
      keyManager,
    )).rejects.toThrow(/already used/);
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
  });

  it('keeps payment broadcast fail-closed while the broadcast gate stays off', async () => {
    const handler = createSppPrivatePaymentHandler({ keyManager });
    await expect(handler(
      {
        enabled: true,
        operation: 'transfer',
        poolContract: 'C'.padEnd(56, 'A'),
        amountStroops: '1',
        authorizationFingerprint: 'transfer|pool|1|',
      },
      POPUP as never,
    )).rejects.toMatchObject({ code: 'BROADCAST_AWAITING_APPROVAL' });
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(SPP_PRIVATE_PAYMENTS_AVAILABLE).toBe(true);
  });
});

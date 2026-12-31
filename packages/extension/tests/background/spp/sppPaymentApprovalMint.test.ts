/**
 * Internal E2 payment-approval path. Trusted UI only. Gates stay off.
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
import { SPP_POOL_APPLICATION_FEE_STROOPS } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  mintSppSignApproval,
  readSppPaymentEconomicsQuote,
  resetSppSignApprovalsForTests,
  sppSignApprovalCount,
  type SppPoolEconomicsBinding,
  type SppSignIntent,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  resetSppPaymentApprovalsForTests,
  sppPaymentApprovalCount,
} from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';
import {
  isSppTestnetBroadcastAuthorized,
  resetSppBroadcastGateForTests,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { sppPaymentIdentityChecksEnabled } from '@solanym/wallet-core/src/stellar/spp/sppPaymentIdentityChecks.js';
import {
  SPP_AUTO_PREPARE_INTENT_KEY,
  SPP_PREPARE_STATUS_KEY,
} from '../../../src/shared/sppPrepareStatus.js';
import { ASTRYM_TESTNET_XLM_POOL_CONTRACT } from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import { MessageSchemas } from '../../../src/shared/ipcSchemas.js';
import { resetSppAstrymPaymentConfirmationsForTests } from '../../../src/background/spp/sppAstrymPaymentConfirmation.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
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
  }),
}));

vi.mock('../../../src/background/spp/sppBoundAccount.js', () => ({
  resolveActiveStellarAddress: async () => ({ index: 0, address: ACCOUNT }),
}));

vi.mock('../../../src/shared/sppEmbeddedTransport.js', () => ({
  embeddedRole: () => embedded.role,
}));

import {
  consumeTrustedSppPaymentApproval,
  mintTrustedSppPaymentApproval,
  verifyTrustedSppPaymentApproval,
} from '../../../src/background/spp/sppPaymentApprovalMint.js';
import { stateCoordinator } from '../../../src/background/StateCoordinator.js';
import { createResetWalletHandler } from '../../../src/background/handlers/vaultHandlers.js';
import { createSetActiveAccountHandler } from '../../../src/background/handlers/accountHandlers.js';
import { activeAccountManager } from '../../../src/background/accounts/ActiveAccountManager.js';
import {
  mintSppPaymentApproval,
} from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';

const POPUP = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/popup.html',
};
const HOST = {
  id: 'test-extension-id',
  url: 'chrome-extension://test-extension-id/spp-host.html',
};
const SPOOFED = {
  id: 'other-extension',
  url: 'chrome-extension://test-extension-id/popup.html',
};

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

function transferIntent(overrides: Partial<SppSignIntent> = {}): SppSignIntent {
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
    ...overrides,
  };
}

function seedReadySession(generation = GENERATION): void {
  storage.set(SPP_PREPARE_STATUS_KEY, {
    phase: 'ready',
    message: 'ready',
    poolContract: POOL,
    updatedAt: Date.now(),
    generation,
  });
  storage.set(SPP_AUTO_PREPARE_INTENT_KEY, {
    generation,
    requestedAt: Date.now(),
    poolContract: POOL,
    autoRun: true,
  });
}

const keyManager = {} as never;

describe('trusted SPP payment approval path', () => {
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
    resetSppPaymentApprovalsForTests();
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
    resetSppAstrymPaymentConfirmationsForTests();
  });
  afterEach(() => {
    resetSppPaymentApprovalsForTests();
    resetSppSignApprovalsForTests();
    resetSppBroadcastGateForTests();
    resetSppAstrymPaymentConfirmationsForTests();
    storageDelay.ms = 0;
    embedded.role = undefined;
  });

  it('mints, verifies, and consumes from trusted wallet UI while gates stay off', async () => {
    const intent = transferIntent();
    const minted = await mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(minted.broadcastAuthorized).toBe(false);
    expect(minted.paymentsAvailable).toBe(false);
    const verified = await verifyTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(verified.consumed).toBe(false);
    const consumed = await consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(consumed.consumed).toBe(true);
    await expect(consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/already used/);
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
    expect(sppSignApprovalCount()).toBe(0);
    expect(() => mintSppSignApproval(intent)).toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED/);
  });

  it('rejects host-role, spoofed, and untrusted senders', async () => {
    const intent = transferIntent();
    await expect(mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      HOST,
      keyManager,
    )).rejects.toThrow(/trusted wallet UI/);
    await expect(mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      SPOOFED,
      keyManager,
    )).rejects.toThrow(/trusted wallet UI/);
    await expect(mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      { id: 'test-extension-id', url: 'https://evil.example/popup.html' },
      keyManager,
    )).rejects.toThrow(/trusted wallet UI/);
    expect(sppPaymentApprovalCount()).toBe(0);
  });

  it('rejects a stale session, Nym disconnect, and economics tampering', async () => {
    const intent = transferIntent();
    const minted = await mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    await expect(verifyTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION + 1 },
      POPUP,
      keyManager,
    )).rejects.toThrow(/session expired/);

    nym.connected = false;
    await expect(consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/live Nym session/);
    nym.connected = true;

    await expect(verifyTrustedSppPaymentApproval(
      minted.approvalId,
      { intent: transferIntent({ amountStroops: '26' }), prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/SPP_POOL_ECONOMICS_NOT_VERIFIED|approved amount|does not match/);

    await expect(verifyTrustedSppPaymentApproval(
      minted.approvalId,
      { intent: transferIntent({ recipient: ACCOUNT }), prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/does not match|SPP_POOL_ECONOMICS_NOT_VERIFIED/);

    const verified = await verifyTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(verified.consumed).toBe(false);
  });

  it('rejects mint, verify, and consume while the vault is locked', async () => {
    const intent = transferIntent();
    (stateCoordinator as unknown as { _state: string })._state = 'LOCKED';
    await expect(mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/unlocked vault/);

    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    const minted = await mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    (stateCoordinator as unknown as { _state: string })._state = 'LOCKED';
    await expect(verifyTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/unlocked vault/);
    await expect(consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/unlocked vault/);
    expect(sppPaymentApprovalCount()).toBe(1);
  });

  it('revokes pending approvals on lock, reset, and account switch', async () => {
    const intent = transferIntent();
    const session = {
      generation: GENERATION,
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
    };
    mintSppPaymentApproval(intent, session);
    expect(sppPaymentApprovalCount()).toBe(1);
    await stateCoordinator.runLockOperation(async () => undefined);
    expect(sppPaymentApprovalCount()).toBe(0);

    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    mintSppPaymentApproval(intent, session);
    await createResetWalletHandler({
      deleteVault: async () => undefined,
    } as never)({ userConfirmed: true }, POPUP as never);
    expect(sppPaymentApprovalCount()).toBe(0);

    (stateCoordinator as unknown as { _state: string })._state = 'READY';
    (stateCoordinator as unknown as { _isResetting: boolean })._isResetting = false;
    (activeAccountManager as unknown as { _isInitialized: boolean; _activeAccountIndex: number })._isInitialized = true;
    (activeAccountManager as unknown as { _activeAccountIndex: number })._activeAccountIndex = 0;
    mintSppPaymentApproval(intent, session);
    await createSetActiveAccountHandler({
      getAccounts: async () => [
        { index: 0, address: ACCOUNT, label: 'Account 1' },
        { index: 1, address: OTHER, label: 'Account 2' },
      ],
    })({ index: 1 });
    expect(sppPaymentApprovalCount()).toBe(0);
  });

  it('rejects embedded host role and non-zero frameId senders', async () => {
    const intent = transferIntent();
    embedded.role = 'host';
    await expect(mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/SPP host/);
    embedded.role = undefined;
    await expect(mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      { ...POPUP, frameId: 1 },
      keyManager,
    )).rejects.toThrow(/subframe/);
    expect(sppPaymentApprovalCount()).toBe(0);
  });

  it('rejects mint if Nym disconnects or the vault locks during session reads', async () => {
    const intent = transferIntent();
    storageDelay.ms = 20;
    const pendingMint = mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    nym.connected = false;
    await expect(pendingMint).rejects.toThrow(/live Nym session/);
    expect(sppPaymentApprovalCount()).toBe(0);

    nym.connected = true;
    const lockingMint = mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    (stateCoordinator as unknown as { _state: string })._state = 'LOCKING';
    await expect(lockingMint).rejects.toThrow(/unlocked vault/);
    expect(sppPaymentApprovalCount()).toBe(0);
  });

  it('leaves broadcast, payment, and identity gates off after the approval lifecycle', async () => {
    const intent = transferIntent();
    const minted = await mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    await consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
    expect(sppSignApprovalCount()).toBe(0);
  });

  it('mints a UUID Astrym Testnet confirmation that the IPC schema accepts and rejects replay', async () => {
    const intent = transferIntent({
      poolContractId: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
      economics: null,
    });
    const minted = await mintTrustedSppPaymentApproval(
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(MessageSchemas.SPP_MINT_PAYMENT_APPROVAL.response.parse({
      approvalId: minted.approvalId,
      broadcastAuthorized: false,
      paymentsAvailable: false,
    }).approvalId).toBe(minted.approvalId);
    const consumed = await consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    );
    expect(consumed.consumed).toBe(true);
    await expect(consumeTrustedSppPaymentApproval(
      minted.approvalId,
      { intent, prepareGeneration: GENERATION },
      POPUP,
      keyManager,
    )).rejects.toThrow(/already used/);
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  resetSppBroadcastGateForTests,
  setSppTestnetBroadcastAuthorized,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { getAstrymTestnetContractConfig } from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import * as sppSignGate from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  resetSppSignApprovalsForTests,
  sppSignApprovalCount,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  mintSppOperatorApproval,
  resetSppOperatorApprovalsForTests,
  sppOperatorApprovalCount,
} from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { Networks } from '@stellar/stellar-sdk';

vi.mock('webextension-polyfill', () => ({
  default: {
    runtime: {
      id: 'test-extension-id',
      getURL: (path: string) => `chrome-extension://test-extension-id${path.startsWith('/') ? path : `/${path}`}`,
    },
  },
}));

vi.mock('../../../src/background/nym/NymRuntimeController.js', () => ({
  getNymRuntimeController: () => ({
    getSnapshot: () => ({ mode: 'nym', connected: true }),
  }),
}));

vi.mock('../../../src/background/spp/sppPrivatePoolRegistry.js', () => ({
  getSppHostLifecycle: () => ({ state: 'write_pool_ready' }),
}));

const queryMock = vi.fn();
vi.mock('../../../src/background/spp/sppHostAccountProxy.js', () => ({
  querySppHostAccount: (...args: unknown[]) => queryMock(...args),
}));

import {
  createSppAccountSnapshotHandler,
  createSppRecipientLookupHandler,
  createSppRegisterPublicKeysHandler,
  sppDerivationV3RegisterFields as handlerDerivationFields,
} from '../../../src/background/handlers/sppAccountHandlers.js';
import { sppDerivationV3RegisterFields as panelDerivationFields } from '../../../src/popup/SppAccountPanel.js';

afterEach(() => {
  queryMock.mockReset();
});

describe('sppAccountHandlers IPC', () => {
  it('returns real snapshot payload from host proxy', async () => {
    queryMock.mockResolvedValue({
      ok: true,
      action: 'snapshot',
      snapshot: {
        userAddress: 'G'.padEnd(56, 'A'),
        poolContract: 'C'.padEnd(56, 'A'),
        registered: false,
        privateBalanceStroops: '0',
        noteCount: 0,
      },
      rpcRoutedViaNym: true,
      id: '1',
      channel: 'astrym-spp-host-bridge',
      type: 'SPP_HOST_ACCOUNT_QUERY_RESULT',
    });
    const result = await createSppAccountSnapshotHandler()({});
    expect(result.rpcRoutedViaNym).toBe(true);
    expect(result.registered).toBe(false);
    expect(queryMock).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'snapshot', nymConnected: true }),
    );
  });

  it('looks up recipients via host proxy', async () => {
    queryMock.mockResolvedValue({
      ok: true,
      action: 'recipient_lookup',
      lookup: {
        address: 'G'.padEnd(56, 'B'),
        found: false,
        registryFullySynced: true,
        networkTipLedger: 1,
        noteKeyPresent: false,
        encryptionKeyPresent: false,
      },
      rpcRoutedViaNym: true,
      id: '2',
      channel: 'astrym-spp-host-bridge',
      type: 'SPP_HOST_ACCOUNT_QUERY_RESULT',
    });
    const result = await createSppRecipientLookupHandler()({ address: 'G'.padEnd(56, 'B') });
    expect(result.found).toBe(false);
    expect(result.rpcRoutedViaNym).toBe(true);
  });

  it('propagates broadcast-gate refusal from register_public_keys', async () => {
    queryMock.mockResolvedValue({
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'SPP_BROADCAST_AWAITING_APPROVAL: blocked',
      id: '3',
      channel: 'astrym-spp-host-bridge',
      type: 'SPP_HOST_ACCOUNT_QUERY_RESULT',
    });
    const trusted = {
      id: 'test-extension-id',
      url: 'chrome-extension://test-extension-id/popup.html',
    };
    await expect(
      createSppRegisterPublicKeysHandler({
        resolveAccount: async () => 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
      })({
        acknowledgeBroadcast: true,
        noteKeyHex: 'ab'.repeat(32),
        encryptionKeyHex: 'cd'.repeat(32),
        noteKeyProofHex: 'ee'.repeat(16),
        encryptionKeySignatureHex: '11'.repeat(64),
        ownerSignatureHex: '22'.repeat(64),
      }, trusted as never),
    ).rejects.toMatchObject({
      name: 'UNAUTHORIZED',
      message: expect.stringContaining('SPP_BROADCAST_AWAITING_APPROVAL'),
    });
  });

  it('does not register without an explicit acknowledgement or a trusted sender', async () => {
    const handler = createSppRegisterPublicKeysHandler({
      resolveAccount: async () => 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
    });
    await expect(
      handler({ acknowledgeBroadcast: false } as never, {
        id: 'test-extension-id',
        url: 'chrome-extension://test-extension-id/popup.html',
      } as never),
    ).rejects.toMatchObject({ name: 'UNAUTHORIZED' });
    await expect(
      handler({
        acknowledgeBroadcast: true,
        noteKeyHex: 'ab'.repeat(32),
        encryptionKeyHex: 'cd'.repeat(32),
        noteKeyProofHex: 'ee'.repeat(16),
        encryptionKeySignatureHex: '11'.repeat(64),
        ownerSignatureHex: '22'.repeat(64),
      }, undefined),
    ).rejects.toMatchObject({ name: 'UNAUTHORIZED' });
    expect(queryMock).not.toHaveBeenCalled();
  });

  it('holds a Derivation v3 register request at the sign step', async () => {
    resetSppBroadcastGateForTests();
    resetSppSignApprovalsForTests();
    const domain = getAstrymTestnetContractConfig().kdf_domain;
    const fields = panelDerivationFields(domain);
    expect(fields).toEqual(handlerDerivationFields(domain));
    expect(fields.noteKeyHex).toHaveLength(64);
    expect(fields.ownerSignatureHex).toHaveLength(128);
    const trusted = {
      id: 'test-extension-id',
      url: 'chrome-extension://test-extension-id/popup.html',
    };
    const bind = vi.spyOn(sppSignGate, 'bindSppRegistrationBeforeMint');
    try {
      await expect(
        createSppRegisterPublicKeysHandler({
          resolveAccount: async () => 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
        })({
          acknowledgeBroadcast: true,
          ...fields,
        }, trusted as never),
      ).rejects.toMatchObject({
        name: 'UNAUTHORIZED',
        code: 'BROADCAST_AWAITING_APPROVAL',
        message: 'Registration held: there is no Registration v1 signature yet',
      });
      expect(bind).toHaveBeenCalledTimes(1);
      expect(queryMock).not.toHaveBeenCalled();
      expect(sppSignApprovalCount()).toBe(0);
    } finally {
      bind.mockRestore();
    }
  });

  it('does not bind a Derivation v3 register when the broadcast gate is on', async () => {
    resetSppBroadcastGateForTests();
    resetSppSignApprovalsForTests();
    setSppTestnetBroadcastAuthorized(true);
    const bind = vi.spyOn(sppSignGate, 'bindSppRegistrationBeforeMint');
    const domain = getAstrymTestnetContractConfig().kdf_domain;
    const trusted = {
      id: 'test-extension-id',
      url: 'chrome-extension://test-extension-id/popup.html',
    };
    try {
      await expect(
        createSppRegisterPublicKeysHandler({
          resolveAccount: async () => 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
        })({
          acknowledgeBroadcast: true,
          ...handlerDerivationFields(domain),
        }, trusted as never),
      ).rejects.toMatchObject({
        name: 'UNAUTHORIZED',
        code: 'BROADCAST_AWAITING_APPROVAL',
        message: 'Registration held: there is no Registration v1 signature yet',
      });
      expect(bind).not.toHaveBeenCalled();
      expect(sppSignApprovalCount()).toBe(0);
      expect(queryMock).not.toHaveBeenCalled();
    } finally {
      bind.mockRestore();
      resetSppBroadcastGateForTests();
      resetSppSignApprovalsForTests();
    }
  });

  it('checks registration keys with a snapshot instead of a full sync', async () => {
    queryMock.mockResolvedValue({
      ok: true,
      action: 'snapshot',
      snapshot: {
        userAddress: 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
        poolContract: getAstrymTestnetContractConfig().pools[0]?.poolContractId,
        registered: true,
        privateBalanceStroops: '0',
        noteCount: 0,
      },
      rpcRoutedViaNym: true,
      id: '4',
      channel: 'astrym-spp-host-bridge',
      type: 'SPP_HOST_ACCOUNT_QUERY_RESULT',
    });
    await expect(
      createSppRegisterPublicKeysHandler({
        keyManager: {} as never,
        resolveAccount: async () => 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6',
      })({
        source: 'sdk-v1',
        acknowledgeBroadcast: true,
        noteKeyHex: 'ab'.repeat(32),
        encryptionKeyHex: 'cd'.repeat(32),
        operatorApprovalId: '11111111-1111-4111-8111-111111111111',
        prepareGeneration: 1,
      }, {
        id: 'test-extension-id',
        url: 'chrome-extension://test-extension-id/popup.html',
      } as never),
    ).rejects.toThrow(/matching local keys/);
    expect(queryMock).toHaveBeenCalledWith(expect.objectContaining({ action: 'snapshot' }));
    expect(queryMock).not.toHaveBeenCalledWith(expect.objectContaining({ action: 'sync' }));
  });

  it('keeps registration held when gates are off even with a valid operator approval', async () => {
    resetSppBroadcastGateForTests();
    resetSppSignApprovalsForTests();
    resetSppOperatorApprovalsForTests();
    const domain = getAstrymTestnetContractConfig().kdf_domain;
    const fields = handlerDerivationFields(domain);
    const address = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
    const approvalId = mintSppOperatorApproval({
      action: 'register_public_keys',
      account: address,
      networkPassphrase: Networks.TESTNET,
      generation: 3,
      registryContractId: getAstrymTestnetContractConfig().public_key_registry,
      poolContractId: null,
      amountStroops: null,
      recipient: null,
      maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
      paymentApprovalId: null,
      economicsDigestHex: null,
      registerNoteKeyHex: fields.noteKeyHex,
      registerEncryptionKeyHex: fields.encryptionKeyHex,
    });
    const trusted = {
      id: 'test-extension-id',
      url: 'chrome-extension://test-extension-id/popup.html',
      frameId: 0,
    };
    await expect(
      createSppRegisterPublicKeysHandler({
        resolveAccount: async () => address,
      })({
        acknowledgeBroadcast: true,
        ...fields,
        operatorApprovalId: approvalId,
        prepareGeneration: 3,
      }, trusted as never),
    ).rejects.toMatchObject({
      name: 'UNAUTHORIZED',
      code: 'BROADCAST_AWAITING_APPROVAL',
    });
    expect(queryMock).not.toHaveBeenCalled();
    expect(sppSignApprovalCount()).toBe(0);
    expect(sppOperatorApprovalCount()).toBe(1);
    resetSppOperatorApprovalsForTests();
  });
});

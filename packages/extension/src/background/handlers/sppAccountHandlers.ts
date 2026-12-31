import { withRegistrationSession } from '../spp/sppRegistrationSession.js';
import { consumeTrustedSppOperatorApproval } from '../spp/sppOperatorApprovalMint.js';
import { resolveSppXlmPoolForConfig } from '../../shared/sppDeploymentConfig.js';
/**
 * Popup IPC handlers for SPP account surface (snapshot / lookup / register).
 * Proxies to spp-host over the bridge; never invents success.
 */

import browser from 'webextension-polyfill';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  bindSppRegistrationBeforeMint,
  mintSppSignApproval,
  revokeSppSignApprovals,
  sppKeyDerivationMessage,
  sppRegistrationDigest,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import { Networks } from '@stellar/stellar-sdk';
import { isSppTestnetBroadcastAuthorized } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import {
  consumeSppOperatorApproval,
  assertSppOperatorApprovalTestnetOnly,
  type SppOperatorApprovalBinding,
} from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import { SPP_CONTRACT_CONFIG_KEY } from '../../shared/sppPrepareStatus.js';
import {
  isPinnedSppTestnetConfig,
  isTestnetPassphrase,
  resolveStoredSppContractConfig,
} from '../../shared/sppDeploymentConfig.js';
import { STELLAR_SOROBAN_TESTNET_RPC } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import type { KeyManager } from '@solanym/wallet-core/src/keyManager/KeyManager.js';
import type { ValidatedRequestPayload, ValidatedResponsePayload } from '../../shared/ipcTypes.js';
import { getNymRuntimeController } from '../nym/NymRuntimeController.js';
import { getSppHostLifecycle } from '../spp/sppPrivatePoolRegistry.js';
import { querySppHostAccount } from '../spp/sppHostAccountProxy.js';
import { sppStatus } from '../../shared/sppStatusText.js';
import { isTrustedWalletPageUrl } from '../trustedWalletOrigin.js';
import { resolveActiveStellarAddress } from '../spp/sppBoundAccount.js';
import { confirmationFromAllowlistedGetTransaction } from '../spp/sppSubmissionReconcile.js';
import { stateCoordinator } from '../StateCoordinator.js';
import { assertTrustedSppOperatorApprovalSender } from '../spp/sppOperatorApprovalMint.js';

function requireNymAndWritePool(): { nymMode: 'direct' | 'nym'; nymConnected: boolean } {
  const snap = getNymRuntimeController().getSnapshot();
  if (snap.mode !== 'nym' || !snap.connected) {
    throw Object.assign(new Error(sppStatus('NYM_REQUIRED')), {
      name: 'NYM_REQUIRED',
      code: 'NYM_REQUIRED',
    });
  }
  const host = getSppHostLifecycle();
  if (host.state !== 'write_pool_ready') {
    throw Object.assign(
      new Error(
        sppStatus('NOT_READY'),
      ),
      { name: 'SESSION_NOT_READY', code: 'SESSION_NOT_READY' },
    );
  }
  return { nymMode: snap.mode, nymConnected: snap.connected };
}

function requiredKeyManager(keyManager: KeyManager | undefined): KeyManager {
  if (!keyManager) {
    throw Object.assign(new Error('Registration signer is not configured'), { name: 'UNAUTHORIZED' });
  }
  return keyManager;
}

function mapHostFailure(result: { ok: false; code: string; message: string }): never {
  throw Object.assign(new Error(result.message), { name: result.code });
}

function digestHex(message: string): string {
  const digest = sppRegistrationDigest(message);
  let hex = '';
  for (let i = 0; i < digest.length; i += 1) {
    hex += digest[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Transport fields for a register request built from the Derivation v3 message.
 * They are the digest of that public message, not note keys, proofs, or signatures.
 */
export function sppDerivationV3RegisterFields(kdfDomain: string): {
  noteKeyHex: string;
  encryptionKeyHex: string;
  noteKeyProofHex: string;
  encryptionKeySignatureHex: string;
  ownerSignatureHex: string;
} {
  const commitment = digestHex(sppKeyDerivationMessage(kdfDomain));
  const signatureSlot = commitment + commitment;
  return {
    noteKeyHex: commitment,
    encryptionKeyHex: commitment,
    noteKeyProofHex: commitment,
    encryptionKeySignatureHex: signatureSlot,
    ownerSignatureHex: signatureSlot,
  };
}

function isSppDerivationV3Register(
  payload: {
    noteKeyHex: string;
    encryptionKeyHex: string;
    noteKeyProofHex: string;
    encryptionKeySignatureHex: string;
    ownerSignatureHex: string;
  },
  kdfDomain: string,
): boolean {
  const fields = sppDerivationV3RegisterFields(kdfDomain);
  return payload.noteKeyHex.toLowerCase() === fields.noteKeyHex
    && payload.encryptionKeyHex.toLowerCase() === fields.encryptionKeyHex
    && payload.noteKeyProofHex.toLowerCase() === fields.noteKeyProofHex
    && payload.encryptionKeySignatureHex.toLowerCase() === fields.encryptionKeySignatureHex
    && payload.ownerSignatureHex.toLowerCase() === fields.ownerSignatureHex;
}

const HELD_REGISTRATION_NOTE = 'Registration held: there is no Registration v1 signature yet';

function heldAtSign(): never {
  throw Object.assign(new Error(HELD_REGISTRATION_NOTE), {
    name: 'UNAUTHORIZED',
    code: 'BROADCAST_AWAITING_APPROVAL',
  });
}

function registrationOperatorBinding(
  address: string,
  registryContractId: string,
  payload: ValidatedRequestPayload<'SPP_REGISTER_PUBLIC_KEYS'>,
): SppOperatorApprovalBinding {
  return {
    action: 'register_public_keys',
    account: address,
    networkPassphrase: Networks.TESTNET,
    generation: payload.prepareGeneration ?? 0,
    registryContractId,
    poolContractId: null,
    amountStroops: null,
    recipient: null,
    maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
    paymentApprovalId: null,
    economicsDigestHex: null,
    registerNoteKeyHex: payload.noteKeyHex,
    registerEncryptionKeyHex: payload.encryptionKeyHex,
  };
}

/**
 * B4 release: a valid single-use Testnet operator approval may lift the hold
 * only while the broadcast gate is on. Default gates stay OFF, so this returns
 * false and registration remains held. The Public network is rejected before consume.
 */
function tryReleaseRegistrationHold(
  payload: ValidatedRequestPayload<'SPP_REGISTER_PUBLIC_KEYS'>,
  sender: browser.Runtime.MessageSender | undefined,
  address: string,
  registryContractId: string,
): boolean {
  assertSppOperatorApprovalTestnetOnly(Networks.TESTNET);
  if (!payload.operatorApprovalId || payload.prepareGeneration == null) {
    return false;
  }
  if (!isSppTestnetBroadcastAuthorized()) {
    return false;
  }
  assertTrustedSppOperatorApprovalSender(sender);
  if (stateCoordinator.state !== 'READY') {
    throw Object.assign(new Error('SPP operator approval requires an unlocked vault'), {
      name: 'UNAUTHORIZED',
      code: 'UNAUTHORIZED',
    });
  }
  const nym = getNymRuntimeController().getSnapshot();
  if (nym.mode !== 'nym' || !nym.connected) {
    throw Object.assign(new Error('SPP operator approval requires a live Nym session'), {
      name: 'UNAUTHORIZED',
      code: 'UNAUTHORIZED',
    });
  }
  consumeSppOperatorApproval(
    payload.operatorApprovalId,
    registrationOperatorBinding(address, registryContractId, payload),
  );
  return true;
}

/**
 * Bind the Derivation v3 registration before mint. Broadcast OFF makes bind
 * throw before an intent exists. This never mints and never signs.
 */
function refuseSppDerivationV3RegisterAtSign(
  address: string,
  registryContractId: string,
  kdfDomain: string,
): never {
  const fields = sppDerivationV3RegisterFields(kdfDomain);
  if (!isSppTestnetBroadcastAuthorized()) {
    revokeSppSignApprovals(address);
    try {
      bindSppRegistrationBeforeMint({
        account: address,
        registryContractId,
        ...fields,
        maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
      });
      revokeSppSignApprovals(address);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '';
      if (!message.includes('SPP_BROADCAST_AWAITING_APPROVAL')) throw cause;
    }
    heldAtSign();
  }
  heldAtSign();
}

export function createSppAccountSnapshotHandler() {
  return async (
    _payload: ValidatedRequestPayload<'SPP_ACCOUNT_SNAPSHOT'>,
  ): Promise<ValidatedResponsePayload<'SPP_ACCOUNT_SNAPSHOT'>> => {
    const nym = requireNymAndWritePool();
    const result = await querySppHostAccount({ ...nym, action: 'snapshot' });
    if (!result.ok) mapHostFailure(result);
    if (!result.snapshot) {
      throw Object.assign(new Error(sppStatus('BALANCE_UNAVAILABLE')), {
        name: 'HOST_UNAVAILABLE',
        code: 'HOST_UNAVAILABLE',
      });
    }
    return {
      ...result.snapshot,
      rpcRoutedViaNym: true as const,
    };
  };
}

export function createSppRecipientLookupHandler() {
  return async (
    payload: ValidatedRequestPayload<'SPP_RECIPIENT_LOOKUP'>,
  ): Promise<ValidatedResponsePayload<'SPP_RECIPIENT_LOOKUP'>> => {
    const nym = requireNymAndWritePool();
    const result = await querySppHostAccount({
      ...nym,
      action: 'recipient_lookup',
      recipientAddress: payload.address,
    });
    if (!result.ok) mapHostFailure(result);
    if (!result.lookup) {
      throw Object.assign(new Error(sppStatus('LOOKUP_FAILED')), {
        name: 'HOST_UNAVAILABLE',
        code: 'HOST_UNAVAILABLE',
      });
    }
    return {
      ...result.lookup,
      rpcRoutedViaNym: true as const,
    };
  };
}

export function createSppRegisterPublicKeysHandler(deps: {
  keyManager?: KeyManager;
  resolveAccount?: () => Promise<string>;
}) {
  return async (
    payload: ValidatedRequestPayload<'SPP_REGISTER_PUBLIC_KEYS'>,
    sender?: browser.Runtime.MessageSender,
  ): Promise<ValidatedResponsePayload<'SPP_REGISTER_PUBLIC_KEYS'>> => {
    if (payload.acknowledgeBroadcast !== true) {
      throw Object.assign(
        new Error('Registration requires an explicit broadcast acknowledgement'),
        { name: 'UNAUTHORIZED' },
      );
    }
    if (!sender || sender.id !== browser.runtime.id || !isTrustedWalletPageUrl(sender.url)) {
      throw Object.assign(
        new Error('Registration must originate from trusted wallet UI'),
        { name: 'UNAUTHORIZED' },
      );
    }
    const address = deps.resolveAccount
      ? await deps.resolveAccount()
      : (await resolveActiveStellarAddress(requiredKeyManager(deps.keyManager))).address;
    let storedConfig: unknown = null;
    try {
      const stored = await browser.storage.local.get(SPP_CONTRACT_CONFIG_KEY);
      storedConfig = stored[SPP_CONTRACT_CONFIG_KEY] ?? null;
    } catch {
      storedConfig = null;
    }
    const config = resolveStoredSppContractConfig(storedConfig);
    if (
      !config ||
      !isPinnedSppTestnetConfig(config) ||
      !isTestnetPassphrase(config.networkPassphrase)
    ) {
      throw Object.assign(
        new Error('SPP registration requires a pinned Testnet ContractConfig (fail-closed).'),
        { name: 'INVALID_REQUEST' },
      );
    }
    assertSppOperatorApprovalTestnetOnly(Networks.TESTNET);
    if ('source' in payload) {
      const km = requiredKeyManager(deps.keyManager);
      const nym = requireNymAndWritePool();
      const registry = config.public_key_registry;
      const sync = await querySppHostAccount({ ...nym, action: 'snapshot' });
      if (!sync.ok) mapHostFailure(sync);
      const snapshot = sync.snapshot;
      if (!sync.rpcRoutedViaNym || snapshot?.userAddress !== address ||
          snapshot.poolContract !== resolveSppXlmPoolForConfig(config) ||
          snapshot.registered !== false || snapshot.registrationMismatch ||
          snapshot.registrationKeys?.noteKeyHex !== payload.noteKeyHex ||
          snapshot.registrationKeys.encryptionKeyHex !== payload.encryptionKeyHex) {
        throw new Error('Registration requires matching local keys and an empty synchronized registry entry');
      }
      const view = await consumeTrustedSppOperatorApproval(payload.operatorApprovalId, {
        userConfirmed: true, binding: registrationOperatorBinding(address, registry, payload),
      }, sender, km);
      const check = async () => {
        const active = await resolveActiveStellarAddress(km);
        const stored = await browser.storage.local.get(SPP_CONTRACT_CONFIG_KEY);
        const current = resolveStoredSppContractConfig(stored[SPP_CONTRACT_CONFIG_KEY] ?? null);
        requireNymAndWritePool();
        if (stateCoordinator.state !== 'READY' || active.address !== address ||
            !current || !isPinnedSppTestnetConfig(current) || !isTestnetPassphrase(current.networkPassphrase) ||
            current.public_key_registry !== registry) throw new Error('Registration session changed');
      };
      return withRegistrationSession(view, check, async session => {
        const result = await querySppHostAccount({
          ...nym, action: 'register_public_keys',
          registration: { address, registry, noteKeyHex: payload.noteKeyHex,
            encryptionKeyHex: payload.encryptionKeyHex, expiresAtMs: view.expiresAtMs },
        });
        if (!session.submitted || !session.hash) {
          if (!result.ok) mapHostFailure(result);
          throw new Error('No signed registration was submitted');
        }
        const txHash = session.hash;
        let confirmation: 'submitted' | 'confirmed' | 'failed' | 'unknown' = 'unknown';
        if (result.ok && result.registerTxHash?.toLowerCase() !== txHash) {
          return { txHash, confirmation, rpcRoutedViaNym: true as const };
        }
        try {
          await check();
          confirmation = await confirmationFromAllowlistedGetTransaction(
            txHash, getNymRuntimeController().getStellarFetch(), STELLAR_SOROBAN_TESTNET_RPC,
          );
        } catch { /* retain the local hash for reconciliation */ }
        return { txHash, confirmation, rpcRoutedViaNym: true as const };
      });
    }
    const released = tryReleaseRegistrationHold(
      payload,
      sender,
      address,
      config.public_key_registry,
    );
    if (isSppDerivationV3Register(payload, config.kdf_domain) && !released) {
      refuseSppDerivationV3RegisterAtSign(address, config.public_key_registry, config.kdf_domain);
    }
    if (!released) {
      if (!isSppTestnetBroadcastAuthorized()) {
        revokeSppSignApprovals(address);
        throw Object.assign(
          new Error('SPP_BROADCAST_AWAITING_APPROVAL: registration is disabled. No approval was minted.'),
          { name: 'UNAUTHORIZED', code: 'BROADCAST_AWAITING_APPROVAL' },
        );
      }
      throw Object.assign(
        new Error('SPP_OPERATOR_APPROVAL_REQUIRED: registration requires a single-use Testnet operator approval.'),
        { name: 'UNAUTHORIZED', code: 'BROADCAST_AWAITING_APPROVAL' },
      );
    }
    let minted = false;
    try {
      const intent = bindSppRegistrationBeforeMint({
        account: address,
        registryContractId: config.public_key_registry,
        noteKeyHex: payload.noteKeyHex,
        encryptionKeyHex: payload.encryptionKeyHex,
        noteKeyProofHex: payload.noteKeyProofHex,
        encryptionKeySignatureHex: payload.encryptionKeySignatureHex,
        ownerSignatureHex: payload.ownerSignatureHex,
        maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
      });
      mintSppSignApproval(intent);
      minted = true;
      const nym = requireNymAndWritePool();
      const result = await querySppHostAccount({ ...nym, action: 'register_public_keys' });
      if (!result.ok) mapHostFailure(result);
      let confirmation: 'confirmed' | 'submitted' | 'failed' | 'unknown' = result.registerTxHash
        ? 'submitted'
        : 'unknown';
      if (result.registerTxHash) {
        try {
          confirmation = await confirmationFromAllowlistedGetTransaction(
            result.registerTxHash,
            getNymRuntimeController().getStellarFetch(),
            STELLAR_SOROBAN_TESTNET_RPC,
          );
        } catch {
          confirmation = 'submitted';
        }
      }
      return {
        txHash: result.registerTxHash ?? null,
        rpcRoutedViaNym: true as const,
        confirmation,
      };
    } catch (cause) {
      if (minted) revokeSppSignApprovals(address);
      throw cause;
    }
  };
}

export function createSppAccountSyncHandler() {
  return async (
    _payload: ValidatedRequestPayload<'SPP_ACCOUNT_SYNC'>,
  ): Promise<ValidatedResponsePayload<'SPP_ACCOUNT_SYNC'>> => {
    const nym = requireNymAndWritePool();
    const result = await querySppHostAccount({ ...nym, action: 'sync' });
    if (!result.ok) mapHostFailure(result);
    return {
      synced: true,
      snapshot: result.snapshot ?? null,
      rpcRoutedViaNym: true as const,
    };
  };
}

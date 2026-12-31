import { registrationFor, recordRegistrationEnvelope, takeRegistrationSubmission } from './sppRegistrationSession.js';
import { hydrateSppTestnetPaymentsOptIn } from './sppTestnetPaymentsOptIn.js';
import { hydrateSppActiveDeploymentPin } from './sppActiveDeploymentPin.js';
import { openingsForSwSign } from './sppSwProverOpenings.js';
import {
  recordSppSignedPaymentEnvelope,
  takeSppSignedPaymentEnvelope,
} from './sppSignedPaymentSubmission.js';
/**
 * SW-side handlers for spp-host bridge requests that must touch the vault or Nym.
 * Signatures and HTTP bodies only — never seeds or private keys on the wire.
 */

import browser from 'webextension-polyfill';
import { Address, Networks, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import type { SoftwareSigner } from '@solanym/wallet-core/src/signer/SoftwareSigner.js';
import type { KeyManager } from '@solanym/wallet-core/src/keyManager/KeyManager.js';
import { SppWalletSignerAdapter } from '@solanym/wallet-core/src/stellar/spp/SppWalletSignerAdapter.js';
import { createContextualSignatureGate } from '@solanym/wallet-core/src/stellar/spp/signatureGate.js';
import {
  SppSignerError,
  assertStellarTestnetPassphrase,
  bindSppAstrymPendingPaymentOpenings,
  readSppPendingAstrymPaymentIntent,
  revokeSppSignApprovals,
  sppKeyDerivationDomainFromMessage,
  waitForSppKeyDerivationApproval,
} from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import { revokeSppPaymentApprovals } from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';
import { revokeSppOperatorApprovals } from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import {
  isSppAstrymTestnetPaymentsOptedIn,
  isSppBroadcastOpenForTarget,
  isSppTestnetBroadcastAuthorized,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import {
  ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
  ASTRYM_TESTNET_XLM_POOL_CONTRACT,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import { NETHERMIND_PUBLIC_TESTNET_DEPLOYMENTS } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import {
  resolveStoredSppContractConfig,
  resolveSppXlmPoolForConfig,
} from '../../shared/sppDeploymentConfig.js';
import { ASTRYM_TESTNET_DEPLOYMENTS } from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import { STELLAR_SOROBAN_TESTNET_RPC } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import {
  SPP_HOST_BRIDGE_CHANNEL,
  type SppHostNymFetchRequest,
  type SppHostNymFetchResult,
  type SppHostSignRequest,
  type SppHostSignResult,
} from '../../shared/sppHostBridge.js';
import { getNymRuntimeController } from '../nym/NymRuntimeController.js';
import { isSppHostDocumentSender } from '../trustedWalletOrigin.js';
import { parseSppStorageUnlockMessage, sppStorageUnlockOriginFromUrl } from '@solanym/wallet-core/src/stellar/spp/sppStorageUnlockGate.js';
import { resolveActiveStellarAddress } from './sppBoundAccount.js';
import {
  SPP_AUTO_PREPARE_INTENT_KEY,
  SPP_CONTRACT_CONFIG_KEY,
  SPP_POOL_CONTRACT_KEY,
  SPP_PREPARE_STATUS_KEY,
  type SppAutoPrepareIntent,
  type SppPrepareStatus,
} from '../../shared/sppPrepareStatus.js';

async function liveSppBroadcastOpen(): Promise<boolean> {
  if (isSppTestnetBroadcastAuthorized()) return true;
  await hydrateSppActiveDeploymentPin();
  try {
    const stored = await browser.storage.local.get([SPP_CONTRACT_CONFIG_KEY, SPP_POOL_CONTRACT_KEY]);
    const config = resolveStoredSppContractConfig(stored[SPP_CONTRACT_CONFIG_KEY] ?? null);
    const pool = typeof stored[SPP_POOL_CONTRACT_KEY] === 'string'
      ? stored[SPP_POOL_CONTRACT_KEY]
      : config
        ? resolveSppXlmPoolForConfig(config)
        : null;
    return isSppBroadcastOpenForTarget({
      poolContract: pool,
      registryContractId: config?.public_key_registry ?? null,
      deploymentLedger: config?.pools.find((entry) => entry.poolContractId === pool)?.deploymentLedger ?? null,
      kdfDomain: config?.kdf_domain ?? null,
    });
  } catch {
    return false;
  }
}

/** Testnet passphrase (keep in sync with Networks.TESTNET). */
const STELLAR_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export type SppHostBridgeHandlerDeps = {
  signer: SoftwareSigner;
  keyManager: KeyManager;
  networkPassphrase?: string;
};

const SOROBAN_READ_METHODS = new Set([
  'getHealth',
  'getLatestLedger',
  'getLedgerEntries',
  'getEvents',
  'getTransaction',
  'simulateTransaction',
]);

/** Read batches above this are refused. `simulateTransaction` is single-request only. */
export const MAX_SOROBAN_READ_BATCH = 10;

const RPC_ENTRY_KEYS = new Set(['jsonrpc', 'id', 'method', 'params']);

const SIMULATE_CONTRACT_IDS: ReadonlySet<string> = new Set<string>([
  NETHERMIND_PUBLIC_TESTNET_DEPLOYMENTS.public_key_registry,
  ...NETHERMIND_PUBLIC_TESTNET_DEPLOYMENTS.pools
    .filter((pool) => pool.enabled)
    .map((pool) => pool.poolContractId),
  ASTRYM_TESTNET_DEPLOYMENTS.public_key_registry,
  ...ASTRYM_TESTNET_DEPLOYMENTS.pools
    .filter((pool) => pool.enabled)
    .map((pool) => pool.poolContractId),
]);

type SorobanRpcClass = 'read' | 'send' | 'unknown' | 'mixed';

/** Reads stay on the allow-list. Anything else, including an unreadable body, is not fetched. */
function classifySorobanBody(body: string | undefined): SorobanRpcClass {
  if (!body) return 'unknown';
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return 'unknown';
  }
  const batch = Array.isArray(parsed) ? parsed : [parsed];
  if (batch.length === 0) return 'unknown';
  let sawRead = false;
  let sawSend = false;
  let sawOther = false;
  for (const entry of batch) {
    if (!entry || typeof entry !== 'object') {
      sawOther = true;
      continue;
    }
    const method = (entry as { method?: unknown }).method;
    if (typeof method !== 'string') {
      sawOther = true;
    } else if (method === 'sendTransaction') {
      sawSend = true;
    } else if (SOROBAN_READ_METHODS.has(method)) {
      sawRead = true;
    } else {
      sawOther = true;
    }
  }
  const kinds = Number(sawRead) + Number(sawSend) + Number(sawOther);
  if (kinds > 1) return 'mixed';
  if (sawSend) return 'send';
  if (sawRead) return 'read';
  return 'unknown';
}

/** Allow one signed Astrym Testnet pool transact or registry register. */
function allowlistedSppPaymentSubmission(body: string): string | null {
  if (!isSppAstrymTestnetPaymentsOptedIn()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const entry = parsed as { jsonrpc?: unknown; id?: unknown; method?: unknown; params?: unknown };
  if (entry.jsonrpc !== '2.0' || entry.method !== 'sendTransaction') return null;
  if (!entry.params || typeof entry.params !== 'object' || Array.isArray(entry.params)) return null;
  const params = entry.params as { transaction?: unknown };
  if (typeof params.transaction !== 'string' || params.transaction.length === 0) return null;
  if (Object.keys(params).length !== 1) return null;
  try {
    const tx = TransactionBuilder.fromXDR(params.transaction, Networks.TESTNET);
    if (!('operations' in tx) || tx.operations.length !== 1) return null;
    const op = tx.operations[0];
    if (!op || op.type !== 'invokeHostFunction') return null;
    const invoke = op.func as {
      invokeContract?: { contractAddress: xdr.ScAddress; functionName: { toString(): string } }
        | (() => { contractAddress: xdr.ScAddress; functionName: { toString(): string } });
    };
    const invoked = typeof invoke.invokeContract === 'function'
      ? invoke.invokeContract()
      : invoke.invokeContract;
    if (!invoked) return null;
    const contract = Address.fromScAddress(invoked.contractAddress).toString();
    const fn = invoked.functionName.toString();
    const poolPayment = contract === ASTRYM_TESTNET_XLM_POOL_CONTRACT && fn === 'transact';
    const registryRegister = contract === ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY && fn === 'register';
    if (!poolPayment && !registryRegister) return null;
    if (poolPayment && !takeSppSignedPaymentEnvelope(params.transaction)) return null;
    return JSON.stringify({
      jsonrpc: '2.0',
      id: entry.id,
      method: 'sendTransaction',
      params: { transaction: params.transaction },
    });
  } catch {
    return null;
  }
}

function isTrustedSorobanEndpoint(value: string): boolean {
  let given: URL;
  let trusted: URL;
  try {
    given = new URL(value);
    trusted = new URL(STELLAR_SOROBAN_TESTNET_RPC);
  } catch {
    return false;
  }
  return given.origin === trusted.origin
    && given.pathname === trusted.pathname
    && given.search === ''
    && given.username === ''
    && given.password === '';
}

type RebuiltRpcEntry = {
  jsonrpc: '2.0';
  id: string | number;
  method: string;
  params?: unknown;
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRpcId(value: unknown): value is string | number {
  return typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
}

function signatureIsVoid(signature: xdr.ScVal): boolean {
  return signature.type === 'scvVoid';
}

function delegatesAreVoid(delegates: readonly xdr.SorobanDelegateSignature[]): boolean {
  for (const delegate of delegates) {
    if (!signatureIsVoid(delegate.signature)) return false;
    if (!delegatesAreVoid(delegate.nestedDelegates)) return false;
  }
  return true;
}

function credentialsAreUnsigned(credentials: xdr.SorobanCredentials): boolean {
  switch (credentials.type) {
    case 'sorobanCredentialsSourceAccount':
      return true;
    case 'sorobanCredentialsAddress':
      return signatureIsVoid(credentials.address.signature);
    case 'sorobanCredentialsAddressV2':
      return signatureIsVoid(credentials.addressV2.signature);
    case 'sorobanCredentialsAddressWithDelegates': {
      const body = credentials.addressWithDelegates;
      return signatureIsVoid(body.addressCredentials.signature)
        && delegatesAreVoid(body.delegates);
    }
    default: {
      const unexpected: never = credentials;
      return unexpected;
    }
  }
}

function contractIsPoolOrRegistry(address: xdr.ScAddress): boolean {
  try {
    return SIMULATE_CONTRACT_IDS.has(Address.fromScAddress(address).toString());
  } catch {
    return false;
  }
}

function invokeIsAllowed(op: xdr.InvokeHostFunctionOp): boolean {
  const host = op.hostFunction;
  switch (host.type) {
    case 'hostFunctionTypeInvokeContract':
      return contractIsPoolOrRegistry(host.invokeContract.contractAddress)
        && op.auth.every((entry) => credentialsAreUnsigned(entry.credentials));
    case 'hostFunctionTypeCreateContract':
    case 'hostFunctionTypeUploadContractWasm':
    case 'hostFunctionTypeCreateContractV2':
      return false;
    default: {
      const unexpected: never = host;
      return unexpected;
    }
  }
}

function envelopeIsAllowedSimulate(envelope: xdr.TransactionEnvelope): boolean {
  switch (envelope.type) {
    case 'envelopeTypeTx': {
      const v1 = envelope.v1;
      if (v1.signatures.length !== 0) return false;
      if (v1.tx.operations.length !== 1) return false;
      const op = v1.tx.operations[0];
      if (!op) return false;
      if (op.body.type !== 'invokeHostFunction') return false;
      return invokeIsAllowed(op.body.invokeHostFunctionOp);
    }
    case 'envelopeTypeTxV0':
    case 'envelopeTypeTxFeeBump':
      return false;
    default: {
      const unexpected: never = envelope;
      return unexpected;
    }
  }
}

/** Canonical base64 TransactionEnvelope, or null when the simulate must not be fetched. */
function canonicalAllowedSimulate(transaction: string): string | null {
  if (transaction.length === 0) return null;
  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(transaction, 'base64');
  } catch {
    return null;
  }
  const canonical = envelope.toXDR('base64');
  if (canonical !== transaction) return null;
  if (!envelopeIsAllowedSimulate(envelope)) return null;
  return canonical;
}

function sanitizeSimulateParams(params: unknown): { transaction: string } | null {
  if (!isPlainRecord(params)) return null;
  const keys = Object.keys(params);
  if (keys.length !== 1 || keys[0] !== 'transaction') return null;
  const transaction = params['transaction'];
  if (typeof transaction !== 'string') return null;
  const canonical = canonicalAllowedSimulate(transaction);
  if (!canonical) return null;
  return { transaction: canonical };
}

function sanitizeReadEntry(entry: unknown): RebuiltRpcEntry | null {
  if (!isPlainRecord(entry)) return null;
  for (const key of Object.keys(entry)) {
    if (!RPC_ENTRY_KEYS.has(key)) return null;
  }
  if (entry['jsonrpc'] !== '2.0') return null;
  const id = entry['id'];
  if (!isRpcId(id)) return null;
  const method = entry['method'];
  if (typeof method !== 'string' || !SOROBAN_READ_METHODS.has(method)) return null;
  const rebuilt: RebuiltRpcEntry = { jsonrpc: '2.0', id, method };
  if (!Object.hasOwn(entry, 'params')) {
    if (method === 'simulateTransaction') return null;
    return rebuilt;
  }
  if (method === 'simulateTransaction') {
    const params = sanitizeSimulateParams(entry['params']);
    if (!params) return null;
    rebuilt.params = params;
    return rebuilt;
  }
  rebuilt.params = entry['params'];
  return rebuilt;
}

/**
 * Rebuild `{jsonrpc,id,method,params}` after strict checks.
 * Returns null when the read must not be fetched. Send/mixed classification stays separate.
 */
function rebuildSorobanReadBody(body: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  const isBatch = Array.isArray(parsed);
  const entries: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  if (entries.length === 0) return null;
  if (isBatch && entries.length > MAX_SOROBAN_READ_BATCH) return null;
  if (isBatch && entries.some((entry) => isPlainRecord(entry) && entry['method'] === 'simulateTransaction')) {
    return null;
  }
  const rebuilt: RebuiltRpcEntry[] = [];
  for (const entry of entries) {
    const clean = sanitizeReadEntry(entry);
    if (!clean) return null;
    rebuilt.push(clean);
  }
  const payload = isBatch ? rebuilt : rebuilt[0];
  if (payload === undefined) return null;
  return JSON.stringify(payload);
}

/**
 * Handle host → SW signing.
 * Sender must be the extension spp-host document. The adapter uses
 * require-prior-approval plus a single-use intent. A future disposable
 * Testnet signer must be passed as `SppWalletSignerAdapter`'s digestSigner
 * (or call `signDigestWithSppGate`); do not sign the raw payload here.
 */
export async function handleSppHostSignRequest(
  request: SppHostSignRequest,
  deps: SppHostBridgeHandlerDeps,
  sender?: { id?: string | undefined; url?: string | undefined },
): Promise<SppHostSignResult> {
  if (!isSppHostDocumentSender(sender)) {
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: request.id,
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'SPP signatures are accepted only from the extension spp-host document.',
    };
  }

  const ctrl = getNymRuntimeController();
  const snap = ctrl.getSnapshot();
  if (snap.mode !== 'nym' || !snap.connected) {
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: request.id,
      ok: false,
      code: 'NYM_REQUIRED',
      message: 'SPP signing requires Nym connected (fail-closed).',
    };
  }

  try {
    if (deps.signer.chain !== 'stellar') {
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_SIGN_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Vault signer is not bound to Stellar.',
      };
    }

    const networkPassphrase = deps.networkPassphrase ?? STELLAR_TESTNET_PASSPHRASE;
    try {
      assertStellarTestnetPassphrase(networkPassphrase);
    } catch (cause) {
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_SIGN_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: cause instanceof Error ? cause.message : 'Only the Stellar Testnet passphrase is allowed',
      };
    }
    if (request.payload.networkPassphrase !== networkPassphrase) {
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_SIGN_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Only the Stellar Testnet passphrase is allowed.',
      };
    }

    const { index, address } = await resolveActiveStellarAddress(deps.keyManager);
    if (request.payload.address && request.payload.address !== address) {
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_SIGN_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'Requested signer address does not match the active account.',
      };
    }

    const { kind, input } = request.payload;
    const storageUnlockToken = request.payload.authorization === 'storage_unlock'
      ? request.payload.storageUnlockApprovalToken
      : undefined;
    if (request.payload.authorization === 'storage_unlock') {
      const challenge = kind === 'message' ? parseSppStorageUnlockMessage(input) : null;
      let senderOrigin: string | null = null;
      try {
        senderOrigin = sender?.url ? sppStorageUnlockOriginFromUrl(sender.url) : null;
      } catch {
        senderOrigin = null;
      }
      const [stored, storedIntent] = await Promise.all([
        browser.storage.local.get(SPP_PREPARE_STATUS_KEY),
        browser.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY),
      ]);
      const current = stored[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
      const activeIntent = storedIntent[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
      if (
        !storageUnlockToken ||
        !challenge ||
        challenge.account !== address ||
        challenge.origin !== senderOrigin ||
        current?.phase !== 'initializing_session' ||
        current.generation !== request.payload.prepareGeneration ||
        activeIntent?.autoRun !== true ||
        activeIntent.generation !== request.payload.prepareGeneration
      ) {
        throw new Error('SPP storage unlock requires the exact active account, origin and initialization generation');
      }
    } else if (request.payload.storageUnlockApprovalToken !== undefined) {
      throw new Error('Storage unlock approval token requires storage_unlock authorization mode');
    }
    // Only the exact upstream v3 key-derivation message can use the separate
    // user-consent path. Every other message/transaction/auth entry still
    // requires the Testnet broadcast gate and the normal single-use intent.
    const kdfDomain = kind === 'message' ? sppKeyDerivationDomainFromMessage(input) : null;
    const kdfApprovalToken = kdfDomain
      ? await (async () => {
          const [stored, storedIntent] = await Promise.all([
            browser.storage.local.get(SPP_PREPARE_STATUS_KEY),
            browser.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY),
          ]);
          const current = stored[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
          const activeIntent = storedIntent[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
          if (
            current?.phase !== 'initializing_write_pool' ||
            !Number.isSafeInteger(current.generation) ||
            current.generation <= 0 ||
            current.generation !== request.payload.prepareGeneration ||
            activeIntent?.autoRun !== true ||
            activeIntent.generation !== request.payload.prepareGeneration
          ) {
            throw new Error('SPP KDF signing requires the exact current write-pool preparation');
          }
          return waitForSppKeyDerivationApproval(address, kdfDomain, request.payload.prepareGeneration);
        })()
      : null;
    const registration = !kdfApprovalToken && !storageUnlockToken
      ? registrationFor(address, request.payload.prepareGeneration) : undefined;
    const assertLiveSession = async (): Promise<void> => {
      const [statusRaw, intentRaw, active] = await Promise.all([
        browser.storage.local.get(SPP_PREPARE_STATUS_KEY),
        browser.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY),
        resolveActiveStellarAddress(deps.keyManager),
      ]);
      const status = statusRaw[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
      const intent = intentRaw[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
      const nym = ctrl.getSnapshot();
      const generation = request.payload.prepareGeneration;
      if (status?.phase !== 'ready' || status.generation !== generation ||
          intent?.autoRun !== true || intent.generation !== generation ||
          active.address !== address || active.index !== index || request.payload.address !== address ||
          nym.mode !== 'nym' || !nym.connected || (!registration && !(await liveSppBroadcastOpen()))) {
        revokeSppSignApprovals(address);
        revokeSppPaymentApprovals(address);
        revokeSppOperatorApprovals(address);
        throw new Error('SPP signing session expired or disconnected');
      }
    };
    if (
      !registration
      && !kdfApprovalToken
      && !storageUnlockToken
      && !(await liveSppBroadcastOpen())
    ) {
      const revoked = revokeSppSignApprovals();
      revokeSppPaymentApprovals();
      revokeSppOperatorApprovals();
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_SIGN_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: `SPP_BROADCAST_AWAITING_APPROVAL: ${kind} signing is disabled (${revoked} approval(s) revoked).`,
      };
    }

    if (!kdfApprovalToken && !storageUnlockToken) await assertLiveSession();
    if (
      (kind === 'transaction' || kind === 'auth_entry')
      && readSppPendingAstrymPaymentIntent(address)
    ) {
      const openings = await openingsForSwSign(kind, input, address);
      if (
        request.payload.noteOpenings
        && (
          request.payload.noteOpenings.ownNoteKeyHex.toLowerCase() !== openings.ownNoteKeyHex
          || request.payload.noteOpenings.recipientNoteKeyHex.toLowerCase() !== openings.recipientNoteKeyHex
        )
      ) {
        throw new SppSignerError(
          'SPP_POOL_ECONOMICS_NOT_VERIFIED: host note keys do not match the pinned registry',
          'INVALID_REQUEST',
        );
      }
      bindSppAstrymPendingPaymentOpenings({
        account: address,
        kind,
        payload: input,
        openings,
      });
    }
    const gate = createContextualSignatureGate('require-prior-approval');
    const adapter = new SppWalletSignerAdapter({
      signer: deps.signer,
      accountIndex: index,
      stellarAddress: address,
      networkPassphrase,
      authorizationGate: gate,
      ...(registration ? { registrationPermit: registration.permit } : {}),
    });

    let signatureBase64: string;
    switch (kind) {
      case 'message': {
        let result: Awaited<ReturnType<SppWalletSignerAdapter['signMessage']>>;
        if (storageUnlockToken) {
          result = await adapter.signStorageUnlockMessage(
            input,
            storageUnlockToken,
            request.payload.prepareGeneration,
            { address, networkPassphrase },
          );
          const [latestStatusRaw, latestIntentRaw, latestNym, latestAccount] = await Promise.all([
            browser.storage.local.get(SPP_PREPARE_STATUS_KEY),
            browser.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY),
            Promise.resolve(getNymRuntimeController().getSnapshot()),
            resolveActiveStellarAddress(deps.keyManager),
          ]);
          const latestStatus = latestStatusRaw[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
          const latestIntent = latestIntentRaw[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
          if (
            latestStatus?.phase !== 'initializing_session' ||
            latestStatus.generation !== request.payload.prepareGeneration ||
            latestIntent?.autoRun !== true ||
            latestIntent.generation !== request.payload.prepareGeneration ||
            latestNym.mode !== 'nym' ||
            !latestNym.connected ||
            latestAccount.address !== address
          ) {
            throw new Error('SPP storage unlock was invalidated before its signature could be returned.');
          }
        } else {
          result = kdfApprovalToken
          ? await adapter.signKeyDerivationMessage(
              input, kdfApprovalToken, request.payload.prepareGeneration,
              { address, networkPassphrase },
              async () => {
                const [stored, storedIntent, nym, active] = await Promise.all([
                  browser.storage.local.get(SPP_PREPARE_STATUS_KEY),
                  browser.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY),
                  Promise.resolve(getNymRuntimeController().getSnapshot()),
                  resolveActiveStellarAddress(deps.keyManager),
                ]);
                const current = stored[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
                const activeIntent = storedIntent[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
                if (
                  current?.phase !== 'initializing_write_pool' ||
                  current.generation !== request.payload.prepareGeneration ||
                  activeIntent?.autoRun !== true ||
                  activeIntent.generation !== request.payload.prepareGeneration ||
                  nym.mode !== 'nym' ||
                  !nym.connected ||
                  active.address !== address
                ) {
                  throw new Error('SPP KDF preparation changed or was cancelled before signing');
                }
              },
            )
          : await adapter.signMessage(input, { address, networkPassphrase });
        }
        signatureBase64 =
          typeof result === 'string' ? result : result.signedMessage;
        break;
      }
      case 'transaction': {
        const result = await adapter.signTransaction(input, { address, networkPassphrase });
        signatureBase64 =
          typeof result === 'string' ? result : result.signedTxXdr;
        recordSppSignedPaymentEnvelope(signatureBase64, address);
        break;
      }
      case 'auth_entry': {
        const result = await adapter.signAuthEntry(input, { address, networkPassphrase });
        signatureBase64 =
          typeof result === 'string' ? result : result.signedAuthEntry;
        break;
      }
      default: {
        const unexpected: never = kind;
        return {
          channel: SPP_HOST_BRIDGE_CHANNEL,
          type: 'SPP_HOST_SIGN_RESULT',
          id: request.id,
          ok: false,
          code: 'INVALID_REQUEST',
          message: `Unknown sign kind: ${String(unexpected)}`,
        };
      }
    }

    if (!kdfApprovalToken && !storageUnlockToken) await assertLiveSession();
    if (registration && kind === 'transaction') recordRegistrationEnvelope(registration, signatureBase64, assertLiveSession);
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: request.id,
      ok: true,
      kind,
      signatureBase64,
      signerAddress: address,
    };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'SPP sign failed';
    const code = cause instanceof SppSignerError
      ? cause.code
      : /lock|unlock|vault/i.test(message)
        ? 'VAULT_LOCKED' as const
        : 'SIGN_FAILED' as const;
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_SIGN_RESULT',
      id: request.id,
      ok: false,
      code,
      message: message.slice(0, 500),
    };
  }
}

/**
 * Body for one getTransaction read. Null unless the Soroban read allowlist
 * accepts it. Reconciliation must not build sendTransaction or any other method.
 */
export function allowlistedGetTransactionBody(hash: string): string | null {
  if (typeof hash !== 'string' || hash.length === 0 || hash.length > 128) return null;
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 'spp-reconcile',
    method: 'getTransaction',
    params: { hash },
  });
  if (classifySorobanBody(body) !== 'read') return null;
  const rebuilt = rebuildSorobanReadBody(body);
  if (!rebuilt) return null;
  try {
    const method = (JSON.parse(rebuilt) as { method?: unknown }).method;
    if (method !== 'getTransaction') return null;
  } catch {
    return null;
  }
  return rebuilt;
}

/** Read-allowlist rebuild. Send and mixed bodies are refused. */
export function allowlistedSorobanReadBody(body: string): string | null {
  if (classifySorobanBody(body) !== 'read') return null;
  return rebuildSorobanReadBody(body);
}

/** Host → SW: route Soroban-origin HTTP through Nym fail-closed fetch. */
export async function handleSppHostNymFetchRequest(
  request: SppHostNymFetchRequest,
  sender?: { id?: string | undefined; url?: string | undefined },
): Promise<SppHostNymFetchResult> {
  if (!isSppHostDocumentSender(sender)) {
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH_RESULT',
      id: request.id,
      ok: false,
      code: 'UNAUTHORIZED',
      message: 'SPP Nym fetch is accepted only from the extension spp-host document.',
    };
  }
  const ctrl = getNymRuntimeController();
  const snap = ctrl.getSnapshot();
  if (snap.mode !== 'nym' || !snap.connected) {
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH_RESULT',
      id: request.id,
      ok: false,
      code: 'NYM_REQUIRED',
      message: 'SPP Nym fetch requires Nym connected (fail-closed).',
    };
  }

  const { rpcUrl, url, headers, body } = request.payload;
  try {
    if (!isTrustedSorobanEndpoint(url) || !isTrustedSorobanEndpoint(rpcUrl)) {
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_NYM_FETCH_RESULT',
        id: request.id,
        ok: false,
        code: 'ORIGIN_BLOCKED',
        message: 'SPP RPC proxy only calls the configured Testnet Soroban endpoint.',
      };
    }

    await hydrateSppTestnetPaymentsOptIn();
    const rpcClass = classifySorobanBody(body);
    const submission = rpcClass === 'send' && body && request.payload.method === 'POST'
      ? (await takeRegistrationSubmission(body)) ?? allowlistedSppPaymentSubmission(body)
      : null;
    if (!submission && rpcClass !== 'read') {
      if (rpcClass === 'send' || rpcClass === 'mixed') {
        revokeSppSignApprovals();
        revokeSppPaymentApprovals();
        revokeSppOperatorApprovals();
      }
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_NYM_FETCH_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: `SPP RPC ${rpcClass} is not a configured read. Not fetched.`,
      };
    }

    const forwardedBody = submission ?? (body === undefined ? null : rebuildSorobanReadBody(body));
    if (forwardedBody === null) {
      return {
        channel: SPP_HOST_BRIDGE_CHANNEL,
        type: 'SPP_HOST_NYM_FETCH_RESULT',
        id: request.id,
        ok: false,
        code: 'UNAUTHORIZED',
        message: 'SPP RPC read failed validation. Not fetched.',
      };
    }

    const nymFetch = ctrl.getStellarFetch();
    const init: RequestInit = {
      method: 'POST',
      headers: submission ? { 'content-type': 'application/json' } : headers ?? {},
    };
    init.body = forwardedBody;
    const response = await nymFetch(STELLAR_SOROBAN_TESTNET_RPC, init);
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((value, key) => {
      responseHeaders[key.toLowerCase()] = value;
    });
    const bodyText = await response.text();
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH_RESULT',
      id: request.id,
      ok: true,
      status: response.status,
      statusText: response.statusText,
      headers: responseHeaders,
      bodyText,
    };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : 'Nym fetch failed';
    return {
      channel: SPP_HOST_BRIDGE_CHANNEL,
      type: 'SPP_HOST_NYM_FETCH_RESULT',
      id: request.id,
      ok: false,
      code: 'RPC_FAILED',
      message: message.slice(0, 500),
    };
  }
}

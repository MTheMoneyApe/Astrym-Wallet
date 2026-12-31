/**
 * Single choke point for SPP signatures.
 *
 * Vault HD ({@link SppWalletSignerAdapter}) and any future disposable Testnet
 * key must obtain a digest from {@link authorizeSppSignature} /
 * {@link signDigestWithSppGate} before Ed25519. There is no skip flag and no
 * Public-network denylist: the passphrase must be exactly `Networks.TESTNET`.
 *
 * Disposable Testnet signer plug-in (do not sign raw XDR in a side branch):
 *
 *   await signDigestWithSppGate({
 *     kind, input, boundAccount,
 *     networkPassphrase: Networks.TESTNET,
 *     signer: { signDigest: (digest) => disposable.sign(digest) },
 *   });
 *
 * {@link assertSppAssembledFees} is the fee check for both paths:
 * - background / any signer: `tx.fee` on the envelope, and `minResourceFee`
 *   when the approval recorded a simulation;
 * - spp-host: the same function, via the host fee scope, when the host signer
 *   sees the assembled transaction or a simulated resource fee.
 *
 * stellar-private-payments 0.2.1 signs an address-auth preimage, then the
 * envelope that embeds that same address, nonce, expiration, and invocation.
 * Those two signatures share one authorization id. A source-account entry has
 * no auth nonce; that envelope cannot share an approval with an address
 * signature. Signature bytes are not part of the id.
 */

import {
  Address,
  FeeBumpTransaction,
  Keypair,
  Networks,
  StrKey,
  Transaction,
  TransactionBuilder,
  hash,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { hashSep53Message } from './sep53.js';
import {
  astrymTestnetPinInputForContract,
  astrymTestnetPinInputForPool,
  isSppAstrymTestnetPaymentsOptedIn,
  isSppAstrymTestnetPinnedTarget,
  isSppTestnetBroadcastAuthorized,
} from './sppBroadcastGate.js';
import { sppPaymentIdentityChecksEnabled } from './sppPaymentIdentityChecks.js';
import { NETHERMIND_PUBLIC_KDF_DOMAIN } from './nethermind/nethermindPublicTestnet.js';
import {
  SPP_PROPOSED_MAX_FEE_STROOPS,
  assertFeeWithinCeiling,
  assertSppTestnetPaymentAmountBound,
  maxFeeStroopsForOperation,
  poolApplicationFeeStroops,
  type SppFeeOperation,
} from './sppFeePolicy.js';
import {
  SppEconomicsError,
  assertLogicalAmount,
  assertSppOutputOpenings,
  decodeTransactEconomics,
  sppFieldPublicAmount,
  sppPaymentIntentDigest,
  type SppNoteOpening,
  type SppPoolEconomicsBinding,
} from './sppEconomicsBinding.js';

export type { SppPoolEconomicsBinding } from './sppEconomicsBinding.js';
import {
  digestToHex,
  type SignatureAuthContext,
  type SignatureKind,
} from './signatureGate.js';

export class SppSignerError extends Error {
  readonly code: 'UNAUTHORIZED' | 'INVALID_REQUEST';

  constructor(message: string, code: 'UNAUTHORIZED' | 'INVALID_REQUEST' = 'UNAUTHORIZED') {
    super(message);
    this.name = 'SppSignerError';
    this.code = code;
  }
}

export type SppSignOperation = SppFeeOperation;

export type SppSignatureKind = SignatureKind;

/** User-approved SPP intent. Fields are copied and frozen at mint time. */
export type SppSignIntent = {
  operation: SppSignOperation;
  /** Positive stroops. Null for register_public_keys. */
  amountStroops: string | null;
  /** G… recipient. Null for deposit and register. Withdraw may be null (self). */
  recipient: string | null;
  networkPassphrase: string;
  poolContractId: string | null;
  registryContractId: string | null;
  /**
   * Token contract a deposit auth entry must `transfer`. Required for deposit.
   * Taken from the enabled pool's configured token, not invented here.
   */
  tokenContractId: string | null;
  /** 32-byte note public key, hex. Required for register. */
  registerNoteKeyHex: string | null;
  /** 32-byte encryption public key, hex. Required for register. */
  registerEncryptionKeyHex: string | null;
  /**
   * Canonical XDR hex of the `note_key_proof` ScVal inside KeyOwnershipProof.
   * Required for the current registry. A v2 register map must not carry this.
   */
  registerNoteKeyProofHex: string | null;
  /** 64-byte Ed25519 signature by the encryption key, hex. Required for register. */
  registerEncryptionKeySignatureHex: string | null;
  /** 64-byte SEP-53 owner signature over the registration message, hex. */
  registerOwnerSignatureHex: string | null;
  maxFeeStroops: string;
  /**
   * Simulated Soroban minResourceFee, when the preparer measured one.
   * Null if no simulation was available. Never invent a value.
   */
  minResourceFeeStroops: string | null;
  account: string;
  /**
   * Exact SEP-53 message the user reviewed. Null refuses every signMessage.
   * Only register_public_keys may set this.
   */
  exactMessage: string | null;
  /**
   * Simulated pool transaction the user approved, bound into the intent digest.
   * Null on register and on payment approvals that stay fail-closed.
   */
  economics?: SppPoolEconomicsBinding | null;
  /** Hex SHA-256 of the economics record. Mint fills this when economics is set. */
  economicsDigestHex?: string | null;
};

export type SppAssembledFeeInput = {
  operation: SppSignOperation;
  approvedMaxFeeStroops: string | bigint;
  txFeeStroops?: string | bigint | null;
  minResourceFeeStroops?: string | bigint | null;
  /** When true, a missing tx.fee is a refusal. Transaction signing sets this. */
  requireTxFee?: boolean;
  /** When true, a missing minResourceFee is a refusal. */
  requireMinResourceFee?: boolean;
};

export type SppDigestSigner = {
  signDigest(digest: Uint8Array): Promise<Uint8Array>;
};

export type SppSignAuthorization = {
  readonly kind: SppSignatureKind;
  readonly digest: Uint8Array;
  readonly context: SignatureAuthContext;
  readonly unsignedTransactionXdr: string | null;
  readonly approvalId: string;
  readonly permissionEpoch: number;
  /** Only the exact, user-approved v3 KDF message may sign with broadcasts disabled. */
  readonly broadcastIndependent?: boolean;
  /** Independent KDF-only epoch; prepare invalidation does not alter normal SPP intent epochs. */
  readonly keyDerivationEpoch?: number;
};

const APPROVAL_TTL_MS = 120_000;
let permissionEpoch = 0;

export function sppSignPermissionEpoch(): number {
  return permissionEpoch;
}

/**
 * Broadcast permission remains mandatory for every transaction/auth-entry and every
 * ordinary SEP-53 message. The one exception is the separately consented, exact
 * v3 privacy-key derivation message; it never authorizes a Soroban broadcast.
 */
export function assertSppSignatureStillPermitted(
  epoch: number,
  allowApprovedKeyDerivation = false,
): void {
  if (epoch !== permissionEpoch) {
    throw new SppSignerError('SPP approval was revoked before signing');
  }
  if (
    !allowApprovedKeyDerivation
    && !isSppTestnetBroadcastAuthorized()
    && !astrymTestnetSignOpen
  ) {
    permissionEpoch += 1;
    pending.length = 0;
    throw new SppSignerError('SPP_BROADCAST_AWAITING_APPROVAL: execution permission is off');
  }
}

/** Set while a pinned Astrym Testnet signature is in flight. Cleared after each sign. */
let astrymTestnetSignOpen = false;

/** Close the Astrym Testnet sign window after one signature attempt. */
export function clearSppAstrymTestnetSignOpen(): void {
  astrymTestnetSignOpen = false;
}

type UsedSlots = Record<SppSignatureKind, boolean>;

type StoredApproval = {
  id: string;
  intent: SppSignIntent;
  mintedAtMs: number;
  expiresAtMs: number;
  used: UsedSlots;
  /**
   * Authorization identity fixed by the first economic signature.
   * Address mode includes the bound account, nonce, expiration, and invocation.
   * Source-account mode is the envelope source plus the invocation and does not
   * pair with a separate auth-entry signature.
   */
  authorizationId: string | null;
  /** Openings bound at sign time for a no-economics Astrym Testnet approval. */
  noteOpenings: SppBoundNoteOpenings | null;
};

/** Output openings verified against the transaction being signed. */
export type SppBoundNoteOpenings = {
  ownNoteKeyHex: string;
  recipientNoteKeyHex: string;
  expectedChangeStroops: string;
  output0: SppNoteOpening;
  output1: SppNoteOpening;
};

const pending: StoredApproval[] = [];

const KDF_APPROVAL_TTL_MS = 120_000;
type PendingKdfApproval = { token: string; expiresAtMs: number; generation: number };
type IssuedKdfPermit = {
  account: string;
  domain: string;
  generation: number;
  expiresAtMs: number;
};
type KdfApprovalWaiter = {
  resolve: (token: string) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};
const pendingKdfApprovals = new Map<string, PendingKdfApproval>();
const issuedKdfPermits = new Map<string, IssuedKdfPermit>();
const kdfApprovalWaiters = new Map<string, KdfApprovalWaiter>();
/** One explicit consent per account/domain/preparation, even after token consumption. */
const reservedKdfApprovals = new Set<string>();
let kdfPermissionEpoch = 0;

function kdfApprovalKey(account: string, domain: string, generation: number): string {
  return JSON.stringify([account, domain, generation]);
}

function assertKdfPrepareGeneration(generation: number): number {
  if (!Number.isSafeInteger(generation) || generation <= 0) {
    throw new SppSignerError('KDF approval requires a valid SPP prepare generation', 'INVALID_REQUEST');
  }
  return generation;
}

/** Invalidation epoch is separate from the normal transaction-signature permission epoch. */
export function assertSppKeyDerivationSignatureStillPermitted(epoch: number | undefined): void {
  if (epoch === undefined || epoch !== kdfPermissionEpoch) {
    throw new SppSignerError('SPP KDF preparation was invalidated before signing', 'UNAUTHORIZED');
  }
}

type InvokeContractView = {
  contractAddress: xdr.ScAddress;
  functionName: { toString(): string };
  args: xdr.ScVal[];
};

type InvocationView = {
  function?: {
    type?: string;
    contractFn?: InvokeContractView;
  };
  subInvocations?: InvocationView[];
};

type ParsedInvocation = {
  contractId: string;
  functionName: string;
  args: xdr.ScVal[];
  subInvocations: InvocationView[];
  /** Canonical XDR of this invocation tree. Credentials and nonces are excluded. */
  treeXdr: string;
};

/**
 * SEP-53 message the current Nethermind SDK signs to derive privacy keys.
 * Byte-identical to `key_derivation_message` at source commit
 * e6ce95c2a71ed6313f78bb19cfdd0de1d9663120. A v2 signature is a different key
 * and is never rewritten into this message.
 */
export const SPP_KEY_DERIVATION_V3_WARNING =
  'WARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.';

export function sppKeyDerivationMessage(kdfDomain: string): string {
  const domain = assertKdfDomain(kdfDomain);
  return `Privacy Pool Key Derivation [v3] (${domain})\n${SPP_KEY_DERIVATION_V3_WARNING}`;
}

/** Return the domain only when the input is byte-exactly the upstream v3 KDF message. */
export function sppKeyDerivationDomainFromMessage(message: string): string | null {
  const prefix = 'Privacy Pool Key Derivation [v3] (';
  const suffix = `)\n${SPP_KEY_DERIVATION_V3_WARNING}`;
  if (!message.startsWith(prefix) || !message.endsWith(suffix)) return null;
  const domain = message.slice(prefix.length, -suffix.length);
  try {
    if (!domain || domain !== domain.trim()) return null;
    return sppKeyDerivationMessage(domain) === message ? domain : null;
  } catch {
    return null;
  }
}

/**
 * Approval is minted only by the trusted wallet UI while the host is preparing
 * the write pool. It is scoped to the active account + exact KDF domain and expires.
 */
export function approveSppKeyDerivationRequest(
  account: string,
  kdfDomain: string,
  prepareGeneration: number,
  nowMs: number = Date.now(),
): boolean {
  if (!StrKey.isValidEd25519PublicKey(account)) return false;
  let domain: string;
  let generation: number;
  try {
    domain = assertKdfDomain(kdfDomain);
    generation = assertKdfPrepareGeneration(prepareGeneration);
  } catch {
    return false;
  }
  const key = kdfApprovalKey(account, domain, generation);
  // A preparation receives at most one approval, including after token use.
  if (reservedKdfApprovals.has(key)) return false;
  const token = crypto.randomUUID();
  const expiresAtMs = nowMs + KDF_APPROVAL_TTL_MS;
  const waiter = kdfApprovalWaiters.get(key);
  reservedKdfApprovals.add(key);
  if (waiter) {
    clearTimeout(waiter.timer);
    kdfApprovalWaiters.delete(key);
    issuedKdfPermits.set(token, { account, domain, generation, expiresAtMs });
    waiter.resolve(token);
  } else {
    pendingKdfApprovals.set(key, { token, generation, expiresAtMs });
  }
  return true;
}

/** Host-side wait is bound to the generation captured by the host's auto-prepare intent. */
export function waitForSppKeyDerivationApproval(
  account: string,
  kdfDomain: string,
  prepareGeneration: number,
  timeoutMs: number = KDF_APPROVAL_TTL_MS,
  nowMs: number = Date.now(),
): Promise<string> {
  if (!StrKey.isValidEd25519PublicKey(account)) {
    return Promise.reject(new SppSignerError('KDF approval requires a valid active G… account', 'INVALID_REQUEST'));
  }
  let domain: string;
  let generation: number;
  try {
    domain = assertKdfDomain(kdfDomain);
    generation = assertKdfPrepareGeneration(prepareGeneration);
  } catch (cause) {
    return Promise.reject(cause instanceof Error ? cause : new SppSignerError('Invalid KDF domain or generation', 'INVALID_REQUEST'));
  }
  const key = kdfApprovalKey(account, domain, generation);
  const pendingApproval = pendingKdfApprovals.get(key);
  if (pendingApproval && pendingApproval.expiresAtMs > nowMs) {
    pendingKdfApprovals.delete(key);
    issuedKdfPermits.set(pendingApproval.token, {
      account, domain, generation, expiresAtMs: pendingApproval.expiresAtMs,
    });
    return Promise.resolve(pendingApproval.token);
  }
  if (reservedKdfApprovals.has(key)) {
    return Promise.reject(new SppSignerError('KDF approval for this preparation was already granted or consumed', 'UNAUTHORIZED'));
  }
  if (kdfApprovalWaiters.has(key)) {
    return Promise.reject(new SppSignerError('A KDF approval request is already waiting for this preparation', 'UNAUTHORIZED'));
  }
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      kdfApprovalWaiters.delete(key);
      reject(new SppSignerError('KDF key derivation approval timed out; no signature was produced', 'UNAUTHORIZED'));
    }, Math.max(1, Math.min(timeoutMs, KDF_APPROVAL_TTL_MS)));
    kdfApprovalWaiters.set(key, { resolve, reject, timer });
  });
}

/** Consume the one-shot permit; account, domain, and preparation must all match. */
export function authorizeSppKeyDerivationSignature(args: {
  input: string;
  boundAccount: string;
  networkPassphrase: string;
  approvalToken: string;
  prepareGeneration: number;
  nowMs?: number;
}): SppSignAuthorization {
  assertStellarTestnetPassphrase(args.networkPassphrase);
  if (!StrKey.isValidEd25519PublicKey(args.boundAccount)) {
    throw new SppSignerError('Bound account must be a valid Stellar G… address', 'INVALID_REQUEST');
  }
  const generation = assertKdfPrepareGeneration(args.prepareGeneration);
  const domain = sppKeyDerivationDomainFromMessage(args.input);
  if (!domain) {
    throw new SppSignerError('Only the exact upstream v3 KDF message may use this approval', 'INVALID_REQUEST');
  }
  const nowMs = args.nowMs ?? Date.now();
  const permit = issuedKdfPermits.get(args.approvalToken);
  if (
    !permit ||
    permit.expiresAtMs <= nowMs ||
    permit.account !== args.boundAccount ||
    permit.domain !== domain ||
    permit.generation !== generation
  ) {
    issuedKdfPermits.delete(args.approvalToken);
    throw new SppSignerError('KDF approval is missing, expired, or bound to another account/domain/preparation', 'UNAUTHORIZED');
  }
  issuedKdfPermits.delete(args.approvalToken);
  const digest = hashSep53Message(args.input);
  return {
    kind: 'message',
    digest,
    context: {
      kind: 'message',
      account: args.boundAccount,
      networkPassphrase: Networks.TESTNET,
      payloadDigestHex: digestToHex(digest),
    },
    unsignedTransactionXdr: null,
    approvalId: args.approvalToken,
    permissionEpoch,
    broadcastIndependent: true,
    keyDerivationEpoch: kdfPermissionEpoch,
  };
}

function clearSppKeyDerivationApprovals(): void {
  for (const waiter of kdfApprovalWaiters.values()) {
    clearTimeout(waiter.timer);
    waiter.reject(new SppSignerError('SPP KDF preparation was invalidated', 'UNAUTHORIZED'));
  }
  kdfApprovalWaiters.clear();
  pendingKdfApprovals.clear();
  issuedKdfPermits.clear();
  reservedKdfApprovals.clear();
}

/** Revoke all waiting, pending, and consumed KDF permits when preparation leaves its generation. */
export function revokeSppKeyDerivationApprovals(): void {
  kdfPermissionEpoch += 1;
  clearSppKeyDerivationApprovals();
}

/** Test helper: discard all transient key-derivation approvals and reject waiters. */
export function resetSppKeyDerivationApprovalsForTests(): void {
  clearSppKeyDerivationApprovals();
  kdfPermissionEpoch = 0;
}

/** Previous derivation message. Detects stale keys. Do not sign it for a new registration. */
export function sppStaleKeyDerivationMessageV2(kdfDomain: string): string {
  const domain = assertKdfDomain(kdfDomain);
  return `Privacy Pool Key Derivation [v2] (${domain})`;
}

export function sppRegistrationMessage(
  registry: string,
  owner: string,
  noteKeyHex: string,
  encryptionKeyHex: string,
): string {
  return [
    'Privacy Pool Key Registration [v1]',
    `Registry: ${registry}`,
    `Account: ${owner}`,
    `Note key: 0x${noteKeyHex.toLowerCase()}`,
    `Encryption key (Ed25519): 0x${encryptionKeyHex.toLowerCase()}`,
  ].join('\n');
}

/** Tag prepended to D before the encryption-key signature. Not a fee and not a message to sign raw. */
export const SPP_REGISTRY_ENCRYPTION_KEY_TAG = 'privacy-pool/registry/encryption-key/v1';

/**
 * D = SHA256("Stellar Signed Message:\\n" || registration message).
 * The owner signature covers D. This does not sign.
 */
export function sppRegistrationDigest(message: string): Uint8Array {
  return hashSep53Message(message);
}

/**
 * Encryption key signs SHA256(tag || D). `digest` must be the 32-byte D.
 * This does not sign.
 */
export function sppEncryptionKeyChallenge(digest: Uint8Array): Uint8Array {
  if (digest.byteLength !== 32) {
    throw new SppSignerError('Registration digest D must be 32 bytes', 'INVALID_REQUEST');
  }
  const tag = new TextEncoder().encode(SPP_REGISTRY_ENCRYPTION_KEY_TAG);
  const body = new Uint8Array(tag.length + digest.byteLength);
  body.set(tag, 0);
  body.set(digest, tag.length);
  return sha256(body);
}

function hexToBytes(hex: string, label: string): Uint8Array {
  if (!/^(?:[0-9a-fA-F]{2})+$/.test(hex)) {
    throw new SppSignerError(`${label} is not even hex`, 'INVALID_REQUEST');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Bind a Registration [v1] message before any approval is minted.
 * Verifies the owner and encryption signatures. Does not mint and does not sign
 * a transaction. Broadcast OFF throws before an intent exists.
 */
export function bindSppRegistrationBeforeMint(input: {
  account: string;
  registryContractId: string;
  noteKeyHex: string;
  encryptionKeyHex: string;
  noteKeyProofHex: string;
  encryptionKeySignatureHex: string;
  ownerSignatureHex: string;
  maxFeeStroops: string;
}): SppSignIntent {
  if (!isSppTestnetBroadcastAuthorized()) {
    throw new SppSignerError(
      'SPP_BROADCAST_AWAITING_APPROVAL: registration is disabled. No approval was minted.',
      'UNAUTHORIZED',
    );
  }
  return verifiedRegistrationIntent(input);
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) hex += bytes[i]!.toString(16).padStart(2, '0');
  return hex;
}

/**
 * RFC 8032 public-key decode. ZIP-215 would accept small-order and
 * non-canonical encodings, including the identity key `0x01 || 0^31`.
 */
function assertCanonicalRegistrationEncryptionKey(candidateHex: string): void {
  let point: ReturnType<typeof ed25519.Point.fromHex>;
  try {
    point = ed25519.Point.fromHex(candidateHex);
  } catch {
    throw new SppSignerError('Registration challenge encryption key is not a canonical Ed25519 point');
  }
  if (point.isSmallOrder() || !point.isTorsionFree()) {
    throw new SppSignerError('Registration challenge encryption key is small-order or not torsion-free');
  }
}

/**
 * The SDK challenge carries the Ed25519 encryption key. The review panel may
 * show the matching X25519 key. Accept the challenge key only when it is the
 * reviewed key or its Montgomery form.
 */
export function resolveBoundRegistrationEd25519Key(
  value: string,
  registry: string,
  account: string,
  noteKeyHex: string,
  reviewedX25519Hex: string,
): string {
  const prefix = [
    'Privacy Pool Key Registration [v1]',
    `Registry: ${registry}`,
    `Account: ${account}`,
    `Note key: 0x${noteKeyHex.toLowerCase()}`,
    'Encryption key (Ed25519): 0x',
  ].join('\n');
  if (!value.startsWith(prefix)) {
    throw new SppSignerError('Expected a single exact Registration v1 challenge');
  }
  const candidate = value.slice(prefix.length);
  if (!/^[0-9a-f]{64}$/.test(candidate)) {
    throw new SppSignerError('Registration challenge encryption key must be 64 lowercase hex');
  }
  if (sppRegistrationMessage(registry, account, noteKeyHex, candidate) !== value) {
    throw new SppSignerError('Expected a single exact Registration v1 challenge');
  }
  assertCanonicalRegistrationEncryptionKey(candidate);
  const reviewed = reviewedX25519Hex.toLowerCase();
  if (candidate === reviewed) return candidate;
  const montgomery = bytesToHex(ed25519.utils.toMontgomery(hexToBytes(candidate, 'encryption key')));
  if (montgomery === reviewed) return candidate;
  throw new SppSignerError('Registration challenge encryption key does not match the reviewed key');
}

function verifiedRegistrationIntent(input: Parameters<typeof bindSppRegistrationBeforeMint>[0]): SppSignIntent {
  const message = sppRegistrationMessage(
    input.registryContractId,
    input.account,
    input.noteKeyHex,
    input.encryptionKeyHex,
  );
  const digest = sppRegistrationDigest(message);
  const ownerSig = hexToBytes(input.ownerSignatureHex, 'owner_signature');
  if (ownerSig.byteLength !== 64 || !ed25519.verify(ownerSig, digest, StrKey.decodeEd25519PublicKey(input.account), { zip215: false })) {
    throw new SppSignerError('owner signature is not Registration [v1]', 'INVALID_REQUEST');
  }
  const encryptionSig = hexToBytes(input.encryptionKeySignatureHex, 'encryption_key_signature');
  const encryptionRaw = hexToBytes(input.encryptionKeyHex, 'encryption key');
  if (encryptionRaw.byteLength !== 32) {
    throw new SppSignerError('encryption key must be 32 bytes', 'INVALID_REQUEST');
  }
  const challenge = sppEncryptionKeyChallenge(digest);
  if (encryptionSig.byteLength !== 64 || !ed25519.verify(encryptionSig, challenge, encryptionRaw, { zip215: false })) {
    throw new SppSignerError('encryption key signature is not Registration [v1]', 'INVALID_REQUEST');
  }
  return {
    operation: 'register_public_keys',
    amountStroops: null,
    recipient: null,
    networkPassphrase: Networks.TESTNET,
    poolContractId: null,
    registryContractId: input.registryContractId,
    tokenContractId: null,
    registerNoteKeyHex: input.noteKeyHex,
    registerEncryptionKeyHex: input.encryptionKeyHex,
    registerNoteKeyProofHex: input.noteKeyProofHex,
    registerEncryptionKeySignatureHex: input.encryptionKeySignatureHex,
    registerOwnerSignatureHex: input.ownerSignatureHex,
    maxFeeStroops: input.maxFeeStroops,
    minResourceFeeStroops: null,
    account: input.account,
    exactMessage: message,
  };
}

function assertKdfDomain(kdfDomain: string): string {
  const domain = kdfDomain.trim();
  if (domain.length === 0 || /[()\r\n]/.test(domain)) {
    throw new SppSignerError('KDF domain is not safe to bind into the derivation message', 'INVALID_REQUEST');
  }
  return domain;
}

/** Testnet allowlist. Futurenet, Public, standalone, and whitespace variants all fail. */
export function assertStellarTestnetPassphrase(passphrase: string): void {
  if (passphrase !== Networks.TESTNET) {
    throw new SppSignerError('Only the Stellar Testnet passphrase is allowed');
  }
}

/**
 * Compare an assembled fee with the per-operation ceiling and the user cap.
 * `tx.fee` is the envelope fee (inclusion + Soroban resource fee).
 * `minResourceFee` is the simulated resource fee when the caller has one.
 */
export function assertSppAssembledFees(input: SppAssembledFeeInput): void {
  let approved: bigint;
  try {
    approved = typeof input.approvedMaxFeeStroops === 'bigint'
      ? input.approvedMaxFeeStroops
      : parseInteger(input.approvedMaxFeeStroops, 'approved max fee');
  } catch (cause) {
    if (cause instanceof SppSignerError) throw cause;
    throw new SppSignerError('Approved max fee is not an integer', 'INVALID_REQUEST');
  }
  try {
    assertFeeWithinCeiling(input.operation, approved);
  } catch (cause) {
    throw new SppSignerError(
      cause instanceof Error ? cause.message : 'Fee ceiling violated',
    );
  }
  const ceiling = BigInt(SPP_PROPOSED_MAX_FEE_STROOPS[input.operation]);
  const txFee = readFee(input.txFeeStroops, input.requireTxFee === true, 'tx.fee');
  const resource = readFee(
    input.minResourceFeeStroops,
    input.requireMinResourceFee === true,
    'minResourceFee',
  );
  if (txFee !== null) {
    assertFeeAtMost(txFee, approved, ceiling, 'tx.fee', input.operation);
  }
  if (resource !== null) {
    assertFeeAtMost(resource, approved, ceiling, 'minResourceFee', input.operation);
  }
  if (txFee !== null && resource !== null && txFee < resource) {
    throw new SppSignerError(
      `tx.fee ${txFee.toString()} is below simulated minResourceFee ${resource.toString()}`,
    );
  }
}

export type SppPoolEconomicsEvidence = {
  intent: SppSignIntent;
  kind: SppSignatureKind;
  /** Canonical unsigned envelope. Null when the signature is an auth entry. */
  envelopeXdr: string | null;
  authTreeXdr: string | null;
  transactArgs: xdr.ScVal[] | null;
};

/**
 * Payment approvals must reproduce the intent digest from the quote.
 * With no economics on the approval, deposit, transfer, and withdraw still
 * fail closed. Register is not a pool payment.
 */
export function assertSppPoolPaymentEconomicsBound(
  operation: SppSignOperation,
  evidence?: SppPoolEconomicsEvidence | null,
): void {
  if (operation === 'register_public_keys') return;
  const economics = evidence?.intent.economics ?? null;
  const digest = evidence?.intent.economicsDigestHex ?? null;
  if (!evidence || !economics || !digest) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: deposit, transfer, and withdraw approvals do not bind a private recipient commitment or per-method gross, pool fee, and public_amount (ext_amount - fee). Fail-closed. A sign or a C address is not that binding. The pool admin chooses the claim recipient; no Astrym fee is asserted.',
      'INVALID_REQUEST',
    );
  }
  if (evidence.intent.operation !== operation) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: operation does not match the approval',
      'INVALID_REQUEST',
    );
  }
  try {
    switch (evidence.kind) {
      case 'transaction': {
        if (!evidence.envelopeXdr) {
          throw new SppEconomicsError('transaction is missing its envelope');
        }
        const read = readSppPaymentEconomicsQuote(
          evidence.envelopeXdr,
          evidence.intent.account,
          operation,
          evidence.intent.tokenContractId,
        );
        assertEconomicsAgrees(evidence.intent, read);
        assertFrozenOpenings(evidence.intent, economics, read);
        if (!economicsBindingEqual(read, economics)) {
          throw new SppEconomicsError('signed transaction does not match the approved economics');
        }
        if (economicsDigest(evidence.intent, economics) !== digest) {
          throw new SppEconomicsError('intent digest does not match the signed transaction');
        }
        return;
      }
      case 'auth_entry': {
        if (!evidence.transactArgs || !evidence.authTreeXdr) {
          throw new SppEconomicsError('auth entry is missing its invocation');
        }
        const presented = bindingFromAuth(
          evidence.intent,
          evidence.authTreeXdr,
          evidence.transactArgs,
        );
        assertEconomicsAgrees(evidence.intent, presented);
        assertFrozenOpenings(evidence.intent, economics, presented);
        if (!economicsBindingEqual(presented, economics)) {
          throw new SppEconomicsError('auth entry does not match the approved economics');
        }
        if (economicsDigest(evidence.intent, economics) !== digest) {
          throw new SppEconomicsError('intent digest does not match the auth entry');
        }
        return;
      }
      case 'message':
        throw new SppEconomicsError('a payment approval cannot sign a SEP-53 message');
      default: {
        const unexpected: never = evidence.kind;
        throw new SppEconomicsError(`unknown signature kind ${String(unexpected)}`);
      }
    }
  } catch (error) {
    rethrowEconomics(error);
  }
}

function rethrowEconomics(error: unknown): never {
  if (error instanceof SppSignerError) throw error;
  const message = error instanceof Error ? error.message : 'SPP_POOL_ECONOMICS_NOT_VERIFIED';
  throw new SppSignerError(message, 'INVALID_REQUEST');
}

/**
 * Sign-time public economics for the pinned Astrym Testnet pool.
 * Matches the live C2 checks: amount ceiling, pool fee, deposit/transfer
 * recipient = pool, withdraw recipient = approved G address.
 * Note openings stay on the full E1 path when the approval carries them.
 */
export function assertSppAstrymPublicPaymentEconomics(
  intent: SppSignIntent,
  evidence: {
    kind: SppSignatureKind;
    envelopeXdr: string | null;
    authTreeXdr: string | null;
    transactArgs: xdr.ScVal[] | null;
    contractId: string | null;
  },
  boundOpenings: SppBoundNoteOpenings | null = null,
): void {
  if (
    intent.operation !== 'deposit'
    && intent.operation !== 'transfer'
    && intent.operation !== 'withdraw'
  ) {
    return;
  }
  if (!isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(intent.poolContractId))) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: public economics are limited to the pinned Astrym Testnet pool',
      'INVALID_REQUEST',
    );
  }
  try {
    assertSppTestnetPaymentAmountBound(intent.operation, intent.amountStroops);
  } catch (error) {
    rethrowEconomics(error);
  }
  if (evidence.contractId && evidence.contractId !== intent.poolContractId) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: signed contract is not the approved pool',
      'INVALID_REQUEST',
    );
  }
  try {
    let quoted: SppPoolEconomicsBinding;
    if (evidence.kind === 'transaction') {
      if (!evidence.envelopeXdr) {
        throw new SppEconomicsError('transaction is missing its envelope');
      }
      quoted = readSppPaymentEconomicsQuote(
        evidence.envelopeXdr,
        intent.account,
        intent.operation,
        intent.tokenContractId,
      );
    } else if (evidence.kind === 'auth_entry') {
      if (!evidence.transactArgs || evidence.transactArgs.length !== 3 || !evidence.authTreeXdr) {
        throw new SppEconomicsError('auth entry is missing its invocation');
      }
      const decoded = decodeTransactEconomics(
        evidence.transactArgs[0]!,
        evidence.transactArgs[1]!,
        evidence.transactArgs[2]!,
        intent.account,
      );
      quoted = bindingFromDecoded(
        decoded,
        intent.operation,
        intent.maxFeeStroops,
        evidence.authTreeXdr,
        evidence.envelopeXdr ?? '',
      );
    } else {
      throw new SppEconomicsError('a payment approval cannot sign a SEP-53 message');
    }
    assertEconomicsAgrees(intent, quoted);
    if (
      intent.operation === 'deposit'
      || intent.operation === 'transfer'
      || intent.operation === 'withdraw'
    ) {
      const openings = boundOpenings ?? intent.economics;
      if (!openings?.output0 || !openings.output1) {
        throw new SppEconomicsError('missing note opening');
      }
      assertSppOutputOpenings({
        operation: intent.operation,
        approvedAmount: BigInt(intent.amountStroops ?? '0'),
        ownNoteKeyHex: openings.ownNoteKeyHex,
        recipientNoteKeyHex: openings.recipientNoteKeyHex,
        expectedChangeStroops: BigInt(openings.expectedChangeStroops),
        output0: openings.output0,
        output1: openings.output1,
        commitment0Hex: quoted.outputCommitment0Hex,
        commitment1Hex: quoted.outputCommitment1Hex,
        encryptedOutput0Sha256: quoted.encryptedOutput0Sha256,
        encryptedOutput1Sha256: quoted.encryptedOutput1Sha256,
      });
    }
  } catch (error) {
    rethrowEconomics(error);
  }
}

function approvedRecipientOf(intent: SppSignIntent): string {
  switch (intent.operation) {
    case 'deposit':
    case 'register_public_keys':
      return '';
    case 'transfer':
      return intent.recipient ?? '';
    case 'withdraw':
      return intent.recipient ?? intent.account;
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function economicsDigest(intent: SppSignIntent, binding: SppPoolEconomicsBinding): string {
  if (intent.operation === 'register_public_keys' || !intent.poolContractId) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: register has no pool economics',
      'INVALID_REQUEST',
    );
  }
  return sppPaymentIntentDigest({
    operation: intent.operation,
    account: intent.account,
    networkPassphrase: Networks.TESTNET,
    poolContractId: intent.poolContractId,
    tokenContractId: intent.tokenContractId,
    amountStroops: intent.amountStroops ?? '',
    approvedRecipient: approvedRecipientOf(intent),
    maxFeeStroops: intent.maxFeeStroops,
    txFeeCeilingStroops: maxFeeStroopsForOperation(intent.operation),
    binding,
  });
}

function assertEconomicsAgrees(intent: SppSignIntent, binding: SppPoolEconomicsBinding): void {
  switch (intent.operation) {
    case 'register_public_keys':
      throw new SppSignerError(
        'SPP_POOL_ECONOMICS_NOT_VERIFIED: register has no pool economics',
        'INVALID_REQUEST',
      );
    case 'deposit':
    case 'transfer':
    case 'withdraw':
      break;
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
  if (!intent.poolContractId) {
    throw new SppSignerError('Pool intent is missing poolContractId', 'INVALID_REQUEST');
  }
  const fee = BigInt(poolApplicationFeeStroops(intent.operation));
  if (binding.poolFeeStroops !== fee.toString()) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: pool fee does not match the fee policy',
      'INVALID_REQUEST',
    );
  }
  try {
    assertLogicalAmount(
      intent.operation,
      BigInt(intent.amountStroops ?? '0'),
      BigInt(binding.extAmountStroops),
      fee,
    );
  } catch (error) {
    rethrowEconomics(error);
  }
  const net = BigInt(binding.extAmountStroops) - fee;
  if (binding.publicAmountStroops !== net.toString()) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: public_amount does not match ext_amount minus the pool fee',
      'INVALID_REQUEST',
    );
  }
  const txFee = BigInt(binding.txFeeStroops);
  const ceiling = BigInt(maxFeeStroopsForOperation(intent.operation));
  const approved = BigInt(intent.maxFeeStroops);
  if (txFee <= 0n || txFee > ceiling || txFee > approved) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: tx.fee exceeds the 1.5 XLM cap or the approved max',
      'INVALID_REQUEST',
    );
  }
  switch (intent.operation) {
    case 'deposit':
      if (isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(intent.poolContractId))) {
        if (binding.extRecipient !== intent.poolContractId) {
          throw new SppSignerError(
            'SPP_POOL_ECONOMICS_NOT_VERIFIED: deposit recipient must be the pool',
            'INVALID_REQUEST',
          );
        }
        return;
      }
      if (binding.extRecipient !== intent.account) {
        throw new SppSignerError(
          'SPP_POOL_ECONOMICS_NOT_VERIFIED: deposit recipient must be the bound account',
          'INVALID_REQUEST',
        );
      }
      return;
    case 'transfer':
      if (binding.extRecipient !== intent.poolContractId) {
        throw new SppSignerError(
          'SPP_POOL_ECONOMICS_NOT_VERIFIED: transfer ext recipient must be the pool',
          'INVALID_REQUEST',
        );
      }
      return;
    case 'withdraw':
      if (
        binding.extRecipient !== approvedRecipientOf(intent)
        || !StrKey.isValidEd25519PublicKey(binding.extRecipient)
        || binding.extRecipient === intent.poolContractId
      ) {
        throw new SppSignerError(
          'SPP_POOL_ECONOMICS_NOT_VERIFIED: withdraw recipient does not match the approval',
          'INVALID_REQUEST',
        );
      }
      return;
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function economicsBindingEqual(left: SppPoolEconomicsBinding, right: SppPoolEconomicsBinding): boolean {
  return left.extAmountStroops === right.extAmountStroops
    && left.poolFeeStroops === right.poolFeeStroops
    && left.txFeeStroops === right.txFeeStroops
    && left.publicAmountStroops === right.publicAmountStroops
    && left.extRecipient === right.extRecipient
    && left.outputCommitment0Hex === right.outputCommitment0Hex
    && left.outputCommitment1Hex === right.outputCommitment1Hex
    && left.extDataHashHex === right.extDataHashHex
    && left.proofScValXdr === right.proofScValXdr
    && left.extDataScValXdr === right.extDataScValXdr
    && left.authTreeXdr === right.authTreeXdr
    && left.quoteTransactionXdr === right.quoteTransactionXdr
    && left.encryptedOutput0Sha256 === right.encryptedOutput0Sha256
    && left.encryptedOutput1Sha256 === right.encryptedOutput1Sha256;
}

function assertFrozenOpenings(
  intent: SppSignIntent,
  frozen: SppPoolEconomicsBinding,
  quoted: SppPoolEconomicsBinding,
): void {
  if (
    intent.operation === 'register_public_keys'
    || intent.amountStroops === null
  ) {
    throw new SppEconomicsError('payment approval is missing its amount');
  }
  assertSppOutputOpenings({
    operation: intent.operation,
    approvedAmount: BigInt(intent.amountStroops),
    ownNoteKeyHex: frozen.ownNoteKeyHex,
    recipientNoteKeyHex: frozen.recipientNoteKeyHex,
    expectedChangeStroops: BigInt(frozen.expectedChangeStroops),
    output0: frozen.output0,
    output1: frozen.output1,
    commitment0Hex: quoted.outputCommitment0Hex,
    commitment1Hex: quoted.outputCommitment1Hex,
    encryptedOutput0Sha256: quoted.encryptedOutput0Sha256,
    encryptedOutput1Sha256: quoted.encryptedOutput1Sha256,
  });
}

function withOpenings(
  quoted: SppPoolEconomicsBinding,
  supplied: SppPoolEconomicsBinding,
): SppPoolEconomicsBinding {
  return {
    ...quoted,
    ownNoteKeyHex: supplied.ownNoteKeyHex,
    recipientNoteKeyHex: supplied.recipientNoteKeyHex,
    expectedChangeStroops: supplied.expectedChangeStroops,
    output0: supplied.output0,
    output1: supplied.output1,
  };
}

function bindingFromDecoded(
  decoded: ReturnType<typeof decodeTransactEconomics>,
  operation: SppSignOperation,
  txFeeStroops: string,
  authTreeXdr: string,
  quoteTransactionXdr: string,
): SppPoolEconomicsBinding {
  if (operation === 'register_public_keys') {
    throw new SppEconomicsError('register has no pool economics');
  }
  const fee = BigInt(poolApplicationFeeStroops(operation));
  const net = decoded.extAmount - fee;
  if (decoded.publicAmountField !== sppFieldPublicAmount(net)) {
    throw new SppEconomicsError('public_amount is not ext_amount minus the pool fee');
  }
  return {
    extAmountStroops: decoded.extAmount.toString(),
    poolFeeStroops: fee.toString(),
    txFeeStroops,
    publicAmountStroops: net.toString(),
    extRecipient: decoded.recipient,
    outputCommitment0Hex: decoded.outputCommitment0Hex,
    outputCommitment1Hex: decoded.outputCommitment1Hex,
    extDataHashHex: decoded.extDataHashHex,
    proofScValXdr: decoded.proofScValXdr,
    extDataScValXdr: decoded.extDataScValXdr,
    authTreeXdr,
    quoteTransactionXdr,
    ownNoteKeyHex: '',
    recipientNoteKeyHex: '',
    expectedChangeStroops: '0',
    output0: null,
    output1: null,
    encryptedOutput0Sha256: decoded.encryptedOutput0Sha256,
    encryptedOutput1Sha256: decoded.encryptedOutput1Sha256,
  };
}

function bindingFromAuth(
  intent: SppSignIntent,
  authTreeXdr: string,
  args: xdr.ScVal[],
): SppPoolEconomicsBinding {
  const frozen = intent.economics;
  if (!frozen) throw new SppEconomicsError('approval has no economics');
  if (args.length !== 3) throw new SppEconomicsError('transact expects 3 args');
  const decoded = decodeTransactEconomics(args[0]!, args[1]!, args[2]!, intent.account);
  return bindingFromDecoded(
    decoded,
    intent.operation,
    frozen.txFeeStroops,
    authTreeXdr,
    frozen.quoteTransactionXdr,
  );
}

/**
 * Decode a simulated unsigned pool transaction into the economics binding.
 * Does not sign and does not mint an approval.
 */
export function readSppPaymentEconomicsQuote(
  quoteTransactionXdr: string,
  boundAccount: string,
  operation: SppSignOperation,
  tokenContractId: string | null,
): SppPoolEconomicsBinding {
  if (operation === 'register_public_keys') {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: register has no pool economics',
      'INVALID_REQUEST',
    );
  }
  const prepared = prepareTransaction(quoteTransactionXdr, boundAccount, Networks.TESTNET);
  const facts = prepared.facts;
  if (
    facts.embeddedAuth.length !== 1
    || !facts.transactArgs
    || facts.transactArgs.length !== 3
    || !facts.economicTreeXdr
    || !facts.envelopeXdr
    || facts.txFeeStroops === null
    || !facts.contractId
  ) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: quote is missing its authorization or transact arguments',
      'INVALID_REQUEST',
    );
  }
  try {
    const decoded = decodeTransactEconomics(
      facts.transactArgs[0]!,
      facts.transactArgs[1]!,
      facts.transactArgs[2]!,
      boundAccount,
    );
    const subs = facts.embeddedAuth[0]!.subInvocations;
    if (operation === 'deposit') {
      assertSubInvocations(subs, {
        amount: decoded.extAmount,
        account: boundAccount,
        poolContractId: facts.contractId,
        tokenContractId,
      });
    } else if (subs.length !== 0) {
      throw new SppEconomicsError('transfer and withdraw must not authorize a sub-invocation');
    }
    return bindingFromDecoded(
      decoded,
      operation,
      facts.txFeeStroops.toString(),
      facts.economicTreeXdr,
      facts.envelopeXdr,
    );
  } catch (error) {
    rethrowEconomics(error);
  }
}

/**
 * Freeze a payment intent only after E1 economics, openings, and Testnet
 * checks pass. Does not mint a sign approval and does not sign.
 */
export function verifySppPaymentEconomicsIntent(intent: SppSignIntent): SppSignIntent {
  switch (intent.operation) {
    case 'deposit':
    case 'transfer':
    case 'withdraw':
      break;
    case 'register_public_keys':
      throw new SppSignerError(
        'SPP_POOL_ECONOMICS_NOT_VERIFIED: register is not a pool payment',
        'INVALID_REQUEST',
      );
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
  if (!intent.economics) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: payment approval requires verified E1 economics',
      'INVALID_REQUEST',
    );
  }
  const frozen = freezeIntent(intent);
  if (!frozen.economics || !frozen.economicsDigestHex) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: payment approval requires verified E1 economics',
      'INVALID_REQUEST',
    );
  }
  return frozen;
}

export function mintSppSignApproval(intent: SppSignIntent, nowMs: number = Date.now()): string {
  if (
    !sppPaymentIdentityChecksEnabled()
    && !(
      isSppAstrymTestnetPaymentsOptedIn()
      && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(intent.poolContractId))
    )
    && (intent.operation === 'deposit' || intent.operation === 'transfer' || intent.operation === 'withdraw')
  ) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: payment approvals are not minted. Replay and identity checks stay behind the test flag.',
      'INVALID_REQUEST',
    );
  }
  const frozen = freezeIntent(intent);
  const id = crypto.randomUUID();
  pending.push({
    id,
    intent: frozen,
    mintedAtMs: nowMs,
    expiresAtMs: nowMs + APPROVAL_TTL_MS,
    used: { message: false, transaction: false, auth_entry: false },
    authorizationId: null,
    noteOpenings: null,
  });
  return id;
}

/**
 * Bind verified output openings onto the single unused Astrym payment approval.
 * The openings must open the commitments in the payload being signed.
 */
export function bindSppAstrymPendingPaymentOpenings(input: {
  account: string;
  kind: 'transaction' | 'auth_entry';
  payload: string;
  openings: SppBoundNoteOpenings;
}): void {
  const nowMs = Date.now();
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.expiresAtMs <= nowMs) pending.splice(i, 1);
  }
  const matches = pending.filter((row) => (
    row.intent.account === input.account
    && !row.intent.economics
    && (row.intent.operation === 'deposit' || row.intent.operation === 'transfer' || row.intent.operation === 'withdraw')
    && !row.used[input.kind]
  ));
  if (matches.length !== 1) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: payment openings need exactly one unused approval',
      'INVALID_REQUEST',
    );
  }
  const row = matches[0]!;
  if (!isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(row.intent.poolContractId))) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: openings are limited to the pinned Astrym Testnet pool',
      'INVALID_REQUEST',
    );
  }
  const prepared = prepareSignature(input.kind, input.payload, input.account, Networks.TESTNET);
  const facts = prepared.facts;
  if (!facts.transactArgs || facts.transactArgs.length !== 3) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: signed payload is missing transact arguments',
      'INVALID_REQUEST',
    );
  }
  let quotedCommitments: { outputCommitment0Hex: string; outputCommitment1Hex: string; encryptedOutput0Sha256: string; encryptedOutput1Sha256: string };
  try {
    const decoded = decodeTransactEconomics(
      facts.transactArgs[0]!,
      facts.transactArgs[1]!,
      facts.transactArgs[2]!,
      input.account,
    );
    quotedCommitments = decoded;
    if (
      row.intent.operation !== 'deposit'
      && row.intent.operation !== 'transfer'
      && row.intent.operation !== 'withdraw'
    ) {
      throw new SppSignerError(
        'SPP_POOL_ECONOMICS_NOT_VERIFIED: openings apply only to pool payments',
        'INVALID_REQUEST',
      );
    }
    assertSppOutputOpenings({
      operation: row.intent.operation,
      approvedAmount: BigInt(row.intent.amountStroops ?? '0'),
      ownNoteKeyHex: input.openings.ownNoteKeyHex,
      recipientNoteKeyHex: input.openings.recipientNoteKeyHex,
      expectedChangeStroops: BigInt(input.openings.expectedChangeStroops),
      output0: input.openings.output0,
      output1: input.openings.output1,
      commitment0Hex: quotedCommitments.outputCommitment0Hex,
      commitment1Hex: quotedCommitments.outputCommitment1Hex,
      encryptedOutput0Sha256: quotedCommitments.encryptedOutput0Sha256,
      encryptedOutput1Sha256: quotedCommitments.encryptedOutput1Sha256,
    });
  } catch (error) {
    rethrowEconomics(error);
  }
  const normalized: SppBoundNoteOpenings = {
    ownNoteKeyHex: input.openings.ownNoteKeyHex.toLowerCase(),
    recipientNoteKeyHex: input.openings.recipientNoteKeyHex.toLowerCase(),
    expectedChangeStroops: input.openings.expectedChangeStroops,
    output0: {
      notePublicKeyHex: input.openings.output0.notePublicKeyHex.toLowerCase(),
      amountStroops: input.openings.output0.amountStroops,
      blindingHex: input.openings.output0.blindingHex.toLowerCase(),
    },
    output1: {
      notePublicKeyHex: input.openings.output1.notePublicKeyHex.toLowerCase(),
      amountStroops: input.openings.output1.amountStroops,
      blindingHex: input.openings.output1.blindingHex.toLowerCase(),
    },
  };
  if (row.noteOpenings && JSON.stringify(row.noteOpenings) !== JSON.stringify(normalized)) {
    throw new SppSignerError(
      'SPP_POOL_ECONOMICS_NOT_VERIFIED: payment openings changed between signatures',
      'INVALID_REQUEST',
    );
  }
  row.noteOpenings = normalized;
}

/** Unused Astrym payment approval for the account, or null when there is not exactly one. */
export function readSppPendingAstrymPaymentIntent(account: string): SppSignIntent | null {
  const nowMs = Date.now();
  const matches = pending.filter((row) => (
    row.intent.account === account
    && !row.intent.economics
    && (row.intent.operation === 'deposit' || row.intent.operation === 'transfer' || row.intent.operation === 'withdraw')
    && row.expiresAtMs > nowMs
  ));
  return matches.length === 1 ? matches[0]!.intent : null;
}

/** Test-only. Production has no message that clears used approvals. */
export function resetSppSignApprovalsForTests(): void {
  pending.length = 0;
  permissionEpoch = 0;
  astrymTestnetSignOpen = false;
  resetSppKeyDerivationApprovalsForTests();
}

/** Drop pending approvals so a disabled broadcast cannot be signed later. */
export function revokeSppSignApprovals(account?: string): number {
  permissionEpoch += 1;
  astrymTestnetSignOpen = false;
  revokeSppKeyDerivationApprovals();
  if (account === undefined) {
    const removed = pending.length;
    pending.length = 0;
    return removed;
  }
  const kept = pending.filter((row) => row.intent.account !== account);
  const removed = pending.length - kept.length;
  pending.length = 0;
  pending.push(...kept);
  return removed;
}

export function sppSignApprovalCount(): number {
  return pending.length;
}

/**
 * Match the payload to one unused approval, consume that slot, and return
 * the digest that may be signed. Throws otherwise. Does not sign.
 */
export function authorizeSppSignature(args: {
  kind: SppSignatureKind;
  input: string;
  boundAccount: string;
  networkPassphrase: string;
  nowMs?: number;
}): SppSignAuthorization {
  assertStellarTestnetPassphrase(args.networkPassphrase);
  if (args.boundAccount.length === 0 || !StrKey.isValidEd25519PublicKey(args.boundAccount)) {
    throw new SppSignerError('Bound account must be a G… address', 'INVALID_REQUEST');
  }
  const nowMs = args.nowMs ?? Date.now();
  const prepared = prepareSignature(args.kind, args.input, args.boundAccount, args.networkPassphrase);
  const pinnedAstrym = isSppAstrymTestnetPaymentsOptedIn()
    && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForContract(prepared.facts.contractId));
  if (!isSppTestnetBroadcastAuthorized() && !pinnedAstrym) {
    revokeSppSignApprovals(args.boundAccount);
    throw new SppSignerError(
      'SPP_BROADCAST_AWAITING_APPROVAL: signing is disabled. No signature was produced.',
      'UNAUTHORIZED',
    );
  }
  let approval: StoredApproval;
  try {
    approval = consumeMatchingApproval(prepared.facts, args.kind, nowMs, args.boundAccount);
  } catch (cause) {
    astrymTestnetSignOpen = false;
    throw cause;
  }
  if (pinnedAstrym) astrymTestnetSignOpen = true;
  const context: SignatureAuthContext = {
    kind: args.kind,
    account: args.boundAccount,
    networkPassphrase: Networks.TESTNET,
    payloadDigestHex: digestToHex(prepared.digest),
  };
  return {
    kind: args.kind,
    digest: prepared.digest,
    context,
    unsignedTransactionXdr: prepared.unsignedTransactionXdr,
    approvalId: approval.id,
    permissionEpoch,
  };
}

/**
 * Authorize then sign. A disposable Testnet key implements {@link SppDigestSigner}
 * and is not given the XDR. The same intent, network, and fee checks run first.
 */
export async function signDigestWithSppGate(args: {
  kind: SppSignatureKind;
  input: string;
  boundAccount: string;
  networkPassphrase: string;
  signer: SppDigestSigner;
  nowMs?: number;
}): Promise<{ signature: Uint8Array; authorization: SppSignAuthorization }> {
  const authorization = authorizeSppSignature({
    kind: args.kind,
    input: args.input,
    boundAccount: args.boundAccount,
    networkPassphrase: args.networkPassphrase,
    ...(args.nowMs !== undefined ? { nowMs: args.nowMs } : {}),
  });
  try {
    assertSppSignatureStillPermitted(authorization.permissionEpoch);
    const signature = await args.signer.signDigest(authorization.digest);
    assertSppSignatureStillPermitted(authorization.permissionEpoch);
    return { signature, authorization };
  } finally {
    clearSppAstrymTestnetSignOpen();
  }
}

/**
 * Network, variant, address, and invocation preamble for an auth-entry preimage.
 * Host and background both use this. Contract/function/amount checks are in
 * {@link authorizeSppSignature}; the host also compares the contract to its scope.
 */
export function inspectSppAuthEntry(
  xdrInput: string,
  boundAccount: string,
): ParsedInvocation & { address: string | null } {
  assertStellarTestnetPassphrase(Networks.TESTNET);
  const preimage = parseAuthPreimage(xdrInput);
  assertAuthPreamble(preimage, boundAccount);
  const invocation = readInvocation(preimage.invocation);
  return { ...invocation, address: preimage.address };
}

type SignatureFacts = {
  operationHint: SppSignOperation | null;
  contractId: string | null;
  functionName: string | null;
  amountStroops: bigint | null;
  recipient: string | null;
  sender: string | null;
  exactMessage: string | null;
  txFeeStroops: bigint | null;
  invocation: ParsedInvocation | null;
  embeddedAuth: ParsedInvocation[];
  /** Full invocation tree. Null for SEP-53 messages. */
  economicTreeXdr: string | null;
  /**
   * Credential mode plus tree. Null for SEP-53 messages.
   * The signature bytes inside address credentials are not part of this id.
   */
  authorizationId: string | null;
  registerOwner: string | null;
  registerNoteKeyHex: string | null;
  registerEncryptionKeyHex: string | null;
  registerNoteKeyProofHex: string | null;
  registerEncryptionKeySignatureHex: string | null;
  registerOwnerSignatureHex: string | null;
  /** Canonical unsigned envelope. Null for SEP-53 messages and auth entries. */
  envelopeXdr: string | null;
  /** `transact` args when this signature invokes the pool. */
  transactArgs: xdr.ScVal[] | null;
};

type PreparedSignature = {
  facts: SignatureFacts;
  digest: Uint8Array;
  unsignedTransactionXdr: string | null;
};

function prepareSignature(
  kind: SppSignatureKind,
  input: string,
  boundAccount: string,
  networkPassphrase: string,
): PreparedSignature {
  switch (kind) {
    case 'message':
      return prepareMessage(input);
    case 'transaction':
      return prepareTransaction(input, boundAccount, networkPassphrase);
    case 'auth_entry':
      return prepareAuthEntry(input, boundAccount);
    default: {
      const unexpected: never = kind;
      throw new SppSignerError(`Unknown signature kind ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function prepareMessage(message: string): PreparedSignature {
  if (typeof message !== 'string') {
    throw new SppSignerError('signMessage requires a string message', 'INVALID_REQUEST');
  }
  return {
    facts: {
      operationHint: 'register_public_keys',
      contractId: null,
      functionName: null,
      amountStroops: null,
      recipient: null,
      sender: null,
      exactMessage: message,
      txFeeStroops: null,
      invocation: null,
      embeddedAuth: [],
      economicTreeXdr: null,
      authorizationId: null,
      registerOwner: null,
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
      registerNoteKeyProofHex: null,
      registerEncryptionKeySignatureHex: null,
      registerOwnerSignatureHex: null,
      envelopeXdr: null,
      transactArgs: null,
    },
    digest: hashSep53Message(message),
    unsignedTransactionXdr: null,
  };
}

function prepareTransaction(
  xdrInput: string,
  boundAccount: string,
  networkPassphrase: string,
): PreparedSignature {
  if (typeof xdrInput !== 'string' || xdrInput.length === 0) {
    throw new SppSignerError('signTransaction requires a non-empty XDR string', 'INVALID_REQUEST');
  }
  let parsed: Transaction | FeeBumpTransaction;
  try {
    parsed = TransactionBuilder.fromXDR(xdrInput, networkPassphrase);
  } catch {
    throw new SppSignerError('Invalid transaction XDR or network passphrase mismatch', 'INVALID_REQUEST');
  }
  if (parsed instanceof FeeBumpTransaction) {
    throw new SppSignerError('Fee-bump transactions are not supported by this adapter');
  }
  const tx = parsed;
  if (tx.source !== boundAccount) {
    throw new SppSignerError('Transaction source does not match the bound Stellar account');
  }
  if (tx.signatures.length > 0) {
    throw new SppSignerError('Transaction envelope already contains signatures');
  }
  if (tx.operations.length !== 1) {
    throw new SppSignerError(
      `Expected exactly one operation, got ${tx.operations.length}`,
    );
  }
  const op = tx.operations[0] as {
    type?: string;
    source?: string;
    func?: { type?: string; invokeContract?: InvokeContractView };
    auth?: Array<{ rootInvocation?: InvocationView; credentials?: SorobanCredentialsView }>;
  };
  if (op.source && op.source !== boundAccount) {
    throw new SppSignerError('Operation source does not match the bound account');
  }
  if (op.type !== 'invokeHostFunction') {
    throw new SppSignerError(
      `Operation type "${op.type ?? 'unknown'}" is not allowed; expected invokeHostFunction`,
    );
  }
  const invoke = op.func?.invokeContract;
  if (!invoke || op.func?.type !== 'hostFunctionTypeInvokeContract') {
    throw new SppSignerError('Host function is not invokeContract');
  }
  const contractId = contractIdOf(invoke.contractAddress);
  const functionName = invoke.functionName.toString();
  const txFee = parseInteger(String(tx.fee), 'tx.fee');
  let amountStroops: bigint | null = null;
  let recipient: string | null = null;
  let sender: string | null = null;
  let registerOwner: string | null = null;
  let registerNoteKeyHex: string | null = null;
  let registerEncryptionKeyHex: string | null = null;
  let registerNoteKeyProofHex: string | null = null;
  let registerEncryptionKeySignatureHex: string | null = null;
  let registerOwnerSignatureHex: string | null = null;
  if (functionName === 'transact') {
    const ext = readTransactArgs(invoke.args, boundAccount);
    amountStroops = ext.amount;
    recipient = ext.recipient;
    sender = ext.sender;
  } else if (functionName === 'register') {
    const registered = readRegisterAccount(invoke.args);
    registerOwner = registered.owner;
    registerNoteKeyHex = registered.noteKeyHex;
    registerEncryptionKeyHex = registered.encryptionKeyHex;
    registerNoteKeyProofHex = registered.noteKeyProofHex;
    registerEncryptionKeySignatureHex = registered.encryptionKeySignatureHex;
    registerOwnerSignatureHex = registered.ownerSignatureHex;
  } else {
    throw new SppSignerError(`Unexpected contract function "${functionName}"`);
  }
  const embeddedAuth: ParsedInvocation[] = [];
  const embeddedCredentials: Array<SorobanCredentialsView | undefined> = [];
  if (Array.isArray(op.auth)) {
    for (const entry of op.auth) {
      if (!entry?.rootInvocation) {
        throw new SppSignerError('Transaction auth entry is missing rootInvocation');
      }
      const root = readInvocation(entry.rootInvocation);
      if (root.contractId !== contractId || root.functionName !== functionName) {
        throw new SppSignerError('Transaction auth entry does not match the invoke');
      }
      if (scValListXdr(root.args) !== scValListXdr(invoke.args)) {
        throw new SppSignerError('Root authorization arguments do not match the transaction invoke');
      }
      embeddedAuth.push(root);
      embeddedCredentials.push(entry.credentials);
    }
  }
  if (embeddedAuth.length > 1) {
    throw new SppSignerError('Transaction carries more than one Soroban authorization');
  }
  const subs = embeddedAuth[0]?.subInvocations ?? [];
  const economicTreeXdr = invocationTreeXdr(invoke.contractAddress, functionName, invoke.args, subs);
  for (const root of embeddedAuth) {
    if (root.treeXdr !== economicTreeXdr) {
      throw new SppSignerError('Embedded authorization tree does not match the transaction invoke');
    }
  }
  const authorizationId = embeddedAuth.length === 0
    ? sourceAuthorizationId(boundAccount, economicTreeXdr)
    : credentialAuthorizationId(embeddedCredentials[0], economicTreeXdr, boundAccount);
  const txHash = tx.hash();
  const digest = txHash instanceof Uint8Array ? txHash : new Uint8Array(txHash as ArrayLike<number>);
  return {
    facts: {
      operationHint: functionName === 'register' ? 'register_public_keys' : null,
      contractId,
      functionName,
      amountStroops,
      recipient,
      sender,
      exactMessage: null,
      txFeeStroops: txFee,
      invocation: null,
      embeddedAuth,
      economicTreeXdr,
      authorizationId,
      registerOwner,
      registerNoteKeyHex,
      registerEncryptionKeyHex,
      registerNoteKeyProofHex,
      registerEncryptionKeySignatureHex,
      registerOwnerSignatureHex,
      envelopeXdr: tx.toXDR(),
      transactArgs: functionName === 'transact' ? invoke.args : null,
    },
    digest,
    unsignedTransactionXdr: xdrInput,
  };
}

function prepareAuthEntry(xdrInput: string, boundAccount: string): PreparedSignature {
  const inspected = inspectSppAuthEntry(xdrInput, boundAccount);
  const preimage = parseAuthPreimage(xdrInput);
  const payload = hash(preimage.raw.toXDR());
  const digest = payload instanceof Uint8Array ? payload : new Uint8Array(payload);
  let amountStroops: bigint | null = null;
  let recipient: string | null = null;
  let sender: string | null = null;
  let registerOwner: string | null = null;
  let registerNoteKeyHex: string | null = null;
  let registerEncryptionKeyHex: string | null = null;
  let registerNoteKeyProofHex: string | null = null;
  let registerEncryptionKeySignatureHex: string | null = null;
  let registerOwnerSignatureHex: string | null = null;
  if (inspected.functionName === 'transact') {
    const ext = readTransactArgs(inspected.args, boundAccount);
    amountStroops = ext.amount;
    recipient = ext.recipient;
    sender = ext.sender;
  } else if (inspected.functionName === 'register') {
    if (inspected.subInvocations.length !== 0) {
      throw new SppSignerError('register auth entry must not carry sub-invocations');
    }
    const registered = readRegisterAccount(inspected.args);
    registerOwner = registered.owner;
    registerNoteKeyHex = registered.noteKeyHex;
    registerEncryptionKeyHex = registered.encryptionKeyHex;
    registerNoteKeyProofHex = registered.noteKeyProofHex;
    registerEncryptionKeySignatureHex = registered.encryptionKeySignatureHex;
    registerOwnerSignatureHex = registered.ownerSignatureHex;
  } else {
    throw new SppSignerError(`Unexpected auth function "${inspected.functionName}"`);
  }
  return {
    facts: {
      operationHint: inspected.functionName === 'register' ? 'register_public_keys' : null,
      contractId: inspected.contractId,
      functionName: inspected.functionName,
      amountStroops,
      recipient,
      sender,
      exactMessage: null,
      txFeeStroops: null,
      invocation: inspected,
      embeddedAuth: [],
      economicTreeXdr: inspected.treeXdr,
      authorizationId: authPreimageAuthorizationId(preimage, inspected.treeXdr, boundAccount),
      registerOwner,
      registerNoteKeyHex,
      registerEncryptionKeyHex,
      registerNoteKeyProofHex,
      registerEncryptionKeySignatureHex,
      registerOwnerSignatureHex,
      envelopeXdr: null,
      transactArgs: inspected.functionName === 'transact' ? inspected.args : null,
    },
    digest,
    unsignedTransactionXdr: null,
  };
}

type AuthPreimageView = {
  raw: xdr.HashIdPreimage;
  typeName: string;
  networkId: unknown;
  nonce: unknown;
  signatureExpirationLedger: unknown;
  address: string | null;
  invocation: InvocationView;
};

function parseAuthPreimage(xdrInput: string): AuthPreimageView {
  if (typeof xdrInput !== 'string' || xdrInput.length === 0) {
    throw new SppSignerError('signAuthEntry requires a non-empty XDR string', 'INVALID_REQUEST');
  }
  let preimage: xdr.HashIdPreimage;
  try {
    preimage = xdr.HashIdPreimage.fromXDR(xdrInput, 'base64');
  } catch {
    throw new SppSignerError(
      'Invalid auth-entry preimage XDR (expected HashIdPreimage, not a raw transaction)',
      'INVALID_REQUEST',
    );
  }
  const typeName = String((preimage as { type?: unknown }).type ?? '');
  if (
    typeName !== 'envelopeTypeSorobanAuthorization' &&
    typeName !== 'envelopeTypeSorobanAuthorizationWithAddress'
  ) {
    throw new SppSignerError(
      `Auth preimage variant is not allowed (${typeName || 'unknown'}); expected Soroban authorization`,
    );
  }
  const value = (preimage as { value?: unknown }).value as {
    networkId?: unknown;
    nonce?: unknown;
    signatureExpirationLedger?: unknown;
    address?: xdr.ScAddress;
    invocation?: InvocationView;
  } | undefined;
  if (!value?.invocation) {
    throw new SppSignerError('Auth preimage is missing its invocation', 'INVALID_REQUEST');
  }
  let address: string | null = null;
  if (typeName === 'envelopeTypeSorobanAuthorizationWithAddress') {
    if (!value.address) {
      throw new SppSignerError('Auth preimage WithAddress is missing address');
    }
    try {
      address = Address.fromScAddress(value.address).toString();
    } catch {
      throw new SppSignerError('Auth preimage address is not a recognizable ScAddress');
    }
  }
  return {
    raw: preimage,
    typeName,
    networkId: value.networkId,
    nonce: value.nonce,
    signatureExpirationLedger: value.signatureExpirationLedger,
    address,
    invocation: value.invocation,
  };
}

function assertAuthPreamble(preimage: AuthPreimageView, boundAccount: string): void {
  if (typeof preimage.nonce !== 'bigint' && typeof preimage.nonce !== 'number') {
    throw new SppSignerError('Auth preimage nonce is missing', 'INVALID_REQUEST');
  }
  const expiration = typeof preimage.signatureExpirationLedger === 'number'
    ? preimage.signatureExpirationLedger
    : typeof preimage.signatureExpirationLedger === 'bigint'
      ? Number(preimage.signatureExpirationLedger)
      : NaN;
  if (!Number.isInteger(expiration) || expiration <= 0) {
    throw new SppSignerError('Auth preimage signatureExpirationLedger must be a positive ledger');
  }
  const expectedNetworkId = hash(new TextEncoder().encode(Networks.TESTNET));
  const got = hashBytes(preimage.networkId);
  if (!bytesEqual(got, expectedNetworkId)) {
    throw new SppSignerError('Auth preimage networkId is not Stellar Testnet');
  }
  if (preimage.address !== null) {
    if (!StrKey.isValidEd25519PublicKey(preimage.address)) {
      throw new SppSignerError('Auth preimage address is not a classic G… account');
    }
    if (preimage.address !== boundAccount) {
      throw new SppSignerError('Auth preimage address does not match the bound Stellar account');
    }
  }
}

type SorobanCredentialsView = {
  type?: string;
  value?: {
    address?: xdr.ScAddress;
    nonce?: bigint | number;
    signatureExpirationLedger?: number | bigint;
  } | null;
};

function canonicalNonce(value: unknown, label: string): string {
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'number' && Number.isInteger(value)) return String(value);
  throw new SppSignerError(`${label} is missing`, 'INVALID_REQUEST');
}

function canonicalExpiration(value: unknown, label: string): number {
  const raw = typeof value === 'bigint' ? Number(value) : value;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw <= 0) {
    throw new SppSignerError(`${label} must be a positive ledger`);
  }
  return raw;
}

/** Legacy address auth: the shape stellar-private-payments 0.2.1 signs and embeds. */
function addressAuthorizationId(
  address: string,
  nonce: string,
  expiration: number,
  treeXdr: string,
): string {
  return `address\n${address}\n${nonce}\n${expiration}\n${treeXdr}`;
}

/** WithAddress preimage. A different signed payload from the 0.2.1 address entry. */
function withAddressAuthorizationId(
  address: string,
  nonce: string,
  expiration: number,
  treeXdr: string,
): string {
  return `address-with\n${address}\n${nonce}\n${expiration}\n${treeXdr}`;
}

/** Envelope source authorizes the tree. No separate auth-entry nonce exists. */
function sourceAuthorizationId(account: string, treeXdr: string): string {
  return `source_account\n${account}\n${treeXdr}`;
}

function authPreimageAuthorizationId(
  preimage: AuthPreimageView,
  treeXdr: string,
  boundAccount: string,
): string {
  const nonce = canonicalNonce(preimage.nonce, 'Auth preimage nonce');
  const expiration = canonicalExpiration(
    preimage.signatureExpirationLedger,
    'Auth preimage signatureExpirationLedger',
  );
  if (preimage.typeName === 'envelopeTypeSorobanAuthorizationWithAddress') {
    if (!preimage.address) {
      throw new SppSignerError('Auth preimage WithAddress is missing address');
    }
    return withAddressAuthorizationId(preimage.address, nonce, expiration, treeXdr);
  }
  return addressAuthorizationId(boundAccount, nonce, expiration, treeXdr);
}

function credentialAuthorizationId(
  credentials: SorobanCredentialsView | undefined,
  treeXdr: string,
  boundAccount: string,
): string {
  const typeName = credentials?.type ?? '';
  if (typeName === 'sorobanCredentialsSourceAccount') {
    return sourceAuthorizationId(boundAccount, treeXdr);
  }
  if (typeName !== 'sorobanCredentialsAddress') {
    throw new SppSignerError(
      `Unsupported Soroban credential "${typeName || 'missing'}"`,
    );
  }
  const value = credentials?.value;
  if (!value?.address) {
    throw new SppSignerError('Transaction auth entry is missing its address');
  }
  let address: string;
  try {
    address = Address.fromScAddress(value.address).toString();
  } catch {
    throw new SppSignerError('Transaction auth address is not a recognizable ScAddress');
  }
  if (!StrKey.isValidEd25519PublicKey(address) || address !== boundAccount) {
    throw new SppSignerError('Transaction auth address does not match the bound Stellar account');
  }
  const nonce = canonicalNonce(value.nonce, 'Transaction auth nonce');
  const expiration = canonicalExpiration(
    value.signatureExpirationLedger,
    'Transaction auth expiration',
  );
  return addressAuthorizationId(address, nonce, expiration, treeXdr);
}

function scValListXdr(args: xdr.ScVal[]): string {
  return args.map((arg) => arg.toXDR('base64')).join('\n');
}

function buildInvocationNode(
  contractAddress: xdr.ScAddress,
  functionName: string,
  args: xdr.ScVal[],
  subs: InvocationView[],
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress,
        functionName,
        args,
      }),
    ),
    subInvocations: subs.map((sub) => {
      const fn = sub.function;
      if (!fn?.contractFn) {
        throw new SppSignerError('Auth invocation is not a contract function');
      }
      return buildInvocationNode(
        fn.contractFn.contractAddress,
        fn.contractFn.functionName.toString(),
        fn.contractFn.args ?? [],
        sub.subInvocations ?? [],
      );
    }),
  });
}

function invocationTreeXdr(
  contractAddress: xdr.ScAddress,
  functionName: string,
  args: xdr.ScVal[],
  subs: InvocationView[],
): string {
  return buildInvocationNode(contractAddress, functionName, args, subs).toXDR('base64');
}

function readInvocation(invocation: InvocationView): ParsedInvocation {
  const fn = invocation.function;
  if (!fn || fn.type !== 'sorobanAuthorizedFunctionTypeContractFn' || !fn.contractFn) {
    throw new SppSignerError('Auth invocation is not a contract function');
  }
  const args = fn.contractFn.args ?? [];
  const subs = invocation.subInvocations ?? [];
  return {
    contractId: contractIdOf(fn.contractFn.contractAddress),
    functionName: fn.contractFn.functionName.toString(),
    args,
    subInvocations: subs,
    treeXdr: invocationTreeXdr(fn.contractFn.contractAddress, fn.contractFn.functionName.toString(), args, subs),
  };
}

function readTransactArgs(
  args: xdr.ScVal[],
  boundAccount: string,
): { amount: bigint; recipient: string; sender: string } {
  if (args.length !== 3) {
    throw new SppSignerError(
      `transact expects 3 args [proof, ext_data, sender], got ${args.length}`,
    );
  }
  let native: unknown;
  try {
    native = scValToNative(args[1]!);
  } catch {
    throw new SppSignerError('transact ext_data could not be decoded');
  }
  if (!native || typeof native !== 'object') {
    throw new SppSignerError('transact ext_data is not a map');
  }
  const record = native as { ext_amount?: unknown; recipient?: unknown };
  if (typeof record.ext_amount !== 'bigint') {
    throw new SppSignerError('transact ext_amount is not an integer');
  }
  // Deposit is positive, transfer is 0, withdraw is negative. Economics
  // binding checks the sign. A missing binding still fails closed later.
  if (
    typeof record.recipient !== 'string'
    || (!StrKey.isValidEd25519PublicKey(record.recipient) && !StrKey.isValidContract(record.recipient))
  ) {
    throw new SppSignerError('transact recipient is not a G… or C… address');
  }
  let senderNative: unknown;
  try {
    senderNative = scValToNative(args[2]!);
  } catch {
    throw new SppSignerError('transact sender could not be decoded');
  }
  if (typeof senderNative !== 'string' || senderNative !== boundAccount) {
    throw new SppSignerError('transact sender does not match the bound account');
  }
  return { amount: record.ext_amount, recipient: record.recipient, sender: senderNative };
}

type RegisterAccountBytes = {
  owner: string;
  noteKeyHex: string;
  encryptionKeyHex: string;
  noteKeyProofHex: string;
  encryptionKeySignatureHex: string;
  ownerSignatureHex: string;
};

function scMapEntries(value: xdr.ScVal): xdr.ScMapEntry[] {
  if (value.type !== 'scvMap' || !value.map) {
    throw new SppSignerError('register argument is not a map');
  }
  return value.map;
}

function symbolOf(value: xdr.ScVal): string {
  if (value.type !== 'scvSymbol' || value.sym == null) {
    throw new SppSignerError('register map key is not a symbol');
  }
  return value.sym.toString();
}

function readRegisterAccount(args: xdr.ScVal[]): RegisterAccountBytes {
  if (args.length !== 2) {
    throw new SppSignerError(
      `register expects Account and KeyOwnershipProof, got ${args.length} argument(s)`,
    );
  }
  const accountEntries = scMapEntries(args[0]!);
  const account = new Map(accountEntries.map((entry) => [symbolOf(entry.key), entry.val]));
  const accountKeys = [...account.keys()];
  for (const key of accountKeys) {
    if (key !== 'encryption_key' && key !== 'note_key' && key !== 'owner') {
      throw new SppSignerError(`register Account has unexpected field "${key}"`);
    }
  }
  for (const key of ['encryption_key', 'note_key', 'owner']) {
    if (!account.has(key)) throw new SppSignerError(`register Account is missing ${key}`);
  }
  let owner: string;
  try {
    owner = String(scValToNative(account.get('owner')!));
  } catch {
    throw new SppSignerError('register owner could not be decoded');
  }
  if (!StrKey.isValidEd25519PublicKey(owner)) {
    throw new SppSignerError('register owner is not a G… address');
  }
  const noteKey = bytesOf(scValToNative(account.get('note_key')!));
  const encryptionKey = bytesOf(scValToNative(account.get('encryption_key')!));
  if (!noteKey || noteKey.byteLength !== 32 || !encryptionKey || encryptionKey.byteLength !== 32) {
    throw new SppSignerError('register note_key and encryption_key must be 32 bytes');
  }
  const proofEntries = scMapEntries(args[1]!);
  const proof = new Map(proofEntries.map((entry) => [symbolOf(entry.key), entry.val]));
  for (const key of proof.keys()) {
    if (key !== 'encryption_key_signature' && key !== 'note_key_proof' && key !== 'owner_signature') {
      throw new SppSignerError(`register KeyOwnershipProof has unexpected field "${key}"`);
    }
  }
  const noteProof = proof.get('note_key_proof');
  const encryptionSig = proof.get('encryption_key_signature');
  const ownerSig = proof.get('owner_signature');
  if (!noteProof || !encryptionSig || !ownerSig) {
    throw new SppSignerError('register KeyOwnershipProof is missing a required field');
  }
  if (noteProof.type !== 'scvMap') {
    throw new SppSignerError('register note_key_proof is not a Groth16 proof map');
  }
  const encryptionBytes = bytesOf(scValToNative(encryptionSig));
  const ownerBytes = bytesOf(scValToNative(ownerSig));
  if (!encryptionBytes || encryptionBytes.byteLength !== 64 || !ownerBytes || ownerBytes.byteLength !== 64) {
    throw new SppSignerError('register signatures must be 64 bytes');
  }
  return {
    owner,
    noteKeyHex: toHex(noteKey),
    encryptionKeyHex: toHex(encryptionKey),
    noteKeyProofHex: toHex(noteProof.toXDR()),
    encryptionKeySignatureHex: toHex(encryptionBytes),
    ownerSignatureHex: toHex(ownerBytes),
  };
}

function registerBindingMatches(
  facts: {
    registerOwner: string | null;
    registerNoteKeyHex: string | null;
    registerEncryptionKeyHex: string | null;
    registerNoteKeyProofHex: string | null;
    registerEncryptionKeySignatureHex: string | null;
    registerOwnerSignatureHex: string | null;
  },
  intent: SppSignIntent,
): boolean {
  if (
    intent.registerNoteKeyHex === null
    || intent.registerEncryptionKeyHex === null
    || intent.registerNoteKeyProofHex === null
    || intent.registerEncryptionKeySignatureHex === null
    || intent.registerOwnerSignatureHex === null
    || facts.registerOwner === null
    || facts.registerNoteKeyHex === null
    || facts.registerEncryptionKeyHex === null
    || facts.registerNoteKeyProofHex === null
    || facts.registerEncryptionKeySignatureHex === null
    || facts.registerOwnerSignatureHex === null
  ) {
    return false;
  }
  if (facts.registerOwner !== intent.account) return false;
  if (!hexEq(facts.registerNoteKeyHex, intent.registerNoteKeyHex)) return false;
  if (!hexEq(facts.registerEncryptionKeyHex, intent.registerEncryptionKeyHex)) return false;
  if (!hexEq(facts.registerNoteKeyProofHex, intent.registerNoteKeyProofHex)) return false;
  if (!hexEq(facts.registerEncryptionKeySignatureHex, intent.registerEncryptionKeySignatureHex)) return false;
  return hexEq(facts.registerOwnerSignatureHex, intent.registerOwnerSignatureHex);
}

function bytesOf(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return new Uint8Array(value);
  return null;
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

function hexEq(actual: string, expected: string): boolean {
  return actual.toLowerCase() === expected.toLowerCase();
}

function assertSignatureHex(value: string | null, label: string): void {
  if (value === null || !/^[0-9a-fA-F]{128}$/.test(value)) {
    throw new SppSignerError(`Register ${label} must be 64 bytes of hex`, 'INVALID_REQUEST');
  }
}

function assertKeyHex(value: string | null, label: string): void {
  if (value === null || !/^[0-9a-fA-F]{64}$/.test(value)) {
    throw new SppSignerError(`Register ${label} must be 32 bytes of hex`, 'INVALID_REQUEST');
  }
}

function assertEvenHex(value: string, label: string): void {
  if (!/^[0-9a-fA-F]+$/.test(value) || value.length % 2 !== 0 || value.length === 0) {
    throw new SppSignerError(`Register ${label} must be non-empty even-length hex`, 'INVALID_REQUEST');
  }
}

function assertSubInvocations(
  subs: InvocationView[],
  expected: {
    amount: bigint;
    account: string;
    poolContractId: string;
    tokenContractId: string | null;
  },
): void {
  if (!expected.tokenContractId) {
    throw new SppSignerError('Deposit intent is missing tokenContractId', 'INVALID_REQUEST');
  }
  if (subs.length !== 1) {
    throw new SppSignerError('Deposit auth requires exactly one token.transfer sub-invocation');
  }
  const sub = subs[0]!;
  if ((sub.subInvocations?.length ?? 0) !== 0) {
    throw new SppSignerError('Auth sub-invocation must not nest further calls');
  }
  const parsed = readInvocation(sub);
  if (parsed.functionName !== 'transfer' || parsed.args.length !== 3) {
    throw new SppSignerError('Unexpected auth sub-invocation; expected token.transfer');
  }
  if (parsed.contractId !== expected.tokenContractId) {
    throw new SppSignerError('token.transfer contract does not match the approved token');
  }
  let from: unknown;
  let to: unknown;
  let amountNative: unknown;
  try {
    from = scValToNative(parsed.args[0]!);
    to = scValToNative(parsed.args[1]!);
    amountNative = scValToNative(parsed.args[2]!);
  } catch {
    throw new SppSignerError('token.transfer arguments could not be decoded');
  }
  if (from !== expected.account || to !== expected.poolContractId) {
    throw new SppSignerError('token.transfer from/to does not match the approved deposit');
  }
  if (typeof amountNative !== 'bigint' || amountNative !== expected.amount) {
    throw new SppSignerError('token.transfer amount does not match the approved amount');
  }
}

function consumeMatchingApproval(
  facts: SignatureFacts,
  kind: SppSignatureKind,
  nowMs: number,
  boundAccount: string,
): StoredApproval {
  for (let i = pending.length - 1; i >= 0; i -= 1) {
    if (pending[i]!.expiresAtMs <= nowMs) pending.splice(i, 1);
  }
  const matches: StoredApproval[] = [];
  const used: StoredApproval[] = [];
  for (const row of pending) {
    if (row.intent.account !== boundAccount) continue;
    if (!factsMatchIntent(facts, row.intent, kind)) continue;
    if (row.used[kind]) used.push(row);
    else matches.push(row);
  }
  if (matches.length > 1) {
    throw new SppSignerError('Signature authorization denied: ambiguous matching approvals');
  }
  const chosen = matches[0];
  if (!chosen) {
    if (used.length > 0) {
      throw new SppSignerError('Signature authorization denied: approval already used');
    }
    throw new SppSignerError('Signature authorization denied: no matching prior approval');
  }
  return consumeSignatureSlot(chosen, facts, kind);
}

function consumeSignatureSlot(chosen: StoredApproval, facts: SignatureFacts, kind: SppSignatureKind): StoredApproval {
  if (chosen.used[kind]) throw new SppSignerError('Signature authorization denied: approval already used');
  if (kind === 'transaction') {
    assertSppAssembledFees({
      operation: chosen.intent.operation,
      approvedMaxFeeStroops: chosen.intent.maxFeeStroops,
      txFeeStroops: facts.txFeeStroops,
      minResourceFeeStroops: chosen.intent.minResourceFeeStroops,
      requireTxFee: true,
      requireMinResourceFee: chosen.intent.minResourceFeeStroops !== null,
    });
    if (chosen.intent.operation === 'deposit' && facts.embeddedAuth.length !== 1) {
      throw new SppSignerError('Deposit transaction is missing Soroban authorization');
    }
    for (const embedded of facts.embeddedAuth) {
      assertInvocationAgainstIntent(embedded, chosen.intent, chosen.intent.account);
    }
    if (facts.invocation) {
      assertInvocationAgainstIntent(facts.invocation, chosen.intent, chosen.intent.account);
    }
  }
  if (kind === 'auth_entry' && facts.invocation) {
    assertInvocationAgainstIntent(facts.invocation, chosen.intent, chosen.intent.account);
    if (chosen.intent.minResourceFeeStroops !== null) {
      assertSppAssembledFees({
        operation: chosen.intent.operation,
        approvedMaxFeeStroops: chosen.intent.maxFeeStroops,
        minResourceFeeStroops: chosen.intent.minResourceFeeStroops,
        requireMinResourceFee: true,
      });
    }
  }
  if (
    chosen.intent.operation === 'deposit'
    || chosen.intent.operation === 'transfer'
    || chosen.intent.operation === 'withdraw'
  ) {
    if (
      !chosen.intent.economics
      && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(chosen.intent.poolContractId))
    ) {
      assertSppAstrymPublicPaymentEconomics(chosen.intent, {
        kind,
        envelopeXdr: facts.envelopeXdr,
        authTreeXdr: facts.economicTreeXdr,
        transactArgs: facts.transactArgs,
        contractId: facts.contractId,
      }, chosen.noteOpenings);
    } else {
      assertSppPoolPaymentEconomicsBound(chosen.intent.operation, {
        intent: chosen.intent,
        kind,
        envelopeXdr: facts.envelopeXdr,
        authTreeXdr: facts.economicTreeXdr,
        transactArgs: facts.transactArgs,
      });
    }
  }
  if (kind === 'transaction' || kind === 'auth_entry') {
    if (!facts.authorizationId) {
      throw new SppSignerError('Economic signature is missing its authorization identity', 'INVALID_REQUEST');
    }
    if (chosen.authorizationId === null) {
      chosen.authorizationId = facts.authorizationId;
    } else if (chosen.authorizationId !== facts.authorizationId) {
      throw new SppSignerError(
        'Signature authorization denied: authorization identity does not match the approved operation',
      );
    }
  }
  chosen.used[kind] = true;
  return chosen;
}

function factsMatchIntent(facts: SignatureFacts, intent: SppSignIntent, kind: SppSignatureKind): boolean {
  switch (kind) {
    case 'message':
      return intent.exactMessage !== null && facts.exactMessage === intent.exactMessage
        && intent.operation === 'register_public_keys';
    case 'transaction':
    case 'auth_entry':
      return envelopeMatchesIntent(facts, intent);
    default: {
      const unexpected: never = kind;
      throw new SppSignerError(`Unknown signature kind ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function envelopeMatchesIntent(facts: SignatureFacts, intent: SppSignIntent): boolean {
  const expectedFn = expectedFunction(intent.operation);
  const expectedContract = contractForOperation(intent);
  if (facts.functionName !== expectedFn || facts.contractId !== expectedContract) return false;
  if (intent.operation === 'register_public_keys') {
    return registerBindingMatches(facts, intent);
  }
  if (facts.sender !== intent.account) return false;
  if (intent.economics) {
    if (facts.amountStroops === null || facts.recipient === null) return false;
    try {
      return facts.amountStroops === BigInt(intent.economics.extAmountStroops)
        && facts.recipient === intent.economics.extRecipient;
    } catch {
      return false;
    }
  }
  const onChain = astrymOnChainEffect(intent);
  if (onChain) {
    return facts.amountStroops === onChain.amount && facts.recipient === onChain.recipient;
  }
  if (facts.amountStroops === null || facts.amountStroops !== BigInt(intent.amountStroops ?? '0')) {
    return false;
  }
  return facts.recipient === expectedRecipient(intent);
}

function assertInvocationAgainstIntent(
  invocation: ParsedInvocation,
  intent: SppSignIntent,
  account: string,
): void {
  if (invocation.contractId !== contractForOperation(intent)) {
    throw new SppSignerError('Invocation contract does not match the approved intent');
  }
  if (invocation.functionName !== expectedFunction(intent.operation)) {
    throw new SppSignerError('Invocation function does not match the approved intent');
  }
  if (intent.operation === 'register_public_keys') {
    if (invocation.subInvocations.length !== 0) {
      throw new SppSignerError('register auth entry must not carry sub-invocations');
    }
    const registered = readRegisterAccount(invocation.args);
    if (!registerBindingMatches({
      registerOwner: registered.owner,
      registerNoteKeyHex: registered.noteKeyHex,
      registerEncryptionKeyHex: registered.encryptionKeyHex,
      registerNoteKeyProofHex: registered.noteKeyProofHex,
      registerEncryptionKeySignatureHex: registered.encryptionKeySignatureHex,
      registerOwnerSignatureHex: registered.ownerSignatureHex,
    }, intent)) {
      throw new SppSignerError('Register arguments do not match the approved intent');
    }
    return;
  }
  const ext = readTransactArgs(invocation.args, account);
  const onChain = intent.economics ? null : astrymOnChainEffect(intent);
  const expectedAmount = intent.economics
    ? BigInt(intent.economics.extAmountStroops)
    : onChain
      ? onChain.amount
      : BigInt(intent.amountStroops ?? '0');
  const expectedTo = intent.economics
    ? intent.economics.extRecipient
    : onChain
      ? onChain.recipient
      : expectedRecipient(intent);
  if (ext.amount !== expectedAmount || ext.recipient !== expectedTo) {
    throw new SppSignerError('Invocation amount or recipient does not match the approved intent');
  }
  if (intent.operation === 'deposit') {
    assertSubInvocations(invocation.subInvocations, {
      amount: ext.amount,
      account,
      poolContractId: contractForOperation(intent),
      tokenContractId: intent.tokenContractId,
    });
    return;
  }
  if (invocation.subInvocations.length !== 0) {
    throw new SppSignerError('Unexpected auth sub-invocation for this operation');
  }
}

function expectedFunction(operation: SppSignOperation): string {
  switch (operation) {
    case 'register_public_keys':
      return 'register';
    case 'deposit':
    case 'transfer':
    case 'withdraw':
      return 'transact';
    default: {
      const unexpected: never = operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function contractForOperation(intent: SppSignIntent): string {
  switch (intent.operation) {
    case 'register_public_keys':
      if (!intent.registryContractId) {
        throw new SppSignerError('Register intent is missing registryContractId', 'INVALID_REQUEST');
      }
      return intent.registryContractId;
    case 'deposit':
    case 'transfer':
    case 'withdraw':
      if (!intent.poolContractId) {
        throw new SppSignerError('Pool intent is missing poolContractId', 'INVALID_REQUEST');
      }
      return intent.poolContractId;
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

/**
 * On-chain transact effect for a no-economics Astrym Testnet approval.
 * Logical UI amounts are not the ext_amount the pool invocation carries.
 */
function astrymOnChainEffect(
  intent: SppSignIntent,
): { amount: bigint; recipient: string } | null {
  if (
    intent.economics
    || !isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(intent.poolContractId))
    || intent.amountStroops === null
    || !intent.poolContractId
  ) {
    return null;
  }
  const logical = BigInt(intent.amountStroops);
  const fee = BigInt(poolApplicationFeeStroops(intent.operation));
  switch (intent.operation) {
    case 'deposit':
      return { amount: logical + fee, recipient: intent.poolContractId };
    case 'transfer':
      return { amount: 0n, recipient: intent.poolContractId };
    case 'withdraw':
      return { amount: -logical, recipient: intent.recipient ?? intent.account };
    case 'register_public_keys':
      return null;
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function expectedRecipient(intent: SppSignIntent): string {
  switch (intent.operation) {
    case 'deposit':
      return intent.account;
    case 'transfer':
      if (!intent.recipient) {
        throw new SppSignerError('Transfer intent is missing recipient', 'INVALID_REQUEST');
      }
      return intent.recipient;
    case 'withdraw':
      return intent.recipient ?? intent.account;
    case 'register_public_keys':
      throw new SppSignerError('Register intent has no recipient', 'INVALID_REQUEST');
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
}

function freezeIntent(intent: SppSignIntent): SppSignIntent {
  assertStellarTestnetPassphrase(intent.networkPassphrase);
  if (!StrKey.isValidEd25519PublicKey(intent.account)) {
    throw new SppSignerError('Intent account must be a G… address', 'INVALID_REQUEST');
  }
  assertOptionalContract(intent.poolContractId, 'poolContractId');
  assertOptionalContract(intent.registryContractId, 'registryContractId');
  assertOptionalContract(intent.tokenContractId, 'tokenContractId');
  assertSppAssembledFees({
    operation: intent.operation,
    approvedMaxFeeStroops: intent.maxFeeStroops,
    minResourceFeeStroops: intent.minResourceFeeStroops,
    requireMinResourceFee: intent.minResourceFeeStroops !== null,
  });
  switch (intent.operation) {
    case 'deposit':
      assertPositiveAmount(intent.amountStroops);
      if (intent.recipient !== null) {
        throw new SppSignerError('Deposit intent must not set a recipient', 'INVALID_REQUEST');
      }
      if (!intent.poolContractId) {
        throw new SppSignerError('Deposit intent requires poolContractId', 'INVALID_REQUEST');
      }
      if (!intent.tokenContractId) {
        throw new SppSignerError('Deposit intent requires tokenContractId', 'INVALID_REQUEST');
      }
      if (intent.exactMessage !== null) {
        throw new SppSignerError('Deposit intent cannot approve a SEP-53 message', 'INVALID_REQUEST');
      }
      break;
    case 'transfer':
      assertPositiveAmount(intent.amountStroops);
      if (!intent.recipient || !StrKey.isValidEd25519PublicKey(intent.recipient)) {
        throw new SppSignerError('Transfer intent requires a G… recipient', 'INVALID_REQUEST');
      }
      if (!intent.poolContractId) {
        throw new SppSignerError('Transfer intent requires poolContractId', 'INVALID_REQUEST');
      }
      if (intent.exactMessage !== null) {
        throw new SppSignerError('Transfer intent cannot approve a SEP-53 message', 'INVALID_REQUEST');
      }
      break;
    case 'withdraw':
      assertPositiveAmount(intent.amountStroops);
      if (intent.recipient !== null && !StrKey.isValidEd25519PublicKey(intent.recipient)) {
        throw new SppSignerError('Withdraw recipient must be a G… address', 'INVALID_REQUEST');
      }
      if (!intent.poolContractId) {
        throw new SppSignerError('Withdraw intent requires poolContractId', 'INVALID_REQUEST');
      }
      if (intent.exactMessage !== null) {
        throw new SppSignerError('Withdraw intent cannot approve a SEP-53 message', 'INVALID_REQUEST');
      }
      break;
    case 'register_public_keys':
      if (intent.amountStroops !== null || intent.recipient !== null) {
        throw new SppSignerError('Register intent must not set amount or recipient', 'INVALID_REQUEST');
      }
      if (!intent.registryContractId) {
        throw new SppSignerError('Register intent requires registryContractId', 'INVALID_REQUEST');
      }
      if (intent.exactMessage === sppStaleKeyDerivationMessageV2(NETHERMIND_PUBLIC_KDF_DOMAIN)) {
        throw new SppSignerError(
          'Register derivation message is the stale v2 KDF. Signing the current v3 message creates a new key and does not reuse or migrate a v2 signature.',
          'INVALID_REQUEST',
        );
      }
      assertKeyHex(intent.registerNoteKeyHex, 'note key');
      assertKeyHex(intent.registerEncryptionKeyHex, 'encryption key');
      if (intent.registerNoteKeyProofHex === null) {
        throw new SppSignerError('Register intent requires note_key_proof', 'INVALID_REQUEST');
      }
      assertEvenHex(intent.registerNoteKeyProofHex, 'note_key_proof');
      assertSignatureHex(intent.registerEncryptionKeySignatureHex, 'encryption_key_signature');
      assertSignatureHex(intent.registerOwnerSignatureHex, 'owner_signature');
      const registryId = intent.registryContractId;
      const noteKeyHex = intent.registerNoteKeyHex;
      const encryptionKeyHex = intent.registerEncryptionKeyHex;
      if (!registryId || !noteKeyHex || !encryptionKeyHex) {
        throw new SppSignerError('Register intent is missing registry or keys', 'INVALID_REQUEST');
      }
      const boundRegistration = sppRegistrationMessage(
        registryId,
        intent.account,
        noteKeyHex,
        encryptionKeyHex,
      );
      const derivation = sppKeyDerivationMessage(NETHERMIND_PUBLIC_KDF_DOMAIN);
      if (intent.exactMessage !== derivation && intent.exactMessage !== boundRegistration) {
        throw new SppSignerError(
          'Register intent message is not the pinned derivation challenge or the registration challenge bound to this account and keys',
          'INVALID_REQUEST',
        );
      }
      break;
    default: {
      const unexpected: never = intent.operation;
      throw new SppSignerError(`Unknown SPP operation ${String(unexpected)}`, 'INVALID_REQUEST');
    }
  }
  let economics: SppPoolEconomicsBinding | null = null;
  let economicsDigestHex: string | null = null;
  if (intent.operation === 'register_public_keys') {
    if (intent.economics) {
      throw new SppSignerError('Register intent must not carry pool economics', 'INVALID_REQUEST');
    }
  } else if (intent.economics) {
    const quoted = readSppPaymentEconomicsQuote(
      intent.economics.quoteTransactionXdr,
      intent.account,
      intent.operation,
      intent.tokenContractId,
    );
    assertEconomicsAgrees(intent, quoted);
    assertFrozenOpenings(intent, intent.economics, quoted);
    if (!economicsBindingEqual(intent.economics, quoted)) {
      throw new SppSignerError(
        'SPP_POOL_ECONOMICS_NOT_VERIFIED: economics do not match the quote',
        'INVALID_REQUEST',
      );
    }
    economics = withOpenings(quoted, intent.economics);
    economicsDigestHex = economicsDigest(intent, economics);
    if (
      intent.economicsDigestHex
      && intent.economicsDigestHex.toLowerCase() !== economicsDigestHex
    ) {
      throw new SppSignerError(
        'SPP_POOL_ECONOMICS_NOT_VERIFIED: economics digest does not match the quote',
        'INVALID_REQUEST',
      );
    }
  }
  return Object.freeze({
    operation: intent.operation,
    amountStroops: intent.amountStroops,
    recipient: intent.recipient,
    networkPassphrase: Networks.TESTNET,
    poolContractId: intent.poolContractId,
    registryContractId: intent.registryContractId,
    tokenContractId: intent.tokenContractId,
    registerNoteKeyHex: intent.registerNoteKeyHex?.toLowerCase() ?? null,
    registerEncryptionKeyHex: intent.registerEncryptionKeyHex?.toLowerCase() ?? null,
    registerNoteKeyProofHex: intent.registerNoteKeyProofHex?.toLowerCase() ?? null,
    registerEncryptionKeySignatureHex: intent.registerEncryptionKeySignatureHex?.toLowerCase() ?? null,
    registerOwnerSignatureHex: intent.registerOwnerSignatureHex?.toLowerCase() ?? null,
    maxFeeStroops: intent.maxFeeStroops,
    minResourceFeeStroops: intent.minResourceFeeStroops,
    account: intent.account,
    exactMessage: intent.exactMessage,
    economics,
    economicsDigestHex,
  });
}

function assertPositiveAmount(amount: string | null): void {
  if (amount === null || !/^[1-9][0-9]*$/.test(amount)) {
    throw new SppSignerError('Intent amount must be a positive stroop integer', 'INVALID_REQUEST');
  }
}

function assertOptionalContract(id: string | null, label: string): void {
  if (id === null) return;
  if (!StrKey.isValidContract(id)) {
    throw new SppSignerError(`${label} is not a C… contract`, 'INVALID_REQUEST');
  }
}

function contractIdOf(address: xdr.ScAddress): string {
  let encoded: string;
  try {
    encoded = Address.fromScAddress(address).toString();
  } catch {
    throw new SppSignerError('Invocation contract address could not be decoded');
  }
  if (!StrKey.isValidContract(encoded)) {
    throw new SppSignerError('Invocation target is not a C… contract');
  }
  return encoded;
}

function parseInteger(value: string, label: string): bigint {
  if (!/^[0-9]+$/.test(value)) {
    throw new SppSignerError(`${label} is not an integer`, 'INVALID_REQUEST');
  }
  return BigInt(value);
}

function readFee(
  value: string | bigint | null | undefined,
  required: boolean,
  label: string,
): bigint | null {
  if (value === null || value === undefined) {
    if (required) throw new SppSignerError(`${label} is required`);
    return null;
  }
  const parsed = typeof value === 'bigint' ? value : parseInteger(String(value), label);
  if (parsed <= 0n) {
    throw new SppSignerError(`${label} must be positive`);
  }
  return parsed;
}

function assertFeeAtMost(
  fee: bigint,
  approved: bigint,
  ceiling: bigint,
  label: string,
  operation: SppSignOperation,
): void {
  if (fee > ceiling) {
    throw new SppSignerError(
      `${label} ${fee.toString()} exceeds policy ceiling ${ceiling.toString()} for ${operation}`,
    );
  }
  if (fee > approved) {
    throw new SppSignerError(
      `${label} ${fee.toString()} exceeds the approved max fee ${approved.toString()}`,
    );
  }
}

function hashBytes(value: unknown): Uint8Array {
  if (value instanceof Uint8Array) return value;
  if (value && typeof (value as { toXDR?: unknown }).toXDR === 'function') {
    const raw = (value as { toXDR: (format: string) => Uint8Array }).toXDR('raw');
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  }
  throw new SppSignerError('Auth preimage networkId is not a recognizable hash', 'INVALID_REQUEST');
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** Private state for the SDK's message -> optional auth -> transaction sequence. */
export function registrationVerifier(input: {
  account: string; registryContractId: string; noteKeyHex: string;
  encryptionKeyHex: string; maxFeeStroops: string; id: string; expiresAtMs: number;
}) {
  let ownerRequested = false;
  let boundEncryptionKeyHex: string | null = null;
  let approval: StoredApproval | undefined;
  return (kind: SppSignatureKind, value: string): SppSignAuthorization => {
    const prepared = prepareSignature(kind, value, input.account, Networks.TESTNET);
    const f = prepared.facts;
    if (kind === 'message') {
      if (ownerRequested) throw new SppSignerError('Expected a single exact Registration v1 challenge');
      boundEncryptionKeyHex = resolveBoundRegistrationEd25519Key(
        value,
        input.registryContractId,
        input.account,
        input.noteKeyHex,
        input.encryptionKeyHex,
      );
      ownerRequested = true;
    } else {
      if (!ownerRequested || !boundEncryptionKeyHex || approval?.used.transaction || f.functionName !== 'register' ||
          f.contractId !== input.registryContractId || f.registerOwner !== input.account ||
          f.registerNoteKeyHex !== input.noteKeyHex || f.registerEncryptionKeyHex !== boundEncryptionKeyHex ||
          !f.registerNoteKeyProofHex || !f.registerOwnerSignatureHex || !f.registerEncryptionKeySignatureHex) {
        throw new SppSignerError('Registration does not match the reviewed account and keys');
      }
      if (!approval) {
        const intent = verifiedRegistrationIntent({
          ...input, encryptionKeyHex: boundEncryptionKeyHex,
          noteKeyProofHex: f.registerNoteKeyProofHex,
          ownerSignatureHex: f.registerOwnerSignatureHex,
          encryptionKeySignatureHex: f.registerEncryptionKeySignatureHex,
        });
        approval = {
          id: input.id, intent: freezeIntent(intent), mintedAtMs: Date.now(), expiresAtMs: input.expiresAtMs,
          used: { message: true, transaction: false, auth_entry: false }, authorizationId: null,
          noteOpenings: null,
        };
      }
      if (!factsMatchIntent(f, approval.intent, kind)) throw new SppSignerError('Registration proof changed');
      consumeSignatureSlot(approval, f, kind);
    }
    return {
      kind, approvalId: input.id, permissionEpoch, digest: prepared.digest,
      unsignedTransactionXdr: prepared.unsignedTransactionXdr,
      context: { kind, account: input.account, networkPassphrase: Networks.TESTNET, payloadDigestHex: digestToHex(prepared.digest) },
    };
  };
}

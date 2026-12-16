/**
 * Decode a pool `transact` proof and ExtData, and commit the economics to
 * the intent digest from docs/spp/econ-binding.md.
 * Unknown ScVal arms and unknown map keys fail closed.
 */

import { scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { sha256 } from '@noble/hashes/sha2.js';
import { sppNoteCommitment } from './sppNoteCommitment.js';

export const SPP_ECON_DIGEST_DOMAIN = 'astrym-spp-econ-bind-v1';

/** BN254 scalar field modulus. Public inputs must sit strictly below it. */
export const BN254_SCALAR_MODULUS =
  21888242871839275222246405745257275088548364400416034343698204186575808495617n;

const FIELD_ABS_LIMIT = 1n << 248n;

const EXT_DATA_KEYS = [
  'encrypted_output0',
  'encrypted_output1',
  'ext_amount',
  'recipient',
] as const;

const CLASSIC_PROOF_KEYS = [
  'asp_membership_root',
  'asp_non_membership_root',
  'ext_data_hash',
  'input_nullifiers',
  'output_commitment0',
  'output_commitment1',
  'proof',
  'public_amount',
  'root',
] as const;

const GVK_PROOF_KEYS = [
  'asp_membership_root',
  'asp_non_membership_root',
  'ext_data_hash',
  'input_gvk_ciphertexts',
  'input_nullifiers',
  'output_commitment0',
  'output_commitment1',
  'output_gvk_ciphertexts',
  'proof',
  'public_amount',
  'root',
] as const;

const GROTH16_KEYS = ['a', 'b', 'c'] as const;

export class SppEconomicsError extends Error {
  constructor(message: string) {
    super(message.startsWith('SPP_POOL_ECONOMICS_NOT_VERIFIED')
      ? message
      : `SPP_POOL_ECONOMICS_NOT_VERIFIED: ${message}`);
    this.name = 'SppEconomicsError';
  }
}

export type SppPaymentOperation = 'deposit' | 'transfer' | 'withdraw';

/** Host opening of one output note. Little-endian 32-byte fields, decimal amount. */
export type SppNoteOpening = {
  notePublicKeyHex: string;
  amountStroops: string;
  blindingHex: string;
};

/** Fields copied onto the frozen approval. The digest covers these plus the intent. */
export type SppPoolEconomicsBinding = {
  extAmountStroops: string;
  poolFeeStroops: string;
  txFeeStroops: string;
  publicAmountStroops: string;
  extRecipient: string;
  outputCommitment0Hex: string;
  outputCommitment1Hex: string;
  extDataHashHex: string;
  proofScValXdr: string;
  extDataScValXdr: string;
  authTreeXdr: string;
  quoteTransactionXdr: string;
  /** Wallet note public key. The change output must open under this key. */
  ownNoteKeyHex: string;
  /** Registry note key of the private recipient. Transfer must use this key. */
  recipientNoteKeyHex: string;
  expectedChangeStroops: string;
  output0: SppNoteOpening | null;
  output1: SppNoteOpening | null;
  encryptedOutput0Sha256: string;
  encryptedOutput1Sha256: string;
};

export type DecodedTransactEconomics = {
  extAmount: bigint;
  recipient: string;
  sender: string;
  publicAmountField: bigint;
  outputCommitment0Hex: string;
  outputCommitment1Hex: string;
  extDataHashHex: string;
  proofScValXdr: string;
  extDataScValXdr: string;
  encryptedOutput0Sha256: string;
  encryptedOutput1Sha256: string;
};

type ProofKind = 'classic' | 'gvk';

function fail(message: string): never {
  throw new SppEconomicsError(message);
}

function requireType(value: xdr.ScVal, type: string, label: string): void {
  if (value.type !== type) {
    fail(`${label} has unexpected ScVal type "${String(value.type)}"`);
  }
}

function readScVal<T>(
  value: xdr.ScVal,
  label: string,
  accept: {
    scvMap?: (arm: xdr.ScValMap) => T;
    scvSymbol?: (arm: xdr.ScValSymbol) => T;
    scvVec?: (arm: xdr.ScValVec) => T;
  },
): T {
  switch (value.type) {
    case 'scvMap':
      if (accept.scvMap) return accept.scvMap(value);
      break;
    case 'scvSymbol':
      if (accept.scvSymbol) return accept.scvSymbol(value);
      break;
    case 'scvVec':
      if (accept.scvVec) return accept.scvVec(value);
      break;
    case 'scvBool':
    case 'scvVoid':
    case 'scvError':
    case 'scvU32':
    case 'scvI32':
    case 'scvU64':
    case 'scvI64':
    case 'scvTimepoint':
    case 'scvDuration':
    case 'scvU128':
    case 'scvI128':
    case 'scvU256':
    case 'scvI256':
    case 'scvBytes':
    case 'scvString':
    case 'scvAddress':
    case 'scvContractInstance':
    case 'scvLedgerKeyContractInstance':
    case 'scvLedgerKeyNonce':
    case 'scvExecutableTag':
      break;
    default: {
      const unexpected: never = value;
      return fail(`${label} has unexpected ScVal type "${String(unexpected)}"`);
    }
  }
  return fail(`${label} has unexpected ScVal type "${value.type}"`);
}

function mapEntries(value: xdr.ScVal, label: string): xdr.ScMapEntry[] {
  return readScVal(value, label, {
    scvMap: (arm) => {
      if (!arm.map) fail(`${label} map is empty`);
      return arm.map;
    },
  });
}

function symbolKey(value: xdr.ScVal, label: string): string {
  return readScVal(value, label, {
    scvSymbol: (arm) => {
      if (arm.sym == null) fail(`${label} symbol is empty`);
      return arm.sym.toString();
    },
  });
}

function readMap(value: xdr.ScVal, label: string, expected: readonly string[]): Map<string, xdr.ScVal> {
  const entries = mapEntries(value, label);
  const keys: string[] = [];
  const out = new Map<string, xdr.ScVal>();
  for (const entry of entries) {
    const key = symbolKey(entry.key, `${label} key`);
    if (out.has(key)) fail(`${label} has duplicate key "${key}"`);
    keys.push(key);
    out.set(key, entry.val);
  }
  const sorted = [...keys].sort();
  if (keys.join('\0') !== sorted.join('\0')) {
    fail(`${label} map keys are not sorted`);
  }
  if (keys.join('\0') !== expected.join('\0')) {
    fail(`${label} keys do not match the required set`);
  }
  return out;
}

function requireBytes(value: xdr.ScVal, label: string, length?: number): Uint8Array {
  requireType(value, 'scvBytes', label);
  let native: unknown;
  try {
    native = scValToNative(value);
  } catch {
    fail(`${label} bytes could not be decoded`);
  }
  if (!(native instanceof Uint8Array)) fail(`${label} is not bytes`);
  if (length !== undefined && native.byteLength !== length) {
    fail(`${label} must be ${length} bytes`);
  }
  return new Uint8Array(native);
}

function requireU256(value: xdr.ScVal, label: string): bigint {
  requireType(value, 'scvU256', label);
  let native: unknown;
  try {
    native = scValToNative(value);
  } catch {
    fail(`${label} could not be decoded`);
  }
  if (typeof native !== 'bigint' || native < 0n) fail(`${label} is not a U256`);
  if (native >= BN254_SCALAR_MODULUS) {
    fail(`${label} is not a canonical BN254 field element`);
  }
  return native;
}

function u256Hex(value: bigint, label: string): string {
  const hex = value.toString(16).padStart(64, '0');
  if (hex.length !== 64) fail(`${label} does not fit in 32 bytes`);
  return hex;
}

function requireI256(value: xdr.ScVal, label: string): bigint {
  requireType(value, 'scvI256', label);
  let native: unknown;
  try {
    native = scValToNative(value);
  } catch {
    fail(`${label} could not be decoded`);
  }
  if (typeof native !== 'bigint') fail(`${label} is not an I256`);
  const min = -(1n << 127n);
  const max = (1n << 127n) - 1n;
  if (native < min || native > max) fail(`${label} does not fit in i128`);
  return native;
}

function requireAddress(value: xdr.ScVal, label: string): string {
  requireType(value, 'scvAddress', label);
  let native: unknown;
  try {
    native = scValToNative(value);
  } catch {
    fail(`${label} could not be decoded`);
  }
  if (typeof native !== 'string') fail(`${label} is not an address`);
  if (!StrKey.isValidEd25519PublicKey(native) && !StrKey.isValidContract(native)) {
    fail(`${label} is not a G… or C… address`);
  }
  return native;
}

function requireVec(value: xdr.ScVal, label: string): xdr.ScVal[] {
  return readScVal(value, label, {
    scvVec: (arm) => {
      if (!arm.vec) fail(`${label} vector is empty`);
      return arm.vec;
    },
  });
}

function decodeGroth16(value: xdr.ScVal): void {
  const map = readMap(value, 'Groth16 proof', GROTH16_KEYS);
  requireBytes(map.get('a')!, 'Groth16 a', 64);
  requireBytes(map.get('b')!, 'Groth16 b', 128);
  requireBytes(map.get('c')!, 'Groth16 c', 64);
}

function decodeGvkCiphertext(value: xdr.ScVal, label: string): void {
  const map = readMap(value, label, ['c1', 'c2', 'c3', 'r']);
  requireU256(map.get('c1')!, `${label}.c1`);
  requireU256(map.get('c2')!, `${label}.c2`);
  requireU256(map.get('c3')!, `${label}.c3`);
  const point = readMap(map.get('r')!, `${label}.r`, ['x', 'y']);
  requireU256(point.get('x')!, `${label}.r.x`);
  requireU256(point.get('y')!, `${label}.r.y`);
}

function decodeGvkList(value: xdr.ScVal, label: string): void {
  const items = requireVec(value, label);
  if (items.length !== 2) fail(`${label} must contain 2 ciphertexts`);
  items.forEach((item, index) => decodeGvkCiphertext(item, `${label}[${index}]`));
}

function proofKind(keys: readonly string[]): ProofKind {
  if (keys.join('\0') === CLASSIC_PROOF_KEYS.join('\0')) return 'classic';
  if (keys.join('\0') === GVK_PROOF_KEYS.join('\0')) return 'gvk';
  return fail('proof map is not a known pool proof');
}

function decodeNullifiers(value: xdr.ScVal): void {
  const items = requireVec(value, 'input_nullifiers');
  if (items.length !== 2) fail('input_nullifiers must contain 2 field elements');
  items.forEach((item, index) => requireU256(item, `input_nullifiers[${index}]`));
}

/** `public_amount` field encoding of a signed net (`ext_amount - fee`). */
export function sppFieldPublicAmount(net: bigint): bigint {
  if (net >= FIELD_ABS_LIMIT || net <= -FIELD_ABS_LIMIT) {
    fail('public amount is outside the field bound');
  }
  if (net >= 0n) return net;
  return BN254_SCALAR_MODULUS - (-net);
}

export function decodeTransactEconomics(
  proof: xdr.ScVal,
  extData: xdr.ScVal,
  sender: xdr.ScVal,
  boundAccount: string,
): DecodedTransactEconomics {
  const ext = readMap(extData, 'ExtData', EXT_DATA_KEYS);
  const encrypted0 = requireBytes(ext.get('encrypted_output0')!, 'encrypted_output0');
  const encrypted1 = requireBytes(ext.get('encrypted_output1')!, 'encrypted_output1');
  if (encrypted0.byteLength === 0 || encrypted1.byteLength === 0) {
    fail('encrypted output is missing');
  }
  const extAmount = requireI256(ext.get('ext_amount')!, 'ext_amount');
  const recipient = requireAddress(ext.get('recipient')!, 'recipient');
  const senderAddress = requireAddress(sender, 'sender');
  if (senderAddress !== boundAccount) fail('transact sender does not match the bound account');

  const proofKeys = mapEntries(proof, 'proof').map((entry) => symbolKey(entry.key, 'proof key'));
  const kind = proofKind(proofKeys);
  const proofMap = readMap(
    proof,
    'proof',
    kind === 'classic' ? CLASSIC_PROOF_KEYS : GVK_PROOF_KEYS,
  );
  switch (kind) {
    case 'classic':
      break;
    case 'gvk':
      decodeGvkList(proofMap.get('input_gvk_ciphertexts')!, 'input_gvk_ciphertexts');
      decodeGvkList(proofMap.get('output_gvk_ciphertexts')!, 'output_gvk_ciphertexts');
      break;
    default: {
      const unexpected: never = kind;
      return fail(`unknown proof kind ${String(unexpected)}`);
    }
  }
  decodeGroth16(proofMap.get('proof')!);
  decodeNullifiers(proofMap.get('input_nullifiers')!);
  requireU256(proofMap.get('root')!, 'root');
  requireU256(proofMap.get('asp_membership_root')!, 'asp_membership_root');
  requireU256(proofMap.get('asp_non_membership_root')!, 'asp_non_membership_root');
  const output0 = requireU256(proofMap.get('output_commitment0')!, 'output_commitment0');
  const output1 = requireU256(proofMap.get('output_commitment1')!, 'output_commitment1');
  const publicAmountField = requireU256(proofMap.get('public_amount')!, 'public_amount');
  const extDataHash = requireBytes(proofMap.get('ext_data_hash')!, 'ext_data_hash', 32);

  return {
    extAmount,
    recipient,
    sender: senderAddress,
    publicAmountField,
    outputCommitment0Hex: u256Hex(output0, 'output_commitment0'),
    outputCommitment1Hex: u256Hex(output1, 'output_commitment1'),
    extDataHashHex: toHex(extDataHash),
    proofScValXdr: proof.toXDR('base64'),
    extDataScValXdr: extData.toXDR('base64'),
    encryptedOutput0Sha256: toHex(sha256(encrypted0)),
    encryptedOutput1Sha256: toHex(sha256(encrypted1)),
  };
}

function parseNoteScalar(hex: string, label: string): Uint8Array {
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) fail(`${label} must be 32 bytes of hex`);
  const bytes = new Uint8Array(32);
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hex.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}

function openingMatches(opening: SppNoteOpening, noteKeyHex: string, amount: bigint): boolean {
  return opening.notePublicKeyHex.toLowerCase() === noteKeyHex.toLowerCase()
    && /^[0-9]+$/.test(opening.amountStroops)
    && BigInt(opening.amountStroops) === amount;
}

function openedCommitmentHex(opening: SppNoteOpening): string {
  if (!/^[0-9]+$/.test(opening.amountStroops)) fail('note opening amount is not an integer');
  const commitment = sppNoteCommitment(
    BigInt(opening.amountStroops),
    parseNoteScalar(opening.notePublicKeyHex, 'note public key'),
    parseNoteScalar(opening.blindingHex, 'blinding'),
  );
  const hex = commitment.toString(16).padStart(64, '0');
  if (hex.length !== 64) fail('opened commitment does not fit in 32 bytes');
  return hex;
}

/**
 * Recompute both output commitments and bind them to the approved keys.
 * Transfer: one output is the registry note key plus the approved amount,
 * and its ciphertext is the matching encrypted output. The other output is
 * the wallet note key plus the expected change. A missing opening fails closed.
 */
export function assertSppOutputOpenings(input: {
  operation: SppPaymentOperation;
  approvedAmount: bigint;
  ownNoteKeyHex: string;
  recipientNoteKeyHex: string;
  expectedChangeStroops: bigint;
  output0: SppNoteOpening | null;
  output1: SppNoteOpening | null;
  commitment0Hex: string;
  commitment1Hex: string;
  encryptedOutput0Sha256: string;
  encryptedOutput1Sha256: string;
}): void {
  if (!input.output0 || !input.output1) fail('missing note opening');
  if (!/^[0-9a-f]{64}$/.test(input.encryptedOutput0Sha256) || !/^[0-9a-f]{64}$/.test(input.encryptedOutput1Sha256)) {
    fail('encrypted output is not bound');
  }
  const opened0 = openedCommitmentHex(input.output0);
  const opened1 = openedCommitmentHex(input.output1);
  if (opened0 !== input.commitment0Hex || opened1 !== input.commitment1Hex) {
    fail('output commitment does not match the note opening');
  }
  let recipientKey = input.recipientNoteKeyHex;
  let recipientAmount = input.approvedAmount;
  switch (input.operation) {
    case 'deposit':
      if (input.recipientNoteKeyHex.toLowerCase() !== input.ownNoteKeyHex.toLowerCase()) {
        fail('deposit note must use the wallet note key');
      }
      recipientKey = input.ownNoteKeyHex;
      recipientAmount = input.approvedAmount;
      break;
    case 'transfer':
      if (!/^[0-9a-fA-F]{64}$/.test(input.recipientNoteKeyHex)) {
        fail('transfer recipient note key is missing');
      }
      recipientKey = input.recipientNoteKeyHex;
      recipientAmount = input.approvedAmount;
      break;
    case 'withdraw':
      recipientKey = input.ownNoteKeyHex;
      recipientAmount = 0n;
      break;
    default: {
      const unexpected: never = input.operation;
      fail(`unknown payment operation ${String(unexpected)}`);
    }
  }
  const openings = [input.output0, input.output1];
  const recipientIndexes = [0, 1].filter((index) => openingMatches(
    openings[index]!,
    recipientKey,
    recipientAmount,
  ));
  if (recipientIndexes.length !== 1) {
    fail('recipient output does not match the registry note key and approved amount');
  }
  const change = openings[1 - recipientIndexes[0]!]!;
  if (!openingMatches(change, input.ownNoteKeyHex, input.expectedChangeStroops)) {
    fail('change output does not match the wallet note key and expected change');
  }
}

export function assertLogicalAmount(
  operation: SppPaymentOperation,
  amountStroops: bigint,
  extAmount: bigint,
  poolFee: bigint,
): void {
  if (poolFee < 0n) fail('pool fee is negative');
  switch (operation) {
    case 'deposit':
      if (extAmount !== amountStroops + poolFee || extAmount <= 0n || amountStroops <= 0n) {
        fail('deposit ext_amount must be the logical amount plus the pool fee');
      }
      return;
    case 'transfer':
      if (extAmount !== 0n || amountStroops <= 0n) {
        fail('transfer ext_amount must be 0');
      }
      return;
    case 'withdraw':
      if (extAmount >= 0n || amountStroops !== -extAmount) {
        fail('withdraw ext_amount must be the negative of the logical amount');
      }
      return;
    default: {
      const unexpected: never = operation;
      fail(`unknown payment operation ${String(unexpected)}`);
    }
  }
}

function openingDigest(opening: SppNoteOpening | null): string {
  if (!opening) return 'missing';
  return [
    opening.notePublicKeyHex.toLowerCase(),
    opening.amountStroops,
    opening.blindingHex.toLowerCase(),
  ].join(':');
}

export function sppPaymentIntentDigest(input: {
  operation: SppPaymentOperation;
  account: string;
  networkPassphrase: string;
  poolContractId: string;
  tokenContractId: string | null;
  amountStroops: string;
  approvedRecipient: string;
  maxFeeStroops: string;
  txFeeCeilingStroops: string;
  binding: SppPoolEconomicsBinding;
}): string {
  const binding = input.binding;
  const record = [
    SPP_ECON_DIGEST_DOMAIN,
    input.operation,
    input.account,
    input.networkPassphrase,
    input.poolContractId,
    input.tokenContractId ?? '',
    input.amountStroops,
    input.approvedRecipient,
    binding.extAmountStroops,
    binding.poolFeeStroops,
    input.txFeeCeilingStroops,
    binding.txFeeStroops,
    binding.publicAmountStroops,
    binding.extRecipient,
    binding.outputCommitment0Hex,
    binding.outputCommitment1Hex,
    binding.encryptedOutput0Sha256,
    binding.encryptedOutput1Sha256,
    binding.ownNoteKeyHex.toLowerCase(),
    binding.recipientNoteKeyHex.toLowerCase(),
    binding.expectedChangeStroops,
    openingDigest(binding.output0),
    openingDigest(binding.output1),
    binding.extDataHashHex,
    binding.proofScValXdr,
    binding.extDataScValXdr,
    binding.authTreeXdr,
    binding.quoteTransactionXdr,
    input.maxFeeStroops,
  ];
  for (const field of record) {
    if (field.includes('\n') || field.includes('\r')) {
      fail('digest field contains a newline');
    }
  }
  const bytes = sha256(new TextEncoder().encode(record.join('\n')));
  return toHex(bytes);
}

function toHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    hex += bytes[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Registration fee tightening.
 *
 * The upstream SPP SDK assembles the registry `register` envelope with
 * `resourceFee = minResourceFee + rent_margin`, where rent_margin adds
 * 1,500,000 stroops per contract-code entry and 25,000 per persistent data
 * entry (sdk/native/src/chain/tx_assemble.rs). For a live Testnet register the
 * envelope fee was 6,331,309 stroops while only 2,829,467 was charged, so the
 * refundable rent margin alone pushed tx.fee past the 5,000,000 register cap.
 *
 * Before the wallet signs, this lowers ONLY the declared fee of an unsigned
 * register envelope: it keeps the SDK's simulated minResourceFee, keeps the
 * inclusion fee, and keeps as much of the SDK rent margin as fits under the
 * register cap. It never raises a fee, never touches anything but `tx.fee`
 * and `sorobanData.resourceFee`, and refuses (fail-closed) when even
 * minResourceFee plus a modest margin cannot fit under the cap.
 *
 * The recovered minResourceFee is `resourceFee - sdkRentMargin`. It is not
 * cross-checked against a fresh `simulateTransaction`: the register signing
 * path records `minResourceFeeStroops: null`, and this helper has no RPC
 * result available at signing time.
 */

import { xdr } from '@stellar/stellar-sdk';
import { SPP_PROPOSED_MAX_FEE_STROOPS, type SppFeeOperation } from './sppFeePolicy.js';

/** Mirrors CODE_RENT_MARGIN in the SDK assembler. */
export const SPP_SDK_CODE_RENT_MARGIN_STROOPS = 1_500_000n;
/** Mirrors DATA_RENT_MARGIN in the SDK assembler. */
export const SPP_SDK_DATA_RENT_MARGIN_STROOPS = 25_000n;
/** Modest margin kept above the recovered simulated minResourceFee (15%). */
export const SPP_REGISTER_MIN_RESOURCE_MARGIN_PERCENT = 15n;

export type SppRegisterFeeTightening =
  | { changed: false; xdr: string; reason: string }
  | {
      changed: true;
      xdr: string;
      inclusionFeeStroops: string;
      sdkRentMarginStroops: string;
      minResourceFeeStroops: string;
      originalTxFeeStroops: string;
      originalResourceFeeStroops: string;
      txFeeStroops: string;
      resourceFeeStroops: string;
    };

export class SppRegisterFeeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SppRegisterFeeError';
  }
}

function symbolText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object' && 'bytes' in (value as Record<string, unknown>)) {
    const bytes = (value as { bytes: Uint8Array }).bytes;
    return new TextDecoder().decode(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes as ArrayLike<number>));
  }
  return String(value ?? '');
}

function sdkRentMargin(footprint: xdr.LedgerFootprint): bigint {
  let margin = 0n;
  for (const key of [...footprint.readOnly, ...footprint.readWrite]) {
    if (key.type === 'contractCode') {
      margin += SPP_SDK_CODE_RENT_MARGIN_STROOPS;
    } else if (key.type === 'contractData' && key.contractData.durability.name === 'persistent') {
      margin += SPP_SDK_DATA_RENT_MARGIN_STROOPS;
    }
  }
  return margin;
}

/**
 * Returns the register envelope with its fee tightened under the register cap,
 * or the input unchanged when no tightening is needed. Throws
 * {@link SppRegisterFeeError} when the envelope cannot be brought under the cap
 * without going below the simulated resource fee plus the modest margin.
 */
function expectedFunctionForOperation(operation: SppFeeOperation): 'register' | 'transact' {
  return operation === 'register_public_keys' ? 'register' : 'transact';
}

/**
 * Returns an unsigned SPP envelope (`register` or `transact`) with its fee
 * tightened under the per-operation cap, or the input unchanged when no
 * tightening is needed. Throws {@link SppRegisterFeeError} when the envelope
 * cannot be brought under the cap without going below the recovered
 * minResourceFee plus the modest margin.
 */
export function tightenSppEnvelopeFee(
  envelopeXdr: string,
  operation: SppFeeOperation,
  capStroops: bigint = BigInt(SPP_PROPOSED_MAX_FEE_STROOPS[operation]),
): SppRegisterFeeTightening {
  const expectedFn = expectedFunctionForOperation(operation);
  const policyCap = BigInt(SPP_PROPOSED_MAX_FEE_STROOPS[operation]);
  const effectiveCap = capStroops < policyCap ? capStroops : policyCap;
  let envelope: xdr.TransactionEnvelope;
  try {
    envelope = xdr.TransactionEnvelope.fromXDR(envelopeXdr, 'base64');
  } catch {
    return { changed: false, xdr: envelopeXdr, reason: 'unreadable envelope' };
  }
  if (envelope.type !== 'envelopeTypeTx') {
    return { changed: false, xdr: envelopeXdr, reason: 'not a v1 envelope' };
  }
  const v1 = envelope.v1;
  const tx = v1.tx;
  if (tx.operations.length !== 1) {
    return { changed: false, xdr: envelopeXdr, reason: 'not a single operation' };
  }
  const body = tx.operations[0]!.body;
  if (body.type !== 'invokeHostFunction') {
    return { changed: false, xdr: envelopeXdr, reason: 'not an invokeHostFunction' };
  }
  const hostFunction = body.invokeHostFunctionOp.hostFunction;
  if (hostFunction.type !== 'hostFunctionTypeInvokeContract'
      || symbolText(hostFunction.invokeContract.functionName) !== expectedFn) {
    return { changed: false, xdr: envelopeXdr, reason: `not a ${expectedFn} call` };
  }
  const txFee = BigInt(tx.fee);
  if (txFee <= effectiveCap) {
    return { changed: false, xdr: envelopeXdr, reason: `already within the ${expectedFn} cap` };
  }
  // Past this point the envelope is an expected SPP call above the cap: fail
  // closed on anything unexpected rather than signing a fee we cannot justify.
  if (v1.signatures.length !== 0) {
    throw new SppRegisterFeeError(`${expectedFn} envelope above the fee cap is already signed`);
  }
  if (tx.ext.type !== 'sorobanData') {
    throw new SppRegisterFeeError(`${expectedFn} envelope above the fee cap has no Soroban data`);
  }
  const sorobanData = tx.ext.sorobanData;
  const resourceFee = BigInt(sorobanData.resourceFee.toString());
  const inclusionFee = txFee - resourceFee;
  if (inclusionFee <= 0n) {
    throw new SppRegisterFeeError(`${expectedFn} envelope inclusion fee is not positive`);
  }
  const margin = sdkRentMargin(sorobanData.resources.footprint);
  if (margin <= 0n || resourceFee <= margin) {
    throw new SppRegisterFeeError(`${expectedFn} envelope resource fee does not carry the SDK rent margin`);
  }
  const minResourceFee = resourceFee - margin;
  const modest = minResourceFee + (minResourceFee * SPP_REGISTER_MIN_RESOURCE_MARGIN_PERCENT) / 100n;
  const floorResourceFee = modest < resourceFee ? modest : resourceFee;
  if (inclusionFee + floorResourceFee > effectiveCap) {
    throw new SppRegisterFeeError(
      `${expectedFn} minResourceFee ${minResourceFee.toString()} plus margin cannot fit under the ${effectiveCap.toString()} stroop cap`,
    );
  }
  const targetTxFee = effectiveCap;
  const targetResourceFee = targetTxFee - inclusionFee;
  (tx as { fee: number }).fee = Number(targetTxFee);
  (sorobanData as { resourceFee: bigint }).resourceFee = targetResourceFee;
  return {
    changed: true,
    xdr: envelope.toXDR('base64'),
    inclusionFeeStroops: inclusionFee.toString(),
    sdkRentMarginStroops: margin.toString(),
    minResourceFeeStroops: minResourceFee.toString(),
    originalTxFeeStroops: txFee.toString(),
    originalResourceFeeStroops: resourceFee.toString(),
    txFeeStroops: targetTxFee.toString(),
    resourceFeeStroops: targetResourceFee.toString(),
  };
}

export function tightenSppRegisterEnvelopeFee(
  envelopeXdr: string,
  capStroops: bigint = BigInt(SPP_PROPOSED_MAX_FEE_STROOPS.register_public_keys),
): SppRegisterFeeTightening {
  return tightenSppEnvelopeFee(envelopeXdr, 'register_public_keys', capStroops);
}

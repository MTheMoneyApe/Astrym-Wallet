import { describe, expect, it } from 'vitest';
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  xdr,
} from '@stellar/stellar-sdk';
import {
  SPP_REGISTER_MIN_RESOURCE_MARGIN_PERCENT,
  SppRegisterFeeError,
  tightenSppEnvelopeFee,
  tightenSppRegisterEnvelopeFee,
} from '../../../src/stellar/spp/sppRegisterFeeTighten.js';

/** Unsigned copy of live Testnet registration 4266daee… (envelope fee 6,331,309). */
const LIVE_REGISTER_XDR = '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';

const REGISTRY = 'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6';
const SOURCE = Keypair.random().publicKey();

function decode(b64: string) {
  return (xdr.TransactionEnvelope.fromXDR(b64, 'base64') as unknown as { v1: any }).v1;
}

function synthetic(options: {
  fn?: string;
  fee: number;
  resourceFee: bigint;
  codeEntries?: number;
  persistentEntries?: number;
  soroban?: boolean;
}): string {
  const tx = new TransactionBuilder(new Account(SOURCE, '10'), {
    fee: '100',
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(Operation.invokeContractFunction({
      contract: REGISTRY,
      function: options.fn ?? 'register',
      args: [],
    }))
    .setTimeout(30)
    .build();
  const env = tx.toEnvelope();
  const inner = (env as unknown as { v1: any }).v1.tx;
  (inner as { fee: number }).fee = options.fee;
  if (options.soroban !== false) {
    const contract = Address.fromString(REGISTRY).toScAddress();
    const data = (durability: xdr.ContractDataDurability) => xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract,
        key: xdr.ScVal.scvLedgerKeyContractInstance(),
        durability,
      }),
    );
    const readOnly: xdr.LedgerKey[] = [];
    for (let i = 0; i < (options.codeEntries ?? 0); i += 1) {
      readOnly.push(xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({
        hash: Buffer.alloc(32, i + 1),
      })));
    }
    for (let i = 0; i < (options.persistentEntries ?? 0); i += 1) {
      readOnly.push(data(decode(LIVE_REGISTER_XDR).tx.ext.sorobanData.resources.footprint.readOnly[0]!.contractData.durability));
    }
    (inner as { ext: xdr.TransactionExt }).ext = xdr.TransactionExt.sorobanData(
      new xdr.SorobanTransactionData({
        ext: xdr.SorobanTransactionDataExt.v0(),
        resources: new xdr.SorobanResources({
          footprint: new xdr.LedgerFootprint({ readOnly, readWrite: [] }),
          instructions: 1,
          diskReadBytes: 0,
          writeBytes: 0,
        }),
        resourceFee: options.resourceFee,
      }),
    );
  }
  return env.toXDR('base64');
}

describe('tightenSppRegisterEnvelopeFee', () => {
  it('lowers the live register envelope to the 5,000,000 cap and keeps the simulated minResourceFee plus margin', () => {
    const result = tightenSppRegisterEnvelopeFee(LIVE_REGISTER_XDR);
    expect(result.changed).toBe(true);
    if (!result.changed) return;
    expect(result.originalTxFeeStroops).toBe('6331309');
    expect(result.originalResourceFeeStroops).toBe('6331209');
    expect(result.inclusionFeeStroops).toBe('100');
    expect(result.sdkRentMarginStroops).toBe('3075000');
    expect(result.minResourceFeeStroops).toBe('3256209');
    expect(result.txFeeStroops).toBe('5000000');
    expect(result.resourceFeeStroops).toBe('4999900');

    const out = decode(result.xdr);
    expect(out.tx.fee).toBe(5_000_000);
    expect(out.tx.ext.sorobanData.resourceFee).toBe(4_999_900n);
    // Headroom above the recovered minResourceFee stays well above the 15% floor.
    const headroom = 4_999_900n - 3_256_209n;
    expect(headroom).toBeGreaterThan((3_256_209n * SPP_REGISTER_MIN_RESOURCE_MARGIN_PERCENT) / 100n);
    // On-chain resource fee charged for this registration was 2,829,367.
    expect(4_999_900n).toBeGreaterThan(2_829_367n);

    // Nothing except tx.fee and sorobanData.resourceFee changes.
    const before = decode(LIVE_REGISTER_XDR);
    (out.tx as { fee: number }).fee = before.tx.fee;
    (out.tx.ext.sorobanData as { resourceFee: bigint }).resourceFee = before.tx.ext.sorobanData.resourceFee;
    expect(xdr.TransactionEnvelope.envelopeTypeTx(out).toXDR('base64')).toBe(LIVE_REGISTER_XDR);
  });

  it('leaves a register envelope already within the cap unchanged', () => {
    const xdrIn = synthetic({ fee: 4_000_000, resourceFee: 3_999_900n, codeEntries: 2, persistentEntries: 3 });
    const result = tightenSppRegisterEnvelopeFee(xdrIn);
    expect(result).toEqual({ changed: false, xdr: xdrIn, reason: 'already within the register cap' });
  });

  it('leaves non-register invocations unchanged', () => {
    const xdrIn = synthetic({ fn: 'transact', fee: 6_331_309, resourceFee: 6_331_209n, codeEntries: 2 });
    const result = tightenSppRegisterEnvelopeFee(xdrIn);
    expect(result.changed).toBe(false);
    expect(result.xdr).toBe(xdrIn);
  });

  it('refuses when minResourceFee plus the modest margin cannot fit under the cap', () => {
    // margin = 1,500,000; resourceFee 6,999,900 -> minResourceFee 5,499,900 > cap.
    const xdrIn = synthetic({ fee: 7_000_000, resourceFee: 6_999_900n, codeEntries: 1 });
    expect(() => tightenSppRegisterEnvelopeFee(xdrIn)).toThrow(SppRegisterFeeError);
    expect(() => tightenSppRegisterEnvelopeFee(xdrIn)).toThrow(/cannot fit under the 5000000 stroop cap/);
  });

  it('refuses a register envelope above the cap that carries no SDK rent margin', () => {
    const xdrIn = synthetic({ fee: 6_000_000, resourceFee: 5_999_900n });
    expect(() => tightenSppRegisterEnvelopeFee(xdrIn)).toThrow(/does not carry the SDK rent margin/);
  });

  it('refuses to modify an already signed register envelope above the cap', () => {
    const env = xdr.TransactionEnvelope.fromXDR(LIVE_REGISTER_XDR, 'base64');
    (env as unknown as { v1: any }).v1.signatures.push(new xdr.DecoratedSignature({ hint: Buffer.alloc(4), signature: Buffer.alloc(64) }));
    expect(() => tightenSppRegisterEnvelopeFee(env.toXDR('base64'))).toThrow(/already signed/);
  });
it('tightens an over-cap deposit transact envelope under the 15,000,000 cap when SDK rent margin inflated tx.fee', () => {
    // Mirrors the live Testnet deposit envelope (tx.fee 23,684,653, 8 code entries + 12 persistent entries = 12,300,000 margin -> minResourceFee 11,384,553).
    const xdrIn = synthetic({
      fn: 'transact',
      fee: 23_684_653,
      resourceFee: 23_684_553n,
      codeEntries: 8,
      persistentEntries: 12,
    });
    const result = tightenSppEnvelopeFee(xdrIn, 'deposit');
    expect(result.changed).toBe(true);
    if (!result.changed) return;
    expect(result.sdkRentMarginStroops).toBe('12300000');
    expect(result.minResourceFeeStroops).toBe('11384553');
    expect(result.txFeeStroops).toBe('15000000');
    expect(result.resourceFeeStroops).toBe('14999900');
    const out = decode(result.xdr);
    expect(out.tx.fee).toBe(15_000_000);
    expect(out.tx.ext.sorobanData.resourceFee).toBe(14_999_900n);
  });

  it('refuses a transact envelope when recovered minResourceFee plus 15% exceeds the 15,000,000 cap', () => {
    // margin = 1,500,000; resourceFee 16,000,000 -> minResourceFee 14,500,000; +15% = 16,675,000 > 15,000,000.
    const xdrIn = synthetic({
      fn: 'transact',
      fee: 16_000_100,
      resourceFee: 16_000_000n,
      codeEntries: 1,
    });
    expect(() => tightenSppEnvelopeFee(xdrIn, 'deposit')).toThrow(SppRegisterFeeError);
    expect(() => tightenSppEnvelopeFee(xdrIn, 'deposit')).toThrow(/cannot fit under the 15000000 stroop cap/);
  });

  it('respects a tighter approvedMaxFeeStroops than the policy ceiling', () => {
    const xdrIn = synthetic({
      fn: 'transact',
      fee: 14_000_100,
      resourceFee: 14_000_000n,
      codeEntries: 4,
    });
    const result = tightenSppEnvelopeFee(xdrIn, 'transfer', 12_000_000n);
    expect(result.changed).toBe(true);
    if (!result.changed) return;
    expect(result.txFeeStroops).toBe('12000000');
    expect(result.resourceFeeStroops).toBe('11999900');
  });
});

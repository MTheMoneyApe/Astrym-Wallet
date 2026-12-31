import { describe, expect, it } from 'vitest';
import { Address, xdr } from '@stellar/stellar-sdk';
import {
  astrymRegistryLedgerKey,
  noteKeyFromRegistryEntry,
  noteKeyFromRegistryLookup,
} from '../../../src/background/spp/sppAstrymRegistryLookup.js';
import { ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY } from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';

function contractDataEntry(input: unknown): Parameters<typeof xdr.LedgerEntryData.contractData>[0] {
  const Ctor = xdr.ContractDataEntry as unknown as new (value: unknown) => Parameters<typeof xdr.LedgerEntryData.contractData>[0];
  return new Ctor(input);
}

describe('Astrym registry note-key lookup', () => {
  it('reads the note key from the pinned registry ledger entry', () => {
    const noteKey = Buffer.alloc(32, 7);
    const entry = xdr.LedgerEntryData.contractData(contractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: Address.fromString(ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Registration'),
        Address.fromString(ACCOUNT).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('encryption_key'),
          val: xdr.ScVal.scvBytes(Buffer.alloc(32, 3)),
        }),
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('note_key'),
          val: xdr.ScVal.scvBytes(noteKey),
        }),
      ]),
    }));
    expect(noteKeyFromRegistryEntry(entry.toXDR('base64'))).toBe(noteKey.toString('hex'));
    expect(astrymRegistryLedgerKey(ACCOUNT).length).toBeGreaterThan(20);
  });

  it('fails closed when the registry entry has no note key', () => {
    const entry = xdr.LedgerEntryData.contractData(contractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: Address.fromString(ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY).toScAddress(),
      key: xdr.ScVal.scvSymbol('Registration'),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvMap([]),
    }));
    expect(noteKeyFromRegistryEntry(entry.toXDR('base64'))).toBeNull();
  });

  it('accepts exactly one registry entry for the requested account', () => {
    const noteKey = Buffer.alloc(32, 7);
    const entry = xdr.LedgerEntryData.contractData(contractDataEntry({
      ext: xdr.ExtensionPoint.v0(),
      contract: Address.fromString(ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY).toScAddress(),
      key: xdr.ScVal.scvVec([
        xdr.ScVal.scvSymbol('Registration'),
        Address.fromString(ACCOUNT).toScVal(),
      ]),
      durability: xdr.ContractDataDurability.persistent,
      val: xdr.ScVal.scvMap([
        new xdr.ScMapEntry({
          key: xdr.ScVal.scvSymbol('note_key'),
          val: xdr.ScVal.scvBytes(noteKey),
        }),
      ]),
    }));
    const xdr64 = entry.toXDR('base64');
    const key = astrymRegistryLedgerKey(ACCOUNT);
    expect(noteKeyFromRegistryLookup(ACCOUNT, [{ key, xdr: xdr64 }])).toBe(noteKey.toString('hex'));
    expect(() => noteKeyFromRegistryLookup(ACCOUNT, [])).toThrow(/exactly one entry/);
    expect(() => noteKeyFromRegistryLookup(ACCOUNT, [
      { key, xdr: xdr64 },
      { key, xdr: xdr64 },
    ])).toThrow(/exactly one entry/);
    expect(() => noteKeyFromRegistryLookup(ACCOUNT, [{
      key: astrymRegistryLedgerKey('GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H'),
      xdr: xdr64,
    }])).toThrow(/does not match the requested account/);
  });
});

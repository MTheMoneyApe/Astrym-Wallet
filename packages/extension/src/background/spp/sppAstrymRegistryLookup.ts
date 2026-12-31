/**
 * Read a note public key from the pinned Astrym Testnet registry.
 * The registry stores Registration(address) in persistent contract data and
 * exposes no getter, so the service worker reads that ledger entry itself.
 */

import { Address, xdr } from '@stellar/stellar-sdk';
import { ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY } from '@solanym/wallet-core/src/stellar/spp/nethermind/astrymTestnet.js';
import { STELLAR_SOROBAN_TESTNET_RPC } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { getNymRuntimeController } from '../nym/NymRuntimeController.js';

const NOTE_KEY = /^[0-9a-f]{64}$/;

export function astrymRegistryLedgerKey(account: string): string {
  const key = xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('Registration'),
    Address.fromString(account).toScVal(),
  ]);
  return xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: Address.fromString(ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY).toScAddress(),
    key,
    durability: xdr.ContractDataDurability.persistent,
  })).toXDR('base64');
}

function registryEntryMatchesAccount(entryXdr: string, account: string): boolean {
  const entry = xdr.LedgerEntryData.fromXDR(entryXdr, 'base64');
  if (entry.type !== 'contractData') return false;
  const data = entry.contractData;
  if (Address.fromScAddress(data.contract).toString() !== ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY) return false;
  if (data.durability.name !== 'persistent') return false;
  const key = data.key;
  if (key.type !== 'scvVec' || !key.vec || key.vec.length !== 2) return false;
  const tag = key.vec[0];
  const owner = key.vec[1];
  if (!tag || tag.type !== 'scvSymbol' || tag.sym.toString() !== 'Registration') return false;
  if (!owner) return false;
  try {
    return Address.fromScVal(owner).toString() === account;
  } catch {
    return false;
  }
}

/** Accept exactly one registry entry whose key is the requested account. */
export function noteKeyFromRegistryLookup(
  account: string,
  entries: Array<{ key?: string; xdr?: string }> | undefined,
): string {
  if (!entries || entries.length !== 1) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: registry lookup did not return exactly one entry');
  }
  const entry = entries[0]!;
  const expectedKey = astrymRegistryLedgerKey(account);
  if (entry.key !== expectedKey || typeof entry.xdr !== 'string' || !registryEntryMatchesAccount(entry.xdr, account)) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: registry entry does not match the requested account');
  }
  const noteKey = noteKeyFromRegistryEntry(entry.xdr);
  if (!noteKey) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: registry note key is missing');
  }
  return noteKey;
}

export function noteKeyFromRegistryEntry(entryXdr: string): string | null {
  const entry = xdr.LedgerEntryData.fromXDR(entryXdr, 'base64');
  if (entry.type !== 'contractData') return null;
  const val = entry.contractData.val;
  if (val.type !== 'scvMap' || !val.map) return null;
  for (const item of val.map) {
    if (item.key.type !== 'scvSymbol' || item.key.sym.toString() !== 'note_key') continue;
    if (item.val.type !== 'scvBytes') return null;
    const raw = item.val.bytes as unknown as { value?: Uint8Array } | Uint8Array;
    const bytes = raw instanceof Uint8Array ? raw : raw.value;
    if (!bytes || bytes.length !== 32) return null;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return NOTE_KEY.test(hex) ? hex : null;
  }
  return null;
}

export async function fetchAstrymRegistryNoteKey(account: string): Promise<string> {
  const snap = getNymRuntimeController().getSnapshot();
  if (snap.mode !== 'nym' || !snap.connected) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: registry lookup requires Nym');
  }
  const response = await getNymRuntimeController().getStellarFetch()(STELLAR_SOROBAN_TESTNET_RPC, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getLedgerEntries',
      params: { keys: [astrymRegistryLedgerKey(account)] },
    }),
  });
  if (!response.ok) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: registry lookup failed');
  }
  const payload = await response.json() as {
    result?: { entries?: Array<{ key?: string; xdr?: string }> };
    error?: unknown;
  };
  if (payload.error) {
    throw new Error('SPP_POOL_ECONOMICS_NOT_VERIFIED: account is not registered');
  }
  return noteKeyFromRegistryLookup(account, payload.result?.entries);
}

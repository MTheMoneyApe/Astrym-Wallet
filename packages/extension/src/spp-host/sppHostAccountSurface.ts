import type { SppHostAccountQueryRequest } from '../shared/sppHostBridge.js';
/**
 * Account-level SPP surface retained next to the write pool:
 * registration status, recipient lookup, private balance / notes.
 *
 * registerPublicKeys broadcasts — gated by sppBroadcastGate (default OFF).
 */

import type { Client } from './sppSdkTypes.js';
import { assertSppTestnetBroadcastAuthorized } from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { Networks } from '@stellar/stellar-sdk';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { SPP_CONTRACT_CONFIG_KEY } from '../shared/sppPrepareStatus.js';
import {
  getDefaultSppDeploymentConfig,
  isPinnedSppTestnetConfig,
  isTestnetPassphrase,
  resolveStoredSppContractConfig,
} from '../shared/sppDeploymentConfig.js';
import { runWithSppHostFeeScope } from './sppHostFeeScope.js';
import { withSppHostNymFetchProxy } from './sppHostNymFetchProxy.js';

type SdkAccount = {
  derivePrivacyKeys(): Promise<unknown>;
  registerPublicKeys(): Promise<string>;
  privacyKeys(): Promise<{ notePublicKey: string; encryptionPublicKey: string }>;
  userNotes(limit: number): Promise<Array<{ id: string; amount: string; spent: boolean }>>;
  pool(opts: { poolContract: string }): Promise<{
    fee(): Promise<bigint>;
    maxSpend(): Promise<bigint>;
    balance(): Promise<bigint>;
    notes(): Promise<unknown[]>;
  }>;
};

export type SppHostAccountSnapshot = {
  userAddress: string;
  poolContract: string;
  registered: boolean | null;
  registrationMismatch?: boolean;
  registrationKeys?: { noteKeyHex: string; encryptionKeyHex: string } | undefined;
  privateBalanceStroops: string | null;
  poolFeeStroops: string | null;
  maxSpendStroops: string | null;
  noteCount: number | null;
};

export type SppRecipientLookupResult = {
  address: string;
  found: boolean;
  registryFullySynced: boolean | null;
  networkTipLedger: number | null;
  noteKeyPresent: boolean;
  encryptionKeyPresent: boolean;
};

let boundClient: Client | null = null;
let boundAccount: SdkAccount | null = null;
let boundUserAddress: string | null = null;
let boundPoolContract: string | null = null;
let boundRpcUrl: string | null = null;
let boundNetworkPassphrase: string | null = null;

export function bindSppHostAccountSurface(input: {
  client: Client;
  account: SdkAccount;
  userAddress: string;
  poolContract: string;
  rpcUrl: string;
  networkPassphrase: string;
}): void {
  boundClient = input.client;
  boundAccount = input.account;
  boundUserAddress = input.userAddress;
  boundPoolContract = input.poolContract;
  boundRpcUrl = input.rpcUrl;
  boundNetworkPassphrase = input.networkPassphrase;
}

export function clearSppHostAccountSurface(): void {
  boundClient = null;
  boundAccount = null;
  boundUserAddress = null;
  boundPoolContract = null;
  boundRpcUrl = null;
  boundNetworkPassphrase = null;
}

export function getSppHostAccountBinding(): {
  ready: boolean;
  userAddress: string | null;
  poolContract: string | null;
} {
  return {
    ready: Boolean(boundAccount && boundClient && boundPoolContract && boundRpcUrl),
    userAddress: boundUserAddress,
    poolContract: boundPoolContract,
  };
}

async function requireBound(): Promise<{
  client: Client;
  account: SdkAccount;
  userAddress: string;
  poolContract: string;
  rpcUrl: string;
  networkPassphrase: string;
}> {
  if (
    !boundClient ||
    !boundAccount ||
    !boundUserAddress ||
    !boundPoolContract ||
    !boundRpcUrl ||
    !boundNetworkPassphrase
  ) {
    throw new Error('SPP account surface not bound (write pool / Client missing).');
  }
  if (!isTestnetPassphrase(boundNetworkPassphrase)) {
    throw new Error('SPP account surface is Testnet-only (fail-closed).');
  }
  return {
    client: boundClient,
    account: boundAccount,
    userAddress: boundUserAddress,
    poolContract: boundPoolContract,
    rpcUrl: boundRpcUrl,
    networkPassphrase: boundNetworkPassphrase,
  };
}

async function resolveBoundRegistryContractId(): Promise<string> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return getDefaultSppDeploymentConfig().publicKeyRegistry;
  }
  const raw = await chrome.storage.local.get(SPP_CONTRACT_CONFIG_KEY);
  const config = resolveStoredSppContractConfig(raw[SPP_CONTRACT_CONFIG_KEY] ?? null);
  if (
    !config ||
    !isPinnedSppTestnetConfig(config) ||
    !isTestnetPassphrase(config.networkPassphrase)
  ) {
    throw new Error('SPP registry config is not a pinned Testnet deployment (fail-closed).');
  }
  return config.public_key_registry;
}

export async function syncSppHostAccountIndexer(): Promise<void> {
  const { client, rpcUrl } = await requireBound();
  await withSppHostNymFetchProxy(rpcUrl, async () => {
    await client.sync();
  });
}

function keyHex(value: unknown): string | null {
  if (typeof value !== 'string' || !/^(?:0x)?[0-9a-f]{64}$/i.test(value)) return null;
  const key = value.replace(/^0x/i, '').toLowerCase();
  return /^0+$/.test(key) ? null : key;
}

type RegistryEntry = { address: string; noteKey: string; encryptionKey: string };

export function checkSppRegistration(
  address: string,
  lookup: { registryFullySynced: boolean; entry?: RegistryEntry | null | undefined },
  keys: { notePublicKey: string; encryptionPublicKey: string },
): 'verified' | 'missing' | 'mismatch' | 'unknown' {
  if (lookup.registryFullySynced !== true) return 'unknown';
  const entry = lookup.entry;
  if (!entry) return 'missing';
  if (entry.address !== address) return 'unknown';
  const note = keyHex(keys.notePublicKey);
  const enc = keyHex(keys.encryptionPublicKey);
  const remoteNote = keyHex(entry.noteKey);
  const remoteEnc = keyHex(entry.encryptionKey);
  if (!note || !enc || !remoteNote || !remoteEnc) return 'unknown';
  return note === remoteNote && enc === remoteEnc ? 'verified' : 'mismatch';
}

export async function readSppHostAccountSnapshot(): Promise<SppHostAccountSnapshot> {
  const { client, account, userAddress, poolContract, rpcUrl, networkPassphrase } = await requireBound();
  if (networkPassphrase !== Networks.TESTNET) throw new Error('SPP requires Testnet');
  return withSppHostNymFetchProxy(rpcUrl, async () => {
    let registered: boolean | null = null;
    let registrationMismatch = false;
    let registrationKeys: SppHostAccountSnapshot['registrationKeys'];
    let privateBalanceStroops: string | null = null;
    let poolFeeStroops: string | null = null;
    let maxSpendStroops: string | null = null;
    let noteCount: number | null = null;
    try {
      // isRegistered() checks presence only. Match both local keys against the
      // fully indexed entry before displaying a positive registration status.
      const keys = await account.privacyKeys();
      const lookup = await client.recipientLookup(userAddress);
      const state = checkSppRegistration(userAddress, lookup, keys);
      registered = state === 'verified' ? true : state === 'missing' ? false : null;
      registrationMismatch = state === 'mismatch';
      const noteKeyHex = keyHex(keys.notePublicKey);
      const encryptionKeyHex = keyHex(keys.encryptionPublicKey);
      if (state === 'missing' && noteKeyHex && encryptionKeyHex && noteKeyHex !== encryptionKeyHex) {
        registrationKeys = { noteKeyHex, encryptionKeyHex };
      }
    } catch {
      registered = null;
    }
    try {
      const pool = await account.pool({ poolContract });
      const bal = await pool.balance();
      privateBalanceStroops = bal.toString();
      // Fee per step and spendable amount are estimates, never signing evidence.
      try {
        poolFeeStroops = (await pool.fee()).toString();
        maxSpendStroops = (await pool.maxSpend()).toString();
      } catch {
        // Keep the balance available when pricing is unavailable.
      }
      const notes = await pool.notes();
      noteCount = Array.isArray(notes) ? notes.length : null;
    } catch {
      privateBalanceStroops = null;
      noteCount = null;
    }
    if (client !== boundClient || account !== boundAccount || userAddress !== boundUserAddress ||
        poolContract !== boundPoolContract || rpcUrl !== boundRpcUrl) {
      throw new Error('SPP account changed during registry check');
    }
    return {
      userAddress,
      poolContract,
      registered,
      registrationMismatch,
      ...(registrationKeys ? { registrationKeys } : {}),
      privateBalanceStroops,
      poolFeeStroops,
      maxSpendStroops,
      noteCount,
    };
  });
}

/** Note public keys used to open payment outputs. Hex is lowercase, no 0x prefix. */
export async function readSppHostOpeningKeys(recipient: string | null): Promise<{
  ownNoteKeyHex: string;
  recipientNoteKeyHex: string;
}> {
  const { client, account, userAddress, rpcUrl } = await requireBound();
  return withSppHostNymFetchProxy(rpcUrl, async () => {
    const keys = await account.privacyKeys();
    const ownNoteKeyHex = keyHex(keys.notePublicKey);
    if (!ownNoteKeyHex) throw new Error('SPP note public key is missing');
    if (!recipient || recipient === userAddress) {
      return { ownNoteKeyHex, recipientNoteKeyHex: ownNoteKeyHex };
    }
    await client.sync();
    const lookup = await client.recipientLookup(recipient);
    const recipientNoteKeyHex = lookup?.entry && lookup.entry.address === recipient
      ? keyHex(lookup.entry.noteKey)
      : null;
    if (!recipientNoteKeyHex) throw new Error('SPP recipient note key is missing');
    return { ownNoteKeyHex, recipientNoteKeyHex };
  });
}

export async function lookupSppRecipient(address: string): Promise<SppRecipientLookupResult> {
  const trimmed = address.trim();
  const { client, rpcUrl } = await requireBound();
  return withSppHostNymFetchProxy(rpcUrl, async () => {
    await client.sync();
    const lookup = await client.recipientLookup(trimmed);
    const entry = lookup?.entry;
    return {
      address: trimmed,
      found: Boolean(entry && entry.address === trimmed),
      registryFullySynced:
        typeof lookup?.registryFullySynced === 'boolean' ? lookup.registryFullySynced : null,
      networkTipLedger:
        typeof lookup?.networkTipLedger === 'number' ? lookup.networkTipLedger : null,
      noteKeyPresent: Boolean(entry && entry.address === trimmed && keyHex(entry.noteKey)),
      encryptionKeyPresent: Boolean(entry && entry.address === trimmed && keyHex(entry.encryptionKey)),
    };
  });
}

/**
 * On-chain public-key registration. Broadcasts — blocked until broadcast gate opens.
 */
export async function registerSppHostPublicKeys(registration?: SppHostAccountQueryRequest['payload']['registration']): Promise<{ txHash: string }> {
  const { account, userAddress, poolContract, rpcUrl } = await requireBound();
  const allowedContractId = await resolveBoundRegistryContractId();
  const maxFeeStroops = maxFeeStroopsForOperation('register_public_keys');
  if (registration) {
    const keys = await account.privacyKeys();
    if (account !== boundAccount || boundNetworkPassphrase !== Networks.TESTNET ||
        registration.address !== userAddress || registration.registry !== allowedContractId ||
        Date.now() >= registration.expiresAtMs || keyHex(keys.notePublicKey) !== registration.noteKeyHex ||
        keyHex(keys.encryptionPublicKey) !== registration.encryptionKeyHex) {
      throw new Error('Registration session or keys changed');
    }
    // A worker-scoped receipt is still mandatory at every signing and RPC boundary.
  } else assertSppTestnetBroadcastAuthorized({
    network: 'testnet',
    operation: 'register_public_keys',
    poolContract,
    amountXlm: null,
    amountStroops: null,
    senderAddress: userAddress,
    recipientAddress: null,
    feeNote: 'Registry registration fee set by SDK/Soroban at submit; capped by maxFeeStroops.',
    maxFeeStroops,
    rpcUrl,
    transport: 'nym',
    preparedAt: new Date().toISOString(),
  });
  return runWithSppHostFeeScope(
    {
      operation: 'register_public_keys',
      approvedMaxFeeStroops: maxFeeStroops,
      minResourceFeeStroops: null,
      allowedContractId,
      networkPassphrase: Networks.TESTNET,
    },
    () => withSppHostNymFetchProxy(rpcUrl, async () => {
      const txHash = await account.registerPublicKeys();
      if (!txHash || typeof txHash !== 'string') {
        throw new Error('registerPublicKeys returned no hash (fail-closed).');
      }
      return { txHash };
    }),
  );
}

/**
 * Host-side auto-prepare: probe + WASM + real circuitLock + verified ContractConfig
 * (defaults to pinned Astrym Testnet) + proving-key probe + optional write pool.
 * Never marks ready without a verified write_pool_ready registration.
 * Never invents deployments, bootnodes, or labPlaceholder configs.
 * Nym mode stays fail-closed (no clearnet fallback).
 */

import {
  SPP_AUTO_PREPARE_INTENT_KEY,
  SPP_BOOTNODE_URL_KEY,
  SPP_CONTRACT_CONFIG_KEY,
  SPP_POOL_CONTRACT_KEY,
  SPP_PREPARE_STATUS_KEY,
  createIdleSppPrepareStatus,
  type SppAutoPrepareIntent,
  type SppPrepareStatus,
} from '../shared/sppPrepareStatus.js';
import { sppStatus } from '../shared/sppStatusText.js';
import type { SppHostController } from './hostController.js';
import { getSppHostWritePoolStatus } from './sppHostWritePool.js';
import { STELLAR_SOROBAN_TESTNET_RPC } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import {
  findEnabledPoolContract,
  type SppContractConfigInput,
} from '@solanym/wallet-core/src/stellar/spp/sppContractConfig.js';
import { classifySppDeploymentOwnership } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import {
  ASTRYM_TESTNET_DEFAULT_BOOTNODE_URL,
  getDefaultSppDeploymentConfig,
  inferSppDeploymentTargetFromConfig,
  isPinnedSppTestnetConfig,
  isTestnetPassphrase,
  resolveSppXlmPoolForConfig,
  resolveStoredSppContractConfig,
  validateSppBootnodeUrl,
} from '../shared/sppDeploymentConfig.js';
import {
  loadCircuitLockFromBaseUrl,
  probeSppProvingKeys,
  type SppCircuitLock,
} from '@solanym/wallet-core/src/stellar/spp/sppProvingKeys.js';

function prepareFailureMessage(cause: unknown): string {
  const code = typeof cause === 'object' && cause !== null && 'code' in cause
    ? (cause as { code?: unknown }).code
    : undefined;
  const raw = cause instanceof Error ? cause.message : typeof cause === 'string' ? cause : '';
  if (code === 'unlock-cancelled' || /storage unlock cancelled/i.test(raw)) {
    return sppStatus('UNLOCK_CANCELLED');
  }
  if (/SPPMSG:WEB_ORIGIN|storage unlock is restricted to the exact/i.test(raw)) return sppStatus('WEB_ORIGIN');
  if (/SPPMSG:BRIDGE_UNAVAILABLE/.test(raw)) return sppStatus('BRIDGE_UNAVAILABLE');
  if (/requires Web Locks/.test(raw)) return sppStatus('LOCKS_REQUIRED');
  if (/Switch to the Stellar account originally used/.test(raw)) return sppStatus('STORAGE_OWNER');
  if (/SPP registry sync failed/.test(raw)) return sppStatus('REGISTRY_SYNC_FAILED');
  if (raw.startsWith('SPPMSG:')) return raw;
  return sppStatus('SETUP_FAILED');
}

class SppPrepareSupersededError extends Error {
  constructor() {
    super('SPP prepare generation was superseded');
    this.name = 'SppPrepareSupersededError';
  }
}

async function publish(status: SppPrepareStatus): Promise<void> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  // The service-worker-owned intent is the generation lease. An old host must
  // never overwrite a newer prepare status, even if its async work completes late.
  const current = await chrome.storage.local.get([
    SPP_AUTO_PREPARE_INTENT_KEY,
    SPP_PREPARE_STATUS_KEY,
  ]);
  const intent = current[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
  const currentStatus = current[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
  if (
    intent?.autoRun !== true ||
    intent.generation !== status.generation ||
    currentStatus?.generation !== status.generation
  ) {
    throw new SppPrepareSupersededError();
  }
  await chrome.storage.local.set({ [SPP_PREPARE_STATUS_KEY]: status });
}

async function readIntent(): Promise<SppAutoPrepareIntent | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const raw = await chrome.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY);
  const value = raw[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
  if (!value || value.autoRun !== true) return null;
  return value;
}

async function readStoredContractConfig(): Promise<unknown | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const raw = await chrome.storage.local.get(SPP_CONTRACT_CONFIG_KEY);
  return raw[SPP_CONTRACT_CONFIG_KEY] ?? null;
}

async function readStoredBootnodeUrl(): Promise<string | null> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const raw = await chrome.storage.local.get(SPP_BOOTNODE_URL_KEY);
  const value = raw[SPP_BOOTNODE_URL_KEY];
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

async function nymIsActive(): Promise<boolean> {
  try {
    const response = (await chrome.runtime.sendMessage({
      id: crypto.randomUUID(),
      type: 'NYM_STATUS',
      payload: {},
    })) as { payload?: { connected?: boolean; mode?: string } } | undefined;
    return response?.payload?.connected === true && response.payload.mode === 'nym';
  } catch {
    return false;
  }
}

async function resolveActiveStellarAddress(): Promise<string | null> {
  try {
    const active = (await chrome.runtime.sendMessage({
      id: crypto.randomUUID(),
      type: 'GET_ACTIVE_ACCOUNT',
      payload: {},
    })) as { payload?: { status?: string; index?: number | null } } | undefined;
    if (active?.payload?.status !== 'VALID' || active.payload.index == null) return null;
    const accounts = (await chrome.runtime.sendMessage({
      id: crypto.randomUUID(),
      type: 'GET_ACCOUNTS',
      payload: {},
    })) as { payload?: Array<{ index: number; publicKey: string }> } | undefined;
    const account = accounts?.payload?.find((a) => a.index === active.payload!.index);
    return account?.publicKey?.startsWith('G') ? account.publicKey : null;
  } catch {
    return null;
  }
}

function ownershipFields(config: SppContractConfigInput, poolContract: string | null) {
  const info = classifySppDeploymentOwnership({ config, poolContract });
  return {
    deploymentOwnership: info.ownership,
    deploymentLabel: info.label,
  } as const;
}

/**
 * Consume auto-prepare intent once per host load. Safe to call after controller is constructed.
 */
async function runSppHostAutoPrepareForIntent(
  controller: SppHostController,
  intent: SppAutoPrepareIntent,
): Promise<void> {
  const storedStatusRaw = await chrome.storage.local.get(SPP_PREPARE_STATUS_KEY);
  let storedStatus = storedStatusRaw[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
  if (!storedStatus || storedStatus.generation > intent.generation) {
    // The service worker owns the intent key; a stale host never deletes it.
    return;
  }
  // A newer service-worker intent is authoritative. Repair a status overwritten
  // by a late older host before beginning the new generation.
  if (storedStatus.generation < intent.generation) {
    storedStatus = {
      ...createIdleSppPrepareStatus(),
      phase: 'opening_host',
      message: sppStatus('RECOVERING'),
      poolContract: intent.poolContract ?? null,
      generation: intent.generation,
      updatedAt: Date.now(),
    };
    await chrome.storage.local.set({ [SPP_PREPARE_STATUS_KEY]: storedStatus });
  } else if (
    storedStatus.phase === 'idle' ||
    storedStatus.phase === 'failed' ||
    storedStatus.phase === 'ready'
  ) {
    // Terminal/current state remains as a generation record until the worker
    // replaces or removes it. The host never mutates the SW-owned intent key.
    return;
  }

  const storedPool =
    intent.poolContract ??
    (typeof chrome !== 'undefined' && chrome.storage?.local
      ? ((await chrome.storage.local.get(SPP_POOL_CONTRACT_KEY))[SPP_POOL_CONTRACT_KEY] as
          | string
          | undefined)
      : null) ??
    null;

  const base = (
    poolContract: string | null = null,
    ownership?: ReturnType<typeof ownershipFields>,
  ): SppPrepareStatus => ({
    ...createIdleSppPrepareStatus(),
    poolContract:
      poolContract && poolContract.length === 56
        ? poolContract
        : storedPool && storedPool.length === 56
          ? storedPool
          : null,
    generation: intent.generation,
    ...(ownership
      ? {
          deploymentOwnership: ownership.deploymentOwnership,
          deploymentLabel: ownership.deploymentLabel,
        }
      : {}),
  });

  if (!(await nymIsActive())) {
    await publish({
      ...base(),
      phase: 'failed',
      message: sppStatus('NYM_LOST'),
      updatedAt: Date.now(),
    });
    return;
  }

  try {
    await publish({
      ...base(),
      phase: 'probing_assets',
      message: sppStatus('CHECKING_FILES'),
      updatedAt: Date.now(),
    });
    let snap = await controller.probe();
    if (snap.phase !== 'ready') {
      await publish({
        ...base(),
        phase: 'failed',
        message: sppStatus('START_FAILED'),
        updatedAt: Date.now(),
      });
      return;
    }

    snap = await controller.initializeWasm();
    if (snap.wasmPhase !== 'ready') {
      await publish({
        ...base(),
        phase: 'failed',
        message: sppStatus('START_FAILED'),
        updatedAt: Date.now(),
      });
      return;
    }

    const circuitsBaseUrl = snap.assets?.circuitsBaseUrl;
    if (!circuitsBaseUrl) {
      await publish({
        ...base(),
        phase: 'failed',
        message: sppStatus('FILES_MISSING'),
        updatedAt: Date.now(),
      });
      return;
    }

    let circuitLock: SppCircuitLock;
    try {
      circuitLock = await loadCircuitLockFromBaseUrl(circuitsBaseUrl);
    } catch {
      await publish({
        ...base(),
        phase: 'failed',
        message: sppStatus('FILES_MISSING'),
        updatedAt: Date.now(),
      });
      return;
    }

    const proving = await probeSppProvingKeys({ circuitsBaseUrl, lock: circuitLock });
    if (!proving.ok) {
      await publish({
        ...base(),
        phase: 'missing_proving_keys',
        message: sppStatus('FILES_MISSING'),
        updatedAt: Date.now(),
      });
      return;
    }

    await publish({
      ...base(),
      phase: 'assets_ready',
      message: sppStatus('FILES_READY'),
      updatedAt: Date.now(),
    });

    let rawConfig = await readStoredContractConfig();
    let contractConfig: SppContractConfigInput;
    if (!rawConfig) {
      // Default to the pinned Astrym Testnet deployment.
      contractConfig = getDefaultSppDeploymentConfig().contractConfig;
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [SPP_CONTRACT_CONFIG_KEY]: contractConfig });
      }
    } else {
      const pinned = resolveStoredSppContractConfig(rawConfig);
      if (
        !pinned ||
        !isPinnedSppTestnetConfig(pinned) ||
        !isTestnetPassphrase(pinned.networkPassphrase)
      ) {
        await publish({
          ...base(),
          phase: 'missing_configuration',
          message: sppStatus('SETUP_INCOMPLETE'),
          updatedAt: Date.now(),
        });
        return;
      }
      contractConfig = pinned;
    }

    const preferredPool = resolveSppXlmPoolForConfig(contractConfig);
    const ownershipForPreferred = ownershipFields(
      contractConfig,
      storedPool && storedPool.length === 56 ? storedPool : preferredPool,
    );

    const poolContract =
      findEnabledPoolContract(
        contractConfig,
        storedPool && storedPool.length === 56
          ? storedPool
          : preferredPool,
      ) ?? findEnabledPoolContract(contractConfig);

    if (!poolContract) {
      await publish({
        ...base(null, ownershipForPreferred),
        phase: 'awaiting_pool_config',
        message: sppStatus('POOL_MISSING'),
        updatedAt: Date.now(),
      });
      return;
    }

    const ownership = ownershipFields(contractConfig, poolContract);

    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      await chrome.storage.local.set({ [SPP_POOL_CONTRACT_KEY]: poolContract });
    }

    const rpcUrl =
      (typeof contractConfig.rpcUrl === 'string' && contractConfig.rpcUrl.trim()) ||
      STELLAR_SOROBAN_TESTNET_RPC;
    const networkPassphrase = contractConfig.networkPassphrase;
    if (!isTestnetPassphrase(networkPassphrase)) {
      await publish({
        ...base(poolContract, ownership),
        phase: 'failed',
        message: sppStatus('SETUP_INCOMPLETE'),
        updatedAt: Date.now(),
      });
      return;
    }
    const storedBootnodeUrl = await readStoredBootnodeUrl();
    let bootnodeUrl: string | null = null;
    if (storedBootnodeUrl) {
      bootnodeUrl = validateSppBootnodeUrl(storedBootnodeUrl);
      if (!bootnodeUrl) {
        await publish({
          ...base(poolContract, ownership),
          phase: 'failed',
          message: sppStatus('SETUP_INCOMPLETE'),
          updatedAt: Date.now(),
        });
        return;
      }
    } else if (inferSppDeploymentTargetFromConfig(contractConfig) === 'astrym-testnet') {
      bootnodeUrl = validateSppBootnodeUrl(ASTRYM_TESTNET_DEFAULT_BOOTNODE_URL);
    }
    const userAddress = await resolveActiveStellarAddress();
    if (!userAddress) {
      await publish({
        ...base(poolContract, ownership),
        phase: 'failed',
        message: sppStatus('UNLOCK_WALLET'),
        updatedAt: Date.now(),
      });
      return;
    }

    await publish({
      ...base(poolContract, ownership),
      phase: 'initializing_session',
      message: sppStatus('PREPARING'),
      updatedAt: Date.now(),
    });

    const previousSession = controller.snapshot();
    // A failed or merely constructed session owns a signer bound to the old
    // preparation generation. Rebuild it before retrying so the storage
    // unlock permit can only be minted for the current generation.
    if (
      previousSession.sessionBound &&
      (previousSession.sessionState === 'error' || previousSession.sessionState === 'uninitialized')
    ) {
      controller.clearBoundSession();
    }

    if (!controller.snapshot().sessionBound) {
      controller.constructAndAttachUninitializedSession({
        rpcUrl,
        contractConfig,
        circuitLock,
        ...(bootnodeUrl ? { bootnodeUrl } : {}),
        storageUnlock: {
          userAddress,
          prepareGeneration: intent.generation,
        },
      });
    }
    snap = await controller.initializeBoundSessionForNym(true);
    if (snap.sessionState !== 'ready') {
      await publish({
        ...base(poolContract, ownership),
        phase: 'failed',
        message: prepareFailureMessage(snap.sessionConstructError ?? ''),
        updatedAt: Date.now(),
      });
      return;
    }

    await publish({
      ...base(poolContract, ownership),
      phase: 'read_only',
      message: sppStatus('PREPARING_BALANCE'),
      updatedAt: Date.now(),
    });

    await publish({
      ...base(poolContract, ownership),
      phase: 'initializing_write_pool',
      message: sppStatus('PREPARING_BALANCE'),
      updatedAt: Date.now(),
    });
    await controller.initializeWritePoolForNym({
      nymActive: true,
      poolContract,
      userAddress,
      networkPassphrase,
      prepareGeneration: intent.generation,
    });

    const writeStatus = getSppHostWritePoolStatus();
    if (!writeStatus.hasWritePool || writeStatus.poolContract !== poolContract) {
      await publish({
        ...base(poolContract, ownership),
        phase: 'failed',
        message: sppStatus('SETUP_FAILED'),
        updatedAt: Date.now(),
      });
      return;
    }

    await publish({
      ...base(poolContract, ownership),
      phase: 'ready',
      message: sppStatus('READY'),
      updatedAt: Date.now(),
    });
  } catch (cause) {
    if (!(cause instanceof SppPrepareSupersededError)) {
      await publish({
        ...base(),
        phase: 'failed',
        message: prepareFailureMessage(cause),
        updatedAt: Date.now(),
      }).catch((publishCause: unknown) => {
        if (!(publishCause instanceof SppPrepareSupersededError)) throw publishCause;
      });
    }
  }
}

let activePrepareGeneration: number | null = null;
let activePreparePromise: Promise<void> | null = null;

/**
 * Process one host intent at a time. If a newer generation arrives while the
 * previous async run is unwinding, re-read storage and run the latest intent.
 */
export async function runSppHostAutoPrepareIfRequested(
  controller: SppHostController,
): Promise<void> {
  const intent = await readIntent();
  if (!intent) return;
  if (activePrepareGeneration === intent.generation) return;

  if (activePreparePromise) {
    await activePreparePromise.catch(() => undefined);
    const latest = await readIntent();
    if (latest && latest.generation !== intent.generation) {
      return runSppHostAutoPrepareIfRequested(controller);
    }
    return;
  }

  activePrepareGeneration = intent.generation;
  const running = runSppHostAutoPrepareForIntent(controller, intent);
  activePreparePromise = running;
  try {
    await running;
  } finally {
    if (activePreparePromise === running) {
      activePreparePromise = null;
      activePrepareGeneration = null;
    }
    const latest = await readIntent();
    if (latest && latest.generation !== intent.generation) {
      void runSppHostAutoPrepareIfRequested(controller).catch(() => {
        /* host status publisher records non-superseded failures */
      });
    }
  }
}

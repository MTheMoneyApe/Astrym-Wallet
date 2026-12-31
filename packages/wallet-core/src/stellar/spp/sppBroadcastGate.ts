/**
 * Hard gate for Testnet private-payment broadcasts (deposit / transfer / withdraw
 * and on-chain registerPublicKeys). Default OFF until an operator explicitly
 * authorizes a concrete approval packet (accounts, amounts, fees, operation).
 *
 * The pinned Astrym Testnet pool and registry are authorized without that
 * process-local flag. Every other pool, including Nethermind Testnet, stays
 * fail-closed unless the flag is set.
 *
 * Public-network denylist: this gate authorizes Testnet only. Never invent success when the gate refuses.
 */

import {
  ASTRYM_TESTNET_DEPLOYMENT_LEDGER,
  ASTRYM_TESTNET_KDF_DOMAIN,
  ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
  ASTRYM_TESTNET_XLM_POOL_CONTRACT,
} from './nethermind/astrymTestnet.js';

export type SppBroadcastApprovalPacket = {
  network: 'testnet';
  operation: 'deposit' | 'transfer' | 'withdraw' | 'register_public_keys';
  poolContract: string;
  amountXlm: string | null;
  amountStroops: string | null;
  senderAddress: string | null;
  recipientAddress: string | null;
  feeNote: string;
  /** Explicit fee ceiling in stroops; required before any authorized broadcast. */
  maxFeeStroops: string | null;
  rpcUrl: string;
  transport: 'nym';
  preparedAt: string;
};

/** Process-local authorization. Remains false until setSppTestnetBroadcastAuthorized(true). */
let authorized = false;
/** Persisted UI opt-in. Empty storage leaves this false. */
let astrymTestnetPaymentsOptIn = false;
let lastPacket: SppBroadcastApprovalPacket | null = null;
/** Deployment config currently in use. Null until the wallet loads it. */
let activeDeploymentPin: SppAstrymTestnetPinInput | null = null;

export function isSppTestnetBroadcastAuthorized(): boolean {
  return authorized;
}

export type SppAstrymTestnetPinInput = {
  poolContract?: string | null;
  registryContractId?: string | null;
  deploymentLedger?: number | null;
  kdfDomain?: string | null;
};

/** Record the deployment config the wallet is actually using. */
export function setSppActiveDeploymentPin(input: SppAstrymTestnetPinInput | null): void {
  activeDeploymentPin = input
    ? {
      poolContract: input.poolContract ?? null,
      registryContractId: input.registryContractId ?? null,
      deploymentLedger: input.deploymentLedger ?? null,
      kdfDomain: input.kdfDomain ?? null,
    }
    : null;
}

function activePinForContract(contractId: string | null | undefined): SppAstrymTestnetPinInput {
  if (
    activeDeploymentPin
    && (
      contractId === activeDeploymentPin.poolContract
      || contractId === activeDeploymentPin.registryContractId
    )
  ) {
    return { ...activeDeploymentPin };
  }
  return { poolContract: contractId ?? null };
}

/** Deployment fields in use when the contract is the active pool or registry. */
export function astrymTestnetPinInputForContract(contractId: string | null | undefined): SppAstrymTestnetPinInput {
  return activePinForContract(contractId);
}

/** Deployment fields in use when the pool is the active pool. */
export function astrymTestnetPinInputForPool(poolContract: string | null | undefined): SppAstrymTestnetPinInput {
  if (!activeDeploymentPin || poolContract !== activeDeploymentPin.poolContract) {
    return { poolContract: poolContract ?? null };
  }
  return { ...activeDeploymentPin };
}

/**
 * True only when the values in use match both the Astrym Testnet pin and the
 * deployment config currently loaded. Ledger and KDF are not filled from constants.
 */
export function isSppAstrymTestnetPinnedTarget(input: SppAstrymTestnetPinInput): boolean {
  if (!activeDeploymentPin) return false;
  return (
    input.poolContract === ASTRYM_TESTNET_XLM_POOL_CONTRACT
    && input.registryContractId === ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY
    && input.deploymentLedger === ASTRYM_TESTNET_DEPLOYMENT_LEDGER
    && input.kdfDomain === ASTRYM_TESTNET_KDF_DOMAIN
    && input.poolContract === activeDeploymentPin.poolContract
    && input.registryContractId === activeDeploymentPin.registryContractId
    && input.deploymentLedger === activeDeploymentPin.deploymentLedger
    && input.kdfDomain === activeDeploymentPin.kdfDomain
  );
}

export function isSppAstrymTestnetPaymentsOptedIn(): boolean {
  return astrymTestnetPaymentsOptIn;
}

export function setSppAstrymTestnetPaymentsOptIn(value: boolean): void {
  astrymTestnetPaymentsOptIn = value === true;
}

/**
 * Process-local authorization, or an opted-in pinned Astrym Testnet deployment.
 * Empty storage and Nethermind stay closed while the flags are off.
 */
export function isSppBroadcastOpenForTarget(input: SppAstrymTestnetPinInput): boolean {
  return authorized || (astrymTestnetPaymentsOptIn && isSppAstrymTestnetPinnedTarget(input));
}

export function setSppTestnetBroadcastAuthorized(value: boolean): void {
  authorized = value === true;
}

export function rememberSppBroadcastApprovalPacket(
  packet: SppBroadcastApprovalPacket,
): SppBroadcastApprovalPacket {
  lastPacket = packet;
  return packet;
}

export function getLastSppBroadcastApprovalPacket(): SppBroadcastApprovalPacket | null {
  return lastPacket;
}

export function assertSppTestnetBroadcastAuthorized(
  packet: SppBroadcastApprovalPacket,
): void {
  rememberSppBroadcastApprovalPacket(packet);
  if (!isSppBroadcastOpenForTarget(astrymTestnetPinInputForPool(packet.poolContract))) {
    throw new Error(
      [
        'SPP_BROADCAST_AWAITING_APPROVAL:',
        `operation=${packet.operation}`,
        `pool=${packet.poolContract}`,
        `amountXlm=${packet.amountXlm ?? 'n/a'}`,
        `amountStroops=${packet.amountStroops ?? 'n/a'}`,
        `sender=${packet.senderAddress ?? 'n/a'}`,
        `recipient=${packet.recipientAddress ?? 'n/a'}`,
        `feeNote=${packet.feeNote}`,
        `maxFeeStroops=${packet.maxFeeStroops ?? 'n/a'}`,
        `rpc=${packet.rpcUrl}`,
        'transport=nym',
        'No Testnet broadcast until explicit operator approval.',
      ].join(' '),
    );
  }
}

/** Test helper — resets gate + remembered packet. */
export function resetSppBroadcastGateForTests(): void {
  authorized = false;
  astrymTestnetPaymentsOptIn = false;
  lastPacket = null;
  activeDeploymentPin = {
    poolContract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
    registryContractId: ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
    deploymentLedger: ASTRYM_TESTNET_DEPLOYMENT_LEDGER,
    kdfDomain: ASTRYM_TESTNET_KDF_DOMAIN,
  };
}

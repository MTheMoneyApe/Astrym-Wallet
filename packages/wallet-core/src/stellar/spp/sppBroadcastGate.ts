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

export function isSppTestnetBroadcastAuthorized(): boolean {
  return authorized;
}

export type SppAstrymTestnetPinInput = {
  poolContract?: string | null;
  registryContractId?: string | null;
  deploymentLedger?: number | null;
  kdfDomain?: string | null;
};

/** Fill the pinned Astrym Testnet deployment fields when the contract is the pool or registry. */
export function astrymTestnetPinInputForContract(contractId: string | null | undefined): SppAstrymTestnetPinInput {
  if (
    contractId === ASTRYM_TESTNET_XLM_POOL_CONTRACT
    || contractId === ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY
  ) {
    return {
      poolContract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
      registryContractId: ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
      deploymentLedger: ASTRYM_TESTNET_DEPLOYMENT_LEDGER,
      kdfDomain: ASTRYM_TESTNET_KDF_DOMAIN,
    };
  }
  return { poolContract: contractId ?? null };
}

/** Fill the pinned Astrym Testnet deployment fields when the pool is the pin. */
export function astrymTestnetPinInputForPool(poolContract: string | null | undefined): SppAstrymTestnetPinInput {
  if (poolContract !== ASTRYM_TESTNET_XLM_POOL_CONTRACT) {
    return { poolContract: poolContract ?? null };
  }
  return {
    poolContract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
    registryContractId: ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
    deploymentLedger: ASTRYM_TESTNET_DEPLOYMENT_LEDGER,
    kdfDomain: ASTRYM_TESTNET_KDF_DOMAIN,
  };
}

/** True only when pool, registry, deployment ledger, and KDF all match the Astrym Testnet pin. */
export function isSppAstrymTestnetPinnedTarget(input: SppAstrymTestnetPinInput): boolean {
  return (
    input.poolContract === ASTRYM_TESTNET_XLM_POOL_CONTRACT
    && input.registryContractId === ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY
    && input.deploymentLedger === ASTRYM_TESTNET_DEPLOYMENT_LEDGER
    && input.kdfDomain === ASTRYM_TESTNET_KDF_DOMAIN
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
}

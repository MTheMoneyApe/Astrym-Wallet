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
let lastPacket: SppBroadcastApprovalPacket | null = null;

export function isSppTestnetBroadcastAuthorized(): boolean {
  return authorized;
}

/** True only for the pinned Astrym Testnet pool or public-key registry. */
export function isSppAstrymTestnetPinnedTarget(input: {
  poolContract?: string | null;
  registryContractId?: string | null;
}): boolean {
  return (
    input.poolContract === ASTRYM_TESTNET_XLM_POOL_CONTRACT
    || input.registryContractId === ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY
  );
}

/**
 * Process-local authorization, or the pinned Astrym Testnet target.
 * Nethermind and unknown contracts stay closed while the flag is off.
 */
export function isSppBroadcastOpenForTarget(input: {
  poolContract?: string | null;
  registryContractId?: string | null;
}): boolean {
  return authorized || isSppAstrymTestnetPinnedTarget(input);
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
  if (!isSppBroadcastOpenForTarget({ poolContract: packet.poolContract })) {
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
  lastPacket = null;
}

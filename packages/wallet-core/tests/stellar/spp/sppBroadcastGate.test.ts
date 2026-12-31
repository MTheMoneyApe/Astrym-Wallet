import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertSppTestnetBroadcastAuthorized,
  getLastSppBroadcastApprovalPacket,
  astrymTestnetPinInputForPool,
  isSppBroadcastOpenForTarget,
  isSppTestnetBroadcastAuthorized,
  resetSppBroadcastGateForTests,
  setSppActiveDeploymentPin,
  setSppAstrymTestnetPaymentsOptIn,
  setSppTestnetBroadcastAuthorized,
} from '../../../src/stellar/spp/sppBroadcastGate.js';
import {
  ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
  ASTRYM_TESTNET_XLM_POOL_CONTRACT,
} from '../../../src/stellar/spp/nethermind/astrymTestnet.js';
import { NETHERMIND_PUBLIC_XLM_POOL_CONTRACT } from '../../../src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import { assertSppTestnetPaymentAmountBound } from '../../../src/stellar/spp/sppFeePolicy.js';

beforeEach(() => {
  resetSppBroadcastGateForTests();
});

afterEach(() => {
  resetSppBroadcastGateForTests();
});

describe('sppBroadcastGate', () => {
  it('defaults to refusing Testnet broadcasts and remembers the approval packet', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(() =>
      assertSppTestnetBroadcastAuthorized({
        network: 'testnet',
        operation: 'deposit',
        poolContract: 'C'.padEnd(56, 'A'),
        amountXlm: '1.0000000',
        amountStroops: '10000000',
        senderAddress: 'G'.padEnd(56, 'A'),
        recipientAddress: null,
        feeNote: 'sdk',
        maxFeeStroops: '15000000',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        transport: 'nym',
        preparedAt: '2026-11-04T00:00:00.000Z',
      }),
    ).toThrow(/SPP_BROADCAST_AWAITING_APPROVAL/);
    expect(getLastSppBroadcastApprovalPacket()?.operation).toBe('deposit');
    expect(getLastSppBroadcastApprovalPacket()?.maxFeeStroops).toBe('15000000');
  });

  it('allows broadcast only after explicit authorization', () => {
    setSppTestnetBroadcastAuthorized(true);
    expect(() =>
      assertSppTestnetBroadcastAuthorized({
        network: 'testnet',
        operation: 'transfer',
        poolContract: 'C'.padEnd(56, 'B'),
        amountXlm: '0.5000000',
        amountStroops: '5000000',
        senderAddress: 'G'.padEnd(56, 'A'),
        recipientAddress: 'G'.padEnd(56, 'B'),
        feeNote: 'sdk',
        maxFeeStroops: '15000000',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        transport: 'nym',
        preparedAt: '2026-11-04T00:00:00.000Z',
      }),
    ).not.toThrow();
  });

  it('authorizes the pinned Astrym Testnet pool while the process-local flag stays off', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(isSppBroadcastOpenForTarget(astrymTestnetPinInputForPool(ASTRYM_TESTNET_XLM_POOL_CONTRACT))).toBe(false);
    setSppAstrymTestnetPaymentsOptIn(true);
    expect(isSppBroadcastOpenForTarget(astrymTestnetPinInputForPool(ASTRYM_TESTNET_XLM_POOL_CONTRACT))).toBe(true);
    expect(isSppBroadcastOpenForTarget({
      poolContract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
      registryContractId: ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
      deploymentLedger: 6364732,
      kdfDomain: 'Astrym',
    })).toBe(true);
    expect(() =>
      assertSppTestnetBroadcastAuthorized({
        network: 'testnet',
        operation: 'deposit',
        poolContract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
        amountXlm: '1.0000000',
        amountStroops: '10000000',
        senderAddress: 'G'.padEnd(56, 'A'),
        recipientAddress: null,
        feeNote: 'sdk',
        maxFeeStroops: '15000000',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        transport: 'nym',
        preparedAt: '2026-12-31T00:00:00.000Z',
      }),
    ).not.toThrow();
  });

  it('refuses the pinned pool when the deployment config in use has a different ledger', () => {
    setSppAstrymTestnetPaymentsOptIn(true);
    setSppActiveDeploymentPin({
      poolContract: ASTRYM_TESTNET_XLM_POOL_CONTRACT,
      registryContractId: ASTRYM_TESTNET_PUBLIC_KEY_REGISTRY,
      deploymentLedger: 1,
      kdfDomain: 'Astrym',
    });
    expect(isSppBroadcastOpenForTarget(astrymTestnetPinInputForPool(ASTRYM_TESTNET_XLM_POOL_CONTRACT))).toBe(false);
  });

  it('keeps Nethermind and unknown pools fail-closed while the process-local flag stays off', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(isSppBroadcastOpenForTarget({ poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT })).toBe(false);
    expect(isSppBroadcastOpenForTarget({ poolContract: 'CUNKNOWNPOOLCONTRACTID000000000000000000000000000000001' })).toBe(false);
    expect(() =>
      assertSppTestnetBroadcastAuthorized({
        network: 'testnet',
        operation: 'deposit',
        poolContract: 'CUNKNOWNPOOLCONTRACTID000000000000000000000000000000001',
        amountXlm: '1.0000000',
        amountStroops: '10000000',
        senderAddress: 'G'.padEnd(56, 'A'),
        recipientAddress: null,
        feeNote: 'sdk',
        maxFeeStroops: '15000000',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        transport: 'nym',
        preparedAt: '2026-12-31T00:00:00.000Z',
      }),
    ).toThrow(/SPP_BROADCAST_AWAITING_APPROVAL/);
    expect(() =>
      assertSppTestnetBroadcastAuthorized({
        network: 'testnet',
        operation: 'withdraw',
        poolContract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
        amountXlm: '1.0000000',
        amountStroops: '10000000',
        senderAddress: 'G'.padEnd(56, 'A'),
        recipientAddress: 'G'.padEnd(56, 'B'),
        feeNote: 'sdk',
        maxFeeStroops: '15000000',
        rpcUrl: 'https://soroban-testnet.stellar.org',
        transport: 'nym',
        preparedAt: '2026-12-31T00:00:00.000Z',
      }),
    ).toThrow(/SPP_BROADCAST_AWAITING_APPROVAL/);
  });

  it('rejects Astrym Testnet payment amounts above the 10 XLM ceiling', () => {
    expect(() => assertSppTestnetPaymentAmountBound('deposit', '99000000')).not.toThrow();
    expect(() => assertSppTestnetPaymentAmountBound('deposit', '100000000')).toThrow(/SPP_AMOUNT_BOUND/);
    expect(() => assertSppTestnetPaymentAmountBound('transfer', '100000001')).toThrow(/SPP_AMOUNT_BOUND/);
    expect(() => assertSppTestnetPaymentAmountBound('withdraw', '0')).toThrow(/SPP_AMOUNT_BOUND/);
  });
});

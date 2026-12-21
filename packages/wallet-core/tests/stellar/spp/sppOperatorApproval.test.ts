/**
 * E3 Testnet-only per-tx operator approvals. No network, no secrets, no broadcast.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Networks } from '@stellar/stellar-sdk';
import { maxFeeStroopsForOperation } from '../../../src/stellar/spp/sppFeePolicy.js';
import {
  consumeSppOperatorApproval,
  mintSppOperatorApproval,
  resetSppOperatorApprovalsForTests,
  revokeSppOperatorApprovals,
  sppOperatorApprovalCount,
  sppOperatorApprovalEpoch,
  verifySppOperatorApproval,
  SPP_OPERATOR_APPROVAL_TTL_MS,
  type SppOperatorApprovalBinding,
} from '../../../src/stellar/spp/sppOperatorApproval.js';
import {
  isSppTestnetBroadcastAuthorized,
  resetSppBroadcastGateForTests,
  setSppTestnetBroadcastAuthorized,
} from '../../../src/stellar/spp/sppBroadcastGate.js';
import { sppPaymentIdentityChecksEnabled } from '../../../src/stellar/spp/sppPaymentIdentityChecks.js';
import { resetSppPaymentApprovalsForTests } from '../../../src/stellar/spp/sppPaymentApproval.js';

const ACCOUNT = 'GDRXE2BQUC3AZNPVFSCEZ76NJ3WWL25FYFK6RGZGIEKWE4SOOHSUJUJ6';
const OTHER = 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H';
const REGISTRY = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
const NOTE = 'ab'.repeat(32);
const ENC = 'cd'.repeat(32);

function registerBinding(
  overrides: Partial<SppOperatorApprovalBinding> = {},
): SppOperatorApprovalBinding {
  return {
    action: 'register_public_keys',
    account: ACCOUNT,
    networkPassphrase: Networks.TESTNET,
    generation: 7,
    registryContractId: REGISTRY,
    poolContractId: null,
    amountStroops: null,
    recipient: null,
    maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
    paymentApprovalId: null,
    economicsDigestHex: null,
    registerNoteKeyHex: NOTE,
    registerEncryptionKeyHex: ENC,
    ...overrides,
  };
}

describe('SPP E3 operator approvals', () => {
  beforeEach(() => {
    resetSppOperatorApprovalsForTests();
    resetSppPaymentApprovalsForTests();
    resetSppBroadcastGateForTests();
  });
  afterEach(() => {
    resetSppOperatorApprovalsForTests();
    resetSppPaymentApprovalsForTests();
    resetSppBroadcastGateForTests();
  });

  it('mints, verifies, and consumes a register_public_keys approval once', () => {
    const binding = registerBinding();
    const id = mintSppOperatorApproval(binding);
    const verified = verifySppOperatorApproval(id, binding);
    expect(verified.consumed).toBe(false);
    expect(verified.challengeHex).toMatch(/^[0-9a-f]{64}$/);
    const consumed = consumeSppOperatorApproval(id, binding);
    expect(consumed.consumed).toBe(true);
    expect(() => consumeSppOperatorApproval(id, binding)).toThrow(/already used/);
    expect(() => verifySppOperatorApproval(id, binding)).toThrow(/already used/);
  });

  it('rejects expiry, replay, and wrong action, account, or network', () => {
    const binding = registerBinding();
    const mintedAt = 1_000_000;
    const id = mintSppOperatorApproval(binding, mintedAt);
    expect(() => verifySppOperatorApproval(id, binding, mintedAt + SPP_OPERATOR_APPROVAL_TTL_MS))
      .toThrow(/expired|not found/);

    const live = mintSppOperatorApproval(binding, mintedAt);
    expect(() => verifySppOperatorApproval(live, registerBinding({ account: OTHER }), mintedAt))
      .toThrow(/does not match/);
    expect(() => verifySppOperatorApproval(
      live,
      registerBinding({ action: 'transfer', paymentApprovalId: '11111111-1111-4111-8111-111111111111' }),
      mintedAt,
    )).toThrow(/E2 payment approval|does not match|registration keys/);
    expect(() => verifySppOperatorApproval(
      live,
      registerBinding({ networkPassphrase: Networks.PUBLIC }),
      mintedAt,
    )).toThrow(/Testnet-only|Mainnet/);
    expect(verifySppOperatorApproval(live, binding, mintedAt).consumed).toBe(false);
  });

  it('hard-rejects Mainnet even with a valid-looking approval or any flag combination', () => {
    expect(() => mintSppOperatorApproval(registerBinding({ networkPassphrase: Networks.PUBLIC })))
      .toThrow(/Testnet-only|Mainnet/);
    expect(() => mintSppOperatorApproval(registerBinding({
      networkPassphrase: 'Public Global Stellar Network ; September 2015',
    }))).toThrow(/Testnet-only|Mainnet/);
    setSppTestnetBroadcastAuthorized(true);
    expect(() => mintSppOperatorApproval(registerBinding({ networkPassphrase: Networks.PUBLIC })))
      .toThrow(/Testnet-only|Mainnet/);
    setSppTestnetBroadcastAuthorized(false);
    expect(sppOperatorApprovalCount()).toBe(0);

    const id = mintSppOperatorApproval(registerBinding());
    expect(() => consumeSppOperatorApproval(
      id,
      registerBinding({ networkPassphrase: Networks.PUBLIC }),
    )).toThrow(/Testnet-only|Mainnet/);
    expect(verifySppOperatorApproval(id, registerBinding()).consumed).toBe(false);
  });

  it('refuses a payment operator approval without a live E2 approval', () => {
    expect(() => mintSppOperatorApproval({
      action: 'transfer',
      account: ACCOUNT,
      networkPassphrase: Networks.TESTNET,
      generation: 7,
      registryContractId: null,
      poolContractId: 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW',
      amountStroops: '25',
      recipient: OTHER,
      maxFeeStroops: maxFeeStroopsForOperation('transfer'),
      paymentApprovalId: '11111111-1111-4111-8111-111111111111',
      economicsDigestHex: '11'.repeat(32),
      registerNoteKeyHex: null,
      registerEncryptionKeyHex: null,
    })).toThrow(/E2 payment approval/);
    expect(sppOperatorApprovalCount()).toBe(0);
  });

  it('revokes pending approvals and rejects an in-flight mint from a stale epoch', () => {
    const binding = registerBinding();
    const started = sppOperatorApprovalEpoch();
    mintSppOperatorApproval(binding);
    expect(sppOperatorApprovalCount()).toBe(1);
    expect(revokeSppOperatorApprovals()).toBe(1);
    expect(sppOperatorApprovalCount()).toBe(0);
    expect(() => mintSppOperatorApproval(binding, Date.now(), started))
      .toThrow(/revoked before mint/);
  });

  it('keeps broadcast and identity gates off by default', () => {
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
    mintSppOperatorApproval(registerBinding());
    expect(isSppTestnetBroadcastAuthorized()).toBe(false);
    expect(sppPaymentIdentityChecksEnabled()).toBe(false);
  });
});

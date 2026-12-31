/**
 * Internal E2 payment-approval path.
 *
 * Trusted wallet UI may mint, verify, and consume a session-bound approval
 * after E1 economics pass. This path never signs, broadcasts, or opens
 * Testnet/Mainnet execution gates.
 */

import { Networks } from '@stellar/stellar-sdk';
import browser from 'webextension-polyfill';
import {
  consumeSppPaymentApproval,
  mintSppPaymentApproval,
  verifySppPaymentApproval,
  type SppPaymentApprovalPresentation,
  type SppPaymentApprovalSession,
  type SppPaymentApprovalView,
} from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';
import {
  astrymTestnetPinInputForPool,
  isSppAstrymTestnetPinnedTarget,
  isSppTestnetBroadcastAuthorized,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import { assertSppTestnetPaymentAmountBound } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import {
  consumeSppAstrymPaymentConfirmation,
  mintSppAstrymPaymentConfirmation,
  verifySppAstrymPaymentConfirmation,
} from './sppAstrymPaymentConfirmation.js';
import { hydrateSppActiveDeploymentPin } from './sppActiveDeploymentPin.js';
import type { SppSignIntent } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import type { KeyManager } from '@solanym/wallet-core/src/keyManager/KeyManager.js';
import { getNymRuntimeController } from '../nym/NymRuntimeController.js';
import { isSppHostDocumentSender, isTrustedWalletPageUrl } from '../trustedWalletOrigin.js';
import { embeddedRole } from '../../shared/sppEmbeddedTransport.js';
import { stateCoordinator } from '../StateCoordinator.js';
import { resolveActiveStellarAddress } from './sppBoundAccount.js';
import {
  SPP_AUTO_PREPARE_INTENT_KEY,
  SPP_PREPARE_STATUS_KEY,
  type SppAutoPrepareIntent,
  type SppPrepareStatus,
} from '../../shared/sppPrepareStatus.js';
export type SppPaymentApprovalSender = {
  id?: string | undefined;
  url?: string | undefined;
  frameId?: number | undefined;
};

export type SppPaymentApprovalMintRequest = {
  intent: SppSignIntent;
  prepareGeneration: number;
};

function unauthorized(message: string): never {
  throw Object.assign(new Error(message), { name: 'UNAUTHORIZED', code: 'UNAUTHORIZED' });
}

function assertExecutionGatesRemainOff(): void {
  // Minting never authorizes broadcast. The Testnet app gate may be on so the
  // Private Balance UX can request a single-use approval; Mainnet still fails
  // closed later in the payment handler and host.
  if (isSppTestnetBroadcastAuthorized()) {
    unauthorized('SPP execution gates must remain off');
  }
}

function assertVaultReady(): void {
  if (stateCoordinator.state !== 'READY') {
    unauthorized('SPP payment approval requires an unlocked vault');
  }
}

function assertLiveNymConnected(): void {
  const snap = getNymRuntimeController().getSnapshot();
  if (snap.mode !== 'nym' || !snap.connected) {
    unauthorized('SPP payment approval requires a live Nym session');
  }
}

/** Recheck lock and Nym after awaits, immediately before mint/verify/consume. */
function assertLiveApprovalLease(): void {
  assertVaultReady();
  assertLiveNymConnected();
  assertExecutionGatesRemainOff();
}

export function assertTrustedSppPaymentApprovalSender(
  sender: SppPaymentApprovalSender | undefined,
): void {
  if (!sender || sender.id !== browser.runtime.id || !isTrustedWalletPageUrl(sender.url)) {
    unauthorized('SPP payment approval must originate from trusted wallet UI');
  }
  if (sender.frameId !== undefined && sender.frameId !== 0) {
    unauthorized('SPP payment approval cannot originate from a subframe');
  }
  if (embeddedRole(sender) === 'host' || isSppHostDocumentSender(sender)) {
    unauthorized('SPP payment approval cannot originate from the SPP host');
  }
}

async function readLivePaymentSession(
  keyManager: KeyManager,
  prepareGeneration: number,
): Promise<SppPaymentApprovalSession> {
  assertVaultReady();
  assertLiveNymConnected();
  const { address } = await resolveActiveStellarAddress(keyManager);
  const [statusRaw, intentRaw] = await Promise.all([
    browser.storage.local.get(SPP_PREPARE_STATUS_KEY),
    browser.storage.local.get(SPP_AUTO_PREPARE_INTENT_KEY),
  ]);
  const status = statusRaw[SPP_PREPARE_STATUS_KEY] as SppPrepareStatus | undefined;
  const intent = intentRaw[SPP_AUTO_PREPARE_INTENT_KEY] as SppAutoPrepareIntent | undefined;
  if (
    status?.phase !== 'ready'
    || status.generation !== prepareGeneration
    || intent?.autoRun !== true
    || intent.generation !== prepareGeneration
  ) {
    unauthorized('SPP payment approval session expired or disconnected');
  }
  return {
    generation: prepareGeneration,
    account: address,
    networkPassphrase: Networks.TESTNET,
  };
}

function presentationOf(
  intent: SppSignIntent,
  session: SppPaymentApprovalSession,
): SppPaymentApprovalPresentation {
  return { intent, session };
}

export async function mintTrustedSppPaymentApproval(
  request: SppPaymentApprovalMintRequest,
  sender: SppPaymentApprovalSender | undefined,
  keyManager: KeyManager,
  nowMs: number = Date.now(),
): Promise<{ approvalId: string; broadcastAuthorized: false; paymentsAvailable: false }> {
  assertTrustedSppPaymentApprovalSender(sender);
  assertExecutionGatesRemainOff();
  const session = await readLivePaymentSession(keyManager, request.prepareGeneration);
  if (request.intent.account !== session.account) {
    unauthorized('SPP payment approval account does not match the live session');
  }
  assertLiveApprovalLease();
  await hydrateSppActiveDeploymentPin();
  if (
    !request.intent.economics
    && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(request.intent.poolContractId))
  ) {
    if (
      request.intent.operation !== 'deposit'
      && request.intent.operation !== 'transfer'
      && request.intent.operation !== 'withdraw'
    ) {
      unauthorized('SPP payment confirmation is limited to pool payments');
    }
    try {
      assertSppTestnetPaymentAmountBound(request.intent.operation, request.intent.amountStroops);
    } catch (cause) {
      unauthorized(cause instanceof Error ? cause.message : 'SPP_AMOUNT_BOUND');
    }
    return {
      approvalId: mintSppAstrymPaymentConfirmation(request.intent, session, nowMs),
      broadcastAuthorized: false,
      paymentsAvailable: false,
    };
  }
  const approvalId = mintSppPaymentApproval(request.intent, session, nowMs);
  return {
    approvalId,
    broadcastAuthorized: false,
    paymentsAvailable: false,
  };
}

export async function verifyTrustedSppPaymentApproval(
  approvalId: string,
  request: SppPaymentApprovalMintRequest,
  sender: SppPaymentApprovalSender | undefined,
  keyManager: KeyManager,
  nowMs: number = Date.now(),
): Promise<SppPaymentApprovalView> {
  assertTrustedSppPaymentApprovalSender(sender);
  assertExecutionGatesRemainOff();
  const session = await readLivePaymentSession(keyManager, request.prepareGeneration);
  assertLiveApprovalLease();
  await hydrateSppActiveDeploymentPin();
  if (!request.intent.economics && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(request.intent.poolContractId))) {
    verifySppAstrymPaymentConfirmation(approvalId, request.intent, session, nowMs);
    return {
      id: approvalId,
      intent: request.intent,
      session,
      mintedAtMs: nowMs,
      expiresAtMs: nowMs,
      consumed: false,
    };
  }
  return verifySppPaymentApproval(approvalId, presentationOf(request.intent, session), nowMs);
}

export async function consumeTrustedSppPaymentApproval(
  approvalId: string,
  request: SppPaymentApprovalMintRequest,
  sender: SppPaymentApprovalSender | undefined,
  keyManager: KeyManager,
  nowMs: number = Date.now(),
): Promise<SppPaymentApprovalView> {
  assertTrustedSppPaymentApprovalSender(sender);
  assertExecutionGatesRemainOff();
  const session = await readLivePaymentSession(keyManager, request.prepareGeneration);
  assertLiveApprovalLease();
  await hydrateSppActiveDeploymentPin();
  if (!request.intent.economics && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(request.intent.poolContractId))) {
    consumeSppAstrymPaymentConfirmation(approvalId, request.intent, session, nowMs);
    return {
      id: approvalId,
      intent: request.intent,
      session,
      mintedAtMs: nowMs,
      expiresAtMs: nowMs,
      consumed: true,
    };
  }
  return consumeSppPaymentApproval(
    approvalId,
    presentationOf(request.intent, session),
    nowMs,
  );
}

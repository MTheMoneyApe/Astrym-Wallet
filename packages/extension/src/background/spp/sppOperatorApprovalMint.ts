/**
 * Internal E3 operator-approval path.
 *
 * Trusted wallet UI may mint, verify, and consume a Testnet-only per-tx
 * approval after explicit confirmation. This path never signs, broadcasts,
 * or opens Testnet/Public network execution gates.
 */

import { Networks } from '@stellar/stellar-sdk';
import browser from 'webextension-polyfill';
import {
  consumeSppOperatorApproval,
  mintSppOperatorApproval,
  sppOperatorApprovalAccountEpoch,
  sppOperatorApprovalEpoch,
  verifySppOperatorApproval,
  type SppOperatorApprovalBinding,
  type SppOperatorApprovalView,
} from '@solanym/wallet-core/src/stellar/spp/sppOperatorApproval.js';
import type { SppPaymentApprovalPresentation } from '@solanym/wallet-core/src/stellar/spp/sppPaymentApproval.js';
import {
  astrymTestnetPinInputForPool,
  isSppAstrymTestnetPinnedTarget,
  isSppTestnetBroadcastAuthorized,
} from '@solanym/wallet-core/src/stellar/spp/sppBroadcastGate.js';
import {
  consumeSppAstrymPaymentConfirmation,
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
export type SppOperatorApprovalSender = {
  id?: string | undefined;
  url?: string | undefined;
  frameId?: number | undefined;
};

export type SppOperatorApprovalMintRequest = {
  userConfirmed: true;
  binding: SppOperatorApprovalBinding;
  paymentIntent?: SppSignIntent;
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
    unauthorized('SPP operator approval requires an unlocked vault');
  }
}

function assertLiveNymConnected(): void {
  const snap = getNymRuntimeController().getSnapshot();
  if (snap.mode !== 'nym' || !snap.connected) {
    unauthorized('SPP operator approval requires a live Nym session');
  }
}

type OperatorApprovalLease = {
  global: number;
  account: number;
};

function captureOperatorApprovalLease(account: string): OperatorApprovalLease {
  return {
    global: sppOperatorApprovalEpoch(),
    account: sppOperatorApprovalAccountEpoch(account),
  };
}

function assertLiveApprovalLease(started: OperatorApprovalLease, account: string): void {
  assertVaultReady();
  assertLiveNymConnected();
  assertExecutionGatesRemainOff();
  if (
    sppOperatorApprovalEpoch() !== started.global
    || sppOperatorApprovalAccountEpoch(account) !== started.account
  ) {
    unauthorized('SPP operator approval was revoked before mint');
  }
}

export function assertTrustedSppOperatorApprovalSender(
  sender: SppOperatorApprovalSender | undefined,
): void {
  if (!sender || sender.id !== browser.runtime.id || !isTrustedWalletPageUrl(sender.url)) {
    unauthorized('SPP operator approval must originate from trusted wallet UI');
  }
  if (sender.frameId !== 0) {
    unauthorized('SPP operator approval cannot originate from a subframe');
  }
  if (embeddedRole(sender) === 'host' || isSppHostDocumentSender(sender)) {
    unauthorized('SPP operator approval cannot originate from the SPP host');
  }
}

async function readLiveOperatorSession(
  keyManager: KeyManager,
  generation: number,
): Promise<{ account: string; generation: number }> {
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
    || status.generation !== generation
    || intent?.autoRun !== true
    || intent.generation !== generation
  ) {
    unauthorized('SPP operator approval session expired or disconnected');
  }
  return { account: address, generation };
}

function paymentPresentationOf(
  request: SppOperatorApprovalMintRequest,
  account: string,
): SppPaymentApprovalPresentation | undefined {
  switch (request.binding.action) {
    case 'register_public_keys':
      return undefined;
    case 'deposit':
    case 'transfer':
    case 'withdraw': {
      if (!request.paymentIntent) {
        unauthorized('SPP operator approval for a payment requires a live E2 payment approval');
      }
      if (!request.binding.paymentApprovalId && request.paymentIntent.economics) {
        unauthorized('SPP operator approval for a payment requires a live E2 payment approval');
      }
      return {
        intent: request.paymentIntent,
        session: {
          generation: request.binding.generation,
          account,
          networkPassphrase: Networks.TESTNET,
        },
      };
    }
    default: {
      const unexpected: never = request.binding.action;
      throw new Error(String(unexpected));
    }
  }
}

function assertExplicitConfirmation(request: SppOperatorApprovalMintRequest): void {
  if (request.userConfirmed !== true) {
    unauthorized('SPP operator approval requires explicit user confirmation');
  }
}

function assertBindingMatchesLiveSession(
  request: SppOperatorApprovalMintRequest,
  sessionAccount: string,
): void {
  if (request.binding.account !== sessionAccount) {
    unauthorized('SPP operator approval account does not match the live session');
  }
}

export async function mintTrustedSppOperatorApproval(
  request: SppOperatorApprovalMintRequest,
  sender: SppOperatorApprovalSender | undefined,
  keyManager: KeyManager,
  nowMs: number = Date.now(),
): Promise<{
  approvalId: string;
  challengeHex: string;
  expiresAtMs: number;
  broadcastAuthorized: false;
  paymentsAvailable: false;
}> {
  assertTrustedSppOperatorApprovalSender(sender);
  assertExplicitConfirmation(request);
  assertExecutionGatesRemainOff();
  const startedEpoch = captureOperatorApprovalLease(request.binding.account);
  const session = await readLiveOperatorSession(keyManager, request.binding.generation);
  assertBindingMatchesLiveSession(request, session.account);
  if (request.binding.networkPassphrase !== Networks.TESTNET) {
    unauthorized('SPP operator approval is Testnet-only; Public network is rejected');
  }
  assertLiveApprovalLease(startedEpoch, session.account);
  await hydrateSppActiveDeploymentPin();
  if (
    request.paymentIntent
    && !request.paymentIntent.economics
    && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(request.paymentIntent.poolContractId))
  ) {
    if (!request.binding.paymentApprovalId) {
      unauthorized('SPP operator approval for a payment requires a live payment confirmation');
    }
    consumeSppAstrymPaymentConfirmation(
      request.binding.paymentApprovalId,
      request.paymentIntent,
      {
        generation: request.binding.generation,
        account: session.account,
        networkPassphrase: Networks.TESTNET,
      },
      nowMs,
    );
  }
  const approvalId = mintSppOperatorApproval(
    { ...request.binding, account: session.account, networkPassphrase: Networks.TESTNET },
    nowMs,
    startedEpoch.global,
    paymentPresentationOf(request, session.account),
    startedEpoch.account,
  );
  const view = verifySppOperatorApproval(
    approvalId,
    { ...request.binding, account: session.account, networkPassphrase: Networks.TESTNET },
    nowMs,
    paymentPresentationOf(request, session.account),
  );
  return {
    approvalId,
    challengeHex: view.challengeHex,
    expiresAtMs: view.expiresAtMs,
    broadcastAuthorized: false,
    paymentsAvailable: false,
  };
}

export async function verifyTrustedSppOperatorApproval(
  approvalId: string,
  request: SppOperatorApprovalMintRequest,
  sender: SppOperatorApprovalSender | undefined,
  keyManager: KeyManager,
  nowMs: number = Date.now(),
): Promise<SppOperatorApprovalView> {
  assertTrustedSppOperatorApprovalSender(sender);
  assertExecutionGatesRemainOff();
  const startedEpoch = captureOperatorApprovalLease(request.binding.account);
  const session = await readLiveOperatorSession(keyManager, request.binding.generation);
  assertBindingMatchesLiveSession(request, session.account);
  assertLiveApprovalLease(startedEpoch, session.account);
  await hydrateSppActiveDeploymentPin();
  if (
    request.paymentIntent
    && !request.paymentIntent.economics
    && request.binding.paymentApprovalId
    && isSppAstrymTestnetPinnedTarget(astrymTestnetPinInputForPool(request.paymentIntent.poolContractId))
  ) {
    verifySppAstrymPaymentConfirmation(
      request.binding.paymentApprovalId,
      request.paymentIntent,
      {
        generation: request.binding.generation,
        account: session.account,
        networkPassphrase: Networks.TESTNET,
      },
      nowMs,
    );
  }
  return verifySppOperatorApproval(
    approvalId,
    { ...request.binding, account: session.account },
    nowMs,
    paymentPresentationOf(request, session.account),
  );
}

export async function consumeTrustedSppOperatorApproval(
  approvalId: string,
  request: SppOperatorApprovalMintRequest,
  sender: SppOperatorApprovalSender | undefined,
  keyManager: KeyManager,
  nowMs: number = Date.now(),
): Promise<SppOperatorApprovalView> {
  assertTrustedSppOperatorApprovalSender(sender);
  assertExecutionGatesRemainOff();
  const startedEpoch = captureOperatorApprovalLease(request.binding.account);
  const session = await readLiveOperatorSession(keyManager, request.binding.generation);
  assertBindingMatchesLiveSession(request, session.account);
  assertLiveApprovalLease(startedEpoch, session.account);
  return consumeSppOperatorApproval(
    approvalId,
    { ...request.binding, account: session.account },
    nowMs,
    paymentPresentationOf(request, session.account),
  );
}

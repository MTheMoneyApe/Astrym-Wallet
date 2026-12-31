/**
 * Compact Private Balance card for the popup and webapp.
 * Visible on Stellar Testnet when SPP_PRIVATE_PAYMENTS_AVAILABLE is true.
 * Fail-closed unless the active network is Stellar Testnet.
 */

import React, { useEffect, useState } from 'react';
import type { SppPrivateOperation } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../shared/sppPrivatePayments.js';
import { SPP_TESTNET_PAYMENTS_OPT_IN_KEY } from '../shared/sppPrepareStatus.js';
import {
  formatPrivateBalanceXlm,
  privateBalanceActionLabel,
  privateBalanceReadiness,
  privateBalanceReadinessLabel,
  privateBalanceStatusCopy,
} from '../shared/privateBalanceCopy.js';
import { sendIpcMessage } from './ipc.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';
import { SppPrivateSend } from './SppPrivateSend.js';
import { routePrivatePayment } from './privatePaymentRouter.js';

const ACTIONS: readonly SppPrivateOperation[] = ['deposit', 'transfer', 'withdraw'];

export type PrivateBalancePanelProps = {
  network: string;
  preparePhase: string;
  prepareGeneration?: number;
  prepareMessage?: string | null;
  prepareUpdatedAt?: number | null;
  nymConnected: boolean;
  senderAddress?: string;
  poolContract?: string;
  /**
   * Vitest only. Production builds ignore this and use SPP_PRIVATE_PAYMENTS_AVAILABLE.
   */
  paymentsAvailable?: boolean;
};

export function PrivateBalancePanel({
  network,
  preparePhase,
  prepareGeneration = 0,
  prepareMessage = null,
  prepareUpdatedAt = null,
  nymConnected,
  senderAddress,
  poolContract = '',
  paymentsAvailable: paymentsAvailableProp,
}: PrivateBalancePanelProps) {
  useI18n();
  const paymentsAvailable = import.meta.env['MODE'] === 'test'
    ? (paymentsAvailableProp ?? SPP_PRIVATE_PAYMENTS_AVAILABLE)
    : SPP_PRIVATE_PAYMENTS_AVAILABLE;
  const [balanceStroops, setBalanceStroops] = useState<string | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(false);
  const [selectedOperation, setSelectedOperation] = useState<SppPrivateOperation | null>(null);
  const [operationBusy, setOperationBusy] = useState(false);
  const [paymentsOptIn, setPaymentsOptIn] = useState(import.meta.env['MODE'] === 'test');

  useEffect(() => {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    void chrome.storage.local.get(SPP_TESTNET_PAYMENTS_OPT_IN_KEY).then((stored) => {
      setPaymentsOptIn(stored[SPP_TESTNET_PAYMENTS_OPT_IN_KEY] === true);
    });
    const onChanged = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local' || !(SPP_TESTNET_PAYMENTS_OPT_IN_KEY in changes)) return;
      setPaymentsOptIn(changes[SPP_TESTNET_PAYMENTS_OPT_IN_KEY]?.newValue === true);
    };
    chrome.storage.onChanged.addListener(onChanged);
    return () => chrome.storage.onChanged.removeListener(onChanged);
  }, []);

  const visible = paymentsAvailable && network === 'testnet';
  const readiness = privateBalanceReadiness({ preparePhase, nymConnected });
  const setupReady = readiness === 'ready';
  const actionsDisabled = !setupReady || operationBusy || balanceLoading || !paymentsOptIn;

  useEffect(() => {
    setSelectedOperation(null);
    setOperationBusy(false);
    setBalanceStroops(null);
  }, [network, preparePhase, prepareGeneration, nymConnected, senderAddress, poolContract]);

  useEffect(() => {
    if (!visible || !setupReady) {
      setBalanceLoading(false);
      return;
    }
    let cancelled = false;
    setBalanceLoading(true);
    void sendIpcMessage('SPP_ACCOUNT_SNAPSHOT', {})
      .then((result) => {
        if (!cancelled) setBalanceStroops(result.privateBalanceStroops);
      })
      .catch(() => {
        if (!cancelled) setBalanceStroops(null);
      })
      .finally(() => {
        if (!cancelled) setBalanceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visible, setupReady, prepareGeneration, senderAddress, poolContract]);

  if (!visible) return null;

  const route = routePrivatePayment({
    nymConnected,
    nymMode: nymConnected ? 'nym' : 'direct',
    sppSelected: true,
    preparePhase,
    operation: selectedOperation ?? 'transfer',
    hasDestination: false,
    hasAmount: false,
    authorized: false,
    inFlight: operationBusy,
    lastTxHash: null,
    lastErrorCode: null,
    lastErrorMessage: null,
  });
  const status = privateBalanceStatusCopy({
    routeStatus: route.status,
    preparePhase,
    nymConnected,
  });
  const pill = privateBalanceReadinessLabel(readiness);
  const balanceLabel = balanceLoading
    ? t('Reading private balance…')
    : balanceStroops
      ? formatPrivateBalanceXlm(balanceStroops)
      : t('No private balance yet.');

  return (
    <section
      className="card private-balance-panel"
      data-testid="private-balance-panel"
      data-private-balance-ready={setupReady ? 'yes' : 'no'}
      data-private-balance-network={network}
    >
      <div className="private-balance-header">
        <h3 className="private-balance-title">{t('Private balance')}</h3>
        <span
          className="private-balance-pill"
          data-testid="private-balance-status"
          data-readiness={readiness}
        >
          {t(pill)}
        </span>
      </div>
      <p className="private-balance-amount" data-testid="private-balance-amount">
        {balanceLabel}
      </p>
      <p className="text-secondary private-balance-copy" data-testid="private-balance-copy">
        {t(status.key, status.vars)}
      </p>
      {paymentsOptIn ? (
        <button
          type="button"
          className="btn-secondary"
          data-testid="private-balance-opt-out"
          onClick={() => {
            void sendIpcMessage('SPP_SET_TESTNET_PAYMENTS_OPT_IN', { enabled: false }).then(() => {
              setPaymentsOptIn(false);
            });
          }}
        >
          {t('Disable Testnet private payments')}
        </button>
      ) : (
        <button
          type="button"
          className="btn-primary"
          data-testid="private-balance-opt-in"
          onClick={() => {
            void sendIpcMessage('SPP_SET_TESTNET_PAYMENTS_OPT_IN', { enabled: true }).then(() => {
              setPaymentsOptIn(true);
            });
          }}
        >
          {t('Enable Testnet private payments')}
        </button>
      )}
      <div className="private-balance-actions" role="group" aria-label={t('Private balance')}>
        {ACTIONS.map((operation) => (
          <button
            key={operation}
            type="button"
            className={selectedOperation === operation ? 'btn-primary' : 'btn-secondary'}
            data-testid={`private-balance-${operation}`}
            disabled={actionsDisabled}
            onClick={() => setSelectedOperation(operation)}
          >
            {t(privateBalanceActionLabel(operation))}
          </button>
        ))}
      </div>
      {selectedOperation ? (
        <SppPrivateSend
          key={JSON.stringify([selectedOperation, senderAddress, prepareGeneration, poolContract])}
          {...(senderAddress !== undefined ? { senderAddress } : {})}
          poolContract={poolContract}
          preparePhase={preparePhase}
          prepareGeneration={prepareGeneration}
          prepareMessage={prepareMessage}
          prepareUpdatedAt={prepareUpdatedAt}
          nymConnected={nymConnected}
          operation={selectedOperation}
          onOperationChange={setSelectedOperation}
          onBusyChange={setOperationBusy}
          paymentsAvailable={paymentsAvailable}
        />
      ) : null}
    </section>
  );
}

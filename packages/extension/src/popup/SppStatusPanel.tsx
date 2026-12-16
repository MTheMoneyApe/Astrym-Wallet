/**
 * SPP status for settings. Private payments require Nym; host opens internally.
 * Distinguishes Nethermind public Testnet vs future Astrym-owned deployments.
 */

import React, { useEffect, useMemo, useState } from 'react';
import type { SppIntegrationSnapshot } from '@solanym/wallet-core/src/stellar/spp/SppIntegrationStatus.js';
import {
  type SppIntegrationAvailability,
} from '@solanym/wallet-core/src/stellar/spp/SppIntegrationStatus.js';
import { parseSppContractConfig } from '@solanym/wallet-core/src/stellar/spp/sppContractConfig.js';
import {
  classifySppDeploymentOwnership,
  getNethermindPublicTestnetContractConfig,
  NETHERMIND_PUBLIC_TESTNET_DEPLOYMENTS_SOURCE,
  NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
  type SppDeploymentOwnership,
} from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import {
  type SppPreparePhase,
  type SppPrepareStatus,
} from '../shared/sppPrepareStatus.js';
import { explainSppStatus } from '../shared/sppStatusText.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';
import { SppAccountPanel } from './SppAccountPanel.js';
import { SppConsentPrompt } from './SppConsentPrompt.js';
import { focusSppHost, retrySppPrepare } from './sppHostActions.js';

function sppAvailabilityTitle(availability: SppIntegrationAvailability): string {
  switch (availability) {
    case 'unavailable':
      return 'SPP unavailable';
    case 'not_initialized':
      return 'SPP is installed, but not initialized';
    case 'ready':
      return 'SPP ready (read only)';
    case 'error':
      return 'SPP integration error';
    default: {
      const unexpected: never = availability;
      return unexpected;
    }
  }
}

function sppPhaseTitle(phase: SppPreparePhase): string {
  switch (phase) {
    case 'idle':
      return 'Waiting';
    case 'opening_host':
      return 'Opening SPP host…';
    case 'probing_assets':
      return 'Checking SDK / assets…';
    case 'assets_ready':
      return 'Assets ready';
    case 'missing_configuration':
      return 'Missing deployments.json (ContractConfig)';
    case 'missing_proving_keys':
      return 'Packaged proving keys are missing';
    case 'awaiting_pool_config':
      return 'Missing pool contract (C…)';
    case 'initializing_session':
      return 'Initializing SPP session…';
    case 'read_only':
      return 'Read-only session ready';
    case 'initializing_write_pool':
      return 'Preparing PrivatePool…';
    case 'ready':
      return 'Ready for private payments (write)';
    case 'failed':
      return 'Preparation failed';
    default: {
      const unexpected: never = phase;
      return unexpected;
    }
  }
}

export type SppStatusPanelProps = {
  snapshot: SppIntegrationSnapshot;
  probing?: boolean;
  sessionGeneration?: number;
  nymMode?: 'direct' | 'nym';
  nymConnected?: boolean;
  sppSelected?: boolean;
  prepareStatus?: SppPrepareStatus | null;
  poolContract?: string;
  contractConfigJson?: string;
  bootnodeUrl?: string;
  onToggleSpp?: (next: boolean) => void;
  onPoolContractChange?: (contract: string) => void;
  onContractConfigJsonChange?: (json: string) => void;
  onBootnodeUrlChange?: (url: string) => void;
  onUseNethermindPublic?: () => void;
};

function ownershipTone(ownership: SppDeploymentOwnership): string {
  switch (ownership) {
    case 'nethermind_public':
      return 'var(--accent, #2a7)';
    case 'astrym_owned':
      return 'var(--warning, #c80)';
    case 'custom':
      return 'var(--muted, #888)';
    case 'unknown':
      return 'var(--muted, #888)';
    default: {
      const _exhaustive: never = ownership;
      return _exhaustive;
    }
  }
}

export function SppStatusPanel({
  snapshot,
  probing = false,
  sessionGeneration = 0,
  nymMode = 'direct',
  nymConnected = false,
  sppSelected = false,
  prepareStatus = null,
  poolContract = '',
  contractConfigJson = '',
  bootnodeUrl = '',
  onToggleSpp,
  onPoolContractChange,
  onContractConfigJsonChange,
  onBootnodeUrlChange,
  onUseNethermindPublic,
}: SppStatusPanelProps) {
  useI18n();
  const writeReady = prepareStatus?.phase === 'ready';
  const title = probing
    ? t('Checking SPP assets…')
    : writeReady
      ? t('SPP ready (write_pool_ready verified)')
      : t(sppAvailabilityTitle(snapshot.availability));
  const showPaymentsOff = !snapshot.capabilities.private_payments;
  const showRoOff = !snapshot.capabilities.read_only_session;
  const nymReady = nymMode === 'nym' && nymConnected;
  const [localPool, setLocalPool] = useState(poolContract);
  const [localConfig, setLocalConfig] = useState(contractConfigJson);
  const [localBootnode, setLocalBootnode] = useState(bootnodeUrl);
  const [configError, setConfigError] = useState<string | null>(null);

  useEffect(() => {
    setLocalPool(poolContract);
  }, [poolContract]);
  useEffect(() => {
    setLocalConfig(contractConfigJson);
  }, [contractConfigJson]);
  useEffect(() => {
    setLocalBootnode(bootnodeUrl);
  }, [bootnodeUrl]);

  const kdfDomain = useMemo(() => {
    try {
      const trimmed = localConfig.trim();
      if (!trimmed) return getNethermindPublicTestnetContractConfig().kdf_domain;
      return parseSppContractConfig(JSON.parse(trimmed) as unknown).kdf_domain;
    } catch {
      return getNethermindPublicTestnetContractConfig().kdf_domain;
    }
  }, [localConfig]);

  const ownership = useMemo(() => {
    if (prepareStatus?.deploymentOwnership && prepareStatus.deploymentLabel) {
      return {
        ownership: prepareStatus.deploymentOwnership,
        label: prepareStatus.deploymentLabel,
        detail: prepareStatus.message,
        poolContract: prepareStatus.poolContract,
        kdfDomain: null as string | null,
        source:
          prepareStatus.deploymentOwnership === 'nethermind_public'
            ? NETHERMIND_PUBLIC_TESTNET_DEPLOYMENTS_SOURCE
            : null,
      };
    }
    try {
      const trimmed = localConfig.trim();
      const config = trimmed ? parseSppContractConfig(JSON.parse(trimmed) as unknown) : null;
      return classifySppDeploymentOwnership({
        config,
        poolContract: localPool.trim() || null,
      });
    } catch {
      return classifySppDeploymentOwnership({
        config: null,
        poolContract: localPool.trim() || null,
      });
    }
  }, [localConfig, localPool, prepareStatus]);

  return (
    <div
      className="card"
      style={{ marginBottom: 20 }}
      data-testid="spp-status-panel"
      data-spp-generation={sessionGeneration}
      data-spp-ownership={ownership.ownership}
    >
      <h3 style={{ marginTop: 0, fontSize: '0.95rem' }}>{t('Stellar Private Payments')}</h3>
      {nymReady ? (
        <SppConsentPrompt
          phase={prepareStatus?.phase ?? 'idle'}
          updatedAt={prepareStatus?.updatedAt ?? null}
          onFocusHost={focusSppHost}
          onRetry={retrySppPrepare}
        />
      ) : null}
      <p
        style={{ margin: '0 0 8px', fontSize: '0.85rem' }}
        data-spp-availability={probing ? 'probing' : writeReady ? 'ready' : snapshot.availability}
        data-spp-session={snapshot.sessionState ?? 'none'}
        data-spp-write-ready={writeReady ? 'yes' : 'no'}
        data-testid="spp-availability-title"
      >
        {title}
      </p>
      <p
        style={{
          margin: '0 0 8px',
          fontSize: '0.8rem',
          color: ownershipTone(ownership.ownership),
        }}
        data-testid="spp-deployment-ownership"
        data-spp-ownership={ownership.ownership}
      >
        {t('Deployment: {label}', { label: ownership.label })}
      </p>
      <p style={{ margin: '0 0 8px', fontSize: '0.72rem', color: 'var(--muted, #888)' }}>
        {ownership.ownership === 'nethermind_public'
          ? t('Nethermind public pool (not Astrym-owned). Admin, ASP, fees, and KDF belong to Nethermind. Deposit, transfer, and withdraw use the same shared pool.')
          : ownership.ownership === 'astrym_owned'
            ? t('Astrym-owned deployment (future / our own). Different from the public Nethermind pin.')
            : t(explainSppStatus(ownership.detail).key, explainSppStatus(ownership.detail).vars)}
      </p>
      {snapshot.error && !probing ? (
        <p style={{ margin: '0 0 8px', fontSize: '0.8rem', color: 'var(--danger, #c44)' }} data-spp-error={snapshot.error.code}>
          {t(explainSppStatus(snapshot.error.message, snapshot.error.code).key)}
        </p>
      ) : null}
      <ul style={{ margin: 0, paddingLeft: '1.1rem', fontSize: '0.78rem', color: 'var(--muted, #888)' }}>
        <li data-spp-cap="facade">{snapshot.facadePackaged ? t('Facade packaged') : t('Facade not packaged')}</li>
        <li data-spp-cap="session" data-spp-session-state={snapshot.sessionState ?? 'none'}>
          {t('Session: {state}', { state: snapshot.sessionState ?? t('none') })}
          {snapshot.sessionState === 'uninitialized' ? t(' (built, not initialized)') : ''}
        </li>
        <li data-spp-cap="read_only_session">
          {t('Read-only session: {value}', { value: showRoOff ? t('not active') : t('active') })}
        </li>
        <li data-spp-cap="private_payments">
          {t('Private payments: {value}', { value: showPaymentsOff ? t('unavailable') : t('available') })}
        </li>
        <li data-testid="spp-prepare-phase" data-spp-prepare={prepareStatus?.phase ?? 'idle'}>
          {t('Preparation: {value}', { value: t(sppPhaseTitle(prepareStatus?.phase ?? 'idle')) })}
          {prepareStatus?.message
            ? ` — ${t(explainSppStatus(prepareStatus.message).key, explainSppStatus(prepareStatus.message).vars)}`
            : ''}
        </li>
        <li data-testid="spp-write-ready" data-spp-write-ready={prepareStatus?.phase === 'ready' ? 'yes' : 'no'}>
          {t('write_pool_ready: {value}', { value: prepareStatus?.phase === 'ready' ? t('yes (verified)') : t('No') })}
        </li>
      </ul>
      <p
        style={{ margin: '10px 0 0', fontSize: '0.72rem', color: 'var(--muted, #888)' }}
        data-spp-nym-gate={nymReady ? 'open' : 'closed'}
      >
        {nymReady
          ? t('Nym is connected. SPP prepares in the background (internal host). Soroban RPC does not fall back to clearnet.')
          : t('Horizon works without Nym. Private SPP payments require Nym to be connected.')}
      </p>
      <label style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10, fontSize: '0.85rem' }}>
        <input
          type="checkbox"
          data-testid="spp-option-toggle"
          checked={nymReady && sppSelected}
          disabled={!nymReady || !onToggleSpp}
          onChange={(event) => onToggleSpp?.(event.target.checked)}
        />
        {t('Use private payments with Nym')}
      </label>
      {nymReady ? (
        <>
          <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
            <button
              type="button"
              className="btn-secondary"
              data-testid="spp-use-nethermind-public"
              style={{ fontSize: '0.75rem' }}
              onClick={() => {
                const cfg = getNethermindPublicTestnetContractConfig();
                const json = JSON.stringify(cfg, null, 2);
                setLocalConfig(json);
                setLocalPool(NETHERMIND_PUBLIC_XLM_POOL_CONTRACT);
                setConfigError(null);
                onContractConfigJsonChange?.(json);
                onPoolContractChange?.(NETHERMIND_PUBLIC_XLM_POOL_CONTRACT);
                onUseNethermindPublic?.();
              }}
            >
              {t('Use Nethermind public pool (XLM)')}
            </button>
          </div>
          <label style={{ display: 'grid', gap: 4, marginTop: 10, fontSize: '0.8rem' }}>
            {t('Pool contract (C…)')}
            <input
              className="input-field address-wrap"
              data-testid="spp-pool-contract"
              style={{ width: '100%' }}
              value={localPool}
              placeholder={NETHERMIND_PUBLIC_XLM_POOL_CONTRACT}
              onChange={(event) => {
                setLocalPool(event.target.value);
                onPoolContractChange?.(event.target.value.trim());
              }}
            />
            <span className="text-secondary" style={{ fontSize: '0.7rem' }}>
              {t('Default: {contract} (Nethermind public XLM). Same pool for deposit, transfer, and withdraw.', {
                contract: NETHERMIND_PUBLIC_XLM_POOL_CONTRACT,
              })}
            </span>
          </label>
          <label style={{ display: 'grid', gap: 4, marginTop: 10, fontSize: '0.8rem' }}>
            {t('ContractConfig (deployments.json)')}
            <textarea
              className="input-field"
              data-testid="spp-contract-config"
              style={{ width: '100%', minHeight: 120, fontFamily: 'var(--font-mono)', fontSize: 12 }}
              value={localConfig}
              placeholder={t('Pin the Nethermind public Testnet config or a verified deployments.json')}
              onChange={(event) => {
                const next = event.target.value;
                setLocalConfig(next);
                setConfigError(null);
                onContractConfigJsonChange?.(next);
              }}
            />
            <span className="text-secondary" style={{ fontSize: '0.7rem' }}>
              {t('Official Nethermind source:')}{' '}
              <span style={{ wordBreak: 'break-all' }}>
                {NETHERMIND_PUBLIC_TESTNET_DEPLOYMENTS_SOURCE}
              </span>
              . {t('Addresses are not invented. Astrym-owned means a different future deployment.')}
            </span>
          </label>
          <label style={{ display: 'grid', gap: 4, marginTop: 10, fontSize: '0.8rem' }}>
            {t('Bootnode URL (optional)')}
            <input
              className="input-field"
              data-testid="spp-bootnode-url"
              style={{ width: '100%' }}
              value={localBootnode}
              placeholder={t('https://… (only if bootnodeRequired; Nethermind does not publish one)')}
              onChange={(event) => {
                const next = event.target.value;
                setLocalBootnode(next);
                onBootnodeUrlChange?.(next.trim());
              }}
            />
            <span className="text-secondary" style={{ fontSize: '0.7rem' }}>
              {t('If the SDK requires a bootnode and this URL is missing, the session fails closed. There is no invented fallback.')}
            </span>
          </label>
          {configError ? (
            <p className="error-text" role="alert" style={{ fontSize: '0.75rem' }}>{configError}</p>
          ) : null}
          <SppAccountPanel
            preparePhase={prepareStatus?.phase ?? 'idle'}
            prepareGeneration={prepareStatus?.generation ?? 0}
            nymConnected={nymReady}
            kdfDomain={kdfDomain}
          />
        </>
      ) : null}
    </div>
  );
}

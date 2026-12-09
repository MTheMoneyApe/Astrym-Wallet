/**
 * Nym mixnet status — reflects host-reported snapshot only.
 * Never claims Ready from document open or permission grant alone.
 */

import React, { useState } from 'react';
import type { NymTransportSnapshot } from '@solanym/wallet-core/src/nym/NymTransport.js';
import type { NymTransportMode } from '@solanym/wallet-core/src/nym/NymTransportPolicy.js';
import { NYM_VERIFIED_GATEWAY } from '../nym-offscreen/verifiedGateway.js';
import { NYM_HTTP_SMOKE_DEFAULT_URL } from '../nym-offscreen/httpSmokeConfig.js';
import { NYM_PUBLIC_DATA_DEFAULT_URL } from '../nym-offscreen/publicDataConfig.js';
import { PrivacyModeIndicator, describeWalletPrivacy } from './privacyIndicator.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';

export type NymHttpSmokeUiResult = {
  state: 'idle' | 'running' | 'success' | 'error' | 'timeout';
  url: string;
  probeId: string;
  durationMs: number;
  httpStatus: number | null;
  httpOk: boolean | null;
  probeMatched: boolean;
  echoedProbeId: string | null;
  message: string;
  mixFetchInvoked: boolean;
};

export type NymPublicDataUiResult = {
  state: 'idle' | 'running' | 'success' | 'error' | 'timeout';
  transport: NymTransportMode;
  url: string;
  probeId: string;
  durationMs: number;
  httpStatus: number | null;
  httpOk: boolean | null;
  probeMatched: boolean;
  echoedProbeId: string | null;
  responsePreview: string | null;
  message: string;
  transportFetchInvoked: boolean;
};

export type NymStellarHorizonUiResult = {
  state: 'idle' | 'running' | 'success' | 'error' | 'timeout';
  transport: NymTransportMode;
  url: string;
  logicalUrl: string;
  effectiveUrl: string;
  urlRewritten: boolean;
  rewriteReason: string | null;
  durationMs: number;
  httpStatus: number | null;
  httpOk: boolean | null;
  contentType: string | null;
  horizonVersion: string | null;
  networkPassphrase: string | null;
  lastLedger: string | null;
  lastLedgerBaseFee: string | null;
  horizonErrorDetail: string | null;
  responsePreview: string | null;
  message: string;
  transportFetchInvoked: boolean;
};

export type NymUiSnapshot = NymTransportSnapshot & {
  mode?: NymTransportMode;
  preferenceHydrated?: boolean;
  egressBlocked?: boolean;
  privacyPreference?: 'direct' | 'nym' | null;
  preferenceDurable?: boolean;
  documentReady?: boolean;
  diagnosticCode?: string;
  diagnosticStage?: string | null;
  assetsReady?: boolean;
  gatewayAllowlistConfigured?: boolean;
  selectedGateway?: string | null;
  gatewayIdentityKey?: string | null;
  gatewayHostPermissionGranted?: boolean | null;
  gatewayHostPermissionPattern?: string | null;
};

export type NymTransportPanelProps = {
  snapshot: NymUiSnapshot;
  busy?: boolean;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onSetMode?: (mode: NymTransportMode) => void;
  onConfigureGateway?: (origin: string, identityKey?: string) => void;
  onRequestGatewayPermission?: () => void;
  onLiveSmokeDryRun?: () => void;
  /** Authorized live smoke only (confirmLiveSmoke=true). Hidden unless provided. */
  onLiveSmokeExecute?: () => void;
  liveSmokeAuthorized?: boolean;
  /** MixFetch HTTP round-trip (requires MixFetch Ready). */
  onHttpSmoke?: (url?: string) => void;
  httpSmokeResult?: NymHttpSmokeUiResult | null;
  /** Public GET via FailClosedTransportRouter (nym or explicit direct). */
  onPublicDataFetch?: (transport: NymTransportMode) => void;
  publicDataResult?: NymPublicDataUiResult | null;
  onStellarHorizonProbe?: (transport: NymTransportMode) => void;
  stellarHorizonResult?: NymStellarHorizonUiResult | null;
  /** Optional extra advanced sections (e.g. SPP) nested inside the collapsible disclosure. */
  advancedChildren?: React.ReactNode;
};

function describeState(snapshot: NymUiSnapshot): string {
  switch (snapshot.state) {
    case 'connected':
      return snapshot.connected ? 'Ready (Mixnet)' : 'Mixnet disconnected';
    case 'connecting':
      return 'Connecting to the Nym private network…';
    case 'error':
      return 'Connection error';
    case 'closed':
      return 'Disconnected';
    case 'disconnected':
    default:
      return 'Disconnected';
  }
}

export function NymTransportPanel({
  snapshot,
  busy = false,
  onConnect,
  onDisconnect,
  onSetMode,
  onConfigureGateway,
  onRequestGatewayPermission,
  onLiveSmokeDryRun,
  onLiveSmokeExecute,
  liveSmokeAuthorized = false,
  onHttpSmoke,
  httpSmokeResult = null,
  onPublicDataFetch,
  publicDataResult = null,
  onStellarHorizonProbe,
  stellarHorizonResult = null,
  advancedChildren,
}: NymTransportPanelProps) {
  useI18n();
  const mode = snapshot.mode ?? 'nym';
  const ready = snapshot.connected && snapshot.state === 'connected';
  const [gatewayInput, setGatewayInput] = useState('');
  const [identityInput, setIdentityInput] = useState('');
  const [httpSmokeUrl, setHttpSmokeUrl] = useState('');
  const publicDataBusy = publicDataResult?.state === 'running';
  const stellarProbeBusy = stellarHorizonResult?.state === 'running';

  return (
    <div style={{ display: 'grid', gap: 12, marginBottom: 16 }}>
      <div className="card" data-testid="nym-transport-panel" style={{ display: 'grid', gap: 12 }}>
        <div className="row-between">
          <h3 style={{ margin: 0, fontSize: '0.98rem', fontWeight: 600 }}>{t('Privacy and network (Nym)')}</h3>
          <span
            style={{
              fontSize: '0.78rem',
              fontWeight: 600,
              color: ready ? 'var(--accent-color)' : 'var(--text-sec)',
            }}
            data-nym-state={snapshot.state}
            data-nym-connected={snapshot.connected ? 'true' : 'false'}
            data-nym-impl={snapshot.implementation}
            data-nym-mode={mode}
            data-nym-document-ready={snapshot.documentReady ? 'true' : 'false'}
          >
            {t(describeState(snapshot))}
          </span>
        </div>

        <PrivacyModeIndicator snapshot={snapshot} />

        <p style={{ margin: 0, fontSize: '0.82rem', lineHeight: 1.45, color: 'var(--text-sec)' }}>
          {t('In {normal} the wallet connects directly to Stellar. In {private} your traffic goes through the Nym mixnet to hide your IP.', {
            normal: t('Normal mode'),
            private: t('Private mode (Nym)'),
          })}
        </p>

        <p
          style={{
            margin: 0,
            padding: '10px 12px',
            borderRadius: 10,
            background: 'var(--bg-color)',
            border: '1px solid var(--border-color)',
            fontSize: '0.78rem',
            lineHeight: 1.45,
            color: 'var(--text-sec)',
          }}
        >
          <strong style={{ color: 'var(--text-main)' }}>{t('Automatic safety lock:')}</strong>{' '}
          {t('if you turn on private mode and Nym disconnects, the wallet stops traffic automatically so it does not leak to the normal internet. To return to normal mode, select {normal} explicitly.', {
            normal: t('Normal mode'),
          })}
        </p>

        {snapshot.lastError ? (
          <p
            role="alert"
            className="error-text"
            style={{
              margin: 0,
              padding: '8px 10px',
              borderRadius: 8,
              background: 'rgba(255, 107, 107, 0.1)',
              border: '1px solid rgba(255, 107, 107, 0.35)',
              fontSize: '0.78rem',
              lineHeight: 1.4,
            }}
          >
            {t(snapshot.lastError)}
          </p>
        ) : null}

        {onSetMode ? (
          <div className="privacy-switcher" role="group" aria-label={t('Privacy mode')}>
            <button
              type="button"
              className="privacy-switcher__btn"
              aria-pressed={mode === 'direct' && snapshot.egressBlocked !== true}
              disabled={busy || (mode === 'direct' && snapshot.egressBlocked !== true && !ready)}
              onClick={() => onSetMode('direct')}
              data-testid="nym-mode-direct"
              title={t('Explicit switch to a direct connection. Disconnecting Nym does not turn this mode on.')}
            >
              <span
                className={`privacy-dot ${mode === 'direct' && snapshot.egressBlocked !== true ? 'privacy-dot--direct' : ''}`}
                aria-hidden="true"
              />
              {t('Normal mode')}
            </button>
            <button
              type="button"
              className="privacy-switcher__btn"
              aria-pressed={mode === 'nym'}
              disabled={busy || (mode === 'nym' && ready)}
              onClick={() => onSetMode('nym')}
              data-testid="nym-mode-nym"
            >
              <span
                className={`privacy-dot ${mode === 'nym' ? (ready ? 'privacy-dot--nym' : 'privacy-dot--blocked') : ''}`}
                aria-hidden="true"
              />
              {snapshot.state === 'connecting' ? t('Connecting Nym…') : t('Nym private mode')}
            </button>
          </div>
        ) : null}
      </div>

      <details className="advanced-accordion" data-testid="nym-advanced-diagnostics">
        <summary className="advanced-accordion__summary">
          {t('Advanced options and diagnostics')}
        </summary>
        <div className="advanced-accordion__body">
          {advancedChildren}

          <div
            style={{
              display: 'grid',
              gap: 10,
              padding: 12,
              borderRadius: 10,
              background: 'var(--bg-color)',
              border: '1px solid var(--border-color)',
            }}
          >
            <h4 style={{ margin: 0, fontSize: '0.86rem', color: 'var(--text-main)' }}>
              {t('Nym technical details and network checks')}
            </h4>

            {onConnect || onDisconnect ? (
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: 8 }}>
                {onConnect ? (
                  <button
                    type="button"
                    className="btn-secondary"
                    disabled={busy || ready}
                    onClick={onConnect}
                    data-testid="nym-connect"
                    style={{ padding: '8px 10px', fontSize: '0.8rem', minBlockSize: 36 }}
                  >
                    {snapshot.state === 'connecting' ? t('Connecting…') : t('Connect to Nym')}
                  </button>
                ) : null}
                {onDisconnect ? (
                  <button
                    type="button"
                    className="btn-outline"
                    disabled={busy || snapshot.state === 'disconnected' || snapshot.state === 'closed'}
                    onClick={onDisconnect}
                    data-testid="nym-disconnect"
                    style={{ padding: '8px 10px', fontSize: '0.8rem', minBlockSize: 36 }}
                  >
                    {t('Disconnect')}
                  </button>
                ) : null}
              </div>
            ) : null}

            <ul
              style={{
                margin: 0,
                paddingLeft: '1.1rem',
                fontSize: '0.76rem',
                lineHeight: 1.5,
                color: 'var(--text-sec)',
              }}
            >
              <li>{t('Engine: {value}', { value: snapshot.implementation })}</li>
              <li data-testid="nym-mode-label">{t(describeWalletPrivacy(snapshot).label)}</li>
              <li>{t('Connected to mixnet: {value}', { value: snapshot.connected ? t('Yes') : t('No') })}</li>
              <li>
                {t('Internal document: {state} (this is not Mixnet Ready)', { state: snapshot.documentReady ? t('open') : t('closed') })}
              </li>
              <li data-nym-assets-ready={snapshot.assetsReady ? 'true' : 'false'}>
                {t('Nym files: {value}', { value: snapshot.assetsReady ? t('ready') : t('pending or error') })}
              </li>
              <li data-nym-gateway={snapshot.selectedGateway ?? ''}>
                {t('Gateway WSS: {value}', { value: snapshot.selectedGateway ?? t('(none)') })}
              </li>
              <li data-nym-identity={snapshot.gatewayIdentityKey ?? ''} style={{ wordBreak: 'break-all' }}>
                {t('Gateway identity: {value}', { value: snapshot.gatewayIdentityKey ?? t('(none feminine)') })}
              </li>
              <li data-nym-perm={String(snapshot.gatewayHostPermissionGranted)}>
                {t('Browser permission: {value}', {
                  value: snapshot.gatewayHostPermissionGranted === true
                    ? t('granted')
                    : snapshot.gatewayHostPermissionGranted === false
                      ? t('pending')
                      : t('not applicable'),
                })}
              </li>
              {snapshot.gatewayHostPermissionPattern ? (
                <li style={{ wordBreak: 'break-all' }}>
                  {t('Permission pattern: {value}', { value: snapshot.gatewayHostPermissionPattern })}
                </li>
              ) : null}
              <li data-nym-mixfetch-ready={ready ? 'true' : 'false'}>
                {t('MixFetch ready: {value}', { value: ready ? t('Yes') : t('No') })}
              </li>
              {snapshot.diagnosticCode === 'SMOKE_DRY_RUN' ? (
                <li data-nym-diagnostic="SMOKE_DRY_RUN">
                  {t('Dry run finished (no connection opened).')}
                </li>
              ) : null}
              {snapshot.diagnosticCode === 'SMOKE_NOT_AUTHORIZED' ? (
                <li data-nym-diagnostic="SMOKE_NOT_AUTHORIZED">
                  {t('Live smoke blocked: this build needs build:nym-live-smoke.')}
                </li>
              ) : null}
              {snapshot.diagnosticCode &&
              snapshot.diagnosticCode !== 'OK' &&
              snapshot.diagnosticCode !== 'SMOKE_DRY_RUN' &&
              snapshot.diagnosticCode !== 'SMOKE_NOT_AUTHORIZED' ? (
                <li data-nym-diagnostic={snapshot.diagnosticCode}>
                  {t('Diagnostic: {code}', { code: snapshot.diagnosticCode })}
                  {snapshot.diagnosticStage ? ` (${snapshot.diagnosticStage})` : ''}
                </li>
              ) : null}
            </ul>

            {onConfigureGateway ? (
              <div style={{ display: 'grid', gap: 8 }}>
                <label style={{ fontSize: '0.75rem', color: 'var(--text-sec)' }}>
                  {t('Gateway WSS address')}
                  <input
                    className="input-field"
                    style={{ width: '100%', marginTop: 4 }}
                    value={gatewayInput}
                    disabled={busy}
                    placeholder={NYM_VERIFIED_GATEWAY.wssOrigin}
                    data-testid="nym-gateway-input"
                    onChange={(e) => setGatewayInput(e.target.value)}
                  />
                </label>
                <label style={{ fontSize: '0.75rem', color: 'var(--text-sec)' }}>
                  {t('Gateway identity key (base58)')}
                  <input
                    className="input-field"
                    style={{ width: '100%', marginTop: 4 }}
                    value={identityInput}
                    disabled={busy}
                    placeholder={NYM_VERIFIED_GATEWAY.identityKey}
                    data-testid="nym-identity-input"
                    onChange={(e) => setIdentityInput(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || !gatewayInput.trim() || !identityInput.trim()}
                  data-testid="nym-gateway-save"
                  onClick={() => {
                    onConfigureGateway(gatewayInput.trim(), identityInput.trim());
                    setGatewayInput('');
                    setIdentityInput('');
                  }}
                >
                  {t('Save gateway')}
                </button>
              </div>
            ) : null}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
              {onRequestGatewayPermission ? (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy}
                  onClick={(e) => {
                    // Keep request on the click stack — handler must not await IPC first.
                    e.preventDefault();
                    onRequestGatewayPermission();
                  }}
                  data-testid="nym-grant-permission"
                >
                  {t('Grant host permission')}
                </button>
              ) : null}
              {onLiveSmokeDryRun ? (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy}
                  onClick={onLiveSmokeDryRun}
                  data-testid="nym-live-smoke-dry"
                >
                  {t('Verify configuration')}
                </button>
              ) : null}
              {onLiveSmokeExecute ? (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || !liveSmokeAuthorized}
                  onClick={onLiveSmokeExecute}
                  data-testid="nym-live-smoke-exec"
                >
                  {t('Live smoke (authorized)')}
                </button>
              ) : null}
              {onHttpSmoke ? (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || !ready || httpSmokeResult?.state === 'running'}
                  onClick={() => onHttpSmoke(httpSmokeUrl.trim() || undefined)}
                  data-testid="nym-http-smoke"
                >
                  {t('HTTP check (MixFetch)')}
                </button>
              ) : null}
              {onPublicDataFetch ? (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || publicDataBusy || !ready}
                  onClick={() => onPublicDataFetch('nym')}
                  data-testid="nym-public-data-fetch"
                >
                  {t('Try public data over Nym')}
                </button>
              ) : null}
              {onStellarHorizonProbe ? (
                <button
                  type="button"
                  className="btn-outline"
                  disabled={busy || stellarProbeBusy || !ready}
                  onClick={() => onStellarHorizonProbe('nym')}
                  data-testid="nym-stellar-horizon-probe"
                >
                  {t('Probe Horizon via Nym')}
                </button>
              ) : null}
            </div>

            {onStellarHorizonProbe ? (
              <div style={{ display: 'grid', gap: 6 }} data-testid="nym-stellar-horizon-panel">
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: '1.1rem',
                    fontSize: '0.75rem',
                    color: 'var(--text-sec)',
                  }}
                  data-nym-stellar-horizon-state={stellarHorizonResult?.state ?? 'idle'}
                >
                  <li>
                    {t('Horizon probe: {state} — transport: {transport}', {
                      state: stellarHorizonResult?.state ?? 'idle',
                      transport: stellarHorizonResult?.transport ?? mode,
                    })}
                  </li>
                  {stellarHorizonResult ? (
                    <>
                      <li style={{ wordBreak: 'break-all' }} data-testid="nym-stellar-horizon-logical">
                        {t('Logical: {value}', { value: stellarHorizonResult.logicalUrl || stellarHorizonResult.url })}
                      </li>
                      <li style={{ wordBreak: 'break-all' }} data-testid="nym-stellar-horizon-effective">
                        {t('Effective (MixFetch): {value}', { value: stellarHorizonResult.effectiveUrl || stellarHorizonResult.url })}
                        {stellarHorizonResult.urlRewritten ? t(' (remap)') : ''}
                      </li>
                      {stellarHorizonResult.urlRewritten && stellarHorizonResult.rewriteReason ? (
                        <li
                          style={{ wordBreak: 'break-word' }}
                          data-testid="nym-stellar-horizon-rewrite-reason"
                        >
                          {t('Remap reason: {value}', { value: stellarHorizonResult.rewriteReason })}
                        </li>
                      ) : null}
                      <li data-testid="nym-stellar-horizon-http">
                        {t('HTTP: {value}', {
                          value: stellarHorizonResult.httpStatus != null
                            ? `${stellarHorizonResult.httpStatus}${stellarHorizonResult.httpOk ? ' ok' : ''}`
                            : t('n/a'),
                        })}
                        {stellarHorizonResult.contentType
                          ? ` · ${stellarHorizonResult.contentType}`
                          : ''}{' '}
                        · {stellarHorizonResult.durationMs} ms
                      </li>
                      {stellarHorizonResult.lastLedger ? (
                        <li data-testid="nym-stellar-horizon-ledger">
                          {t('Ledger: {value}', { value: stellarHorizonResult.lastLedger })}
                          {stellarHorizonResult.lastLedgerBaseFee
                            ? ` · base fee ${stellarHorizonResult.lastLedgerBaseFee}`
                            : ''}
                        </li>
                      ) : null}
                      {stellarHorizonResult.networkPassphrase ? (
                        <li data-testid="nym-stellar-horizon-network">
                          {t('Network: {value}', { value: stellarHorizonResult.networkPassphrase })}
                        </li>
                      ) : null}
                      {stellarHorizonResult.horizonVersion ? (
                        <li data-testid="nym-stellar-horizon-version">
                          {t('Horizon: {value}', { value: stellarHorizonResult.horizonVersion })}
                        </li>
                      ) : null}
                      {stellarHorizonResult.horizonErrorDetail ? (
                        <li data-testid="nym-stellar-horizon-error-detail">
                          {t('Horizon error: {value}', { value: stellarHorizonResult.horizonErrorDetail })}
                        </li>
                      ) : null}
                      {stellarHorizonResult.responsePreview ? (
                        <li
                          style={{ wordBreak: 'break-all' }}
                          data-testid="nym-stellar-horizon-preview"
                        >
                          {t('Preview: {value}', { value: stellarHorizonResult.responsePreview })}
                        </li>
                      ) : null}
                      <li data-testid="nym-stellar-horizon-message">
                        {stellarHorizonResult.message}
                      </li>
                    </>
                  ) : null}
                </ul>
              </div>
            ) : null}

            {onPublicDataFetch ? (
              <div style={{ display: 'grid', gap: 6 }} data-testid="nym-public-data-panel">
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: '1.1rem',
                    fontSize: '0.75rem',
                    color: 'var(--text-sec)',
                  }}
                  data-nym-public-data-state={publicDataResult?.state ?? 'idle'}
                >
                  <li>
                    {t('Public data: {state} — transport: {transport}', {
                      state: publicDataResult?.state ?? 'idle',
                      transport: publicDataResult?.transport ?? mode,
                    })} (POST {NYM_PUBLIC_DATA_DEFAULT_URL})
                  </li>
                  {publicDataResult ? (
                    <>
                      <li style={{ wordBreak: 'break-all' }} data-testid="nym-public-data-dest">
                        {t('Destination: {value}', { value: publicDataResult.url })}
                      </li>
                      <li data-testid="nym-public-data-duration">
                        {t('Duration: {ms} ms', { ms: publicDataResult.durationMs })}
                      </li>
                      <li data-testid="nym-public-data-http">
                        {t('HTTP: {value}', {
                          value: publicDataResult.httpStatus != null
                            ? `${publicDataResult.httpStatus}${publicDataResult.httpOk ? ' ok' : ''}`
                            : t('n/a'),
                        })}
                      </li>
                      <li data-testid="nym-public-data-probe">
                        {t('Probe: {value}', { value: publicDataResult.probeId })}
                        {publicDataResult.probeMatched ? t(' — echo OK') : ''}
                      </li>
                      {publicDataResult.responsePreview ? (
                        <li
                          style={{ wordBreak: 'break-all' }}
                          data-testid="nym-public-data-preview"
                        >
                          {t('Preview: {value}', { value: publicDataResult.responsePreview })}
                        </li>
                      ) : null}
                      <li data-testid="nym-public-data-message">{publicDataResult.message}</li>
                    </>
                  ) : null}
                </ul>
              </div>
            ) : null}

            {onHttpSmoke ? (
              <div style={{ display: 'grid', gap: 8 }} data-testid="nym-http-smoke-panel">
                <label style={{ fontSize: '0.75rem', color: 'var(--text-sec)' }}>
                  {t('Optional HTTPS test URL')}
                  <input
                    className="input-field"
                    style={{ width: '100%', marginTop: 4 }}
                    value={httpSmokeUrl}
                    disabled={busy || httpSmokeResult?.state === 'running'}
                    placeholder={NYM_HTTP_SMOKE_DEFAULT_URL}
                    data-testid="nym-http-smoke-url"
                    onChange={(e) => setHttpSmokeUrl(e.target.value)}
                  />
                </label>
                <ul
                  style={{
                    margin: 0,
                    paddingLeft: '1.1rem',
                    fontSize: '0.75rem',
                    color: 'var(--text-sec)',
                  }}
                  data-nym-http-smoke-state={httpSmokeResult?.state ?? 'idle'}
                >
                  <li>
                    {t('HTTP smoke: {value}', {
                      value: httpSmokeResult?.state === 'running'
                        ? t('running…')
                        : httpSmokeResult?.state ?? 'idle',
                    })}
                  </li>
                  {httpSmokeResult ? (
                    <>
                      <li style={{ wordBreak: 'break-all' }} data-testid="nym-http-smoke-dest">
                        {t('Destination: {value}', { value: httpSmokeResult.url })}
                      </li>
                      <li data-testid="nym-http-smoke-duration">
                        {t('Duration: {ms} ms', { ms: httpSmokeResult.durationMs })}
                      </li>
                      <li data-testid="nym-http-smoke-http">
                        {t('HTTP: {value}', {
                          value: httpSmokeResult.httpStatus != null
                            ? `${httpSmokeResult.httpStatus}${httpSmokeResult.httpOk ? ' ok' : ''}`
                            : t('n/a'),
                        })}
                      </li>
                      <li data-testid="nym-http-smoke-probe">
                        {t('Probe id: {value}', { value: httpSmokeResult.probeId })}
                        {httpSmokeResult.probeMatched
                          ? t(' — echo verified')
                          : httpSmokeResult.echoedProbeId
                            ? t(' — different echo ({id})', { id: httpSmokeResult.echoedProbeId })
                            : t(' — no echo')}
                      </li>
                      <li data-testid="nym-http-smoke-message">{httpSmokeResult.message}</li>
                    </>
                  ) : null}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
      </details>
    </div>
  );
}

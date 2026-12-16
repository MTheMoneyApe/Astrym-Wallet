/**
 * Popup UI for SPP account surface: private balance, notes, registry, recipient lookup.
 * Uses real IPC (SPP_ACCOUNT_*). Never invents readiness or success.
 */

import React, { useEffect, useState } from 'react';
import { StrKey } from '@solanym/wallet-core';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { sppKeyDerivationMessage, sppRegistrationDigest } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import { getNethermindPublicTestnetContractConfig } from '@solanym/wallet-core/src/stellar/spp/nethermind/nethermindPublicTestnet.js';
import { sendIpcMessage } from './ipc.js';
import { explainSppStatus } from '../shared/sppStatusText.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';

export type SppAccountPanelProps = {
  preparePhase: string;
  prepareGeneration?: number;
  nymConnected: boolean;
  kdfDomain?: string;
  defaultLookupAddress?: string;
};

type Snapshot = {
  userAddress: string;
  poolContract: string;
  registered: boolean | null;
  privateBalanceStroops: string | null;
  noteCount: number | null;
};

type Lookup = {
  address: string;
  found: boolean;
  registryFullySynced: boolean | null;
  networkTipLedger: number | null;
  noteKeyPresent: boolean;
  encryptionKeyPresent: boolean;
};

function digestHex(message: string): string {
  const digest = sppRegistrationDigest(message);
  let hex = '';
  for (let i = 0; i < digest.length; i += 1) {
    hex += digest[i]!.toString(16).padStart(2, '0');
  }
  return hex;
}

/** Same bytes as sppAccountHandlers.sppDerivationV3RegisterFields. Not key material. */
export function sppDerivationV3RegisterFields(kdfDomain: string): {
  noteKeyHex: string;
  encryptionKeyHex: string;
  noteKeyProofHex: string;
  encryptionKeySignatureHex: string;
  ownerSignatureHex: string;
} {
  const commitment = digestHex(sppKeyDerivationMessage(kdfDomain));
  const signatureSlot = commitment + commitment;
  return {
    noteKeyHex: commitment,
    encryptionKeyHex: commitment,
    noteKeyProofHex: commitment,
    encryptionKeySignatureHex: signatureSlot,
    ownerSignatureHex: signatureSlot,
  };
}

const HELD_REGISTRATION_NOTE = 'Registration held: there is no Registration v1 signature yet';

function isBroadcastAwaitingApproval(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null || !('code' in cause)) return false;
  return (cause as { code: unknown }).code === 'BROADCAST_AWAITING_APPROVAL';
}

function stroopsToXlm(stroops: string | null): string {
  if (!stroops) return '—';
  try {
    const n = BigInt(stroops);
    const whole = n / 10_000_000n;
    const frac = (n % 10_000_000n).toString().padStart(7, '0');
    return `${whole.toString()}.${frac} XLM`;
  } catch {
    return stroops;
  }
}

export function SppAccountPanel({
  preparePhase,
  prepareGeneration = 0,
  nymConnected,
  kdfDomain = getNethermindPublicTestnetContractConfig().kdf_domain,
  defaultLookupAddress = '',
}: SppAccountPanelProps) {
  useI18n();
  const writeReady = preparePhase === 'ready';
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [lookupAddress, setLookupAddress] = useState(defaultLookupAddress);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [registerNote, setRegisterNote] = useState<string | null>(null);
  const [registerState, setRegisterState] = useState<'idle' | 'sign-blocked' | 'failed'>('idle');
  const [confirmRegister, setConfirmRegister] = useState(false);
  const [confirmDerivation, setConfirmDerivation] = useState(false);
  const [derivationNote, setDerivationNote] = useState<string | null>(null);
  const contractConfig = getNethermindPublicTestnetContractConfig();
  const derivationMessage = sppKeyDerivationMessage(kdfDomain);
  const derivationAwaiting = nymConnected && preparePhase === 'initializing_write_pool' && Number.isSafeInteger(prepareGeneration) && prepareGeneration > 0;

  const gateClosed = !nymConnected || !writeReady;

  // A failed/restarted prepare flow must never inherit a previous consent UI state.
  // The one-shot token itself lives in the background signer and is never reused.
  useEffect(() => {
    setConfirmDerivation(false);
    setDerivationNote(null);
    setConfirmRegister(false);
  }, [preparePhase, prepareGeneration, kdfDomain, nymConnected]);

  const registerFlowState = busy === 'register' ? 'busy' : registerState;

  const refresh = () => {
    setError(null);
    setBusy('snapshot');
    void sendIpcMessage('SPP_ACCOUNT_SNAPSHOT', {})
      .then((result) => {
        setSnapshot(result);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Could not read the SPP snapshot');
      })
      .finally(() => setBusy(null));
  };

  const sync = () => {
    setError(null);
    setBusy('sync');
    void sendIpcMessage('SPP_ACCOUNT_SYNC', {})
      .then((result) => {
        if (result.snapshot) setSnapshot(result.snapshot);
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'SPP sync failed');
      })
      .finally(() => setBusy(null));
  };

  const doLookup = () => {
    setError(null);
    setLookup(null);
    const address = lookupAddress.trim();
    if (!StrKey.isValidEd25519PublicKey(address)) {
      setError('Enter a valid recipient G…');
      return;
    }
    setBusy('lookup');
    void sendIpcMessage('SPP_RECIPIENT_LOOKUP', { address })
      .then((result) => setLookup(result))
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Recipient lookup failed');
      })
      .finally(() => setBusy(null));
  };

  const approveDerivation = () => {
    setError(null);
    setDerivationNote(null);
    if (!confirmDerivation) {
      setConfirmDerivation(true);
      return;
    }
    setBusy('derive');
    void sendIpcMessage('SPP_AUTHORIZE_KEY_DERIVATION', {
      acknowledgeHighRisk: true,
      kdfDomain,
      prepareGeneration,
    })
      .then(() => {
        setDerivationNote(
          'One-time consent was delivered to the host. The signature only derives the SPP private keys; it does not enable broadcasts.',
        );
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Could not authorize SPP derivation');
      })
      .finally(() => {
        setBusy(null);
        setConfirmDerivation(false);
      });
  };

  const registerKeys = () => {
    setError(null);
    setRegisterNote(null);
    setRegisterState('idle');
    if (!confirmRegister) {
      setConfirmRegister(true);
      return;
    }
    setBusy('register');
    const derived = sppDerivationV3RegisterFields(contractConfig.kdf_domain);
    void sendIpcMessage('SPP_REGISTER_PUBLIC_KEYS', {
      acknowledgeBroadcast: true,
      ...derived,
    })
      .catch((cause: unknown) => {
        if (isBroadcastAwaitingApproval(cause)) {
          setError(null);
          setRegisterState('sign-blocked');
          setRegisterNote(HELD_REGISTRATION_NOTE);
          return;
        }
        setRegisterNote(null);
        setRegisterState('failed');
        setError(cause instanceof Error ? cause.message : 'Key registration failed');
      })
      .finally(() => {
        setBusy(null);
      });
  };

  return (
    <section
      className="card"
      style={{ display: 'grid', gap: 10, marginTop: 12 }}
      data-testid="spp-account-panel"
      data-spp-account-ready={writeReady ? 'yes' : 'no'}
    >
      <h4 style={{ margin: 0, fontSize: '0.9rem' }}>{t('SPP private account')}</h4>
      <p className="text-secondary" style={{ margin: 0, fontSize: '0.75rem' }}>
        {t('Private balance, notes, and recipient discovery use real IPC to the host (Nym). Success is never invented.')}
      </p>
      {gateClosed ? (
        <p className="text-secondary" style={{ margin: 0, fontSize: '0.75rem' }} data-testid="spp-account-gate">
          {t('Requires Nym connected and prepare.phase = ready (write_pool_ready).')}
        </p>
      ) : null}
      {derivationAwaiting ? (
        <div
          className="card"
          data-testid="spp-kdf-approval"
          style={{ display: 'grid', gap: 8, padding: 12 }}
        >
          <strong>{t('Preparation: consent is required before deriving the private keys')}</strong>
          <p className="text-secondary" style={{ margin: 0, fontSize: '0.75rem' }}>
            {t('The host is waiting for this authorization. Only the SEP-53 v3 message below will be signed, to derive and store the SPP note and encryption keys. No transaction is submitted and payments stay disabled.')}
          </p>
          {confirmDerivation ? (
            <div
              data-testid="spp-kdf-review"
              style={{ display: 'grid', gap: 6, fontSize: '0.76rem' }}
            >
              <strong>{t('Review the exact message that will be signed:')}</strong>
              <pre
                className="address-wrap"
                data-testid="spp-kdf-message"
                style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 }}
              >
                {derivationMessage}
              </pre>
              <strong style={{ color: 'var(--danger, #c44)' }}>
                {t('SDK warning: signing this gives full control of the derived private funds. Never sign this message outside Astrym or the official SPP app.')}
              </strong>
              <span className="text-secondary">
                {t('One-time permission, limited to the active account, this KDF domain, and this exact text. It expires in 2 minutes. It does not authorize deposit, transfer, withdraw, or register.')}
              </span>
            </div>
          ) : null}
          <button
            type="button"
            className="btn-secondary"
            data-testid="spp-kdf-approve"
            disabled={busy !== null || derivationNote !== null}
            onClick={approveDerivation}
          >
            {busy === 'derive'
              ? t('Authorizing…')
              : confirmDerivation
                ? t('Confirm one-time KDF signature')
                : t('Review and authorize derivation')}
          </button>
          {derivationNote ? (
            <p role="status" className="text-secondary" style={{ margin: 0, fontSize: '0.75rem' }}>
              {t(derivationNote)}
            </p>
          ) : null}
        </div>
      ) : null}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        <button
          type="button"
          className="btn-secondary"
          data-testid="spp-account-refresh"
          disabled={gateClosed || busy !== null}
          onClick={refresh}
        >
          {busy === 'snapshot' ? t('Reading…') : t('Balance / notes')}
        </button>
        <button
          type="button"
          className="btn-secondary"
          data-testid="spp-account-sync"
          disabled={gateClosed || busy !== null}
          onClick={sync}
        >
          {busy === 'sync' ? t('Sync…') : t('Sync index')}
        </button>
        <button
          type="button"
          className="btn-secondary"
          data-testid="spp-account-register"
          data-confirm={confirmRegister ? 'yes' : 'no'}
          disabled={gateClosed || busy !== null}
          onClick={registerKeys}
        >
          {t('Prepare registration (held)')}
        </button>
      </div>
      {confirmRegister ? (
        <div data-testid="spp-register-review" style={{ fontSize: '0.78rem', display: 'grid', gap: 4 }}>
          <strong>{t('Confirm key registration (Testnet)')}</strong>
          <span>{t('Operation: register_public_keys')}</span>
          <span>{t('Network: Stellar Testnet')}</span>
          <span className="address-wrap">
            {t('Registry: {value}', { value: contractConfig.public_key_registry })}
          </span>
          <span>{t('Owner: the active account')}</span>
          <span className="address-wrap" data-testid="spp-register-message">
            {t('Derivation v3 message: {value}', { value: sppKeyDerivationMessage(contractConfig.kdf_domain) })}
          </span>
          <span>
            {t('maxFee cap: {value} stroops', { value: maxFeeStroopsForOperation('register_public_keys') })}
          </span>
          <span className="text-secondary" data-testid="spp-register-derived">
            {t('The request uses the Derivation v3 message. This screen does not ask you to paste note_key, encryption_key, or signatures.')}
          </span>
          <span className="text-secondary">
            {t('The v3 message creates a new key. A v2 signature is not reused or migrated.')}
          </span>
          <button
            type="button"
            className="btn-secondary"
            data-testid="spp-register-cancel"
            disabled={busy !== null}
            onClick={() => {
              setConfirmRegister(false);
              setRegisterNote(null);
              setRegisterState('idle');
              setError(null);
            }}
          >
            {t('Cancel')}
          </button>
        </div>
      ) : null}

      {snapshot ? (
        <div
          data-testid="spp-account-snapshot"
          style={{ fontSize: '0.78rem', display: 'grid', gap: 4 }}
        >
          <span className="address-wrap">{t('Account: {value}', { value: snapshot.userAddress })}</span>
          <span className="address-wrap">{t('Pool: {value}', { value: snapshot.poolContract })}</span>
          <span data-testid="spp-account-registered">
            {t('Registered: {value}', {
              value: snapshot.registered === null ? t('unknown') : snapshot.registered ? t('Yes') : t('No'),
            })}
          </span>
          <span data-testid="spp-account-balance">
            {t('Private balance: {value}', { value: stroopsToXlm(snapshot.privateBalanceStroops) })}
          </span>
          <span data-testid="spp-account-notes">
            {t('Notes: {value}', { value: snapshot.noteCount === null ? '—' : snapshot.noteCount })}
          </span>
        </div>
      ) : null}

      <label style={{ fontSize: '0.8rem' }}>
        {t('Look up recipient G…')}
        <input
          className="input-field address-wrap"
          style={{ width: '100%', marginTop: 4 }}
          value={lookupAddress}
          disabled={gateClosed || busy !== null}
          data-testid="spp-lookup-address"
          onChange={(event) => setLookupAddress(event.target.value)}
        />
      </label>
      <button
        type="button"
        className="btn-primary"
        data-testid="spp-lookup-submit"
        disabled={gateClosed || busy !== null}
        onClick={doLookup}
      >
        {busy === 'lookup' ? t('Searching…') : t('Search registry')}
      </button>

      {lookup ? (
        <div
          data-testid="spp-lookup-result"
          data-found={lookup.found ? 'yes' : 'no'}
          style={{ fontSize: '0.78rem', display: 'grid', gap: 4 }}
        >
          <span>{lookup.found ? t('Recipient found in the registry') : t('Not found in the registry')}</span>
          <span>{t('Full sync: {value}', { value: lookup.registryFullySynced === null ? '—' : String(lookup.registryFullySynced) })}</span>
          <span>{t('Ledger tip: {value}', { value: lookup.networkTipLedger ?? '—' })}</span>
          <span>{t('noteKey: {note} · encKey: {enc}', {
            note: lookup.noteKeyPresent ? t('Yes') : t('No'),
            enc: lookup.encryptionKeyPresent ? t('Yes') : t('No'),
          })}</span>
        </div>
      ) : null}

      <p
        className="text-secondary"
        style={{ margin: 0, fontSize: '0.75rem' }}
        role="status"
        aria-live="polite"
        data-testid="spp-register-note"
        data-spp-register-state={registerFlowState}
      >
        {registerNote ? t(registerNote) : null}
      </p>
      {error ? (
        <p className="error-text" role="alert" data-testid="spp-account-error">
          {t(explainSppStatus(error).key, explainSppStatus(error).vars)}
        </p>
      ) : null}
    </section>
  );
}

/**
 * Popup UI for SPP account surface: private balance, notes, registry, recipient lookup.
 * Uses real IPC (SPP_ACCOUNT_*). Never invents readiness or success.
 */

import React, { useEffect, useRef, useState } from 'react';
import { StrKey } from '@solanym/wallet-core';
import { sppKeyDerivationMessage, sppRegistrationDigest } from '@solanym/wallet-core/src/stellar/spp/sppSignGate.js';
import {
  getDefaultSppDeploymentConfig,
  resolveSppRegistryForKdfDomain,
} from '../shared/sppDeploymentConfig.js';
import { maxFeeStroopsForOperation } from '@solanym/wallet-core/src/stellar/spp/sppFeePolicy.js';
import { sendIpcMessage } from './ipc.js';
import { explainSppStatus } from '../shared/sppStatusText.js';
import { SPP_PRIVATE_PAYMENTS_AVAILABLE } from '../shared/sppPrivatePayments.js';
import { t } from './i18n/locale.js';
import { useI18n } from './i18n/useI18n.js';
import { useSppSubmissionReconcile } from './useSppSubmissionReconcile.js';

const STELLAR_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export type SppAccountPanelProps = {
  preparePhase: string;
  prepareGeneration?: number;
  nymConnected: boolean;
  senderAddress?: string;
  poolContract?: string;
  kdfDomain?: string;
  defaultLookupAddress?: string;
  /**
   * Vitest only. Production builds ignore this and use SPP_PRIVATE_PAYMENTS_AVAILABLE.
   */
  registrationAvailable?: boolean;
};

type Snapshot = {
  userAddress: string;
  poolContract: string;
  registered: boolean | null;
  registrationMismatch?: boolean | undefined;
  registrationKeys?: { noteKeyHex: string; encryptionKeyHex: string } | undefined;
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
  senderAddress,
  poolContract = '',
  kdfDomain = getDefaultSppDeploymentConfig().kdfDomain,
  defaultLookupAddress = '',
  registrationAvailable: registrationAvailableProp,
}: SppAccountPanelProps) {
  useI18n();
  const registrationAvailable = import.meta.env['MODE'] === 'test'
    ? (registrationAvailableProp ?? SPP_PRIVATE_PAYMENTS_AVAILABLE)
    : SPP_PRIVATE_PAYMENTS_AVAILABLE;
  const reconcile = useSppSubmissionReconcile();
  const writeReady = preparePhase === 'ready';
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [lookupAddress, setLookupAddress] = useState(defaultLookupAddress);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDerivation, setConfirmDerivation] = useState(false);
  const [derivationNote, setDerivationNote] = useState<string | null>(null);
  const revision = useRef(0);
  const [registrationResult, setRegistrationResult] = useState<{ hash: string; confirmed: boolean; failed: boolean } | null>(null);
  const [confirmRegister, setConfirmRegister] = useState(false);
  const [registerNotice, setRegisterNotice] = useState(false);
  const derivationMessage = sppKeyDerivationMessage(kdfDomain);
  const derivationAwaiting = nymConnected && preparePhase === 'initializing_write_pool' && Number.isSafeInteger(prepareGeneration) && prepareGeneration > 0;

  const gateClosed = !nymConnected || !writeReady;

  // A failed/restarted prepare flow must never inherit a previous consent UI state.
  // The one-shot token itself lives in the background signer and is never reused.
  useEffect(() => {
    revision.current++;
    setRegistrationResult(null);
    setConfirmDerivation(false);
    setDerivationNote(null);
    setConfirmRegister(false);
    setRegisterNotice(false);
    setSnapshot(null);
    setLookup(null);
  }, [preparePhase, prepareGeneration, kdfDomain, nymConnected, senderAddress, poolContract]);

  const refresh = () => {
    setError(null);
    setSnapshot(null);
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
    setSnapshot(null);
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

  const registerAccount = () => {
    setError(null);
    if (!registrationAvailable) {
      setRegisterNotice(true);
      return;
    }
    const requestRevision = revision.current;
    if (!confirmRegister || !snapshot?.registrationKeys) {
      setConfirmRegister(true);
      setSnapshot(null);
      setBusy('sync');
      void sendIpcMessage('SPP_ACCOUNT_SYNC', {}).then(result => {
        if (revision.current !== requestRevision) return;
        const row = result.snapshot;
        if (!result.synced || !result.rpcRoutedViaNym || !row ||
            row.userAddress !== senderAddress || row.poolContract !== poolContract) {
          throw new Error('Registration needs the active account and a ready Testnet session.');
        }
        setSnapshot(row);
        if (row.registered === true) setConfirmRegister(false);
        else if (row.registered !== false || !row.registrationKeys || row.registrationMismatch) {
          throw new Error('Could not verify local registration keys. Sync again.');
        }
      }).catch(() => {
        if (revision.current === requestRevision) setError('Could not verify local registration keys. Sync again.');
      }).finally(() => setBusy(null));
      return;
    }
    const account = (senderAddress ?? snapshot?.userAddress ?? '').trim();
    if (!StrKey.isValidEd25519PublicKey(account) || prepareGeneration <= 0) {
      setError('Registration needs the active account and a ready Testnet session.');
      return;
    }
    const fields = snapshot?.registrationKeys;
    if (!fields || snapshot?.registered !== false || snapshot.registrationMismatch ||
        snapshot.userAddress !== account || snapshot.poolContract !== poolContract) {
      setConfirmRegister(false);
      setError('Could not verify local registration keys. Sync again.');
      return;
    }
    const registryContractId = resolveSppRegistryForKdfDomain(kdfDomain);
    setBusy('register');
    void sendIpcMessage('SPP_MINT_OPERATOR_APPROVAL', {
      userConfirmed: true,
      prepareGeneration,
      action: 'register_public_keys',
      account,
      networkPassphrase: STELLAR_TESTNET_PASSPHRASE,
      maxFeeStroops: maxFeeStroopsForOperation('register_public_keys'),
      registryContractId,
      registerNoteKeyHex: fields.noteKeyHex,
      registerEncryptionKeyHex: fields.encryptionKeyHex,
    })
      .then((minted) => {
        if (revision.current !== requestRevision) throw new Error('Registration session changed');
        return sendIpcMessage('SPP_REGISTER_PUBLIC_KEYS', {
        source: 'sdk-v1',
        acknowledgeBroadcast: true,
        noteKeyHex: fields.noteKeyHex,
        encryptionKeyHex: fields.encryptionKeyHex,
        operatorApprovalId: minted.approvalId,
        prepareGeneration,
        });
      })
      .then(async result => {
        if (revision.current !== requestRevision) return;
        if (!result.txHash || !/^[0-9a-f]{64}$/i.test(result.txHash)) throw new Error('Registration hash missing');
        setRegistrationResult({ hash: result.txHash, confirmed: false, failed: result.confirmation === 'failed' });
        if (result.confirmation !== 'confirmed') return;
        const synced = await sendIpcMessage('SPP_ACCOUNT_SYNC', {});
        if (revision.current !== requestRevision) return;
        const row = synced.snapshot;
        if (row?.userAddress === account && row.poolContract === poolContract && synced.synced && synced.rpcRoutedViaNym) {
          setSnapshot(row);
          if (row.registered === true && !row.registrationMismatch) {
            setRegistrationResult({ hash: result.txHash, confirmed: true, failed: false });
          }
        }
      })
      .catch((cause: unknown) => {
        setError(cause instanceof Error ? cause.message : 'Registration could not continue. Try again.');
      })
      .finally(() => {
        setBusy(null);
        setConfirmRegister(false);
      });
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

  return (
    <section
      className="card"
      style={{ display: 'grid', gap: 10, marginTop: 12 }}
      data-testid="spp-account-panel"
      data-spp-account-ready={writeReady ? 'yes' : 'no'}
    >
      <h4 style={{ margin: 0, fontSize: '0.9rem' }}>{t('Private balance')}</h4>
      <p className="text-secondary" style={{ margin: 0, fontSize: '0.75rem' }}>
        {t('Private balance, notes, and recipient discovery use real IPC to the host (Nym). Success is never invented.')}
      </p>
      {gateClosed ? (
        <p className="text-secondary" style={{ margin: 0, fontSize: '0.75rem' }} data-testid="spp-account-gate">
          {t('Connect Nym and finish setup to see your private balance.')}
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
          data-spp-register-state={registrationAvailable ? (confirmRegister ? 'confirm' : 'ready') : 'unavailable'}
          disabled={gateClosed || busy !== null || reconcile.reconciling || snapshot?.registered === true ||
            (!!registrationResult && !registrationResult.failed)}
          onClick={registerAccount}
        >
          {!registrationAvailable
            ? t('Registration is unavailable')
            : busy === 'register'
              ? t('Registering…')
              : confirmRegister && snapshot?.registrationKeys
                ? t('Confirm Testnet registration')
                : t('Review registration')}
        </button>
      </div>
      {!registrationAvailable ? (
        <p className="text-secondary spp-fine" data-testid="spp-register-soon">
          {t('Registration lets other people pay this account privately. It is not available yet, so nothing is submitted.')}
        </p>
      ) : null}
      {registerNotice && !registrationAvailable ? (
        <p className="spp-notice" data-testid="spp-register-blocked" role="status">
          {t('Registration is turned off. Nothing was signed or sent.')}
        </p>
      ) : null}
      {registrationAvailable && confirmRegister ? (
        <div className="card" data-testid="spp-register-review" style={{ display: 'grid', gap: 6, fontSize: '0.76rem' }}>
          <strong>{t('Review this registration')}</strong>
          <span className="address-wrap">{t('Account: {value}', { value: senderAddress ?? '' })}</span>
          {snapshot?.registrationKeys && <details>
            <summary>{t('Public keys')}</summary>
            <div className="address-wrap">{snapshot.registrationKeys.noteKeyHex}</div>
            <div className="address-wrap">{snapshot.registrationKeys.encryptionKeyHex}</div>
          </details>}
          <span data-testid="spp-register-testnet-badge">{t('Testnet')}</span>
          <span>{t('Operation: {value}', { value: t('Register public keys') })}</span>
          <span>{t('Network fee cap: {value}', { value: maxFeeStroopsForOperation('register_public_keys') })}</span>
          <span className="address-wrap">{t('Registry: {value}', { value: resolveSppRegistryForKdfDomain(kdfDomain) })}</span>
        </div>
      ) : null}

      {registrationResult && <div role="status" className="address-wrap">
        {t(registrationResult.confirmed ? 'Registration verified on Testnet.' : registrationResult.failed
          ? 'Registration failed on Testnet.' : 'Registration pending verification. Do not retry yet.')}
        <div>{registrationResult.hash}</div>
      </div>}
      {snapshot ? (
        <div
          data-testid="spp-account-snapshot"
          style={{ fontSize: '0.78rem', display: 'grid', gap: 4 }}
        >
          <span className="address-wrap">{t('Account: {value}', { value: snapshot.userAddress })}</span>
          <span className="address-wrap">{t('Pool: {value}', { value: snapshot.poolContract })}</span>
          {snapshot.registrationMismatch && <span role="alert">{t('The registered keys differ from this wallet. Check the account and recovery phrase before receiving funds.')}</span>}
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
        data-spp-register-state="coming-soon"
      />
      {error ? (
        <p className="error-text" role="alert" data-testid="spp-account-error">
          {t(explainSppStatus(error).key, explainSppStatus(error).vars)}
        </p>
      ) : null}
    </section>
  );
}

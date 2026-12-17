import React, { useEffect, useRef, useState } from 'react';
import { StrKey } from '@solanym/wallet-core';
import { xlmToStroops } from '@solanym/wallet-core/src/stellar/spp/sppNymOption.js';
import { sendIpcMessage } from './ipc.js';
import { t } from './i18n/locale.js';

type Props = { sender: string; pool: string; amount: string; recipient: string };

function xlm(n: string) {
  return n.padStart(8, '0').replace(/(\d{7})$/, '.$1').replace(/\.?0+$/, '');
}

// The parent remounts this check on draft, account or session changes.
export function SppTransferCheck({ sender, pool, amount, recipient }: Props) {
  const active = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [quote, setQuote] = useState<{ balance: string; fee: string; max: string } | null>(null);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (!quote || busy) return;
    const id = window.setTimeout(() => {
      setQuote(null);
      setMessage('Check again for current values.');
    }, 60000);
    return () => window.clearTimeout(id);
  }, [quote, busy]);

  async function check() {
    if (busy) return;
    setQuote(null);
    setMessage('');
    if (!StrKey.isValidContract(pool) || !StrKey.isValidEd25519PublicKey(sender)) {
      return setMessage('Reconnect your private account.');
    }
    if (!StrKey.isValidEd25519PublicKey(recipient) || recipient === sender) {
      return setMessage('Enter another Stellar address starting with G.');
    }
    let requested: bigint;
    try {
      requested = BigInt(xlmToStroops(amount));
    } catch {
      return setMessage('Enter a positive XLM amount with up to 7 decimal places.');
    }
    setBusy(true);
    try {
      const { snapshot, rpcRoutedViaNym, synced } = await sendIpcMessage('SPP_ACCOUNT_SYNC', {});
      if (!active.current) return;
      if (!synced || !rpcRoutedViaNym || !snapshot || snapshot.userAddress !== sender || snapshot.poolContract !== pool) {
        return setMessage('Reconnect your private account.');
      }
      if (snapshot.registrationMismatch) return setMessage('The registered keys differ from this wallet. Check the account and recovery phrase before receiving funds.');
      if (snapshot.registered === false) return setMessage('Your public keys are not registered on Testnet. Registration is currently unavailable.');
      const { privateBalanceStroops: balance, poolFeeStroops: fee, maxSpendStroops: max } = snapshot;
      if (snapshot.registered !== true || !balance || !/^\d+$/.test(balance) || !fee || !max || BigInt(max) > BigInt(balance)) {
        return setMessage('Could not verify the account or pool fee. Try again.');
      }
      setQuote({ balance: xlm(balance), fee: xlm(fee), max: xlm(max) });
      if (requested > BigInt(max)) return setMessage('Amount exceeds the private spend limit.');
      const result = await sendIpcMessage('SPP_RECIPIENT_LOOKUP', { address: recipient });
      if (!active.current) return;
      if (!result.rpcRoutedViaNym || result.address !== recipient || result.registryFullySynced !== true) {
        return setMessage('Registry check incomplete. Retry with Nym connected.');
      }
      if (!result.found || !result.noteKeyPresent || !result.encryptionKeyPresent) {
        return setMessage('Recipient needs both public keys registered for private payments.');
      }
      setMessage('Recipient keys found. Nothing was signed or sent.');
    } catch {
      if (active.current) setMessage('Registry check incomplete. Retry with Nym connected.');
    } finally {
      if (active.current) setBusy(false);
    }
  }

  return (
    <div className="spp-stack">
      <button type="button" className="btn-primary" data-testid="spp-check" disabled={busy} onClick={() => void check()}>
        {busy ? t('Checking via Nym…') : t('Check private transfer on Testnet')}
      </button>
      <div role="status" className="spp-stack">
        {quote && <>
          <span>{t('Private balance · {value} XLM', { value: quote.balance })}</span>
          <span>{t('Pool fee per step · {value} XLM', { value: quote.fee })}</span>
          <span>{t('Maximum spend · {value} XLM', { value: quote.max })}</span>
        </>}
        {message && <span>{t(message)}</span>}
      </div>
    </div>
  );
}

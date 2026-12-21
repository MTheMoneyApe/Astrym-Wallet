/**
 * Browser host for Phase C Step 2. Loads the pin-matched SPP runtime and
 * performs deposit / transfer / withdraw only. Signing stays in the Node runner.
 * register_public_keys is never invoked.
 */

const statusEl = document.getElementById('status');

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

let runToken = '';
let currentStep = '';

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-c2-run-token': runToken,
    },
    body: JSON.stringify(body),
  });
  const payload = await response.json();
  if (!response.ok) {
    throw new Error(typeof payload?.error === 'string' ? payload.error : `host ${path} failed`);
  }
  return payload;
}

function createRemoteSigner(address) {
  return {
    async getPublicKey() {
      return address;
    },
    async signMessage(message, opts) {
      return postJson('/sign', {
        kind: 'message',
        input: message,
        opts: opts ?? null,
        step: currentStep,
        signerAddress: address,
      });
    },
    async signTransaction(xdr, opts) {
      return postJson('/sign', {
        kind: 'transaction',
        input: xdr,
        opts: opts ?? null,
        step: currentStep,
        signerAddress: address,
      });
    },
    async signAuthEntry(xdr, opts) {
      return postJson('/sign', {
        kind: 'auth_entry',
        input: xdr,
        opts: opts ?? null,
        step: currentStep,
        signerAddress: address,
      });
    },
  };
}

function sanitizeHostText(value) {
  let text = String(value ?? '');
  text = text.replace(/\bS[A-Z2-7]{55}\b/g, '[redacted-secret]');
  text = text.replace(
    /((?:secret(?:Key|Seed)?|seed|mnemonic|spendingKey|privateKey)\s*[:=]\s*)(['"]?)([^'"\s,}]+)(\2)/gi,
    '$1$2[redacted]$2',
  );
  text = text.replace(/\b[0-9a-fA-F]{64}\b/g, '[redacted-hex]');
  if (text.length > 240) text = `${text.slice(0, 240)}…`;
  return text;
}

function hashesOf(result, label) {
  if (!result || typeof result !== 'object') {
    throw new Error(`${label} returned no result`);
  }
  const status = typeof result.status === 'string' && result.status.length > 0 ? result.status : 'ok';
  if (status !== 'ok') {
    const parts = [`${label} status=${sanitizeHostText(status)}`];
    if (result.code !== undefined && result.code !== null && result.code !== '') {
      parts.push(`code=${sanitizeHostText(result.code)}`);
    }
    if (typeof result.message === 'string' && result.message.length > 0) {
      parts.push(`message=${sanitizeHostText(result.message)}`);
    }
    throw new Error(parts.join(' '));
  }
  const hashes = Array.isArray(result.hashes) ? result.hashes : [];
  if (hashes.length === 0) {
    throw new Error(`${label} returned no hash`);
  }
  for (const hash of hashes) {
    if (typeof hash !== 'string' || hash.length === 0) {
      throw new Error(`${label} returned an empty hash`);
    }
  }
  return hashes;
}

async function openAccount(client, address, networkPassphrase) {
  const signer = createRemoteSigner(address);
  const account = await client.account(
    {
      userAddress: address,
      networkPassphrase,
    },
    signer,
  );
  await account.derivePrivacyKeys();
  const registered = await account.isRegistered();
  if (!registered) {
    throw new Error(`account ${address} is not registered; C2 will not call registerPublicKeys`);
  }
  return account;
}

async function main() {
  const config = await fetch('/config').then((response) => {
    if (!response.ok) throw new Error('C2 host config is unavailable');
    return response.json();
  });

  const allowed = new Set(['deposit', 'transfer', 'withdraw', 'all']);
  if (!allowed.has(config.step)) {
    throw new Error('C2 host refused an unexpected step');
  }
  if (config.networkPassphrase !== 'Test SDF Network ; September 2015') {
    throw new Error('C2 host refused a non-Testnet passphrase');
  }
  const deployment = config.deployment ?? 'nethermind';
  const expectedPool =
    deployment === 'astrym-testnet'
      ? 'CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN'
      : deployment === 'nethermind'
        ? 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW'
        : null;
  if (!expectedPool || config.poolContractId !== expectedPool) {
    throw new Error('C2 host refused an unexpected pool contract');
  }
  if (config.tokenContractId !== 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC') {
    throw new Error('C2 host refused an unexpected token contract');
  }
  if (config.contractConfig && typeof config.contractConfig === 'object') {
    const expectedRegistry =
      deployment === 'astrym-testnet'
        ? 'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6'
        : 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
    const expectedKdf = deployment === 'astrym-testnet' ? 'Astrym' : 'Nethermind';
    if (
      typeof config.contractConfig.public_key_registry === 'string' &&
      config.contractConfig.public_key_registry !== expectedRegistry
    ) {
      throw new Error('C2 host refused an unexpected registry contract');
    }
    if (
      typeof config.contractConfig.kdf_domain === 'string' &&
      config.contractConfig.kdf_domain !== expectedKdf
    ) {
      throw new Error('C2 host refused an unexpected KDF domain');
    }
  }
  if (typeof config.runToken !== 'string' || config.runToken.length !== 64) {
    throw new Error('C2 host refused a missing run token');
  }
  if (typeof config.amountStroops !== 'string' || !/^[1-9][0-9]*$/.test(config.amountStroops)) {
    throw new Error('C2 host refused an invalid amount');
  }
  const poolFeeStroops =
    typeof config.poolFeeStroops === 'string' && /^[1-9][0-9]*$/.test(config.poolFeeStroops)
      ? BigInt(config.poolFeeStroops)
      : 1_000_000n;
  const maxAmountStroops = 100_000_000n;
  const baseAmount = BigInt(config.amountStroops);
  const depositAmount = config.step === 'all' ? baseAmount + 2n * poolFeeStroops : baseAmount;
  const transferAmount = config.step === 'all' ? baseAmount + poolFeeStroops : baseAmount;
  const withdrawAmount = baseAmount;
  if (depositAmount > maxAmountStroops || transferAmount > maxAmountStroops || withdrawAmount > maxAmountStroops) {
    throw new Error('C2 host refused an amount above the C2 ceiling');
  }
  runToken = config.runToken;
  currentStep = config.step === 'all' ? 'deposit' : config.step;

  const ephemeralStorageKey = crypto.getRandomValues(new Uint8Array(32));
  let client;
  try {
    setStatus('loading-runtime');
    const sdk = await import('/runtime/js/index.js');
    await sdk.default({ module_or_path: '/runtime/dist/stellar_private_payments_web_bg.wasm' });

    setStatus('opening-storage');
    const storage = await sdk.Storage.open({
      workerUrl: new URL('/runtime/dist/workers/storage-worker.js', window.location.origin).href,
      keyProvider: async () => new Uint8Array(ephemeralStorageKey),
      createNew: true,
    });

    setStatus('creating-client');
    const bootnodeUrl =
      typeof config.bootnodeUrl === 'string' && config.bootnodeUrl.length > 0
        ? config.bootnodeUrl
        : null;
    const clientOptions = {
      rpcUrl: config.rpcUrl,
      storage,
      contractConfig: config.contractConfig,
      circuitLock: config.circuitLock,
      circuitsBaseUrl: new URL('/runtime/dist/circuits/', window.location.origin).href,
      proverWorkerUrl: new URL('/runtime/dist/workers/prover-worker.js', window.location.origin).href,
    };
    if (bootnodeUrl) clientOptions.bootnodeUrl = bootnodeUrl;
    client = await sdk.Client.new(clientOptions);

    setStatus('syncing');
    await client.sync();

    const steps = config.step === 'all' ? ['deposit', 'transfer', 'withdraw'] : [config.step];
    const txHashes = [];

    let accountA = null;
    let accountB = null;
    if (steps.includes('deposit') || steps.includes('transfer')) {
      currentStep = steps.includes('deposit') ? 'deposit' : 'transfer';
      accountA = await openAccount(client, config.walletA, config.networkPassphrase);
    }

    for (const step of steps) {
      currentStep = step;
      if (step === 'deposit') {
        setStatus('deposit');
        const pool = await accountA.pool({ poolContract: config.poolContractId });
        txHashes.push(...hashesOf(await pool.deposit(depositAmount), 'deposit'));
      } else if (step === 'transfer') {
        setStatus('transfer');
        if (!accountA) {
          accountA = await openAccount(client, config.walletA, config.networkPassphrase);
        }
        const pool = await accountA.pool({ poolContract: config.poolContractId });
        // Recipient is wallet B's public G-address only. Transfer must not open
        // wallet B or request a wallet B KDF/signature.
        txHashes.push(...hashesOf(await pool.transfer(config.walletB, transferAmount), 'transfer'));
      } else if (step === 'withdraw') {
        setStatus('withdraw');
        if (!accountB) {
          accountB = await openAccount(client, config.walletB, config.networkPassphrase);
        }
        const pool = await accountB.pool({ poolContract: config.poolContractId });
        txHashes.push(
          ...hashesOf(await pool.withdraw(withdrawAmount, config.withdrawTo ?? config.walletB), 'withdraw'),
        );
      } else {
        throw new Error('C2 host refused an unexpected step');
      }
      await client.sync();
    }

    await postJson('/result', {
      ok: true,
      step: config.step,
      walletA: config.walletA,
      walletB: config.walletB,
      amountStroops: config.amountStroops,
      txHashes,
    });
    setStatus('flow-complete');
  } finally {
    ephemeralStorageKey.fill(0);
    client?.dispose?.();
  }
}

main().catch(async (error) => {
  const message = error instanceof Error ? error.message : String(error);
  setStatus('failed');
  try {
    await postJson('/result', { ok: false, error: message });
  } catch {
    // The runner times out if the result channel is gone.
  }
});

/**
 * Browser host for Phase C Step 1. Loads the pin-matched SPP runtime and
 * performs register_public_keys only. Signing stays in the Node runner.
 * Deposit, transfer, and withdraw are never invoked.
 */

const statusEl = document.getElementById('status');

function setStatus(text) {
  if (statusEl) statusEl.textContent = text;
}

let runToken = '';

async function postJson(path, body) {
  const response = await fetch(path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-c1-run-token': runToken,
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
      return postJson('/sign', { kind: 'message', input: message, opts: opts ?? null });
    },
    async signTransaction(xdr, opts) {
      return postJson('/sign', { kind: 'transaction', input: xdr, opts: opts ?? null });
    },
    async signAuthEntry(xdr, opts) {
      return postJson('/sign', { kind: 'auth_entry', input: xdr, opts: opts ?? null });
    },
  };
}

async function main() {
  const config = await fetch('/config').then((response) => {
    if (!response.ok) throw new Error('C1 host config is unavailable');
    return response.json();
  });

  if (config.operation !== 'register_public_keys' && config.operation !== 'status') {
    throw new Error('C1 host refused a non-register operation');
  }
  if (config.networkPassphrase !== 'Test SDF Network ; September 2015') {
    throw new Error('C1 host refused a non-Testnet passphrase');
  }
  const deployment = config.deployment ?? 'nethermind';
  const expectedRegistry =
    deployment === 'astrym-testnet'
      ? 'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6'
      : deployment === 'nethermind'
        ? 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E'
        : null;
  if (!expectedRegistry || config.registryContractId !== expectedRegistry) {
    throw new Error('C1 host refused an unexpected registry contract');
  }
  if (config.contractConfig && typeof config.contractConfig === 'object') {
    if (
      typeof config.contractConfig.public_key_registry === 'string' &&
      config.contractConfig.public_key_registry !== expectedRegistry
    ) {
      throw new Error('C1 host refused an unexpected registry contract');
    }
    const expectedKdf = deployment === 'astrym-testnet' ? 'Astrym' : 'Nethermind';
    if (
      typeof config.contractConfig.kdf_domain === 'string' &&
      config.contractConfig.kdf_domain !== expectedKdf
    ) {
      throw new Error('C1 host refused an unexpected KDF domain');
    }
  }
  if (typeof config.runToken !== 'string' || config.runToken.length !== 64) {
    throw new Error('C1 host refused a missing run token');
  }
  runToken = config.runToken;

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

    const signer = createRemoteSigner(config.userAddress);
    const account = await client.account(
      {
        userAddress: config.userAddress,
        networkPassphrase: config.networkPassphrase,
      },
      signer,
    );

    setStatus('deriving-keys');
    await account.derivePrivacyKeys();

    // register_public_keys talks to the Registry contract directly and does not
    // need historical event sync. isRegistered() and client.sync() do.
    const needsEventSync = config.operation === 'status' || Boolean(bootnodeUrl);
    let registered = false;
    if (needsEventSync) {
      await client.sync();
      registered = await account.isRegistered();
    }

    if (config.operation === 'status') {
      await postJson('/result', {
        ok: true,
        operation: 'status',
        userAddress: config.userAddress,
        registered,
        txHash: null,
      });
      setStatus('status-complete');
      return;
    }

    if (registered) {
      await postJson('/result', {
        ok: true,
        operation: 'register_public_keys',
        userAddress: config.userAddress,
        registered: true,
        alreadyRegistered: true,
        txHash: null,
      });
      setStatus('already-registered');
      return;
    }

    setStatus('registering');
    const txHash = await account.registerPublicKeys();
    if (!txHash || typeof txHash !== 'string') {
      throw new Error('registerPublicKeys returned no hash');
    }
    await postJson('/result', {
      ok: true,
      operation: 'register_public_keys',
      userAddress: config.userAddress,
      registered: true,
      alreadyRegistered: false,
      txHash,
    });
    setStatus('register-complete');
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

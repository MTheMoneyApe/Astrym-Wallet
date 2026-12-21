/**
 * Offline C1 runner tests. No live Testnet, Friendbot, signing, or broadcast.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  Account,
  Address,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  hash,
  xdr,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const RUNNER = join(REPO_ROOT, 'scripts/spp-c1-register-runner.mjs');
const AUTH_ENV = 'SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const REGISTRY = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
const FAKE_SECRET = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FAKE_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';

function runRunner(
  args: string[],
  env: Record<string, string | undefined> = {},
): { status: number | null; stdout: string; stderr: string } {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    ...env,
  };
  if (!Object.prototype.hasOwnProperty.call(env, AUTH_ENV)) {
    delete merged[AUTH_ENV];
  }
  if (!Object.prototype.hasOwnProperty.call(env, 'SPP_SDK_ROOT')) {
    delete merged['SPP_SDK_ROOT'];
  }
  const result = spawnSync(process.execPath, [RUNNER, ...args], {
    cwd: REPO_ROOT,
    env: merged,
    encoding: 'utf8',
    timeout: 20000,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

function combined(result: { stdout: string; stderr: string }): string {
  return `${result.stdout}\n${result.stderr}`;
}

function writeTempWallet(): string {
  const dir = mkdtempSync(join(tmpdir(), 'spp-c1-wallet-'));
  const path = join(dir, 'wallet.json');
  writeFileSync(
    path,
    JSON.stringify({
      publicKey: FAKE_ADDRESS,
      secretKey: FAKE_SECRET,
      mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    }),
  );
  return path;
}

describe('Phase C · C1 register_public_keys runner', () => {
  it('defaults to fail-closed dry-run and prints a sanitized offline plan', () => {
    const result = runRunner([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('mode=dry-run');
    expect(result.stdout).toContain('signed=false');
    expect(result.stdout).toContain('broadcast=false');
    expect(result.stdout).toContain('writeTx=none');
    expect(result.stdout).toContain(`networkPassphrase=${TESTNET_PASSPHRASE}`);
    expect(result.stdout).toContain('rpcUrl=https://soroban-testnet.stellar.org');
    expect(result.stdout).toContain(`registryContractId=${REGISTRY}`);
    expect(result.stdout).toContain('kdfDomain=Nethermind');
    expect(result.stdout).toContain('result=PASS');
    expect(combined(result)).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('refuses --execute without SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1', () => {
    const result = runRunner(['--execute']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/requires SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1/);
    expect(combined(result)).toContain('result=FAIL');
    expect(combined(result)).not.toContain('mode=execute');
  });

  it('refuses SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1 without --execute', () => {
    const result = runRunner(['--dry-run'], { [AUTH_ENV]: '1' });
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/requires --execute/);
    expect(combined(result)).toContain('result=FAIL');
    expect(combined(result)).not.toContain('signed=true');
  });

  it('rejects a non-Testnet passphrase', () => {
    const result = runRunner(['--passphrase', 'Public Global Stellar Network ; September 2015']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not Stellar Testnet/);
  });

  it('rejects a non-Testnet RPC URL', () => {
    const result = runRunner(['--rpc', 'https://soroban.stellar.org']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not the Stellar Testnet Soroban endpoint/);
  });

  it('rejects an unexpected registry contract ID', () => {
    const result = runRunner([
      '--registry',
      'CARXHKOPSGMUMFRDI72KNCRENVOTCJIGXPCPYOW42APDY2NEYF7CLKIL',
    ]);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not the pinned Testnet public_key_registry/);
  });

  it('never prints wallet secrets, seeds, or mnemonics from an explicit wallet file', () => {
    const walletFile = writeTempWallet();
    const result = runRunner(['--dry-run', '--wallet-file', walletFile]);
    const output = combined(result);
    expect(result.status).toBe(0);
    expect(output).toContain(`userAddress=${FAKE_ADDRESS}`);
    expect(output).not.toContain(FAKE_SECRET);
    expect(output).not.toContain('abandon abandon');
    expect(output).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('does not read the default wallets path unless that path is passed explicitly', () => {
    const result = runRunner(['--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('userAddress=unset');
    expect(result.stdout).not.toContain('/tmp/spp-e2e-test-wallets.json');
  });

  it('defaults --deployment to nethermind and accepts astrym-testnet offline', () => {
    const omitted = runRunner(['--dry-run']);
    expect(omitted.status).toBe(0);
    expect(omitted.stdout).toContain('deployment=nethermind');
    expect(omitted.stdout).toContain(`registryContractId=${REGISTRY}`);
    expect(omitted.stdout).toContain('kdfDomain=Nethermind');

    const explicit = runRunner(['--dry-run', '--deployment', 'nethermind']);
    expect(explicit.status).toBe(0);
    expect(explicit.stdout).toContain('deployment=nethermind');
    expect(explicit.stdout).toContain(`registryContractId=${REGISTRY}`);

    const astrym = runRunner(['--dry-run', '--deployment', 'astrym-testnet']);
    expect(astrym.status).toBe(0);
    expect(astrym.stdout).toContain('deployment=astrym-testnet');
    expect(astrym.stdout).toContain(
      'registryContractId=CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6',
    );
    expect(astrym.stdout).toContain('kdfDomain=Astrym');
    expect(astrym.stdout).toContain('signed=false');
    expect(astrym.stdout).toContain('result=PASS');
  });

  it('rejects an unknown --deployment value', () => {
    const result = runRunner(['--dry-run', '--deployment', 'other']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/deployment must be nethermind or astrym-testnet/);
    expect(combined(result)).toContain('result=FAIL');
  });

  it('fails closed when SPP_SDK_ROOT is set but WASM pins do not match', () => {
    const emptyRoot = mkdtempSync(join(tmpdir(), 'spp-c1-empty-sdk-'));
    const result = runRunner(['--dry-run', '--spp-sdk-root', emptyRoot]);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/missing|WASM|pin/i);
  });

  it('refuses dual-authorized execute when circuits are missing, before any write', () => {
    const walletFile = writeTempWallet();
    const emptyRoot = mkdtempSync(join(tmpdir(), 'spp-c1-exec-sdk-'));
    const result = runRunner(
      ['--execute', '--wallet-file', walletFile, '--spp-sdk-root', emptyRoot],
      { [AUTH_ENV]: '1' },
    );
    const output = combined(result);
    expect(result.status).not.toBe(0);
    expect(output).toMatch(/missing|circuits|WASM|pin/i);
    expect(output).not.toContain(FAKE_SECRET);
    expect(output).not.toContain('mode=execute');
  });
});

type C1RunnerModule = {
  C1_KDF_DOMAIN: string;
  C1_MAX_FEE_STROOPS: number;
  C1_RUN_TOKEN_HEADER: string;
  createC1SignSession: () => { txSigns: number; messageSigns: number; authSigns: number };
  createC1RunToken: () => string;
  assertC1BearerToken: (provided: unknown, expected: string) => void;
  assertC1SignMessage: (message: string) => void;
  signRequest: (
    sdk: typeof import('@stellar/stellar-sdk'),
    keypair: Keypair,
    body: { kind: string; input: string; opts?: { networkPassphrase?: string } | null },
    passphrase: string,
    session?: { txSigns: number; messageSigns: number; authSigns: number },
  ) => Promise<unknown>;
  safeJoin: (root: string, rel: string) => string;
  verifySppWorkerScripts: (sdkRoot: string) => void;
  parseArgs: (argv: string[]) => { execute: boolean; status: boolean; bootnodeUrl: string | null };
  sanitizeText: (value: unknown) => string;
  assertC1LocalRequest: (headers: Record<string, string | undefined>, port: number) => void;
  assertC1JsonContentType: (contentType: unknown) => void;
  readBody: (req: AsyncIterable<Buffer | string>, maxBytes?: number) => Promise<string>;
  resolveC1RuntimeFile: (root: string, rel: string) => string | null;
  C1_MAX_BODY_BYTES: number;
  C1_SECURITY_HEADERS: Record<string, string>;
  assertC1BootnodeUrl: (bootnodeUrl: unknown) => string | null;
  c1ConnectSrc: (bootnodeUrl?: string | null) => string;
  c1SecurityHeaders: (bootnodeUrl?: string | null) => Record<string, string>;
};

async function loadRunner(): Promise<C1RunnerModule> {
  return import(pathToFileURL(RUNNER).href) as Promise<C1RunnerModule>;
}

function buildAuthInvocation(
  contract: string,
  fn: string,
  subInvocations: xdr.SorobanAuthorizedInvocation[] = [],
): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(contract).toScAddress(),
        functionName: fn,
        args: [],
      }),
    ),
    subInvocations,
  });
}

function buildRegisterXdr(
  keypair: Keypair,
  opts: {
    fee?: string;
    contract?: string;
    fn?: string;
    extraOp?: boolean;
    auth?: xdr.SorobanAuthorizationEntry[];
  } = {},
): string {
  const builder = new TransactionBuilder(new Account(keypair.publicKey(), '10'), {
    fee: opts.fee ?? '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({
    contract: opts.contract ?? REGISTRY,
    function: opts.fn ?? 'register',
    args: [],
    ...(opts.auth ? { auth: opts.auth } : {}),
  }));
  if (opts.extraOp) {
    builder.addOperation(Operation.invokeContractFunction({
      contract: REGISTRY,
      function: 'register',
      args: [],
    }));
  }
  return builder.setTimeout(30).build().toXDR();
}

function buildRegisterAuthXdr(contract = REGISTRY, fn = 'register'): string {
  const invocation = new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: Address.fromString(contract).toScAddress(),
        functionName: fn,
        args: [],
      }),
    ),
    subInvocations: [],
  });
  return xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId: hash(Buffer.from(Networks.TESTNET)),
      nonce: xdr.Int64.fromString('1'),
      signatureExpirationLedger: 100,
      invocation,
    }),
  ).toXDR('base64');
}

describe('Phase C · C1 runner review fixes', () => {
  it('rejects register signing for the wrong contract, function, multi-op, fee, and second tx', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const keypair = Keypair.random();
    const session = runner.createC1SignSession();

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair, { contract: 'CARXHKOPSGMUMFRDI72KNCRENVOTCJIGXPCPYOW42APDY2NEYF7CLKIL' }),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session)).rejects.toThrow(/pinned public_key_registry/);

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair, { fn: 'transact' }),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session)).rejects.toThrow(/register_public_keys/);

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair, { extraOp: true }),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session)).rejects.toThrow(/exactly one operation/);

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair, { fee: String(runner.C1_MAX_FEE_STROOPS + 1) }),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session)).rejects.toThrow(/exceeds the C1 ceiling/);

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair),
      opts: { networkPassphrase: 'Public Global Stellar Network ; September 2015' },
    }, TESTNET_PASSPHRASE, session)).rejects.toThrow(/non-Testnet passphrase/);

    await runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session);

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session)).rejects.toThrow(/max 1 transaction signature/);

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'auth_entry',
      input: buildRegisterAuthXdr(REGISTRY, 'transact'),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession())).rejects.toThrow(/register_public_keys/);

    expect(() => runner.assertC1SignMessage('not a nethermind message')).toThrow(/Nethermind KDF/);
    runner.assertC1SignMessage(
      'Privacy Pool Key Derivation [v3] (Nethermind)\nWARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.',
    );
  });

  it('rejects missing or wrong per-run bearer tokens with a timing-safe compare', async () => {
    const runner = await loadRunner();
    const token = runner.createC1RunToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(() => runner.assertC1BearerToken(undefined, token)).toThrow(/missing/);
    expect(() => runner.assertC1BearerToken('00'.repeat(32), token)).toThrow(/invalid/);
    expect(() => runner.assertC1BearerToken(token, token)).not.toThrow();
    expect(runner.C1_RUN_TOKEN_HEADER).toBe('x-c1-run-token');
  });

  it('rejects sibling-prefix and parent-path escapes in safeJoin', async () => {
    const runner = await loadRunner();
    const root = mkdtempSync(join(tmpdir(), 'spp-c1-root-'));
    const sibling = `${root}-evil`;
    expect(() => runner.safeJoin(root, sibling)).toThrow(/outside the runtime root/);
    expect(() => runner.safeJoin(root, '../outside.js')).toThrow(/outside the runtime root/);
    expect(() => runner.safeJoin(root, 'dist/\0worker.js')).toThrow(/outside the runtime root/);
    expect(runner.safeJoin(root, 'dist/workers/storage-worker.js')).toBe(
      join(root, 'dist/workers/storage-worker.js'),
    );
  });

  it('rejects worker scripts whose SHA-256 does not match the runtime manifest', async () => {
    const runner = await loadRunner();
    const root = mkdtempSync(join(tmpdir(), 'spp-c1-workers-'));
    mkdirSync(join(root, 'dist/workers'), { recursive: true });
    writeFileSync(join(root, 'dist/workers/prover-worker.js'), 'tampered-prover-worker');
    writeFileSync(join(root, 'dist/workers/prover-worker-module.js'), 'tampered-prover-worker-module');
    writeFileSync(join(root, 'dist/workers/storage-worker.js'), 'tampered-storage-worker');
    writeFileSync(join(root, 'dist/workers/storage-worker-module.js'), 'tampered-storage-worker-module');
    expect(() => runner.verifySppWorkerScripts(root)).toThrow(/does not match the versioned manifest pin/);

    const vendor = join(
      REPO_ROOT,
      'vendor/spp-canonical/8280c686ffc2d55c06a23aec92defb3e21850dd695bcb47a69ac45018b721027',
    );
    writeFileSync(join(root, 'dist/workers/prover-worker.js'), readFileSync(join(vendor, 'prover-worker.js')));
    writeFileSync(join(root, 'dist/workers/prover-worker-module.js'), readFileSync(join(vendor, 'prover-worker-module.js')));
    writeFileSync(join(root, 'dist/workers/storage-worker.js'), readFileSync(join(vendor, 'storage-worker.js')));
    writeFileSync(join(root, 'dist/workers/storage-worker-module.js'), readFileSync(join(vendor, 'storage-worker-module.js')));
    expect(() => runner.verifySppWorkerScripts(root)).not.toThrow();
  });
});

describe('Phase C · C1 runner Marco hardening', () => {
  it('rejects bad Host, Origin, Content-Type, and oversized bodies', async () => {
    const runner = await loadRunner();
    expect(() => runner.assertC1LocalRequest({ host: '127.0.0.1:9' }, 9)).not.toThrow();
    expect(() => runner.assertC1LocalRequest({ host: 'localhost:9' }, 9)).toThrow(/Host/);
    expect(() => runner.assertC1LocalRequest({
      host: '127.0.0.1:9',
      origin: 'http://evil.example',
    }, 9)).toThrow(/cross-origin/);
    expect(() => runner.assertC1LocalRequest({
      host: '127.0.0.1:9',
      origin: 'http://127.0.0.1:9',
      'sec-fetch-site': 'cross-site',
    }, 9)).toThrow(/cross-site/);
    expect(() => runner.assertC1JsonContentType('application/json')).not.toThrow();
    expect(() => runner.assertC1JsonContentType('application/json; charset=utf-8')).not.toThrow();
    expect(() => runner.assertC1JsonContentType('text/plain')).toThrow(/application\/json/);

    async function* oversized() {
      yield Buffer.alloc(runner.C1_MAX_BODY_BYTES + 1);
    }
    await expect(runner.readBody(oversized())).rejects.toThrow(/size cap/);
    expect(runner.C1_SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    expect(runner.C1_SECURITY_HEADERS['Cache-Control']).toBe('no-store');
    expect(runner.C1_SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    expect(runner.C1_SECURITY_HEADERS['Content-Security-Policy']).toContain("default-src 'none'");
    const csp = runner.C1_SECURITY_HEADERS['Content-Security-Policy'] ?? '';
    expect(csp).toContain("script-src 'self' 'wasm-unsafe-eval'");
    const connectSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('connect-src '));
    expect(connectSrc).toBe("connect-src 'self' https://soroban-testnet.stellar.org");
  });

  it('rejects non-allowlisted runtime paths and symlink escapes', async () => {
    const runner = await loadRunner();
    const root = mkdtempSync(join(tmpdir(), 'spp-c1-runtime-'));
    mkdirSync(join(root, 'dist/workers'), { recursive: true });
    writeFileSync(join(root, 'secret.txt'), 'nope');
    expect(() => runner.resolveC1RuntimeFile(root, 'secret.txt')).toThrow(/allowlist/);

    const outside = join(mkdtempSync(join(tmpdir(), 'spp-c1-outside-')), 'escape.js');
    writeFileSync(outside, 'escaped');
    symlinkSync(outside, join(root, 'dist/workers/storage-worker.js'));
    expect(() => runner.resolveC1RuntimeFile(root, 'dist/workers/storage-worker.js')).toThrow(/symlink/);
  });

  it('rejects --status combined with --execute and sanitizes unquoted secrets', async () => {
    const runner = await loadRunner();
    expect(() => runner.parseArgs(['--execute', '--status'])).toThrow(/cannot combine --status with --execute/);
    const cli = runRunner(['--execute', '--status']);
    expect(cli.status).not.toBe(0);
    expect(combined(cli)).toMatch(/cannot combine --status with --execute/);

    const sanitized = runner.sanitizeText(
      `secretKey=${FAKE_SECRET} seed='${'ab'.repeat(32)}' hex=${'cd'.repeat(32)}`,
    );
    expect(sanitized).not.toContain(FAKE_SECRET);
    expect(sanitized).not.toContain('ab'.repeat(32));
    expect(sanitized).not.toContain('cd'.repeat(32));
    expect(runner.sanitizeText(`txHash=${'ef'.repeat(32)}`)).toContain('ef'.repeat(32));
  });

  it('rejects fee-bump envelopes and transactions whose source is not the bound key', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const keypair = Keypair.random();
    const other = Keypair.random();
    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(other),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession())).rejects.toThrow(/source does not match/);

    const inner = TransactionBuilder.fromXDR(buildRegisterXdr(keypair), Networks.TESTNET);
    if (!(inner instanceof Transaction)) {
      throw new Error('expected a classic inner transaction');
    }
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(
      keypair,
      '200',
      inner,
      Networks.TESTNET,
    );
    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: feeBump.toXDR(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession())).rejects.toThrow(/fee-bump|invalid/);
  });

  it('rejects register txs whose embedded auth has a sub-invocation or wrong contract', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const keypair = Keypair.random();
    const token = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';

    const withSub = buildRegisterXdr(keypair, {
      auth: [new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: buildAuthInvocation(REGISTRY, 'register', [
          buildAuthInvocation(token, 'transfer'),
        ]),
      })],
    });
    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: withSub,
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession())).rejects.toThrow(/sub-invocations/);

    const wrongContract = buildRegisterXdr(keypair, {
      auth: [new xdr.SorobanAuthorizationEntry({
        credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
        rootInvocation: buildAuthInvocation(token, 'transfer'),
      })],
    });
    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: wrongContract,
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession())).rejects.toThrow(/pinned public_key_registry/);
  });
});

const HOST = join(REPO_ROOT, 'scripts/spp-c1-register-host.mjs');
const HOST_ORIGIN = 'http://127.0.0.1:4173';
const HOST_TOKEN = 'ab'.repeat(32);

type HostStorageOpen = {
  workerUrl: string;
  createNew: boolean;
  keyProvider: () => Promise<Uint8Array>;
};

async function runHostWithMockSdk(input: {
  failClient?: boolean;
  operation?: 'status' | 'register_public_keys';
  bootnodeUrl?: string | null;
  alreadyRegistered?: boolean;
}): Promise<{
  storageOpen: HostStorageOpen | null;
  clientNew: Record<string, unknown> | null;
  providedKey: Uint8Array | null;
  ephemeralKey: Uint8Array | null;
  disposed: boolean;
  postedBodies: string[];
  result: { ok?: boolean; error?: string; txHash?: string | null } | null;
  syncCalled: boolean;
  isRegisteredCalled: boolean;
  registerPublicKeysCalled: boolean;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'spp-c1-host-'));
  const hostPath = join(dir, 'host.mjs');
  const source = readFileSync(HOST, 'utf8').replace(
    "await import('/runtime/js/index.js')",
    'globalThis.__C1_TEST_SDK',
  );
  writeFileSync(hostPath, source);

  const trackedKeys: Uint8Array[] = [];
  const originalGetRandomValues = crypto.getRandomValues.bind(crypto);
  crypto.getRandomValues = ((array: ArrayBufferView) => {
    const filled = originalGetRandomValues(array as never);
    if (array instanceof Uint8Array && array.byteLength === 32) trackedKeys.push(array);
    return filled;
  }) as typeof crypto.getRandomValues;

  let storageOpen: HostStorageOpen | null = null;
  let clientNew: Record<string, unknown> | null = null;
  let providedKey: Uint8Array | null = null;
  let disposed = false;
  let syncCalled = false;
  let isRegisteredCalled = false;
  let registerPublicKeysCalled = false;
  const postedBodies: string[] = [];
  let result: { ok?: boolean; error?: string; txHash?: string | null } | null = null;

  const hostGlobals = globalThis as unknown as {
    document: unknown;
    window: unknown;
    __C1_TEST_SDK?: unknown;
  };
  const previous = {
    document: hostGlobals.document,
    window: hostGlobals.window,
    fetch: globalThis.fetch,
    sdk: hostGlobals.__C1_TEST_SDK,
  };

  hostGlobals.document = {
    getElementById: () => ({ textContent: '' }),
  };
  hostGlobals.window = {
    location: { origin: HOST_ORIGIN },
  };
  hostGlobals.__C1_TEST_SDK = {
    default: async () => undefined,
    Storage: {
      open: async (options: HostStorageOpen) => {
        storageOpen = options;
        providedKey = await options.keyProvider();
        return {};
      },
    },
    Client: {
      new: async (options: Record<string, unknown>) => {
        clientNew = options;
        if (input.failClient) throw new Error('client boom');
        return {
          account: async () => ({
            derivePrivacyKeys: async () => undefined,
            isRegistered: async () => {
              isRegisteredCalled = true;
              return input.alreadyRegistered ?? true;
            },
            registerPublicKeys: async () => {
              registerPublicKeysCalled = true;
              return 'ab'.repeat(32);
            },
          }),
          sync: async () => {
            syncCalled = true;
          },
          dispose: () => {
            disposed = true;
          },
        };
      },
    },
  };
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const path = String(url);
    if (path === '/config') {
      return {
        ok: true,
        json: async () => ({
          operation: input.operation ?? 'status',
          userAddress: FAKE_ADDRESS,
          rpcUrl: 'https://soroban-testnet.stellar.org',
          networkPassphrase: TESTNET_PASSPHRASE,
          registryContractId: REGISTRY,
          contractConfig: {},
          circuitLock: {},
          runToken: HOST_TOKEN,
          bootnodeUrl: input.bootnodeUrl ?? null,
        }),
      };
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    postedBodies.push(body);
    if (path === '/result') result = JSON.parse(body) as { ok?: boolean; error?: string; txHash?: string | null };
    return { ok: true, json: async () => ({ ok: true }) };
  }) as typeof fetch;

  try {
    await import(`${pathToFileURL(hostPath).href}?t=${Date.now()}-${Math.random()}`);
    const started = Date.now();
    while (!result && Date.now() - started < 2000) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 10));
    }
    return {
      storageOpen,
      clientNew,
      providedKey,
      ephemeralKey: trackedKeys[0] ?? null,
      disposed,
      postedBodies,
      result,
      syncCalled,
      isRegisteredCalled,
      registerPublicKeysCalled,
    };
  } finally {
    crypto.getRandomValues = originalGetRandomValues;
    globalThis.fetch = previous.fetch;
    hostGlobals.document = previous.document;
    hostGlobals.window = previous.window;
    hostGlobals.__C1_TEST_SDK = previous.sdk;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Phase C · C1 register host Storage.open', () => {
  it('passes a 32-byte keyProvider and createNew to Storage.open, then zeroes the ephemeral key', async () => {
    const run = await runHostWithMockSdk({});
    expect(run.result?.ok).toBe(true);
    expect(run.storageOpen?.createNew).toBe(true);
    expect(typeof run.storageOpen?.keyProvider).toBe('function');
    expect(run.providedKey).toBeInstanceOf(Uint8Array);
    expect(run.providedKey?.byteLength).toBe(32);
    expect(ArrayBuffer.isView(run.providedKey)).toBe(true);
    expect(Object.prototype.toString.call(run.providedKey)).toBe('[object Uint8Array]');
    expect(run.storageOpen?.workerUrl).toBe(`${HOST_ORIGIN}/runtime/dist/workers/storage-worker.js`);
    expect(run.clientNew?.['proverWorkerUrl']).toBe(`${HOST_ORIGIN}/runtime/dist/workers/prover-worker.js`);
    expect(run.clientNew?.['circuitsBaseUrl']).toBe(`${HOST_ORIGIN}/runtime/dist/circuits/`);
    expect(run.ephemeralKey).toBeInstanceOf(Uint8Array);
    expect(run.ephemeralKey?.every((byte) => byte === 0)).toBe(true);
    expect(run.disposed).toBe(true);
    expect(run.postedBodies.join('\n')).not.toMatch(/[0-9a-f]{64}/);
  });

  it('zeroes the ephemeral storage key in finally when Client.new fails', async () => {
    const run = await runHostWithMockSdk({ failClient: true });
    expect(run.result?.ok).toBe(false);
    expect(run.ephemeralKey?.every((byte) => byte === 0)).toBe(true);
  });
});

describe('Phase C · C1 bootnode flag and direct register', () => {
  it('parses --bootnode as null when omitted and fail-closes invalid values', async () => {
    const runner = await loadRunner();
    expect(runner.parseArgs([]).bootnodeUrl).toBeNull();
    expect(runner.parseArgs(['--dry-run']).bootnodeUrl).toBeNull();
    expect(runner.parseArgs(['--bootnode', 'https://bootnode.example/spp']).bootnodeUrl).toBe(
      'https://bootnode.example/spp',
    );
    expect(runner.assertC1BootnodeUrl(null)).toBeNull();
    expect(runner.assertC1BootnodeUrl('https://bootnode.example/spp')).toBe('https://bootnode.example/spp');
    expect(runner.assertC1BootnodeUrl('http://127.0.0.1:8787')).toBe('http://127.0.0.1:8787/');
    expect(runner.assertC1BootnodeUrl('http://localhost:8787')).toBe('http://localhost:8787/');

    expect(() => runner.assertC1BootnodeUrl('')).toThrow(/required|valid URL/i);
    expect(() => runner.assertC1BootnodeUrl('not-a-url')).toThrow(/valid URL/);
    expect(() => runner.assertC1BootnodeUrl('ftp://bootnode.example')).toThrow(/https or loopback http/);
    expect(() => runner.assertC1BootnodeUrl('http://bootnode.example')).toThrow(/https or loopback http/);
    expect(() => runner.assertC1BootnodeUrl('https://user:pass@bootnode.example')).toThrow(/credentials/);
    expect(() => runner.assertC1BootnodeUrl('https://bootnode.example/spp path')).toThrow(/whitespace/);
    expect(() => runner.assertC1BootnodeUrl('https://soroban.stellar.org')).toThrow(/mainnet host/);

    const missing = runRunner(['--dry-run', '--bootnode']);
    expect(missing.status).not.toBe(0);
    expect(combined(missing)).toMatch(/bootnode URL/);

    const invalid = runRunner(['--dry-run', '--bootnode', 'http://example.com']);
    expect(invalid.status).not.toBe(0);
    expect(combined(invalid)).toMatch(/https or loopback http/);

    const accepted = runRunner(['--dry-run', '--bootnode', 'https://bootnode.example/spp']);
    expect(accepted.status).toBe(0);
    expect(accepted.stdout).toContain('result=PASS');
    expect(accepted.stdout).toContain('signed=false');
  });

  it('keeps CSP connect-src unchanged without --bootnode and adds only the validated origin', async () => {
    const runner = await loadRunner();
    const defaultCsp = runner.C1_SECURITY_HEADERS['Content-Security-Policy'] ?? '';
    const defaultConnect = defaultCsp.split(';').map((part) => part.trim()).find((part) => part.startsWith('connect-src '));
    expect(defaultConnect).toBe("connect-src 'self' https://soroban-testnet.stellar.org");
    expect(runner.c1ConnectSrc(null)).toBe("connect-src 'self' https://soroban-testnet.stellar.org");
    expect(runner.c1SecurityHeaders(null)['Content-Security-Policy']).toBe(defaultCsp);

    const bootnode = runner.assertC1BootnodeUrl('https://bootnode.example/spp');
    expect(runner.c1ConnectSrc(bootnode)).toBe(
      "connect-src 'self' https://soroban-testnet.stellar.org https://bootnode.example",
    );
    const withBootnode = runner.c1SecurityHeaders(bootnode)['Content-Security-Policy'] ?? '';
    expect(withBootnode).toContain("connect-src 'self' https://soroban-testnet.stellar.org https://bootnode.example");
    expect(withBootnode).not.toContain('/spp');

    const loopback = runner.assertC1BootnodeUrl('http://127.0.0.1:8787');
    expect(runner.c1ConnectSrc(loopback)).toBe(
      "connect-src 'self' https://soroban-testnet.stellar.org http://127.0.0.1:8787",
    );
    expect(() => runner.c1ConnectSrc('http://bootnode.example')).toThrow(/https or loopback http/);
    expect(() => runner.c1ConnectSrc('https://soroban.stellar.org')).toThrow(/mainnet host/);
  });

  it('accepts a register_public_keys fee at or below 50_000_000 stroops and rejects 50_000_001', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const keypair = Keypair.random();

    expect(runner.C1_MAX_FEE_STROOPS).toBe(150_000_000);

    await runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair, { fee: '100000000' }),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession());

    await expect(runner.signRequest(sdk, keypair, {
      kind: 'transaction',
      input: buildRegisterXdr(keypair, { fee: '150000001' }),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC1SignSession())).rejects.toThrow(
      /transaction fee \(150000001 stroops\) exceeds the C1 ceiling of 150000000 stroops/,
    );
  });

  it('skips sync and isRegistered for register_public_keys when bootnodeUrl is omitted', async () => {
    const run = await runHostWithMockSdk({
      operation: 'register_public_keys',
      bootnodeUrl: null,
      alreadyRegistered: false,
    });
    expect(run.result?.ok).toBe(true);
    expect(run.syncCalled).toBe(false);
    expect(run.isRegisteredCalled).toBe(false);
    expect(run.registerPublicKeysCalled).toBe(true);
    expect(run.clientNew?.['bootnodeUrl']).toBeUndefined();
    expect(run.ephemeralKey?.every((byte) => byte === 0)).toBe(true);
    expect(run.disposed).toBe(true);
  });

  it('calls sync and isRegistered when bootnodeUrl is provided', async () => {
    const run = await runHostWithMockSdk({
      operation: 'register_public_keys',
      bootnodeUrl: 'https://bootnode.example/spp',
      alreadyRegistered: false,
    });
    expect(run.result?.ok).toBe(true);
    expect(run.syncCalled).toBe(true);
    expect(run.isRegisteredCalled).toBe(true);
    expect(run.registerPublicKeysCalled).toBe(true);
    expect(run.clientNew?.['bootnodeUrl']).toBe('https://bootnode.example/spp');
  });

  it('keeps sync and isRegistered for status even when bootnodeUrl is omitted', async () => {
    const run = await runHostWithMockSdk({ operation: 'status', bootnodeUrl: null });
    expect(run.result?.ok).toBe(true);
    expect(run.syncCalled).toBe(true);
    expect(run.isRegisteredCalled).toBe(true);
    expect(run.registerPublicKeysCalled).toBe(false);
  });
});

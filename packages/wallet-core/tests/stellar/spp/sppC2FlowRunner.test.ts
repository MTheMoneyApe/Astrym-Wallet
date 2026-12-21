/**
 * Offline C2 flow runner tests. No live Testnet, Friendbot, signing, or broadcast.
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
  TransactionBuilder,
  hash,
  nativeToScVal,
  xdr,
} from '@stellar/stellar-sdk';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(__dirname, '../../../../..');
const RUNNER = join(REPO_ROOT, 'scripts/spp-c2-flow-runner.mjs');
const AUTH_ENV = 'SOLANYM_TESTNET_C2_FLOW_AUTHORIZED';
const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
const POOL = 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';
const TOKEN = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
const REGISTRY = 'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
const FAKE_SECRET = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const FAKE_ADDRESS = 'GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF';
const POOL_FEE = 1_000_000n;
const LOGICAL_AMOUNT = 10_000_000n;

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

function writeTempWallet(address = FAKE_ADDRESS, secret = FAKE_SECRET): string {
  const dir = mkdtempSync(join(tmpdir(), 'spp-c2-wallet-'));
  const path = join(dir, 'wallet.json');
  writeFileSync(
    path,
    JSON.stringify({
      publicKey: address,
      secretKey: secret,
      mnemonic: 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about',
    }),
  );
  return path;
}

describe('Phase C · C2 deposit/transfer/withdraw runner', () => {
  it('defaults to fail-closed dry-run and prints a sanitized offline plan', () => {
    const result = runRunner([]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('mode=dry-run');
    expect(result.stdout).toContain('signed=false');
    expect(result.stdout).toContain('broadcast=false');
    expect(result.stdout).toContain('writeTx=none');
    expect(result.stdout).toContain(`networkPassphrase=${TESTNET_PASSPHRASE}`);
    expect(result.stdout).toContain('rpcUrl=https://soroban-testnet.stellar.org');
    expect(result.stdout).toContain(`poolContractId=${POOL}`);
    expect(result.stdout).toContain(`tokenContractId=${TOKEN}`);
    expect(result.stdout).toContain('amountXlm=1');
    expect(result.stdout).toContain('amountStroops=10000000');
    expect(result.stdout).toContain('result=PASS');
    expect(combined(result)).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('parses --dry-run, --step, --amount, --bootnode, and --rpc-url', () => {
    const result = runRunner([
      '--dry-run',
      '--step',
      'deposit',
      '--amount',
      '2.5',
      '--bootnode',
      'https://bootnode.example/spp',
      '--rpc-url',
      'https://soroban-testnet.stellar.org',
    ]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('step=deposit');
    expect(result.stdout).toContain('amountXlm=2.5');
    expect(result.stdout).toContain('amountStroops=25000000');
    expect(result.stdout).toContain('bootnodeUrl=https://bootnode.example/spp');
    expect(result.stdout).toContain('signed=false');
    expect(result.stdout).toContain('result=PASS');
  });

  it('refuses --execute without SOLANYM_TESTNET_C2_FLOW_AUTHORIZED=1', () => {
    const result = runRunner(['--execute', '--step', 'deposit']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/requires SOLANYM_TESTNET_C2_FLOW_AUTHORIZED=1/);
    expect(combined(result)).toContain('result=FAIL');
    expect(combined(result)).not.toContain('mode=execute');
  });

  it('refuses SOLANYM_TESTNET_C2_FLOW_AUTHORIZED=1 without --execute', () => {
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
    const result = runRunner(['--rpc-url', 'https://soroban.stellar.org']);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/not the Stellar Testnet Soroban endpoint/);
  });

  it('rejects an over-cap amount and an unexpected pool contract ID', () => {
    const over = runRunner(['--amount', '10.0000001']);
    expect(over.status).not.toBe(0);
    expect(combined(over)).toMatch(/exceeds the C2 ceiling of 100000000 stroops/);

    const pool = runRunner([
      '--pool',
      'CAMWBUWHYXEGBM3Q7M5DBGW7LLJL3I4QGANQEZFEWLRNTOJMTT2WG24U',
    ]);
    expect(pool.status).not.toBe(0);
    expect(combined(pool)).toMatch(/not the pinned Testnet public XLM pool/);
  });

  it('never prints wallet secrets, seeds, or mnemonics from explicit wallet files', () => {
    const walletA = writeTempWallet();
    const walletB = writeTempWallet();
    const result = runRunner(['--dry-run', '--wallet-a', walletA, '--wallet-b', walletB]);
    const output = combined(result);
    expect(result.status).toBe(0);
    expect(output).toContain(`walletA=${FAKE_ADDRESS}`);
    expect(output).toContain(`walletB=${FAKE_ADDRESS}`);
    expect(output).not.toContain(FAKE_SECRET);
    expect(output).not.toContain('abandon abandon');
    expect(output).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('does not read the default wallets path unless that path is passed explicitly', () => {
    const result = runRunner(['--dry-run']);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('walletA=unset');
    expect(result.stdout).toContain('walletB=unset');
    expect(result.stdout).not.toContain('/tmp/spp-e2e-test-wallets.json');
  });

  it('defaults --deployment to nethermind and accepts astrym-testnet offline', () => {
    const omitted = runRunner(['--dry-run']);
    expect(omitted.status).toBe(0);
    expect(omitted.stdout).toContain('deployment=nethermind');
    expect(omitted.stdout).toContain(`poolContractId=${POOL}`);
    expect(omitted.stdout).toContain(`registryContractId=${REGISTRY}`);
    expect(omitted.stdout).toContain('kdfDomain=Nethermind');

    const explicit = runRunner(['--dry-run', '--deployment', 'nethermind']);
    expect(explicit.status).toBe(0);
    expect(explicit.stdout).toContain('deployment=nethermind');
    expect(explicit.stdout).toContain(`poolContractId=${POOL}`);

    const astrym = runRunner(['--dry-run', '--deployment', 'astrym-testnet']);
    expect(astrym.status).toBe(0);
    expect(astrym.stdout).toContain('deployment=astrym-testnet');
    expect(astrym.stdout).toContain(
      'poolContractId=CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN',
    );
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
    const emptyRoot = mkdtempSync(join(tmpdir(), 'spp-c2-empty-sdk-'));
    const result = runRunner(['--dry-run', '--spp-sdk-root', emptyRoot]);
    expect(result.status).not.toBe(0);
    expect(combined(result)).toMatch(/missing|WASM|pin/i);
  });
});

type C2RunnerModule = {
  C2_MAX_FEE_STROOPS: number;
  C2_RUN_TOKEN_HEADER: string;
  C2_MAX_BODY_BYTES: number;
  C2_SECURITY_HEADERS: Record<string, string>;
  C2_MAX_TX_SIGNATURES_PER_STEP: number;
  expectedSignerForStep: (step: string, walletA: string, walletB: string) => string;
  createC2SignSession: (step?: string) => {
    txSigns: number;
    messageSigns: number;
    authSigns: number;
    maxTxSigns: number;
    maxAuthSigns: number;
    maxMessageSigns: number;
    perStep: Record<string, { txSigns: number; authSigns: number; messageSigns: number }>;
  };
  createC2RunToken: () => string;
  assertC2BearerToken: (provided: unknown, expected: string) => void;
  assertC2SignMessage: (message: string) => void;
  signRequest: (
    sdk: typeof import('@stellar/stellar-sdk'),
    wallets: Array<{ address: string; secret: string }>,
    body: {
      kind: string;
      input: string;
      step?: string;
      signerAddress?: string;
      opts?: { networkPassphrase?: string } | null;
    },
    passphrase: string,
    session: {
      txSigns: number;
      messageSigns: number;
      authSigns: number;
      maxTxSigns: number;
      maxAuthSigns: number;
      maxMessageSigns: number;
      perStep: Record<string, { txSigns: number; authSigns: number; messageSigns: number }>;
    },
    intent: {
      amountStroops: bigint;
      runStep?: string;
      walletA: string;
      walletB: string;
      withdrawTo?: string;
      allowedSteps?: string[];
    },
  ) => Promise<unknown>;
  safeJoin: (root: string, rel: string) => string;
  verifySppWorkerScripts: (sdkRoot: string) => void;
  parseArgs: (argv: string[]) => {
    execute: boolean;
    step: string;
    bootnodeUrl: string | null;
    rpcUrl: string;
    amountXlm: string;
  };
  parseAmountXlm: (amountXlm: unknown) => { amountXlm: string; amountStroops: bigint };
  resolveC2StepAmounts: (step: string, amountStroops: bigint) => {
    deposit: bigint;
    transfer: bigint;
    withdraw: bigint;
  };
  sanitizeText: (value: unknown) => string;
  assertC2LocalRequest: (headers: Record<string, string | undefined>, port: number) => void;
  assertC2JsonContentType: (contentType: unknown) => void;
  readBody: (req: AsyncIterable<Buffer | string>, maxBytes?: number) => Promise<string>;
  resolveC2RuntimeFile: (root: string, rel: string) => string | null;
  assertC2BootnodeUrl: (bootnodeUrl: unknown) => string | null;
  assertTestnetRpcUrl: (rpcUrl: string) => string;
  c2ConnectSrc: (rpcUrl?: string, bootnodeUrl?: string | null) => string;
  c2SecurityHeaders: (rpcUrl?: string, bootnodeUrl?: string | null) => Record<string, string>;
};

async function loadRunner(): Promise<C2RunnerModule> {
  return import(pathToFileURL(RUNNER).href) as Promise<C2RunnerModule>;
}

function dummyProof(): xdr.ScVal {
  return nativeToScVal({ dummy: true });
}

function extData(extAmount: bigint, recipient: string): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('encrypted_output0'),
      val: xdr.ScVal.scvBytes(Buffer.alloc(8, 1)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('encrypted_output1'),
      val: xdr.ScVal.scvBytes(Buffer.alloc(8, 2)),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('ext_amount'),
      val: nativeToScVal(extAmount, { type: 'i256' }),
    }),
    new xdr.ScMapEntry({
      key: xdr.ScVal.scvSymbol('recipient'),
      val: Address.fromString(recipient).toScVal(),
    }),
  ]);
}

function paymentAuth(input: {
  pool?: string;
  sender: string;
  extAmount: bigint;
  recipient: string;
  tokenTransfer?: boolean;
  token?: string;
}): xdr.SorobanAuthorizationEntry {
  const pool = input.pool ?? POOL;
  const sender = Address.fromString(input.sender).toScVal();
  const proof = dummyProof();
  const ext = extData(input.extAmount, input.recipient);
  const subInvocations: xdr.SorobanAuthorizedInvocation[] = [];
  if (input.tokenTransfer) {
    subInvocations.push(new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(input.token ?? TOKEN).toScAddress(),
          functionName: 'transfer',
          args: [
            sender,
            Address.fromString(pool).toScVal(),
            nativeToScVal(input.extAmount, { type: 'i128' }),
          ],
        }),
      ),
      subInvocations: [],
    }));
  }
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
        new xdr.InvokeContractArgs({
          contractAddress: Address.fromString(pool).toScAddress(),
          functionName: 'transact',
          args: [proof, ext, sender],
        }),
      ),
      subInvocations,
    }),
  });
}

function buildPaymentXdr(
  keypair: Keypair,
  opts: {
    fee?: string;
    contract?: string;
    fn?: string;
    extraOp?: boolean;
    step: 'deposit' | 'transfer' | 'withdraw';
    walletB: string;
    amount?: bigint;
    auth?: xdr.SorobanAuthorizationEntry[];
    recipient?: string;
  },
): string {
  const amount = opts.amount ?? LOGICAL_AMOUNT;
  const extAmount = opts.step === 'deposit'
    ? amount + POOL_FEE
    : opts.step === 'transfer'
      ? 0n
      : -amount;
  const recipient = opts.recipient
    ?? (opts.step === 'withdraw' ? opts.walletB : POOL);
  const auth = opts.auth ?? [paymentAuth({
    pool: opts.contract ?? POOL,
    sender: keypair.publicKey(),
    extAmount,
    recipient,
    tokenTransfer: opts.step === 'deposit',
  })];
  const builder = new TransactionBuilder(new Account(keypair.publicKey(), '10'), {
    fee: opts.fee ?? '100',
    networkPassphrase: Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({
    contract: opts.contract ?? POOL,
    function: opts.fn ?? 'transact',
    args: [
      dummyProof(),
      extData(extAmount, recipient),
      Address.fromString(keypair.publicKey()).toScVal(),
    ],
    auth,
  }));
  if (opts.extraOp) {
    builder.addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [],
    }));
  }
  return builder.setTimeout(30).build().toXDR();
}

function buildPaymentAuthXdr(input: {
  pool?: string;
  sender: string;
  step: 'deposit' | 'transfer' | 'withdraw';
  walletB: string;
  networkPassphrase?: string;
  withAddress?: string;
}): string {
  const amount = LOGICAL_AMOUNT;
  const extAmount = input.step === 'deposit'
    ? amount + POOL_FEE
    : input.step === 'transfer'
      ? 0n
      : -amount;
  const recipient = input.step === 'withdraw' ? input.walletB : POOL;
  const invocation = paymentAuth({
    ...(input.pool ? { pool: input.pool } : {}),
    sender: input.sender,
    extAmount,
    recipient,
    tokenTransfer: input.step === 'deposit',
  }).rootInvocation;
  const networkId = hash(Buffer.from(input.networkPassphrase ?? Networks.TESTNET));
  if (input.withAddress) {
    return xdr.HashIdPreimage.envelopeTypeSorobanAuthorizationWithAddress(
      new xdr.HashIdPreimageSorobanAuthorizationWithAddress({
        networkId,
        nonce: xdr.Int64.fromString('1'),
        signatureExpirationLedger: 100,
        address: Address.fromString(input.withAddress).toScAddress(),
        invocation,
      }),
    ).toXDR('base64');
  }
  return xdr.HashIdPreimage.envelopeTypeSorobanAuthorization(
    new xdr.HashIdPreimageSorobanAuthorization({
      networkId,
      nonce: xdr.Int64.fromString('1'),
      signatureExpirationLedger: 100,
      invocation,
    }),
  ).toXDR('base64');
}

describe('Phase C · C2 runner review fixes', () => {
  it('parses CLI flags and fail-closes invalid bootnode, rpc, and amount values', async () => {
    const runner = await loadRunner();
    expect(runner.parseArgs([]).step).toBe('all');
    expect(runner.parseArgs(['--dry-run']).amountXlm).toBe('1');
    expect(runner.parseArgs(['--step', 'withdraw']).step).toBe('withdraw');
    expect(runner.parseArgs(['--rpc-url', 'https://soroban-testnet.stellar.org']).rpcUrl).toBe(
      'https://soroban-testnet.stellar.org',
    );
    expect(runner.parseArgs(['--bootnode', 'https://bootnode.example/spp']).bootnodeUrl).toBe(
      'https://bootnode.example/spp',
    );
    expect(() => runner.parseArgs(['--step', 'register'])).toThrow(/step must be/);
    expect(() => runner.parseArgs(['--dry-run', '--execute'])).toThrow(/cannot combine --execute with --dry-run/);
    expect(() => runner.parseArgs(['--execute', '--dry-run'])).toThrow(/cannot combine --execute with --dry-run/);
    expect(runner.parseAmountXlm('1').amountStroops).toBe(10_000_000n);
    expect(() => runner.parseAmountXlm('11')).toThrow(/100000000 stroops/);
    expect(runner.assertC2BootnodeUrl(null)).toBeNull();
    expect(runner.assertC2BootnodeUrl('https://bootnode.example/spp')).toBe('https://bootnode.example/spp');
    expect(() => runner.assertC2BootnodeUrl('https://soroban.stellar.org')).toThrow(/mainnet host/);
    expect(() => runner.assertC2BootnodeUrl('http://bootnode.example')).toThrow(/https or loopback http/);
    expect(() => runner.assertTestnetRpcUrl('https://soroban.stellar.org')).toThrow(/not the Stellar Testnet/);
    expect(() => runner.assertTestnetRpcUrl('https://user:pass@soroban-testnet.stellar.org')).toThrow(/credentials/);
  });

  it('rejects payment signing for the wrong contract, function, fee, passphrase, and XDR', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['deposit', 'transfer', 'withdraw'],
    };

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'deposit',
        walletB: walletB.publicKey(),
        contract: REGISTRY,
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/pinned/);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'deposit',
        walletB: walletB.publicKey(),
        fn: 'register',
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/transact/);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: 'not-xdr',
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/invalid/);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'deposit',
        walletB: walletB.publicKey(),
        fee: String(runner.C2_MAX_FEE_STROOPS + 1),
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(
      /transaction fee \(150000001 stroops\) exceeds the C2 ceiling of 150000000 stroops/,
    );

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, { step: 'deposit', walletB: walletB.publicKey() }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: 'Public Global Stellar Network ; September 2015' },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/non-Testnet passphrase/);

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, { step: 'deposit', walletB: walletB.publicKey() }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent);

    await runner.signRequest(sdk, wallets, {
      kind: 'auth_entry',
      input: buildPaymentAuthXdr({
        sender: walletA.publicKey(),
        step: 'transfer',
        walletB: walletB.publicKey(),
      }),
      step: 'transfer',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('transfer'), intent);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletB, { step: 'withdraw', walletB: walletB.publicKey() }),
      step: 'withdraw',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('withdraw'), intent)).rejects.toThrow(/wallet bound to this step/);

    expect(() => runner.assertC2SignMessage('not a nethermind message')).toThrow(/Nethermind KDF/);
    runner.assertC2SignMessage(
      'Privacy Pool Key Derivation [v3] (Nethermind)\nWARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.',
    );
  });

  it('rejects missing or wrong per-run bearer tokens with a timing-safe compare', async () => {
    const runner = await loadRunner();
    const token = runner.createC2RunToken();
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(() => runner.assertC2BearerToken(undefined, token)).toThrow(/missing/);
    expect(() => runner.assertC2BearerToken('00'.repeat(32), token)).toThrow(/invalid/);
    expect(() => runner.assertC2BearerToken(token, token)).not.toThrow();
    expect(runner.C2_RUN_TOKEN_HEADER).toBe('x-c2-run-token');
  });

  it('rejects sibling-prefix and parent-path escapes in safeJoin', async () => {
    const runner = await loadRunner();
    const root = mkdtempSync(join(tmpdir(), 'spp-c2-root-'));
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
    const root = mkdtempSync(join(tmpdir(), 'spp-c2-workers-'));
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

describe('Phase C · C2 runner Marco hardening', () => {
  it('rejects bad Host, Origin, Content-Type, and oversized bodies', async () => {
    const runner = await loadRunner();
    expect(() => runner.assertC2LocalRequest({ host: '127.0.0.1:9' }, 9)).not.toThrow();
    expect(() => runner.assertC2LocalRequest({ host: 'localhost:9' }, 9)).toThrow(/Host/);
    expect(() => runner.assertC2LocalRequest({
      host: '127.0.0.1:9',
      origin: 'http://evil.example',
    }, 9)).toThrow(/cross-origin/);
    expect(() => runner.assertC2LocalRequest({
      host: '127.0.0.1:9',
      origin: 'http://127.0.0.1:9',
      'sec-fetch-site': 'cross-site',
    }, 9)).toThrow(/cross-site/);
    expect(() => runner.assertC2JsonContentType('application/json')).not.toThrow();
    expect(() => runner.assertC2JsonContentType('text/plain')).toThrow(/application\/json/);

    async function* oversized() {
      yield Buffer.alloc(runner.C2_MAX_BODY_BYTES + 1);
    }
    await expect(runner.readBody(oversized())).rejects.toThrow(/size cap/);
    expect(runner.C2_SECURITY_HEADERS['X-Content-Type-Options']).toBe('nosniff');
    const csp = runner.C2_SECURITY_HEADERS['Content-Security-Policy'] ?? '';
    const connectSrc = csp.split(';').map((part) => part.trim()).find((part) => part.startsWith('connect-src '));
    expect(connectSrc).toBe("connect-src 'self' https://soroban-testnet.stellar.org");
  });

  it('rejects non-allowlisted runtime paths and symlink escapes', async () => {
    const runner = await loadRunner();
    const root = mkdtempSync(join(tmpdir(), 'spp-c2-runtime-'));
    mkdirSync(join(root, 'dist/workers'), { recursive: true });
    writeFileSync(join(root, 'secret.txt'), 'nope');
    expect(() => runner.resolveC2RuntimeFile(root, 'secret.txt')).toThrow(/allowlist/);

    const outside = join(mkdtempSync(join(tmpdir(), 'spp-c2-outside-')), 'escape.js');
    writeFileSync(outside, 'escaped');
    symlinkSync(outside, join(root, 'dist/workers/storage-worker.js'));
    expect(() => runner.resolveC2RuntimeFile(root, 'dist/workers/storage-worker.js')).toThrow(/symlink/);
    expect(() => runner.resolveC2RuntimeFile(root, '../secret.txt')).toThrow(/outside the runtime root|allowlist/);
  });

  it('keeps CSP connect-src limited to self, Testnet RPC, and a validated bootnode origin', async () => {
    const runner = await loadRunner();
    expect(runner.c2ConnectSrc()).toBe("connect-src 'self' https://soroban-testnet.stellar.org");
    const bootnode = runner.assertC2BootnodeUrl('https://bootnode.example/spp');
    expect(runner.c2ConnectSrc('https://soroban-testnet.stellar.org', bootnode)).toBe(
      "connect-src 'self' https://soroban-testnet.stellar.org https://bootnode.example",
    );
    const withBootnode = runner.c2SecurityHeaders('https://soroban-testnet.stellar.org', bootnode)['Content-Security-Policy'] ?? '';
    expect(withBootnode).toContain("connect-src 'self' https://soroban-testnet.stellar.org https://bootnode.example");
    expect(() => runner.c2ConnectSrc('https://soroban-testnet.stellar.org', 'http://bootnode.example')).toThrow(/https or loopback http/);
    expect(() => runner.c2ConnectSrc('https://soroban.stellar.org', null)).toThrow(/not the Stellar Testnet/);
  });

  it('rejects transfer auth that carries a token.transfer sub-invocation', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['transfer'],
    };
    const withSub = buildPaymentXdr(walletA, {
      step: 'transfer',
      walletB: walletB.publicKey(),
      auth: [paymentAuth({
        sender: walletA.publicKey(),
        extAmount: 0n,
        recipient: POOL,
        tokenTransfer: true,
      })],
    });
    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: withSub,
      step: 'transfer',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('transfer'), intent)).rejects.toThrow(/sub-invocation/);
  });
});

const HOST = join(REPO_ROOT, 'scripts/spp-c2-flow-host.mjs');
const HOST_ORIGIN = 'http://127.0.0.1:4173';
const HOST_TOKEN = 'ab'.repeat(32);
const HOST_WALLET_B = 'GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBZ';

type HostStorageOpen = {
  workerUrl: string;
  createNew: boolean;
  keyProvider: () => Promise<Uint8Array>;
};

async function runHostWithMockSdk(input: {
  failClient?: boolean;
  step?: 'deposit' | 'transfer' | 'withdraw' | 'all';
  bootnodeUrl?: string | null;
  amountStroops?: string;
  depositResult?: { status: string; hashes?: string[]; code?: number | string; message?: string };
}): Promise<{
  storageOpen: HostStorageOpen | null;
  clientNew: Record<string, unknown> | null;
  providedKey: Uint8Array | null;
  ephemeralKey: Uint8Array | null;
  disposed: boolean;
  postedBodies: string[];
  result: { ok?: boolean; error?: string; txHashes?: string[] } | null;
  syncCalled: boolean;
  depositCalled: boolean;
  transferCalled: boolean;
  withdrawCalled: boolean;
  depositAmount: bigint | null;
  transferAmount: bigint | null;
  withdrawAmount: bigint | null;
  registerPublicKeysCalled: boolean;
  openedAccounts: string[];
  signRequests: Array<{ signerAddress?: string; step?: string; kind?: string }>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'spp-c2-host-'));
  const hostPath = join(dir, 'host.mjs');
  const source = readFileSync(HOST, 'utf8').replace(
    "await import('/runtime/js/index.js')",
    'globalThis.__C2_TEST_SDK',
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
  let depositCalled = false;
  let transferCalled = false;
  let withdrawCalled = false;
  let depositAmount: bigint | null = null;
  let transferAmount: bigint | null = null;
  let withdrawAmount: bigint | null = null;
  let registerPublicKeysCalled = false;
  const openedAccounts: string[] = [];
  const postedBodies: string[] = [];
  let result: { ok?: boolean; error?: string; txHashes?: string[] } | null = null;

  const hostGlobals = globalThis as unknown as {
    document: unknown;
    window: unknown;
    __C2_TEST_SDK?: unknown;
  };
  const previous = {
    document: hostGlobals.document,
    window: hostGlobals.window,
    fetch: globalThis.fetch,
    sdk: hostGlobals.__C2_TEST_SDK,
  };

  hostGlobals.document = {
    getElementById: () => ({ textContent: '' }),
  };
  hostGlobals.window = {
    location: { origin: HOST_ORIGIN },
  };
  hostGlobals.__C2_TEST_SDK = {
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
          account: async (
            options: { userAddress?: string },
            signer?: { signMessage?: (message: string) => Promise<unknown> },
          ) => {
            openedAccounts.push(String(options?.userAddress ?? ''));
            return {
              derivePrivacyKeys: async () => {
                if (signer?.signMessage) {
                  await signer.signMessage(
                    'Privacy Pool Key Derivation [v3] (Nethermind)\nWARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.',
                  );
                }
              },
              isRegistered: async () => true,
              registerPublicKeys: async () => {
                registerPublicKeysCalled = true;
                return 'ab'.repeat(32);
              },
              pool: async () => ({
                deposit: async (amount: bigint) => {
                  depositCalled = true;
                  depositAmount = amount;
                  return input.depositResult ?? { status: 'ok', hashes: ['aa'.repeat(32)] };
                },
                transfer: async (_recipient: string, amount: bigint) => {
                  transferCalled = true;
                  transferAmount = amount;
                  return { status: 'ok', hashes: ['bb'.repeat(32)] };
                },
                withdraw: async (amount: bigint) => {
                  withdrawCalled = true;
                  withdrawAmount = amount;
                  return { status: 'ok', hashes: ['cc'.repeat(32)] };
                },
              }),
            };
          },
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
          step: input.step ?? 'deposit',
          walletA: FAKE_ADDRESS,
          walletB: HOST_WALLET_B,
          withdrawTo: HOST_WALLET_B,
          amountStroops: input.amountStroops ?? '10000000',
          poolFeeStroops: '1000000',
          rpcUrl: 'https://soroban-testnet.stellar.org',
          networkPassphrase: TESTNET_PASSPHRASE,
          poolContractId: POOL,
          tokenContractId: TOKEN,
          contractConfig: {},
          circuitLock: {},
          runToken: HOST_TOKEN,
          bootnodeUrl: input.bootnodeUrl ?? 'https://bootnode.example/spp',
        }),
      };
    }
    const body = typeof init?.body === 'string' ? init.body : '';
    postedBodies.push(body);
    if (path === '/result') result = JSON.parse(body) as { ok?: boolean; error?: string; txHashes?: string[] };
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
      depositCalled,
      transferCalled,
      withdrawCalled,
      depositAmount,
      transferAmount,
      withdrawAmount,
      registerPublicKeysCalled,
      openedAccounts,
      signRequests: postedBodies
        .map((body) => {
          try {
            return JSON.parse(body) as { signerAddress?: string; step?: string; kind?: string };
          } catch {
            return {};
          }
        })
        .filter((entry) => typeof entry.kind === 'string'),
    };
  } finally {
    crypto.getRandomValues = originalGetRandomValues;
    globalThis.fetch = previous.fetch;
    hostGlobals.document = previous.document;
    hostGlobals.window = previous.window;
    hostGlobals.__C2_TEST_SDK = previous.sdk;
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Phase C · C2 flow host Storage.open', () => {
  it('passes a 32-byte keyProvider and createNew to Storage.open, then zeroes the ephemeral key', async () => {
    const run = await runHostWithMockSdk({ step: 'deposit' });
    expect(run.result?.ok).toBe(true);
    expect(run.storageOpen?.createNew).toBe(true);
    expect(typeof run.storageOpen?.keyProvider).toBe('function');
    expect(run.providedKey).toBeInstanceOf(Uint8Array);
    expect(run.providedKey?.byteLength).toBe(32);
    expect(run.storageOpen?.workerUrl).toBe(`${HOST_ORIGIN}/runtime/dist/workers/storage-worker.js`);
    expect(run.clientNew?.['proverWorkerUrl']).toBe(`${HOST_ORIGIN}/runtime/dist/workers/prover-worker.js`);
    expect(run.clientNew?.['circuitsBaseUrl']).toBe(`${HOST_ORIGIN}/runtime/dist/circuits/`);
    expect(run.ephemeralKey).toBeInstanceOf(Uint8Array);
    expect(run.ephemeralKey?.every((byte) => byte === 0)).toBe(true);
    expect(run.disposed).toBe(true);
    expect(run.syncCalled).toBe(true);
    expect(run.depositCalled).toBe(true);
    expect(run.transferCalled).toBe(false);
    expect(run.withdrawCalled).toBe(false);
    expect(run.registerPublicKeysCalled).toBe(false);
    expect(run.postedBodies.join('\n')).not.toContain(FAKE_SECRET);
  });

  it('zeroes the ephemeral storage key in finally when Client.new fails', async () => {
    const run = await runHostWithMockSdk({ failClient: true });
    expect(run.result?.ok).toBe(false);
    expect(run.ephemeralKey?.every((byte) => byte === 0)).toBe(true);
  });

  it('runs deposit, transfer, and withdraw for --step all without registering keys', async () => {
    const run = await runHostWithMockSdk({ step: 'all' });
    expect(run.result?.ok).toBe(true);
    expect(run.depositCalled).toBe(true);
    expect(run.transferCalled).toBe(true);
    expect(run.withdrawCalled).toBe(true);
    expect(run.depositAmount).toBe(LOGICAL_AMOUNT + 2n * POOL_FEE);
    expect(run.transferAmount).toBe(LOGICAL_AMOUNT + POOL_FEE);
    expect(run.withdrawAmount).toBe(LOGICAL_AMOUNT);
    expect(run.registerPublicKeysCalled).toBe(false);
    expect(run.result?.txHashes).toEqual(['aa'.repeat(32), 'bb'.repeat(32), 'cc'.repeat(32)]);
  });

  it('keeps single-step host amounts equal to --amount', async () => {
    const deposit = await runHostWithMockSdk({ step: 'deposit' });
    expect(deposit.depositAmount).toBe(LOGICAL_AMOUNT);
    const transfer = await runHostWithMockSdk({ step: 'transfer' });
    expect(transfer.transferAmount).toBe(LOGICAL_AMOUNT);
    const withdraw = await runHostWithMockSdk({ step: 'withdraw' });
    expect(withdraw.withdrawAmount).toBe(LOGICAL_AMOUNT);
  });

  it('surfaces sanitized PoolExecuteResult code and message from hashesOf', async () => {
    const secret = `S${'A'.repeat(55)}`;
    const run = await runHostWithMockSdk({
      step: 'deposit',
      depositResult: {
        status: 'failed',
        code: 17,
        message: `deposit rejected secretKey=${secret}`,
      },
    });
    expect(run.result?.ok).toBe(false);
    expect(run.result?.error).toContain('deposit status=failed');
    expect(run.result?.error).toContain('code=17');
    expect(run.result?.error).toContain('message=deposit rejected');
    expect(run.result?.error).not.toContain(secret);
  });

  it('fail-closes --step all when the fee-adjusted deposit exceeds the C2 ceiling', async () => {
    const run = await runHostWithMockSdk({ step: 'all', amountStroops: '99000000' });
    expect(run.result?.ok).toBe(false);
    expect(run.result?.error).toMatch(/ceiling/);
    expect(run.depositCalled).toBe(false);
  });
});

describe('Phase C · C2 review fixes', () => {
  it('rejects --dry-run combined with --execute in either order', () => {
    const dryThenExec = runRunner(['--dry-run', '--execute', '--step', 'deposit']);
    expect(dryThenExec.status).not.toBe(0);
    expect(combined(dryThenExec)).toMatch(/cannot combine --execute with --dry-run/);
    expect(combined(dryThenExec)).not.toContain('mode=execute');

    const execThenDry = runRunner(['--execute', '--dry-run', '--step', 'deposit']);
    expect(execThenDry.status).not.toBe(0);
    expect(combined(execThenDry)).toMatch(/cannot combine --execute with --dry-run/);
    expect(combined(execThenDry)).not.toContain('mode=execute');
  });

  it('never requests a wallet B signature for --step transfer', async () => {
    const run = await runHostWithMockSdk({ step: 'transfer' });
    expect(run.result?.ok).toBe(true);
    expect(run.transferCalled).toBe(true);
    expect(run.openedAccounts).toEqual([FAKE_ADDRESS]);
    expect(run.signRequests.every((entry) => entry.signerAddress !== HOST_WALLET_B)).toBe(true);
    expect(run.signRequests.some((entry) => entry.signerAddress === FAKE_ADDRESS && entry.step === 'transfer')).toBe(true);
  });

  it('opens wallet B only under withdraw for --step all and matches expectedSignerForStep', async () => {
    const runner = await loadRunner();
    const run = await runHostWithMockSdk({ step: 'all' });
    expect(run.result?.ok).toBe(true);
    expect(run.openedAccounts).toEqual([FAKE_ADDRESS, HOST_WALLET_B]);
    const walletBSigns = run.signRequests.filter((entry) => entry.signerAddress === HOST_WALLET_B);
    expect(walletBSigns.length).toBeGreaterThan(0);
    expect(walletBSigns.every((entry) => entry.step === 'withdraw')).toBe(true);
    expect(runner.expectedSignerForStep('deposit', FAKE_ADDRESS, HOST_WALLET_B)).toBe(FAKE_ADDRESS);
    expect(runner.expectedSignerForStep('transfer', FAKE_ADDRESS, HOST_WALLET_B)).toBe(FAKE_ADDRESS);
    expect(runner.expectedSignerForStep('withdraw', FAKE_ADDRESS, HOST_WALLET_B)).toBe(HOST_WALLET_B);
    for (const entry of run.signRequests) {
      expect(entry.step).toBeDefined();
      expect(entry.signerAddress).toBe(
        runner.expectedSignerForStep(entry.step ?? '', FAKE_ADDRESS, HOST_WALLET_B),
      );
    }
  });

  it('rejects a Mainnet auth networkId and a wrong WithAddress signer', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['deposit', 'transfer', 'withdraw'],
    };

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'auth_entry',
      input: buildPaymentAuthXdr({
        sender: walletA.publicKey(),
        step: 'deposit',
        walletB: walletB.publicKey(),
        networkPassphrase: Networks.PUBLIC,
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/networkId is not Stellar Testnet/);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'auth_entry',
      input: buildPaymentAuthXdr({
        sender: walletA.publicKey(),
        step: 'deposit',
        walletB: walletB.publicKey(),
        withAddress: walletB.publicKey(),
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/does not match the bound signer/);
  });

  it('keeps per-step signing budgets so one step cannot consume another step', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['deposit', 'transfer', 'withdraw'],
    };
    const session = runner.createC2SignSession('all');
    const depositXdr = buildPaymentXdr(walletA, { step: 'deposit', walletB: walletB.publicKey() });
    for (let i = 0; i < runner.C2_MAX_TX_SIGNATURES_PER_STEP; i += 1) {
      await runner.signRequest(sdk, wallets, {
        kind: 'transaction',
        input: depositXdr,
        step: 'deposit',
        signerAddress: walletA.publicKey(),
        opts: { networkPassphrase: TESTNET_PASSPHRASE },
      }, TESTNET_PASSPHRASE, session, intent);
    }
    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: depositXdr,
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session, intent)).rejects.toThrow(/deposit transaction signature cap exceeded/);

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, { step: 'transfer', walletB: walletB.publicKey() }),
      step: 'transfer',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, session, intent);
    expect(session.perStep['transfer']?.txSigns).toBe(1);
  });

  it('rejects an unexpected operation source', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['deposit'],
    };
    const amount = LOGICAL_AMOUNT;
    const extAmount = amount + POOL_FEE;
    const recipient = POOL;
    const xdrWithSource = new TransactionBuilder(new Account(walletA.publicKey(), '10'), {
      fee: '100',
      networkPassphrase: Networks.TESTNET,
    }).addOperation(Operation.invokeContractFunction({
      contract: POOL,
      function: 'transact',
      args: [
        dummyProof(),
        extData(extAmount, recipient),
        Address.fromString(walletA.publicKey()).toScVal(),
      ],
      auth: [paymentAuth({
        sender: walletA.publicKey(),
        extAmount,
        recipient,
        tokenTransfer: true,
      })],
      source: walletB.publicKey(),
    })).setTimeout(30).build().toXDR();

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: xdrWithSource,
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/operation source does not match/);
  });
});

describe('Phase C · C2 payment economics and --step all fees', () => {
  it('requires deposit ext_data.recipient to be the pool and rejects wallet A', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['deposit'],
    };

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, { step: 'deposit', walletB: walletB.publicKey(), recipient: POOL }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'deposit',
        walletB: walletB.publicKey(),
        recipient: walletA.publicKey(),
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/deposit recipient must be the pool/);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'deposit',
        walletB: walletB.publicKey(),
        recipient: walletB.publicKey(),
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('deposit'), intent)).rejects.toThrow(/deposit recipient must be the pool/);
  });

  it('keeps transfer ext_amount at 0 with pool recipient and withdraw recipient at wallet B', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['transfer', 'withdraw'],
    };

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, { step: 'transfer', walletB: walletB.publicKey() }),
      step: 'transfer',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('transfer'), intent);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'transfer',
        walletB: walletB.publicKey(),
        recipient: walletB.publicKey(),
      }),
      step: 'transfer',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('transfer'), intent)).rejects.toThrow(/transfer ext recipient must be the pool/);

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletB, { step: 'withdraw', walletB: walletB.publicKey() }),
      step: 'withdraw',
      signerAddress: walletB.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('withdraw'), intent);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletB, {
        step: 'withdraw',
        walletB: walletB.publicKey(),
        recipient: walletA.publicKey(),
      }),
      step: 'withdraw',
      signerAddress: walletB.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('withdraw'), intent)).rejects.toThrow(/withdraw recipient/);
  });

  it('scales --step all amounts by the pool fee and fail-closes above the ceiling', async () => {
    const runner = await loadRunner();
    expect(runner.resolveC2StepAmounts('deposit', LOGICAL_AMOUNT)).toEqual({
      deposit: LOGICAL_AMOUNT,
      transfer: LOGICAL_AMOUNT,
      withdraw: LOGICAL_AMOUNT,
    });
    expect(runner.resolveC2StepAmounts('all', LOGICAL_AMOUNT)).toEqual({
      deposit: LOGICAL_AMOUNT + 2n * POOL_FEE,
      transfer: LOGICAL_AMOUNT + POOL_FEE,
      withdraw: LOGICAL_AMOUNT,
    });
    expect(runner.resolveC2StepAmounts('all', 98_000_000n).deposit).toBe(100_000_000n);
    expect(() => runner.resolveC2StepAmounts('all', 99_000_000n)).toThrow(/100000000 stroops/);

    const overCeiling = runRunner(['--dry-run', '--step', 'all', '--amount', '9.9', '--deployment', 'astrym-testnet']);
    expect(overCeiling.status).not.toBe(0);
    expect(combined(overCeiling)).toMatch(/100000000 stroops/);

    const singleStep = runRunner(['--dry-run', '--step', 'deposit', '--amount', '10', '--deployment', 'astrym-testnet']);
    expect(singleStep.status).toBe(0);
    expect(singleStep.stdout).toContain('amountStroops=100000000');
  });

  it('validates --step all signer amounts against the fee-adjusted step amount', async () => {
    const runner = await loadRunner();
    const sdk = await import('@stellar/stellar-sdk');
    const walletA = Keypair.random();
    const walletB = Keypair.random();
    const wallets = [
      { address: walletA.publicKey(), secret: walletA.secret() },
      { address: walletB.publicKey(), secret: walletB.secret() },
    ];
    const intent = {
      amountStroops: LOGICAL_AMOUNT,
      runStep: 'all',
      walletA: walletA.publicKey(),
      walletB: walletB.publicKey(),
      allowedSteps: ['deposit', 'transfer', 'withdraw'],
    };
    const depositAmount = LOGICAL_AMOUNT + 2n * POOL_FEE;

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, {
        step: 'deposit',
        walletB: walletB.publicKey(),
        amount: depositAmount,
      }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('all'), intent);

    await expect(runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletA, { step: 'deposit', walletB: walletB.publicKey() }),
      step: 'deposit',
      signerAddress: walletA.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('all'), intent)).rejects.toThrow(/deposit ext_amount/);

    await runner.signRequest(sdk, wallets, {
      kind: 'transaction',
      input: buildPaymentXdr(walletB, {
        step: 'withdraw',
        walletB: walletB.publicKey(),
        amount: LOGICAL_AMOUNT,
      }),
      step: 'withdraw',
      signerAddress: walletB.publicKey(),
      opts: { networkPassphrase: TESTNET_PASSPHRASE },
    }, TESTNET_PASSPHRASE, runner.createC2SignSession('all'), intent);
  });
});

#!/usr/bin/env node
/**
 * Phase C · C2 — scoped Testnet-only deposit → transfer → withdraw runner.
 *
 * Default mode is offline dry-run. Signing and broadcast require BOTH
 * --execute and SOLANYM_TESTNET_C2_FLOW_AUTHORIZED=1.
 * register_public_keys is out of scope.
 * Secrets are never printed. The default wallets path is never read
 * unless that exact path is passed with --wallet-a or --wallet-b.
 */

import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  chmodSync,
  createReadStream,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyCanonicalArtifact } from './verify-spp-canonical-artifact.mjs';

export const C2_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const C2_DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org';
export const C2_POOL_CONTRACT_ID =
  'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW';
export const C2_TOKEN_CONTRACT_ID =
  'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
export const C2_REGISTRY_CONTRACT_ID =
  'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
export const C2_ASP_MEMBERSHIP_CONTRACT_ID =
  'CCFFZGCA7I3ZEAHNBWHQNDLU7YNEVV6ZDIJ3XCELMQAVIDYRIMOE4PQS';
export const C2_ASP_NON_MEMBERSHIP_CONTRACT_ID =
  'CBDXUA7VT7QGZCDEJSS4WQY2VYACEEFLL4XSEKPL7GOBDKUSGCV6NA2D';
export const C2_KDF_DOMAIN = 'Nethermind';
export const C2_DEFAULT_DEPLOYMENT = 'nethermind';
export const C2_DEPLOYMENTS = Object.freeze(['nethermind', 'astrym-testnet']);
export const C2_ASTRYM_POOL_CONTRACT_ID =
  'CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN';
export const C2_ASTRYM_REGISTRY_CONTRACT_ID =
  'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6';
export const C2_ASTRYM_ASP_MEMBERSHIP_CONTRACT_ID =
  'CB4DTADHRHMP2PBKVHKXUEABWKYTAVBFKETLZLYRZXZID4S3E5OPKKBS';
export const C2_ASTRYM_ASP_NON_MEMBERSHIP_CONTRACT_ID =
  'CAIL5GPPRJJLU67IDJWVEEQSE7JCJV7NOTDK5EN5UCIUX2ZAJ5QJJNA2';
export const C2_ASTRYM_KDF_DOMAIN = 'Astrym';
export const C2_NETHERMIND_DEPLOYMENTS_SHA256 =
  'c1a9a7c9b7fbaf27ff09ee38c23ece84e75a2744191b28ac4178cbc417d44394';
export const C2_ASTRYM_DEPLOYMENTS_SHA256 =
  'e3b9b07c4fefcd0f7f288af54b65ebeb8f5d340c8832b920faceb07cc011f862';
export const C2_AUTH_ENV = 'SOLANYM_TESTNET_C2_FLOW_AUTHORIZED';
export const C2_DEFAULT_WALLETS_PATH = '/tmp/spp-e2e-test-wallets.json';
export const C2_TRANSACT_FUNCTION = 'transact';
export const C2_MAX_FEE_STROOPS = 150_000_000;
export const C2_POOL_APPLICATION_FEE_STROOPS = 1_000_000n;
export const C2_DEFAULT_AMOUNT_XLM = '1';
export const C2_MAX_AMOUNT_STROOPS = 100_000_000n;
export const C2_STROOPS_PER_XLM = 10_000_000n;
export const C2_MAX_TX_SIGNATURES_PER_STEP = 4;
export const C2_MAX_MESSAGE_SIGNATURES_PER_STEP = 4;
export const C2_MAX_MESSAGE_SIGNATURES = 12;
export const C2_MAX_AUTH_SIGNATURES_PER_STEP = 8;
export const C2_RUN_TOKEN_HEADER = 'x-c2-run-token';
export const C2_MAX_BODY_BYTES = 256 * 1024;
export const C2_DEFAULT_CONNECT_SRC = "connect-src 'self' https://soroban-testnet.stellar.org";
export const C2_SECURITY_HEADERS = {
  'Content-Security-Policy':
    `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; ${C2_DEFAULT_CONNECT_SRC}; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
};
export const C2_STEPS = Object.freeze(['deposit', 'transfer', 'withdraw', 'all']);
const C2_MAINNET_HOSTS = new Set([
  'soroban.stellar.org',
  'horizon.stellar.org',
  'mainnet.stellar.org',
]);
const C2_WHITESPACE_OR_CONTROL = /[\s\u0000-\u001F\u007F]/;
const C2_KDF_MESSAGE =
  'Privacy Pool Key Derivation [v3] (Nethermind)\nWARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.';
const C2_ASTRYM_KDF_MESSAGE =
  'Privacy Pool Key Derivation [v3] (Astrym)\nWARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = join(
  REPO_ROOT,
  'packages/wallet-core/src/stellar/spp/nethermind/spp-runtime-manifest.json',
);
const DEPLOYMENTS_PATH = join(
  REPO_ROOT,
  'packages/wallet-core/src/stellar/spp/nethermind/testnet-deployments.json',
);
const ASTRYM_DEPLOYMENTS_PATH = join(
  REPO_ROOT,
  'packages/wallet-core/src/stellar/spp/nethermind/astrym-testnet-deployments.json',
);
const C2_NETHERMIND_PINS = Object.freeze({
  id: 'nethermind',
  deploymentsPath: DEPLOYMENTS_PATH,
  deploymentsSha256: C2_NETHERMIND_DEPLOYMENTS_SHA256,
  pool: C2_POOL_CONTRACT_ID,
  token: C2_TOKEN_CONTRACT_ID,
  registry: C2_REGISTRY_CONTRACT_ID,
  aspMembership: C2_ASP_MEMBERSHIP_CONTRACT_ID,
  aspNonMembership: C2_ASP_NON_MEMBERSHIP_CONTRACT_ID,
  verifierB: 'CDNNLHL5SZPQFEBWAWUQYSJLWBYKG5U6TTNAE4PP5RO3NTLWQK57CJZA',
  registryVerifier: 'CAK4AHQZIWC5ZTHJSSP562LF6IYZNFBAVFAL36KBAW635YD5UDA7DLUV',
  kdfDomain: C2_KDF_DOMAIN,
  kdfMessage: C2_KDF_MESSAGE,
  deploymentLedger: 5557034,
  pinnedContracts: Object.freeze([
    C2_POOL_CONTRACT_ID,
    C2_TOKEN_CONTRACT_ID,
    C2_REGISTRY_CONTRACT_ID,
    C2_ASP_MEMBERSHIP_CONTRACT_ID,
    C2_ASP_NON_MEMBERSHIP_CONTRACT_ID,
  ]),
});
const C2_ASTRYM_PINS = Object.freeze({
  id: 'astrym-testnet',
  deploymentsPath: ASTRYM_DEPLOYMENTS_PATH,
  deploymentsSha256: C2_ASTRYM_DEPLOYMENTS_SHA256,
  pool: C2_ASTRYM_POOL_CONTRACT_ID,
  token: C2_TOKEN_CONTRACT_ID,
  registry: C2_ASTRYM_REGISTRY_CONTRACT_ID,
  aspMembership: C2_ASTRYM_ASP_MEMBERSHIP_CONTRACT_ID,
  aspNonMembership: C2_ASTRYM_ASP_NON_MEMBERSHIP_CONTRACT_ID,
  verifierB: 'CDZKBKTPBBT5F5ZQRBD76OIFAYZU3H6QYXMKOUPOI3RKERQLB63JP2YK',
  registryVerifier: 'CCV4ARL7M6GRPGZBXU2YDV4OPQLYAAXL44HMIJOFVKTJFPLHHMT7OQGL',
  kdfDomain: C2_ASTRYM_KDF_DOMAIN,
  kdfMessage: C2_ASTRYM_KDF_MESSAGE,
  deploymentLedger: 6364732,
  pinnedContracts: Object.freeze([
    C2_ASTRYM_POOL_CONTRACT_ID,
    C2_TOKEN_CONTRACT_ID,
    C2_ASTRYM_REGISTRY_CONTRACT_ID,
    C2_ASTRYM_ASP_MEMBERSHIP_CONTRACT_ID,
    C2_ASTRYM_ASP_NON_MEMBERSHIP_CONTRACT_ID,
  ]),
});
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
const BUILT_WASM = [
  'dist/stellar_private_payments_web_bg.wasm',
  'dist/workers/prover-worker-module_bg.wasm',
  'dist/workers/storage-worker-module_bg.wasm',
];
const WORKER_SCRIPTS = [
  'dist/workers/prover-worker.js',
  'dist/workers/prover-worker-module.js',
  'dist/workers/storage-worker.js',
  'dist/workers/storage-worker-module.js',
];
const CANONICAL_WORKER_FILES = {
  'dist/workers/prover-worker.js': 'prover-worker.js',
  'dist/workers/prover-worker-module.js': 'prover-worker-module.js',
  'dist/workers/storage-worker.js': 'storage-worker.js',
  'dist/workers/storage-worker-module.js': 'storage-worker-module.js',
};
const G_ADDRESS = /^G[A-Z2-7]{55}$/;
const SECRET_SEED = /\bS[A-Z2-7]{55}\b/g;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.bin': 'application/octet-stream',
  '.r1cs': 'application/octet-stream',
};

export class C2RunnerError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(sanitizeText(message));
    this.name = 'C2RunnerError';
  }
}

/**
 * @param {unknown} value
 */
export function sanitizeText(value) {
  let text = String(value ?? '');
  text = text.replace(SECRET_SEED, '[redacted-secret]');
  text = text.replace(
    /((?:secret(?:Key|Seed)?|seed|mnemonic|spendingKey|privateKey)\s*[:=]\s*)(['"]?)([^'"\s,}]+)(\2)/gi,
    '$1$2[redacted]$2',
  );
  text = text.replace(
    /(?<!txHash=)(?<!wasmSha256=)\b[0-9a-fA-F]{64}\b/g,
    '[redacted-hex]',
  );
  return text;
}

/**
 * @param {string} rpcUrl
 */
export function assertTestnetRpcUrl(rpcUrl) {
  let parsed;
  try {
    parsed = new URL(rpcUrl);
  } catch {
    throw new C2RunnerError('RPC URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new C2RunnerError('RPC URL must be https Testnet');
  }
  if (parsed.hostname !== 'soroban-testnet.stellar.org') {
    throw new C2RunnerError('RPC URL is not the Stellar Testnet Soroban endpoint');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new C2RunnerError('RPC URL path is not allowed');
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new C2RunnerError('RPC URL must not include credentials, query, or hash');
  }
  const host = parsed.hostname.toLowerCase();
  if (host.includes('mainnet') || C2_MAINNET_HOSTS.has(host)) {
    throw new C2RunnerError('RPC URL must not target a mainnet host');
  }
  return C2_DEFAULT_RPC_URL;
}

/**
 * Fail-closed bootnode URL check. Never invents or defaults a URL.
 * @param {unknown} bootnodeUrl
 * @returns {string | null}
 */
export function assertC2BootnodeUrl(bootnodeUrl) {
  if (bootnodeUrl == null) return null;
  if (typeof bootnodeUrl !== 'string' || bootnodeUrl.length === 0) {
    throw new C2RunnerError('bootnode URL is required when --bootnode is set');
  }
  if (C2_WHITESPACE_OR_CONTROL.test(bootnodeUrl)) {
    throw new C2RunnerError('bootnode URL must not include whitespace or control characters');
  }
  let parsed;
  try {
    parsed = new URL(bootnodeUrl);
  } catch {
    throw new C2RunnerError('bootnode URL is not a valid URL');
  }
  if (parsed.username || parsed.password) {
    throw new C2RunnerError('bootnode URL must not include credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new C2RunnerError('bootnode URL must not include query or hash');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new C2RunnerError('bootnode URL is not a valid URL');
  }
  const loopbackHttp = parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
  if (parsed.protocol !== 'https:' && !loopbackHttp) {
    throw new C2RunnerError('bootnode URL must be https or loopback http');
  }
  if (host.includes('mainnet') || C2_MAINNET_HOSTS.has(host)) {
    throw new C2RunnerError('bootnode URL must not target a mainnet host');
  }
  return parsed.href;
}

/**
 * @param {string} [rpcUrl]
 * @param {string | null} [bootnodeUrl]
 */
export function c2ConnectSrc(rpcUrl = C2_DEFAULT_RPC_URL, bootnodeUrl = null) {
  const validatedRpc = assertTestnetRpcUrl(rpcUrl);
  const rpcOrigin = new URL(validatedRpc).origin;
  const validatedBootnode = assertC2BootnodeUrl(bootnodeUrl);
  if (!validatedBootnode) return `connect-src 'self' ${rpcOrigin}`;
  const bootnodeOrigin = new URL(validatedBootnode).origin;
  if (bootnodeOrigin === rpcOrigin) return `connect-src 'self' ${rpcOrigin}`;
  return `connect-src 'self' ${rpcOrigin} ${bootnodeOrigin}`;
}

/**
 * @param {string} [rpcUrl]
 * @param {string | null} [bootnodeUrl]
 */
export function c2SecurityHeaders(rpcUrl = C2_DEFAULT_RPC_URL, bootnodeUrl = null) {
  return {
    ...C2_SECURITY_HEADERS,
    'Content-Security-Policy':
      `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; ${c2ConnectSrc(rpcUrl, bootnodeUrl)}; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

/**
 * @param {string} passphrase
 */
export function assertTestnetPassphrase(passphrase) {
  if (passphrase !== C2_TESTNET_PASSPHRASE) {
    throw new C2RunnerError('Network passphrase is not Stellar Testnet');
  }
  return C2_TESTNET_PASSPHRASE;
}

/**
 * @param {unknown} deployment
 */
export function resolveC2Deployment(deployment = C2_DEFAULT_DEPLOYMENT) {
  if (deployment === 'nethermind') return C2_NETHERMIND_PINS;
  if (deployment === 'astrym-testnet') return C2_ASTRYM_PINS;
  throw new C2RunnerError('deployment must be nethermind or astrym-testnet');
}

/**
 * @param {string} pool
 * @param {string} [expected]
 */
export function assertPoolContractId(pool, expected = C2_POOL_CONTRACT_ID) {
  if (pool !== expected) {
    throw new C2RunnerError('Pool contract ID is not the pinned Testnet public XLM pool');
  }
  return expected;
}

/**
 * @param {unknown} amountXlm
 */
export function parseAmountXlm(amountXlm) {
  if (typeof amountXlm !== 'string' || amountXlm.length === 0) {
    throw new C2RunnerError('amount is required');
  }
  if (C2_WHITESPACE_OR_CONTROL.test(amountXlm) || !/^(0|[1-9][0-9]*)(\.[0-9]{1,7})?$/.test(amountXlm)) {
    throw new C2RunnerError('amount must be a positive Testnet XLM decimal with at most 7 places');
  }
  const [wholeRaw, fracRaw = ''] = amountXlm.split('.');
  const whole = BigInt(wholeRaw);
  const frac = BigInt((fracRaw + '0000000').slice(0, 7));
  const stroops = whole * C2_STROOPS_PER_XLM + frac;
  if (stroops <= 0n) {
    throw new C2RunnerError('amount must be greater than 0 Testnet XLM');
  }
  if (stroops > C2_MAX_AMOUNT_STROOPS) {
    throw new C2RunnerError(
      `amount (${stroops.toString()} stroops) exceeds the C2 ceiling of ${C2_MAX_AMOUNT_STROOPS.toString()} stroops`,
    );
  }
  return { amountXlm, amountStroops: stroops };
}

/**
 * Single-step runs use `--amount` directly. `--step all` scales so each later
 * step can pay the pool fee from private notes:
 * deposit = amount + 2*fee, transfer = amount + fee, withdraw = amount.
 * @param {string} step
 * @param {bigint} amountStroops
 */
export function resolveC2StepAmounts(step, amountStroops) {
  if (typeof amountStroops !== 'bigint' || amountStroops <= 0n) {
    throw new C2RunnerError('amount must be greater than 0 Testnet XLM');
  }
  if (step !== 'all') {
    if (amountStroops > C2_MAX_AMOUNT_STROOPS) {
      throw new C2RunnerError(
        `amount (${amountStroops.toString()} stroops) exceeds the C2 ceiling of ${C2_MAX_AMOUNT_STROOPS.toString()} stroops`,
      );
    }
    return {
      deposit: amountStroops,
      transfer: amountStroops,
      withdraw: amountStroops,
    };
  }
  const deposit = amountStroops + 2n * C2_POOL_APPLICATION_FEE_STROOPS;
  const transfer = amountStroops + C2_POOL_APPLICATION_FEE_STROOPS;
  const withdraw = amountStroops;
  if (deposit > C2_MAX_AMOUNT_STROOPS) {
    throw new C2RunnerError(
      `--step all deposit amount (${deposit.toString()} stroops) exceeds the C2 ceiling of ${C2_MAX_AMOUNT_STROOPS.toString()} stroops`,
    );
  }
  return { deposit, transfer, withdraw };
}

/**
 * @param {{ execute: boolean, env?: NodeJS.ProcessEnv }} input
 */
export function resolveAuthorization(input) {
  const envAuthorized = (input.env ?? process.env)[C2_AUTH_ENV] === '1';
  if (input.execute && !envAuthorized) {
    throw new C2RunnerError(
      `--execute requires ${C2_AUTH_ENV}=1; refusing to sign or broadcast`,
    );
  }
  if (!input.execute && envAuthorized) {
    throw new C2RunnerError(
      `${C2_AUTH_ENV}=1 requires --execute; refusing to sign or broadcast`,
    );
  }
  return input.execute && envAuthorized;
}

/**
 * @param {string[]} argv
 */
export function parseArgs(argv) {
  const out = {
    dryRun: true,
    dryRunExplicit: false,
    execute: false,
    step: 'all',
    stepExplicit: false,
    rpcUrl: C2_DEFAULT_RPC_URL,
    rpcExplicit: false,
    passphrase: C2_TESTNET_PASSPHRASE,
    pool: C2_POOL_CONTRACT_ID,
    poolExplicit: false,
    walletA: '',
    walletB: '',
    amountXlm: C2_DEFAULT_AMOUNT_XLM,
    sdkRoot: process.env['SPP_SDK_ROOT']?.trim() ?? '',
    bootnodeUrl: null,
    withdrawTo: '',
    deployment: C2_DEFAULT_DEPLOYMENT,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      out.dryRun = true;
      out.dryRunExplicit = true;
      continue;
    }
    if (arg === '--execute') {
      out.execute = true;
      continue;
    }
    if (arg === '--step') {
      out.step = argv[++i] ?? '';
      out.stepExplicit = true;
      continue;
    }
    if (arg === '--rpc' || arg === '--rpc-url') {
      out.rpcUrl = argv[++i] ?? '';
      out.rpcExplicit = true;
      continue;
    }
    if (arg === '--passphrase' || arg === '--network-passphrase') {
      out.passphrase = argv[++i] ?? '';
      continue;
    }
    if (arg === '--pool' || arg === '--pool-contract') {
      out.pool = argv[++i] ?? '';
      out.poolExplicit = true;
      continue;
    }
    if (arg === '--deployment') {
      out.deployment = argv[++i] ?? '';
      continue;
    }
    if (arg === '--wallet-a') {
      out.walletA = argv[++i] ?? '';
      continue;
    }
    if (arg === '--wallet-b') {
      out.walletB = argv[++i] ?? '';
      continue;
    }
    if (arg === '--amount') {
      out.amountXlm = argv[++i] ?? '';
      continue;
    }
    if (arg === '--spp-sdk-root') {
      out.sdkRoot = argv[++i] ?? '';
      continue;
    }
    if (arg === '--bootnode') {
      out.bootnodeUrl = argv[++i] ?? '';
      continue;
    }
    if (arg === '--withdraw-to') {
      out.withdrawTo = argv[++i] ?? '';
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      out.help = true;
      continue;
    }
    if (arg === '--register' || arg === '--register-public-keys') {
      throw new C2RunnerError(`C2 runner supports deposit/transfer/withdraw only; refused ${arg}`);
    }
    throw new C2RunnerError(`unknown argument ${arg}`);
  }

  if (out.execute && out.dryRunExplicit) {
    throw new C2RunnerError('cannot combine --execute with --dry-run');
  }
  if (out.execute) {
    out.dryRun = false;
  }
  if (!C2_STEPS.includes(out.step)) {
    throw new C2RunnerError('step must be deposit, transfer, withdraw, or all');
  }
  const pins = resolveC2Deployment(out.deployment);
  if (!out.poolExplicit) {
    out.pool = pins.pool;
  }
  return out;
}

function readJson(path, label, hideParseDetail = false) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (hideParseDetail) {
      throw new C2RunnerError(`${label} is unreadable`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new C2RunnerError(`${label} is unreadable (${detail})`);
  }
}

function verifyPinnedFile(root, rel, pin) {
  const path = join(root, rel);
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new C2RunnerError(`SPP runtime is missing ${rel}`);
  }
  const bytes = readFileSync(path);
  if (rel.endsWith('.wasm') && !bytes.subarray(0, 4).equals(WASM_MAGIC)) {
    throw new C2RunnerError(`${rel} is not a WASM module`);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== pin.sha256 || bytes.length !== pin.size) {
    throw new C2RunnerError(`${rel} does not match the versioned manifest pin`);
  }
}

function verifyPinnedBytes(label, bytes, pin, expectWasm) {
  if (expectWasm && !bytes.subarray(0, 4).equals(WASM_MAGIC)) {
    throw new C2RunnerError(`${label} is not a WASM module`);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== pin.sha256 || bytes.length !== pin.size) {
    throw new C2RunnerError(`${label} does not match the versioned manifest pin`);
  }
}

/**
 * @param {string} sdkRoot
 */
export function verifySppWorkerScripts(sdkRoot) {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  if (!manifest?.files || typeof manifest.files !== 'object') {
    throw new C2RunnerError('SPP runtime manifest has no file pins');
  }
  for (const rel of WORKER_SCRIPTS) {
    const pin = manifest.files[rel];
    if (!pin) throw new C2RunnerError(`manifest is missing pin for ${rel}`);
    verifyPinnedFile(sdkRoot, rel, pin);
  }
}

export function verifyCanonicalWorkerScripts(artifactRoot) {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  if (!manifest?.files || typeof manifest.files !== 'object') {
    throw new C2RunnerError('SPP runtime manifest has no file pins');
  }
  for (const rel of WORKER_SCRIPTS) {
    const pin = manifest.files[rel];
    if (!pin) throw new C2RunnerError(`manifest is missing pin for ${rel}`);
    const fileName = CANONICAL_WORKER_FILES[rel];
    const path = join(artifactRoot, fileName);
    if (!existsSync(path) || !statSync(path).isFile()) {
      throw new C2RunnerError(`canonical SPP artifact is missing ${fileName}`);
    }
    verifyPinnedBytes(rel, readFileSync(path), pin, false);
  }
}

export function verifyPinnedDeployments(pins = resolveC2Deployment()) {
  const digest = createHash('sha256').update(readFileSync(pins.deploymentsPath)).digest('hex');
  if (digest !== pins.deploymentsSha256) {
    throw new C2RunnerError('pinned deployments SHA-256 does not match the versioned pin');
  }
  const deployments = readJson(pins.deploymentsPath, 'Testnet deployments');
  if (deployments.network !== 'testnet') {
    throw new C2RunnerError('pinned deployments network is not testnet');
  }
  if (deployments.networkPassphrase !== C2_TESTNET_PASSPHRASE) {
    throw new C2RunnerError('pinned deployments passphrase is not Stellar Testnet');
  }
  if (deployments.kdf_domain !== pins.kdfDomain) {
    throw new C2RunnerError(`pinned deployments KDF domain is not ${pins.kdfDomain}`);
  }
  if (deployments.public_key_registry !== pins.registry) {
    throw new C2RunnerError('pinned deployments registry does not match C2 lock');
  }
  if (deployments.asp_membership !== pins.aspMembership) {
    throw new C2RunnerError('pinned deployments ASP membership does not match C2 lock');
  }
  if (deployments.asp_non_membership !== pins.aspNonMembership) {
    throw new C2RunnerError('pinned deployments ASP non-membership does not match C2 lock');
  }
  if (deployments.verifiers?.B !== pins.verifierB) {
    throw new C2RunnerError('pinned deployments verifier B does not match C2 lock');
  }
  if (deployments.public_key_registry_verifier !== pins.registryVerifier) {
    throw new C2RunnerError('pinned deployments registry verifier does not match C2 lock');
  }
  const pool = Array.isArray(deployments.pools)
    ? deployments.pools.find((entry) => entry?.poolContractId === pins.pool)
    : null;
  if (
    !pool ||
    pool.enabled !== true ||
    pool.tokenContractId !== pins.token ||
    pool.deploymentLedger !== pins.deploymentLedger ||
    !Array.isArray(pool.policyFlags) ||
    !pool.policyFlags.includes('blocklist') ||
    pool.asset?.kind !== 'native'
  ) {
    throw new C2RunnerError('pinned deployments public XLM pool does not match C2 lock');
  }
  return deployments;
}

function circuitFilesFromManifest(manifest) {
  return Object.keys(manifest.files ?? {}).filter((rel) => rel.startsWith('dist/circuits/'));
}

/**
 * @param {{ sdkRoot?: string, requireCircuits?: boolean }} [input]
 */
export function verifySppWasmIntegrity(input = {}) {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  if (!manifest?.files || typeof manifest.files !== 'object') {
    throw new C2RunnerError('SPP runtime manifest has no file pins');
  }
  const sdkRoot = input.sdkRoot?.trim() ?? '';
  if (sdkRoot) {
    for (const rel of BUILT_WASM) {
      const pin = manifest.files[rel];
      if (!pin) throw new C2RunnerError(`manifest is missing pin for ${rel}`);
      verifyPinnedFile(sdkRoot, rel, pin);
    }
    for (const rel of ['dist/stellar_private_payments_web.js', 'js/index.js']) {
      const pin = manifest.files[rel];
      if (!pin) throw new C2RunnerError(`manifest is missing pin for ${rel}`);
      verifyPinnedFile(sdkRoot, rel, pin);
    }
    verifySppWorkerScripts(sdkRoot);
    if (input.requireCircuits) {
      for (const rel of circuitFilesFromManifest(manifest)) {
        const pin = manifest.files[rel];
        if (!pin) throw new C2RunnerError(`manifest is missing pin for ${rel}`);
        verifyPinnedFile(sdkRoot, rel, pin);
      }
      const lock = readJson(join(sdkRoot, 'dist/circuits/circuits.json'), 'circuits lock');
      const hasPaymentCircuit = Object.keys(lock ?? {}).some((id) => id.startsWith('policy_tx_2_2'));
      if (!lock?.keyOwnership || !hasPaymentCircuit) {
        throw new C2RunnerError('circuits lock is missing keyOwnership or policy_tx_2_2');
      }
    }
    return { source: 'spp-sdk-root', root: sdkRoot, wasmSha256: manifest.files[BUILT_WASM[0]].sha256 };
  }

  const wasmPin = manifest.files['dist/stellar_private_payments_web_bg.wasm']?.sha256;
  if (typeof wasmPin !== 'string' || wasmPin.length !== 64) {
    throw new C2RunnerError('WASM pin is missing from the versioned manifest');
  }
  const artifact = join(REPO_ROOT, 'vendor/spp-canonical', wasmPin);
  verifyCanonicalArtifact(artifact, manifest);
  verifyCanonicalWorkerScripts(artifact);
  if (input.requireCircuits) {
    throw new C2RunnerError(
      'execute requires SPP_SDK_ROOT with pin-matched WASM, workers, and payment circuits',
    );
  }
  return { source: 'canonical-artifact', root: artifact, wasmSha256: wasmPin };
}

/**
 * @param {string} walletFile
 */
export function loadWalletPublicView(walletFile) {
  if (!walletFile) {
    throw new C2RunnerError('wallet file path is required');
  }
  const resolved = resolve(walletFile);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new C2RunnerError('wallet file is missing');
  }
  const parsed = readJson(resolved, 'wallet file', true);
  const records = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.wallets)
      ? parsed.wallets
      : [parsed];
  const wallets = [];
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const address = String(
      record.publicKey ?? record.publicAddress ?? record.address ?? record.account ?? '',
    ).trim();
    const secret = String(
      record.secretKey ?? record.secret ?? record.secretSeed ?? record.seed ?? '',
    ).trim();
    if (!G_ADDRESS.test(address)) {
      throw new C2RunnerError('wallet file does not contain a valid G… public address');
    }
    wallets.push({ address, secret });
  }
  if (wallets.length === 0) {
    throw new C2RunnerError('wallet file contains no usable public address');
  }
  return wallets;
}

function usage() {
  return [
    'Phase C · C2 Testnet-only deposit/transfer/withdraw runner',
    'Dry-run (default, offline):',
    '  node scripts/spp-c2-flow-runner.mjs --dry-run --step all',
    'Execute (requires both flags; not run by CI):',
    `  ${C2_AUTH_ENV}=1 node scripts/spp-c2-flow-runner.mjs --execute --step deposit --wallet-a PATH --wallet-b PATH --bootnode URL --spp-sdk-root SDK_WEB`,
  ].join('\n');
}

function printPlan(plan) {
  const lines = [
    'mode=dry-run',
    'signed=false',
    'broadcast=false',
    'network=offline-preflight',
    `operation=${plan.step}`,
    `step=${plan.step}`,
    `networkPassphrase=${plan.passphrase}`,
    `rpcUrl=${plan.rpcUrl}`,
    `deployment=${plan.deployment}`,
    `poolContractId=${plan.pool}`,
    `tokenContractId=${plan.token}`,
    `registryContractId=${plan.registry}`,
    `kdfDomain=${plan.kdfDomain}`,
    `amountXlm=${plan.amountXlm}`,
    `amountStroops=${plan.amountStroops}`,
    `maxFeeStroops=${C2_MAX_FEE_STROOPS}`,
    `wasmSource=${plan.wasm.source}`,
    `wasmSha256=${plan.wasm.wasmSha256}`,
    `walletA=${plan.walletA || 'unset'}`,
    `walletB=${plan.walletB || 'unset'}`,
    `bootnodeUrl=${plan.bootnodeUrl ?? 'unset'}`,
    'writeTx=none',
    'result=PASS',
  ];
  process.stdout.write(`${lines.join('\n')}\n`);
}

async function loadStellarSdk() {
  const require = createRequire(join(REPO_ROOT, 'packages/wallet-core/package.json'));
  const cjsPath = require.resolve('@stellar/stellar-sdk');
  const esmPath = cjsPath.replace(`${join('lib', 'cjs')}`, `${join('lib', 'esm')}`);
  return import(pathToFileURL(esmPath).href);
}

function sep53Digest(message) {
  return createHash('sha256')
    .update(Buffer.concat([Buffer.from('Stellar Signed Message:\n', 'utf8'), Buffer.from(message, 'utf8')]))
    .digest();
}

export function createC2SignSession(step = 'all') {
  const steps = step === 'all' ? 3 : 1;
  return {
    txSigns: 0,
    messageSigns: 0,
    authSigns: 0,
    maxTxSigns: steps * C2_MAX_TX_SIGNATURES_PER_STEP,
    maxAuthSigns: steps * C2_MAX_AUTH_SIGNATURES_PER_STEP,
    maxMessageSigns: steps * C2_MAX_MESSAGE_SIGNATURES_PER_STEP,
    maxTxSignsPerStep: C2_MAX_TX_SIGNATURES_PER_STEP,
    maxAuthSignsPerStep: C2_MAX_AUTH_SIGNATURES_PER_STEP,
    maxMessageSignsPerStep: C2_MAX_MESSAGE_SIGNATURES_PER_STEP,
    perStep: {
      deposit: { txSigns: 0, authSigns: 0, messageSigns: 0 },
      transfer: { txSigns: 0, authSigns: 0, messageSigns: 0 },
      withdraw: { txSigns: 0, authSigns: 0, messageSigns: 0 },
    },
  };
}

function consumeStepBudget(session, step, kind) {
  const bucket = session?.perStep?.[step];
  if (!bucket) {
    throw new C2RunnerError('C2 sign session is missing a per-step budget');
  }
  if (kind === 'transaction') {
    if (bucket.txSigns >= session.maxTxSignsPerStep) {
      throw new C2RunnerError(`C2 ${step} transaction signature cap exceeded`);
    }
    if (session.txSigns >= session.maxTxSigns) {
      throw new C2RunnerError('C2 transaction signature cap exceeded');
    }
    bucket.txSigns += 1;
    session.txSigns += 1;
    return;
  }
  if (kind === 'auth_entry') {
    if (bucket.authSigns >= session.maxAuthSignsPerStep) {
      throw new C2RunnerError(`C2 ${step} auth signature cap exceeded`);
    }
    if (session.authSigns >= session.maxAuthSigns) {
      throw new C2RunnerError('C2 auth signature cap exceeded');
    }
    bucket.authSigns += 1;
    session.authSigns += 1;
    return;
  }
  if (kind === 'message') {
    if (bucket.messageSigns >= session.maxMessageSignsPerStep) {
      throw new C2RunnerError(`C2 ${step} message signature cap exceeded`);
    }
    if (session.messageSigns >= session.maxMessageSigns) {
      throw new C2RunnerError('C2 message signature cap exceeded');
    }
    bucket.messageSigns += 1;
    session.messageSigns += 1;
    return;
  }
  throw new C2RunnerError('signer refused an unknown signature kind');
}

export function createC2RunToken() {
  return randomBytes(32).toString('hex');
}

/**
 * @param {unknown} provided
 * @param {string} expected
 */
export function assertC2BearerToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || expected.length === 0) {
    throw new C2RunnerError('C2 run token is missing');
  }
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new C2RunnerError('C2 run token is invalid');
  }
}

function contractIdOf(sdk, scAddress) {
  if (typeof scAddress === 'string' && scAddress.startsWith('C')) return scAddress;
  return sdk.Address.fromScAddress(scAddress).toString();
}

function assertPinnedContract(contractId, pins = resolveC2Deployment()) {
  if (!pins.pinnedContracts.includes(contractId)) {
    throw new C2RunnerError('signer refused a contract other than the pinned Nethermind Testnet SPP contracts');
  }
}

function assertPoolContract(contractId, pins = resolveC2Deployment()) {
  if (contractId !== pins.pool) {
    throw new C2RunnerError('signer refused a contract other than the pinned public XLM pool');
  }
}

export function expectedSignerForStep(step, walletA, walletB) {
  if (step === 'deposit' || step === 'transfer') return walletA;
  if (step === 'withdraw') return walletB;
  throw new C2RunnerError('signer refused an unexpected payment step');
}

function wipeKeypair(keypair) {
  if (!keypair) return;
  try {
    const raw = keypair.rawSecretKey();
    if (raw && typeof raw.fill === 'function') raw.fill(0);
  } catch {
    // Best-effort wipe; never print key material.
  }
}

function hashBytes(value) {
  if (value instanceof Uint8Array) return value;
  if (Buffer.isBuffer(value)) return new Uint8Array(value);
  if (value && typeof value === 'object' && typeof value.toXDR === 'function') {
    const raw = value.toXDR('raw');
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw);
  }
  throw new C2RunnerError('auth preimage networkId is not a recognizable hash');
}

function bytesEqual(left, right) {
  if (left.byteLength !== right.byteLength) return false;
  return timingSafeEqual(Buffer.from(left), Buffer.from(right));
}

function assertAuthNetworkAndAddress(sdk, typeName, value, boundAccount) {
  const expectedNetworkId = createHash('sha256').update(C2_TESTNET_PASSPHRASE, 'utf8').digest();
  const got = hashBytes(value?.networkId);
  if (!bytesEqual(got, expectedNetworkId)) {
    throw new C2RunnerError('auth preimage networkId is not Stellar Testnet');
  }
  if (typeName === 'envelopeTypeSorobanAuthorizationWithAddress' || value?.address) {
    if (!value?.address) {
      throw new C2RunnerError('auth preimage WithAddress is missing address');
    }
    let address;
    try {
      address = sdk.Address.fromScAddress(value.address).toString();
    } catch {
      throw new C2RunnerError('auth preimage address is not a recognizable ScAddress');
    }
    if (address !== boundAccount) {
      throw new C2RunnerError('auth preimage address does not match the bound signer');
    }
  }
}

function assertOperationSource(op, boundAccount) {
  const source = op?.source;
  if (source == null || source === '') return;
  if (source !== boundAccount) {
    throw new C2RunnerError('operation source does not match the bound account');
  }
}

function decodeNative(sdk, value, label) {
  try {
    return sdk.scValToNative(value);
  } catch {
    throw new C2RunnerError(`${label} could not be decoded`);
  }
}

function readTransactFacts(sdk, args, boundAccount) {
  if (!Array.isArray(args) || args.length !== 3) {
    throw new C2RunnerError(`transact expects 3 args [proof, ext_data, sender], got ${args?.length ?? 0}`);
  }
  const ext = decodeNative(sdk, args[1], 'transact ext_data');
  if (!ext || typeof ext !== 'object') {
    throw new C2RunnerError('transact ext_data is not a map');
  }
  if (typeof ext.ext_amount !== 'bigint') {
    throw new C2RunnerError('transact ext_amount is not an integer');
  }
  const recipient = typeof ext.recipient === 'string' ? ext.recipient : '';
  const sender = decodeNative(sdk, args[2], 'transact sender');
  if (typeof sender !== 'string' || sender !== boundAccount) {
    throw new C2RunnerError('transact sender does not match the bound account');
  }
  return { extAmount: ext.ext_amount, recipient, sender };
}

function assertPaymentEconomics(step, facts, amountStroops, walletA, walletB, withdrawTo, pins = resolveC2Deployment()) {
  if (typeof amountStroops !== 'bigint' || amountStroops <= 0n || amountStroops > C2_MAX_AMOUNT_STROOPS) {
    throw new C2RunnerError(
      `payment amount (${String(amountStroops)} stroops) exceeds the C2 ceiling of ${C2_MAX_AMOUNT_STROOPS.toString()} stroops`,
    );
  }
  if (step === 'deposit') {
    const expected = amountStroops + C2_POOL_APPLICATION_FEE_STROOPS;
    if (facts.extAmount !== expected) {
      throw new C2RunnerError('deposit ext_amount must be the logical amount plus the pool fee');
    }
    if (facts.recipient !== pins.pool) {
      throw new C2RunnerError('deposit recipient must be the pool');
    }
    return;
  }
  if (step === 'transfer') {
    if (facts.extAmount !== 0n) {
      throw new C2RunnerError('transfer ext_amount must be 0');
    }
    if (facts.recipient !== pins.pool) {
      throw new C2RunnerError('transfer ext recipient must be the pool');
    }
    return;
  }
  if (step === 'withdraw') {
    if (facts.extAmount >= 0n || facts.extAmount !== -amountStroops) {
      throw new C2RunnerError('withdraw ext_amount must be the negative of the logical amount');
    }
    const withdrawn = -facts.extAmount;
    if (withdrawn > C2_MAX_AMOUNT_STROOPS) {
      throw new C2RunnerError(
        `withdraw amount (${withdrawn.toString()} stroops) exceeds the C2 ceiling of ${C2_MAX_AMOUNT_STROOPS.toString()} stroops`,
      );
    }
    const expectedRecipient = withdrawTo || walletB;
    if (facts.recipient !== expectedRecipient) {
      throw new C2RunnerError('withdraw recipient does not match the approved public address');
    }
    return;
  }
  throw new C2RunnerError('signer refused an unexpected payment step');
}

function invocationFn(root) {
  const fn = root?.function ?? root?.function_;
  const typeName = String(fn?.type ?? fn?.switch?.()?.name ?? '');
  if (typeName !== 'sorobanAuthorizedFunctionTypeContractFn') {
    throw new C2RunnerError('embedded auth invocation is not a contract function');
  }
  const contractFn = fn?.contractFn ?? fn?.contractFn?.();
  if (!contractFn) {
    throw new C2RunnerError('embedded auth invocation is not a contract function');
  }
  return contractFn;
}

function assertDepositSubInvocation(sdk, sub, boundAccount, extAmount, pins = resolveC2Deployment()) {
  const nested = sub?.subInvocations ?? [];
  if (!Array.isArray(nested) || nested.length !== 0) {
    throw new C2RunnerError('deposit token.transfer must not nest further sub-invocations');
  }
  const contractFn = invocationFn(sub);
  const token = contractIdOf(sdk, contractFn.contractAddress);
  if (token !== pins.token) {
    throw new C2RunnerError('deposit token.transfer contract is not the pinned native SAC');
  }
  if (String(contractFn.functionName) !== 'transfer') {
    throw new C2RunnerError('deposit auth sub-invocation must be token.transfer');
  }
  const args = contractFn.args ?? [];
  if (args.length !== 3) {
    throw new C2RunnerError('token.transfer expects from, to, amount');
  }
  const from = decodeNative(sdk, args[0], 'token.transfer from');
  const to = decodeNative(sdk, args[1], 'token.transfer to');
  const amount = decodeNative(sdk, args[2], 'token.transfer amount');
  if (from !== boundAccount || to !== pins.pool) {
    throw new C2RunnerError('token.transfer must move funds from wallet A to the pinned pool');
  }
  if (typeof amount !== 'bigint' || amount !== extAmount) {
    throw new C2RunnerError('token.transfer amount does not match deposit ext_amount');
  }
}

function assertPaymentAuthTree(sdk, invocation, step, boundAccount, facts, pins = resolveC2Deployment()) {
  const contractFn = invocationFn(invocation);
  const contractId = contractIdOf(sdk, contractFn.contractAddress);
  assertPinnedContract(contractId, pins);
  assertPoolContract(contractId, pins);
  if (String(contractFn.functionName) !== C2_TRANSACT_FUNCTION) {
    throw new C2RunnerError(`signer refused function "${contractFn.functionName}"; expected ${C2_TRANSACT_FUNCTION}`);
  }
  const authFacts = readTransactFacts(sdk, contractFn.args ?? [], boundAccount);
  if (authFacts.extAmount !== facts.extAmount || authFacts.recipient !== facts.recipient) {
    throw new C2RunnerError('auth transact args do not match the transaction invoke');
  }
  const subs = invocation?.subInvocations ?? [];
  if (!Array.isArray(subs)) {
    throw new C2RunnerError('auth sub-invocations are invalid');
  }
  if (step === 'deposit') {
    if (subs.length !== 1) {
      throw new C2RunnerError('deposit auth requires exactly one token.transfer sub-invocation');
    }
    assertDepositSubInvocation(sdk, subs[0], boundAccount, facts.extAmount, pins);
    return;
  }
  if (subs.length !== 0) {
    throw new C2RunnerError('transfer and withdraw must not authorize a sub-invocation');
  }
}

/**
 * @param {string} message
 */
export function assertC2SignMessage(message, pins = resolveC2Deployment()) {
  if (message === pins.kdfMessage) return;
  throw new C2RunnerError(`signer refused a SEP-53 message outside ${pins.kdfDomain} KDF`);
}

/**
 * @param {any} sdk
 * @param {string} input
 * @param {string} passphrase
 * @param {string} boundAccount
 * @param {{ step: string, amountStroops: bigint, walletA: string, walletB: string, withdrawTo?: string }} intent
 */
export function assertC2FlowTransaction(sdk, input, passphrase, boundAccount, intent) {
  const pins = intent?.pins ?? resolveC2Deployment();
  if (passphrase !== C2_TESTNET_PASSPHRASE) {
    throw new C2RunnerError('signer refused a non-Testnet passphrase');
  }
  let parsed;
  try {
    parsed = sdk.TransactionBuilder.fromXDR(input, passphrase);
  } catch {
    throw new C2RunnerError('transaction XDR is invalid for Stellar Testnet');
  }
  if (parsed instanceof sdk.FeeBumpTransaction) {
    throw new C2RunnerError('fee-bump transactions are not allowed');
  }
  if (parsed.source !== boundAccount) {
    throw new C2RunnerError('transaction source does not match the bound account');
  }
  if (parsed.operations.length !== 1) {
    throw new C2RunnerError(`expected exactly one operation, got ${parsed.operations.length}`);
  }
  const fee = Number.parseInt(String(parsed.fee), 10);
  if (!Number.isInteger(fee) || fee <= 0 || fee > C2_MAX_FEE_STROOPS) {
    throw new C2RunnerError(`transaction fee (${fee} stroops) exceeds the C2 ceiling of ${C2_MAX_FEE_STROOPS} stroops`);
  }
  const op = parsed.operations[0];
  assertOperationSource(op, boundAccount);
  if (op?.type !== 'invokeHostFunction') {
    throw new C2RunnerError('operation is not invokeHostFunction');
  }
  const invoke = op.func?.invokeContract;
  if (!invoke || op.func?.type !== 'hostFunctionTypeInvokeContract') {
    throw new C2RunnerError('host function is not invokeContract');
  }
  const contractId = contractIdOf(sdk, invoke.contractAddress);
  assertPinnedContract(contractId, pins);
  assertPoolContract(contractId, pins);
  if (String(invoke.functionName) !== C2_TRANSACT_FUNCTION) {
    throw new C2RunnerError(`signer refused function "${invoke.functionName}"; expected ${C2_TRANSACT_FUNCTION}`);
  }
  const facts = readTransactFacts(sdk, invoke.args ?? [], boundAccount);
  assertPaymentEconomics(
    intent.step,
    facts,
    intent.amountStroops,
    intent.walletA,
    intent.walletB,
    intent.withdrawTo,
    pins,
  );
  assertC2EmbeddedPaymentAuth(sdk, op.auth, intent.step, boundAccount, facts, pins);
  return parsed;
}

/**
 * @param {any} sdk
 * @param {unknown} auth
 * @param {string} step
 * @param {string} boundAccount
 * @param {{ extAmount: bigint, recipient: string }} facts
 */
function assertC2EmbeddedPaymentAuth(sdk, auth, step, boundAccount, facts, pins = resolveC2Deployment()) {
  if (auth == null) {
    throw new C2RunnerError('payment transaction is missing Soroban auth');
  }
  if (!Array.isArray(auth)) {
    throw new C2RunnerError('transaction auth is not a SorobanAuthorizationEntry list');
  }
  if (auth.length !== 1) {
    throw new C2RunnerError(`payment auth allows exactly 1 entry; got ${auth.length}`);
  }
  const root = auth[0]?.rootInvocation;
  if (!root) {
    throw new C2RunnerError('embedded auth invocation is not a contract function');
  }
  assertPaymentAuthTree(sdk, root, step, boundAccount, facts, pins);
}

/**
 * @param {any} sdk
 * @param {string} input
 * @param {string} passphrase
 * @param {string} boundAccount
 * @param {{ step: string, amountStroops: bigint, walletA: string, walletB: string, withdrawTo?: string }} intent
 */
export function assertC2FlowAuthEntry(sdk, input, passphrase, boundAccount, intent) {
  const pins = intent?.pins ?? resolveC2Deployment();
  if (passphrase !== C2_TESTNET_PASSPHRASE) {
    throw new C2RunnerError('signer refused a non-Testnet passphrase');
  }
  let preimage;
  try {
    preimage = sdk.xdr.HashIdPreimage.fromXDR(input, 'base64');
  } catch {
    throw new C2RunnerError('auth entry preimage XDR is invalid');
  }
  const typeName = String(preimage?.type ?? preimage?.switch?.()?.name ?? '');
  if (
    typeName !== 'envelopeTypeSorobanAuthorization' &&
    typeName !== 'envelopeTypeSorobanAuthorizationWithAddress'
  ) {
    throw new C2RunnerError('auth preimage is not a Soroban authorization');
  }
  const value = preimage.value ?? preimage.sorobanAuthorization?.() ?? preimage.sorobanAuthorizationWithAddress?.();
  assertAuthNetworkAndAddress(sdk, typeName, value, boundAccount);
  const invocation = value?.invocation;
  if (!invocation) {
    throw new C2RunnerError('auth invocation is not a contract function');
  }
  const contractFn = invocationFn(invocation);
  const facts = readTransactFacts(sdk, contractFn.args ?? [], boundAccount);
  assertPaymentEconomics(
    intent.step,
    facts,
    intent.amountStroops,
    intent.walletA,
    intent.walletB,
    intent.withdrawTo,
    pins,
  );
  assertPaymentAuthTree(sdk, invocation, intent.step, boundAccount, facts, pins);
  return preimage;
}

function resolveSignKeypair(sdk, wallets, signerAddress) {
  const selected = wallets.find((wallet) => wallet.address === signerAddress);
  if (!selected?.secret) {
    throw new C2RunnerError('signer address is not one of the bound C2 wallets');
  }
  let keypair;
  try {
    keypair = sdk.Keypair.fromSecret(selected.secret);
    if (keypair.publicKey() !== selected.address) {
      throw new C2RunnerError('wallet public address does not match the loaded key');
    }
    return keypair;
  } catch (error) {
    wipeKeypair(keypair);
    throw error;
  }
}

export async function signRequest(sdk, wallets, body, passphrase, session, intent) {
  let keypair = null;
  try {
    const kind = body?.kind;
    const input = body?.input;
    if (typeof input !== 'string' || input.length === 0) {
      throw new C2RunnerError('sign request is missing input');
    }
    if (passphrase !== C2_TESTNET_PASSPHRASE) {
      throw new C2RunnerError('signer refused a non-Testnet passphrase');
    }
    const optsPassphrase = body?.opts?.networkPassphrase;
    if (optsPassphrase && optsPassphrase !== C2_TESTNET_PASSPHRASE) {
      throw new C2RunnerError('signer refused a non-Testnet passphrase');
    }
    const step = body?.step;
    if (step !== 'deposit' && step !== 'transfer' && step !== 'withdraw') {
      throw new C2RunnerError('sign request is missing a payment step');
    }
    if (intent.allowedSteps && !intent.allowedSteps.includes(step)) {
      throw new C2RunnerError('sign request step is outside the approved C2 run');
    }
    const signerAddress = typeof body?.signerAddress === 'string' ? body.signerAddress : '';
    const expected = expectedSignerForStep(step, intent.walletA, intent.walletB);
    if (signerAddress !== expected) {
      throw new C2RunnerError('signer address does not match the wallet bound to this step');
    }
    keypair = resolveSignKeypair(sdk, wallets, signerAddress);
    const runStep = intent.runStep ?? step;
    const stepAmounts = resolveC2StepAmounts(runStep, intent.amountStroops);
    const stepAmount = step === 'deposit'
      ? stepAmounts.deposit
      : step === 'transfer'
        ? stepAmounts.transfer
        : stepAmounts.withdraw;
    const stepIntent = { ...intent, step, amountStroops: stepAmount };
    const pins = intent.pins ?? resolveC2Deployment();
    if (kind === 'message') {
      assertC2SignMessage(input, pins);
      consumeStepBudget(session, step, 'message');
      const signature = keypair.sign(sep53Digest(input));
      return {
        signedMessage: Buffer.from(signature).toString('base64'),
        signerAddress: keypair.publicKey(),
      };
    }
    if (kind === 'transaction') {
      const parsed = assertC2FlowTransaction(sdk, input, passphrase, keypair.publicKey(), stepIntent);
      if (parsed instanceof sdk.FeeBumpTransaction) {
        throw new C2RunnerError('fee-bump transactions are not allowed');
      }
      if (parsed.source !== keypair.publicKey()) {
        throw new C2RunnerError('transaction source does not match the bound account');
      }
      consumeStepBudget(session, step, 'transaction');
      parsed.sign(keypair);
      return {
        signedTxXdr: parsed.toXDR(),
        signerAddress: keypair.publicKey(),
      };
    }
    if (kind === 'auth_entry') {
      const preimage = assertC2FlowAuthEntry(sdk, input, passphrase, keypair.publicKey(), stepIntent);
      consumeStepBudget(session, step, 'auth_entry');
      const digest = sdk.hash(preimage.toXDR());
      const signature = keypair.sign(digest);
      return {
        signedAuthEntry: Buffer.from(signature).toString('base64'),
        signerAddress: keypair.publicKey(),
      };
    }
    throw new C2RunnerError('signer refused an unknown signature kind');
  } finally {
    wipeKeypair(keypair);
  }
}

function contentType(filePath) {
  return MIME[extname(filePath)] ?? 'application/octet-stream';
}

export function safeJoin(root, rel) {
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new C2RunnerError('refusing to serve an empty runtime path');
  }
  if (rel.includes('\0') || rel.includes('..')) {
    throw new C2RunnerError('refusing to serve a path outside the runtime root');
  }
  const base = resolve(root);
  const resolved = resolve(root, rel);
  if (resolved !== base && !resolved.startsWith(base + sep)) {
    throw new C2RunnerError('refusing to serve a path outside the runtime root');
  }
  return resolved;
}

export function c2RuntimeAllowlist() {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  return new Set(Object.keys(manifest.files ?? {}));
}

export function resolveC2RuntimeFile(root, rel) {
  let decoded = rel;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    throw new C2RunnerError('runtime path is not valid');
  }
  if (!c2RuntimeAllowlist().has(decoded)) {
    throw new C2RunnerError('runtime path is not on the C2 allowlist');
  }
  const joined = safeJoin(root, decoded);
  if (!existsSync(joined) || !statSync(joined).isFile()) {
    return null;
  }
  const realRoot = realpathSync(root);
  const realFile = realpathSync(joined);
  if (realFile !== realRoot && !realFile.startsWith(realRoot + sep)) {
    throw new C2RunnerError('runtime path escaped the SDK root via symlink');
  }
  return realFile;
}

/**
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @param {number} port
 */
export function assertC2LocalRequest(headers, port) {
  const expectedHost = `127.0.0.1:${port}`;
  if (headers.host !== expectedHost) {
    throw new C2RunnerError('C2 host rejected a non-local Host header');
  }
  const origin = headers.origin;
  if (origin !== undefined && origin !== `http://127.0.0.1:${port}`) {
    throw new C2RunnerError('C2 host rejected a cross-origin request');
  }
  const fetchSite = headers['sec-fetch-site'];
  if (
    fetchSite !== undefined &&
    fetchSite !== 'same-origin' &&
    fetchSite !== 'none'
  ) {
    throw new C2RunnerError('C2 host rejected a cross-site request');
  }
}

/**
 * @param {unknown} contentType
 */
export function assertC2JsonContentType(contentType) {
  if (typeof contentType !== 'string') {
    throw new C2RunnerError('C2 host requires Content-Type application/json');
  }
  const normalized = contentType.trim().toLowerCase();
  if (normalized !== 'application/json' && normalized !== 'application/json; charset=utf-8') {
    throw new C2RunnerError('C2 host requires Content-Type application/json');
  }
}

export async function readBody(req, maxBytes = C2_MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) {
      const error = new C2RunnerError('C2 host request body exceeds the size cap');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function writeC2Response(res, status, headers, body, securityHeaders = C2_SECURITY_HEADERS) {
  res.writeHead(status, { ...securityHeaders, ...headers });
  res.end(body);
}

function findChrome() {
  const candidates = [
    process.env['CHROME_PATH'],
    '/usr/local/bin/google-chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new C2RunnerError('headless Chrome is required for C2 execute and was not found');
}

async function waitForDebugger(child) {
  let stderr = '';
  const port = await new Promise((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new C2RunnerError('Chrome debugger did not start')), 15000);
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (match) {
        clearTimeout(timer);
        resolvePort(Number(match[1]));
      }
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      reject(new C2RunnerError(`Chrome exited before debugger start (${code ?? 'null'})`));
    });
  });
  return port;
}

async function cdpNavigate(port, url) {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const page = Array.isArray(list) ? list.find((entry) => entry.type === 'page') ?? list[0] : null;
  if (!page?.webSocketDebuggerUrl) {
    throw new C2RunnerError('Chrome page target is unavailable');
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolveOpen, reject) => {
    ws.addEventListener('open', resolveOpen);
    ws.addEventListener('error', () => reject(new C2RunnerError('Chrome CDP socket failed')));
  });
  ws.send(JSON.stringify({ id: 1, method: 'Page.enable' }));
  ws.send(JSON.stringify({ id: 2, method: 'Page.navigate', params: { url } }));
  return ws;
}

function wipeWallets(wallets) {
  for (const wallet of wallets) wallet.secret = '';
}

async function runBrowserHost(input) {
  const sdk = await loadStellarSdk();
  const wallets = [
    { address: input.walletA, secret: input.secretA },
    { address: input.walletB, secret: input.secretB },
  ];
  for (const wallet of wallets) {
    let keypair;
    try {
      keypair = sdk.Keypair.fromSecret(wallet.secret);
      if (keypair.publicKey() !== wallet.address) {
        throw new C2RunnerError('wallet public address does not match the loaded key');
      }
    } finally {
      wipeKeypair(keypair);
    }
  }

  const pins = input.pins ?? resolveC2Deployment(input.deployment);
  const contractConfig = verifyPinnedDeployments(pins);
  const circuitLock = readJson(join(input.sdkRoot, 'dist/circuits/circuits.json'), 'circuits lock');

  let resultPayload = null;
  let port = 0;
  const runToken = createC2RunToken();
  const signSession = createC2SignSession(input.step);
  const bootnodeUrl = input.bootnodeUrl ?? null;
  const securityHeaders = c2SecurityHeaders(input.rpcUrl, bootnodeUrl);
  const allowedSteps = input.step === 'all' ? ['deposit', 'transfer', 'withdraw'] : [input.step];
  const stepAmounts = resolveC2StepAmounts(input.step, input.amountStroops);
  const intent = {
    amountStroops: input.amountStroops,
    runStep: input.step,
    walletA: input.walletA,
    walletB: input.walletB,
    withdrawTo: input.withdrawTo,
    allowedSteps,
    pins,
  };
  const server = createServer(async (req, res) => {
    try {
      assertC2LocalRequest(req.headers, port);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        writeC2Response(res, 200, { 'content-type': MIME['.html'] }, readFileSync(join(REPO_ROOT, 'scripts/spp-c2-flow-host.html')), securityHeaders);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/host.mjs') {
        writeC2Response(res, 200, { 'content-type': MIME['.mjs'] }, readFileSync(join(REPO_ROOT, 'scripts/spp-c2-flow-host.mjs')), securityHeaders);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/config') {
        writeC2Response(res, 200, { 'content-type': MIME['.json'] }, JSON.stringify({
          step: input.step,
          walletA: input.walletA,
          walletB: input.walletB,
          withdrawTo: input.withdrawTo,
          amountStroops: input.amountStroops.toString(),
          poolFeeStroops: C2_POOL_APPLICATION_FEE_STROOPS.toString(),
          depositAmountStroops: stepAmounts.deposit.toString(),
          transferAmountStroops: stepAmounts.transfer.toString(),
          withdrawAmountStroops: stepAmounts.withdraw.toString(),
          rpcUrl: input.rpcUrl,
          networkPassphrase: input.passphrase,
          poolContractId: input.pool,
          tokenContractId: pins.token,
          deployment: pins.id,
          contractConfig,
          circuitLock,
          runToken,
          bootnodeUrl,
        }), securityHeaders);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/sign') {
        assertC2JsonContentType(req.headers['content-type']);
        assertC2BearerToken(req.headers[C2_RUN_TOKEN_HEADER], runToken);
        const body = JSON.parse(await readBody(req));
        const signed = await signRequest(sdk, wallets, body, input.passphrase, signSession, intent);
        writeC2Response(res, 200, { 'content-type': MIME['.json'] }, JSON.stringify(signed), securityHeaders);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/result') {
        assertC2JsonContentType(req.headers['content-type']);
        assertC2BearerToken(req.headers[C2_RUN_TOKEN_HEADER], runToken);
        resultPayload = JSON.parse(await readBody(req));
        writeC2Response(res, 200, { 'content-type': MIME['.json'] }, JSON.stringify({ ok: true }), securityHeaders);
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/runtime/')) {
        const rel = url.pathname.slice('/runtime/'.length);
        const filePath = resolveC2RuntimeFile(input.sdkRoot, rel);
        if (!filePath) {
          writeC2Response(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'missing', securityHeaders);
          return;
        }
        res.writeHead(200, { ...securityHeaders, 'content-type': contentType(filePath) });
        createReadStream(filePath).pipe(res);
        return;
      }
      writeC2Response(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'missing', securityHeaders);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 413
        ? 413
        : 400;
      writeC2Response(
        res,
        status,
        { 'content-type': MIME['.json'] },
        JSON.stringify({ error: sanitizeText(error instanceof Error ? error.message : error) }),
        securityHeaders,
      );
    }
  });

  await new Promise((resolveListen) => server.listen(0, '127.0.0.1', resolveListen));
  const addressInfo = server.address();
  port = typeof addressInfo === 'object' && addressInfo ? addressInfo.port : 0;
  const userData = mkdtempSync(join(tmpdir(), 'spp-c2-chrome-'));
  chmodSync(userData, 0o700);
  const chrome = spawn(findChrome(), [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--user-data-dir=${userData}`,
    '--remote-debugging-port=0',
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] });

  let ws;
  try {
    const debugPort = await waitForDebugger(chrome);
    ws = await cdpNavigate(debugPort, `http://127.0.0.1:${port}/`);
    const started = Date.now();
    const timeoutMs = input.step === 'all' ? 900000 : 360000;
    while (!resultPayload && Date.now() - started < timeoutMs) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    }
    if (!resultPayload) {
      throw new C2RunnerError('C2 host timed out before reporting a result');
    }
    if (!resultPayload.ok) {
      throw new C2RunnerError(resultPayload.error || 'C2 host failed');
    }
    return resultPayload;
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    chrome.kill('SIGKILL');
    server.close();
    rmSync(userData, { recursive: true, force: true });
    wipeWallets(wallets);
  }
}

async function confirmTx(sdk, rpcUrl, txHash) {
  const server = new sdk.rpc.Server(rpcUrl, { allowHttp: false });
  const started = Date.now();
  while (Date.now() - started < 60000) {
    const tx = await server.getTransaction(txHash);
    if (tx.status === 'SUCCESS') {
      return { ledger: tx.ledger ?? null, status: 'SUCCESS' };
    }
    if (tx.status === 'FAILED') {
      throw new C2RunnerError(`C2 payment failed on ledger ${tx.ledger ?? 'unknown'}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
  }
  return { ledger: null, status: 'SUBMITTED' };
}

function publicAddressFromWallet(walletFile) {
  const wallets = loadWalletPublicView(walletFile);
  const address = wallets[0].address;
  wipeWallets(wallets);
  return address;
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function runC2Flow(argv, env = process.env) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const authorized = resolveAuthorization({ execute: args.execute, env });
  const pins = resolveC2Deployment(args.deployment);
  const rpcUrl = assertTestnetRpcUrl(args.rpcUrl);
  const passphrase = assertTestnetPassphrase(args.passphrase);
  const pool = assertPoolContractId(args.pool, pins.pool);
  const bootnodeUrl = args.bootnodeUrl == null ? null : assertC2BootnodeUrl(args.bootnodeUrl);
  const amount = parseAmountXlm(args.amountXlm);
  resolveC2StepAmounts(args.step, amount.amountStroops);
  verifyPinnedDeployments(pins);
  if (args.withdrawTo && !G_ADDRESS.test(args.withdrawTo)) {
    throw new C2RunnerError('withdraw-to must be a Stellar G… public key');
  }

  if (!authorized) {
    const wasm = verifySppWasmIntegrity({ sdkRoot: args.sdkRoot, requireCircuits: false });
    let walletA = '';
    let walletB = '';
    if (args.walletA) walletA = publicAddressFromWallet(args.walletA);
    if (args.walletB) walletB = publicAddressFromWallet(args.walletB);
    printPlan({
      step: args.step,
      passphrase,
      rpcUrl,
      pool,
      amountXlm: amount.amountXlm,
      amountStroops: amount.amountStroops.toString(),
      wasm,
      walletA,
      walletB,
      bootnodeUrl,
      deployment: pins.id,
      token: pins.token,
      registry: pins.registry,
      kdfDomain: pins.kdfDomain,
    });
    return 0;
  }

  if (!args.stepExplicit) {
    throw new C2RunnerError('execute requires an explicit --step deposit|transfer|withdraw|all');
  }
  if (!args.walletA || !args.walletB) {
    throw new C2RunnerError('execute requires --wallet-a and --wallet-b with explicit paths');
  }
  if (!bootnodeUrl && !args.rpcExplicit) {
    throw new C2RunnerError('execute requires --bootnode or --rpc-url for Merkle event history sync');
  }
  const wasm = verifySppWasmIntegrity({ sdkRoot: args.sdkRoot, requireCircuits: true });
  const walletsA = loadWalletPublicView(args.walletA);
  const walletsB = loadWalletPublicView(args.walletB);
  const selectedA = walletsA[0];
  const selectedB = walletsB[0];
  if (selectedA.address === selectedB.address) {
    wipeWallets(walletsA);
    wipeWallets(walletsB);
    throw new C2RunnerError('wallet A and wallet B must be distinct Testnet accounts');
  }
  if (!selectedA.secret || !selectedB.secret) {
    wipeWallets(walletsA);
    wipeWallets(walletsB);
    throw new C2RunnerError('wallet files are missing signing material');
  }

  try {
    const hostResult = await runBrowserHost({
      step: args.step,
      walletA: selectedA.address,
      walletB: selectedB.address,
      secretA: selectedA.secret,
      secretB: selectedB.secret,
      withdrawTo: args.withdrawTo || selectedB.address,
      amountStroops: amount.amountStroops,
      sdkRoot: wasm.root,
      rpcUrl,
      passphrase,
      pool,
      bootnodeUrl,
      pins,
      deployment: pins.id,
    });

    const hashes = Array.isArray(hostResult.txHashes) ? hostResult.txHashes : [];
    const confirmations = [];
    if (hashes.length > 0) {
      const sdk = await loadStellarSdk();
      for (const txHash of hashes) {
        confirmations.push(await confirmTx(sdk, rpcUrl, txHash));
      }
    }

    const lines = [
      'mode=execute',
      `operation=${args.step}`,
      `step=${args.step}`,
      `walletA=${selectedA.address}`,
      `walletB=${selectedB.address}`,
      `poolContractId=${pool}`,
      `amountStroops=${amount.amountStroops.toString()}`,
      `networkPassphrase=${passphrase}`,
      `rpcUrl=${rpcUrl}`,
      `txHashes=${hashes.join(',') || 'none'}`,
      `confirmation=${confirmations.map((entry) => entry.status).join(',') || 'n/a'}`,
      `result=${hostResult.ok ? 'PASS' : 'FAIL'}`,
    ];
    process.stdout.write(`${sanitizeText(lines.join('\n'))}\n`);
    return hostResult.ok ? 0 : 1;
  } finally {
    wipeWallets(walletsA);
    wipeWallets(walletsB);
  }
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (entry && import.meta.url === entry) {
  runC2Flow(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`${sanitizeText(message)}\n`);
      process.stderr.write('result=FAIL\n');
      process.exitCode = 1;
    },
  );
}

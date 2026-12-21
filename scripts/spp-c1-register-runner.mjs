#!/usr/bin/env node
/**
 * Phase C · C1 — scoped Testnet-only register_public_keys runner.
 *
 * Default mode is offline dry-run. Signing and broadcast require BOTH
 * --execute and SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED=1.
 * Deposit, transfer, and withdraw are out of scope.
 * Secrets are never printed. The default wallets path is never read
 * unless that exact path is passed with --wallet-file.
 */

import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyCanonicalArtifact } from './verify-spp-canonical-artifact.mjs';

export const C1_TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';
export const C1_DEFAULT_RPC_URL = 'https://soroban-testnet.stellar.org';
export const C1_REGISTRY_CONTRACT_ID =
  'CA5MA3LDXS4TQKBQ7SY57IHO3VMYV7G3ZJH45CWCX4QVP25IDFMZWZ3E';
export const C1_KDF_DOMAIN = 'Nethermind';
export const C1_DEFAULT_DEPLOYMENT = 'nethermind';
export const C1_DEPLOYMENTS = Object.freeze(['nethermind', 'astrym-testnet']);
export const C1_ASTRYM_REGISTRY_CONTRACT_ID =
  'CDROQD5VTGVB2RHMQNCVFQZV64TXCJJ2UEWCZTOYXZOSL35DUTGD6QW6';
export const C1_ASTRYM_KDF_DOMAIN = 'Astrym';
export const C1_NETHERMIND_DEPLOYMENTS_SHA256 =
  'c1a9a7c9b7fbaf27ff09ee38c23ece84e75a2744191b28ac4178cbc417d44394';
export const C1_ASTRYM_DEPLOYMENTS_SHA256 =
  'e3b9b07c4fefcd0f7f288af54b65ebeb8f5d340c8832b920faceb07cc011f862';
export const C1_AUTH_ENV = 'SOLANYM_TESTNET_C1_REGISTER_AUTHORIZED';
export const C1_DEFAULT_WALLETS_PATH = '/tmp/spp-e2e-test-wallets.json';
/** On-chain registry ABI name for the register_public_keys operation. */
export const C1_REGISTER_FUNCTION = 'register';
export const C1_MAX_FEE_STROOPS = 150_000_000;
export const C1_MAX_TX_SIGNATURES = 1;
export const C1_MAX_MESSAGE_SIGNATURES = 4;
export const C1_MAX_AUTH_SIGNATURES = 4;
export const C1_RUN_TOKEN_HEADER = 'x-c1-run-token';
export const C1_MAX_BODY_BYTES = 256 * 1024;
export const C1_DEFAULT_CONNECT_SRC = "connect-src 'self' https://soroban-testnet.stellar.org";
export const C1_SECURITY_HEADERS = {
  'Content-Security-Policy':
    `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; ${C1_DEFAULT_CONNECT_SRC}; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'X-Frame-Options': 'DENY',
};
const C1_MAINNET_HOSTS = new Set([
  'soroban.stellar.org',
  'horizon.stellar.org',
  'mainnet.stellar.org',
]);
const C1_WHITESPACE_OR_CONTROL = /[\s\u0000-\u001F\u007F]/;
const C1_KDF_MESSAGE =
  'Privacy Pool Key Derivation [v3] (Nethermind)\nWARNING: signing this gives full control of your private funds. Only sign in the Stellar Private Payments app or CLI.';
const C1_ASTRYM_KDF_MESSAGE =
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
const C1_NETHERMIND_PINS = Object.freeze({
  id: 'nethermind',
  deploymentsPath: DEPLOYMENTS_PATH,
  deploymentsSha256: C1_NETHERMIND_DEPLOYMENTS_SHA256,
  registry: C1_REGISTRY_CONTRACT_ID,
  kdfDomain: C1_KDF_DOMAIN,
  kdfMessage: C1_KDF_MESSAGE,
  pool: 'CCSI25UI6P42ZZWFPHAJ44BIYFLZV2QLMJ3BBT3XHDKNM5RRHXOLB5TW',
  aspMembership: 'CCFFZGCA7I3ZEAHNBWHQNDLU7YNEVV6ZDIJ3XCELMQAVIDYRIMOE4PQS',
  aspNonMembership: 'CBDXUA7VT7QGZCDEJSS4WQY2VYACEEFLL4XSEKPL7GOBDKUSGCV6NA2D',
  verifierB: 'CDNNLHL5SZPQFEBWAWUQYSJLWBYKG5U6TTNAE4PP5RO3NTLWQK57CJZA',
  registryVerifier: 'CAK4AHQZIWC5ZTHJSSP562LF6IYZNFBAVFAL36KBAW635YD5UDA7DLUV',
  deploymentLedger: 5557034,
});
const C1_ASTRYM_PINS = Object.freeze({
  id: 'astrym-testnet',
  deploymentsPath: ASTRYM_DEPLOYMENTS_PATH,
  deploymentsSha256: C1_ASTRYM_DEPLOYMENTS_SHA256,
  registry: C1_ASTRYM_REGISTRY_CONTRACT_ID,
  kdfDomain: C1_ASTRYM_KDF_DOMAIN,
  kdfMessage: C1_ASTRYM_KDF_MESSAGE,
  pool: 'CDODKNHUIHXLFEM5CYJMRZKZZ73XTWOSHYMOT65PT4NFS3OSCJRQQDEN',
  aspMembership: 'CB4DTADHRHMP2PBKVHKXUEABWKYTAVBFKETLZLYRZXZID4S3E5OPKKBS',
  aspNonMembership: 'CAIL5GPPRJJLU67IDJWVEEQSE7JCJV7NOTDK5EN5UCIUX2ZAJ5QJJNA2',
  verifierB: 'CDZKBKTPBBT5F5ZQRBD76OIFAYZU3H6QYXMKOUPOI3RKERQLB63JP2YK',
  registryVerifier: 'CCV4ARL7M6GRPGZBXU2YDV4OPQLYAAXL44HMIJOFVKTJFPLHHMT7OQGL',
  deploymentLedger: 6364732,
});
const WASM_MAGIC = Buffer.from([0x00, 0x61, 0x73, 0x6d]);
const BUILT_WASM = [
  'dist/stellar_private_payments_web_bg.wasm',
  'dist/workers/prover-worker-module_bg.wasm',
  'dist/workers/storage-worker-module_bg.wasm',
];
const KEY_OWNERSHIP_FILES = [
  'dist/circuits/circuits.json',
  'dist/circuits/keyOwnership.r1cs',
  'dist/circuits/keyOwnership.graph.bin',
  'dist/circuits/keyOwnership_proving_key.bin',
];
const WORKER_SCRIPTS = [
  'dist/workers/prover-worker.js',
  'dist/workers/prover-worker-module.js',
  'dist/workers/storage-worker.js',
  'dist/workers/storage-worker-module.js',
];
const FORBIDDEN_OPS = new Set(['deposit', 'transfer', 'withdraw']);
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

export class C1RunnerError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(sanitizeText(message));
    this.name = 'C1RunnerError';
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
    throw new C1RunnerError('RPC URL is not a valid URL');
  }
  if (parsed.protocol !== 'https:') {
    throw new C1RunnerError('RPC URL must be https Testnet');
  }
  if (parsed.hostname !== 'soroban-testnet.stellar.org') {
    throw new C1RunnerError('RPC URL is not the Stellar Testnet Soroban endpoint');
  }
  if (parsed.pathname !== '/' && parsed.pathname !== '') {
    throw new C1RunnerError('RPC URL path is not allowed');
  }
  if (parsed.search || parsed.hash || parsed.username || parsed.password) {
    throw new C1RunnerError('RPC URL must not include credentials, query, or hash');
  }
  return C1_DEFAULT_RPC_URL;
}

/**
 * Fail-closed bootnode URL check. Never invents or defaults a URL.
 * @param {unknown} bootnodeUrl
 * @returns {string | null}
 */
export function assertC1BootnodeUrl(bootnodeUrl) {
  if (bootnodeUrl == null) return null;
  if (typeof bootnodeUrl !== 'string' || bootnodeUrl.length === 0) {
    throw new C1RunnerError('bootnode URL is required when --bootnode is set');
  }
  if (C1_WHITESPACE_OR_CONTROL.test(bootnodeUrl)) {
    throw new C1RunnerError('bootnode URL must not include whitespace or control characters');
  }
  let parsed;
  try {
    parsed = new URL(bootnodeUrl);
  } catch {
    throw new C1RunnerError('bootnode URL is not a valid URL');
  }
  if (parsed.username || parsed.password) {
    throw new C1RunnerError('bootnode URL must not include credentials');
  }
  if (parsed.search || parsed.hash) {
    throw new C1RunnerError('bootnode URL must not include query or hash');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) {
    throw new C1RunnerError('bootnode URL is not a valid URL');
  }
  const loopbackHttp = parsed.protocol === 'http:' && (host === '127.0.0.1' || host === 'localhost');
  if (parsed.protocol !== 'https:' && !loopbackHttp) {
    throw new C1RunnerError('bootnode URL must be https or loopback http');
  }
  if (host.includes('mainnet') || C1_MAINNET_HOSTS.has(host)) {
    throw new C1RunnerError('bootnode URL must not target a mainnet host');
  }
  return parsed.href;
}

/**
 * @param {string | null} [bootnodeUrl]
 */
export function c1ConnectSrc(bootnodeUrl = null) {
  const validated = assertC1BootnodeUrl(bootnodeUrl);
  if (!validated) return C1_DEFAULT_CONNECT_SRC;
  const origin = new URL(validated).origin;
  if (origin === 'https://soroban-testnet.stellar.org') return C1_DEFAULT_CONNECT_SRC;
  return `${C1_DEFAULT_CONNECT_SRC} ${origin}`;
}

/**
 * @param {string | null} [bootnodeUrl]
 */
export function c1SecurityHeaders(bootnodeUrl = null) {
  return {
    ...C1_SECURITY_HEADERS,
    'Content-Security-Policy':
      `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; ${c1ConnectSrc(bootnodeUrl)}; img-src 'none'; style-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
  };
}

/**
 * @param {string} passphrase
 */
export function assertTestnetPassphrase(passphrase) {
  if (passphrase !== C1_TESTNET_PASSPHRASE) {
    throw new C1RunnerError('Network passphrase is not Stellar Testnet');
  }
  return C1_TESTNET_PASSPHRASE;
}

/**
 * @param {unknown} deployment
 */
export function resolveC1Deployment(deployment = C1_DEFAULT_DEPLOYMENT) {
  if (deployment === 'nethermind') return C1_NETHERMIND_PINS;
  if (deployment === 'astrym-testnet') return C1_ASTRYM_PINS;
  throw new C1RunnerError('deployment must be nethermind or astrym-testnet');
}

/**
 * @param {string} registry
 * @param {string} [expected]
 */
export function assertRegistryContractId(registry, expected = C1_REGISTRY_CONTRACT_ID) {
  if (registry !== expected) {
    throw new C1RunnerError('Registry contract ID is not the pinned Testnet public_key_registry');
  }
  return expected;
}

/**
 * @param {{ execute: boolean, env?: NodeJS.ProcessEnv }} input
 */
export function resolveAuthorization(input) {
  const envAuthorized = (input.env ?? process.env)[C1_AUTH_ENV] === '1';
  if (input.execute && !envAuthorized) {
    throw new C1RunnerError(
      `--execute requires ${C1_AUTH_ENV}=1; refusing to sign or broadcast`,
    );
  }
  if (!input.execute && envAuthorized) {
    throw new C1RunnerError(
      `${C1_AUTH_ENV}=1 requires --execute; refusing to sign or broadcast`,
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
    execute: false,
    status: false,
    rpcUrl: C1_DEFAULT_RPC_URL,
    passphrase: C1_TESTNET_PASSPHRASE,
    registry: C1_REGISTRY_CONTRACT_ID,
    registryExplicit: false,
    address: '',
    walletFile: '',
    sdkRoot: process.env['SPP_SDK_ROOT']?.trim() ?? '',
    bootnodeUrl: null,
    deployment: C1_DEFAULT_DEPLOYMENT,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') {
      out.dryRun = true;
      continue;
    }
    if (arg === '--execute') {
      out.execute = true;
      out.dryRun = false;
      continue;
    }
    if (arg === '--status') {
      out.status = true;
      continue;
    }
    if (arg === '--rpc' || arg === '--rpc-url') {
      out.rpcUrl = argv[++i] ?? '';
      continue;
    }
    if (arg === '--passphrase' || arg === '--network-passphrase') {
      out.passphrase = argv[++i] ?? '';
      continue;
    }
    if (arg === '--registry' || arg === '--registry-contract') {
      out.registry = argv[++i] ?? '';
      out.registryExplicit = true;
      continue;
    }
    if (arg === '--deployment') {
      out.deployment = argv[++i] ?? '';
      continue;
    }
    if (arg === '--address') {
      out.address = argv[++i] ?? '';
      continue;
    }
    if (arg === '--wallet-file') {
      out.walletFile = argv[++i] ?? '';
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
    if (arg === '--help' || arg === '-h') {
      out.help = true;
      continue;
    }
    if (FORBIDDEN_OPS.has(String(arg).replace(/^--/, ''))) {
      throw new C1RunnerError(`C1 runner supports register_public_keys only; refused ${arg}`);
    }
    throw new C1RunnerError(`unknown argument ${arg}`);
  }

  if (out.execute && out.dryRun) {
    throw new C1RunnerError('cannot combine --execute with dry-run');
  }
  if (out.execute && out.status) {
    throw new C1RunnerError('cannot combine --status with --execute');
  }
  const pins = resolveC1Deployment(out.deployment);
  if (!out.registryExplicit) {
    out.registry = pins.registry;
  }
  return out;
}

function readJson(path, label, hideParseDetail = false) {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (hideParseDetail) {
      throw new C1RunnerError(`${label} is unreadable`);
    }
    const detail = error instanceof Error ? error.message : String(error);
    throw new C1RunnerError(`${label} is unreadable (${detail})`);
  }
}

function sha256File(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/**
 * @param {ReturnType<typeof resolveC1Deployment>} [pins]
 */
export function verifyC1PinnedDeployments(pins = resolveC1Deployment()) {
  const digest = sha256File(pins.deploymentsPath);
  if (digest !== pins.deploymentsSha256) {
    throw new C1RunnerError('pinned deployments SHA-256 does not match the versioned pin');
  }
  const deployments = readJson(pins.deploymentsPath, 'Testnet deployments');
  if (deployments.network !== 'testnet') {
    throw new C1RunnerError('pinned deployments network is not testnet');
  }
  if (deployments.networkPassphrase !== C1_TESTNET_PASSPHRASE) {
    throw new C1RunnerError('pinned deployments passphrase is not Stellar Testnet');
  }
  if (deployments.kdf_domain !== pins.kdfDomain) {
    throw new C1RunnerError(`pinned deployments KDF domain is not ${pins.kdfDomain}`);
  }
  if (deployments.public_key_registry !== pins.registry) {
    throw new C1RunnerError('pinned deployments registry does not match C1 lock');
  }
  if (deployments.asp_membership !== pins.aspMembership) {
    throw new C1RunnerError('pinned deployments ASP membership does not match C1 lock');
  }
  if (deployments.asp_non_membership !== pins.aspNonMembership) {
    throw new C1RunnerError('pinned deployments ASP non-membership does not match C1 lock');
  }
  if (deployments.verifiers?.B !== pins.verifierB) {
    throw new C1RunnerError('pinned deployments verifier B does not match C1 lock');
  }
  if (deployments.public_key_registry_verifier !== pins.registryVerifier) {
    throw new C1RunnerError('pinned deployments registry verifier does not match C1 lock');
  }
  const pool = Array.isArray(deployments.pools)
    ? deployments.pools.find((entry) => entry?.poolContractId === pins.pool)
    : null;
  if (
    !pool ||
    pool.enabled !== true ||
    pool.deploymentLedger !== pins.deploymentLedger ||
    !Array.isArray(pool.policyFlags) ||
    !pool.policyFlags.includes('blocklist') ||
    pool.asset?.kind !== 'native'
  ) {
    throw new C1RunnerError('pinned deployments native XLM pool does not match C1 lock');
  }
  return deployments;
}

function verifyPinnedFile(root, rel, pin) {
  const path = join(root, rel);
  if (!existsSync(path) || !statSync(path).isFile()) {
    throw new C1RunnerError(`SPP runtime is missing ${rel}`);
  }
  const bytes = readFileSync(path);
  if (rel.endsWith('.wasm') && !bytes.subarray(0, 4).equals(WASM_MAGIC)) {
    throw new C1RunnerError(`${rel} is not a WASM module`);
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest !== pin.sha256 || bytes.length !== pin.size) {
    throw new C1RunnerError(`${rel} does not match the versioned manifest pin`);
  }
}

/**
 * @param {string} sdkRoot
 */
export function verifySppWorkerScripts(sdkRoot) {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  if (!manifest?.files || typeof manifest.files !== 'object') {
    throw new C1RunnerError('SPP runtime manifest has no file pins');
  }
  for (const rel of WORKER_SCRIPTS) {
    const pin = manifest.files[rel];
    if (!pin) throw new C1RunnerError(`manifest is missing pin for ${rel}`);
    verifyPinnedFile(sdkRoot, rel, pin);
  }
}

/**
 * @param {{ sdkRoot?: string, requireCircuits?: boolean }} [input]
 */
export function verifySppWasmIntegrity(input = {}) {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  if (!manifest?.files || typeof manifest.files !== 'object') {
    throw new C1RunnerError('SPP runtime manifest has no file pins');
  }
  const sdkRoot = input.sdkRoot?.trim() ?? '';
  if (sdkRoot) {
    for (const rel of BUILT_WASM) {
      const pin = manifest.files[rel];
      if (!pin) throw new C1RunnerError(`manifest is missing pin for ${rel}`);
      verifyPinnedFile(sdkRoot, rel, pin);
    }
    for (const rel of ['dist/stellar_private_payments_web.js', 'js/index.js']) {
      const pin = manifest.files[rel];
      if (!pin) throw new C1RunnerError(`manifest is missing pin for ${rel}`);
      verifyPinnedFile(sdkRoot, rel, pin);
    }
    verifySppWorkerScripts(sdkRoot);
    if (input.requireCircuits) {
      for (const rel of KEY_OWNERSHIP_FILES) {
        const pin = manifest.files[rel];
        if (!pin) throw new C1RunnerError(`manifest is missing pin for ${rel}`);
        verifyPinnedFile(sdkRoot, rel, pin);
      }
      const lock = readJson(join(sdkRoot, 'dist/circuits/circuits.json'), 'circuits lock');
      if (!lock?.keyOwnership) {
        throw new C1RunnerError('circuits lock is missing keyOwnership');
      }
    }
    return { source: 'spp-sdk-root', root: sdkRoot, wasmSha256: manifest.files[BUILT_WASM[0]].sha256 };
  }

  const wasmPin = manifest.files['dist/stellar_private_payments_web_bg.wasm']?.sha256;
  if (typeof wasmPin !== 'string' || wasmPin.length !== 64) {
    throw new C1RunnerError('WASM pin is missing from the versioned manifest');
  }
  const artifact = join(REPO_ROOT, 'vendor/spp-canonical', wasmPin);
  verifyCanonicalArtifact(artifact, manifest);
  if (input.requireCircuits) {
    throw new C1RunnerError(
      'execute requires SPP_SDK_ROOT with pin-matched WASM and keyOwnership circuits',
    );
  }
  return { source: 'canonical-artifact', root: artifact, wasmSha256: wasmPin };
}

/**
 * @param {string} walletFile
 */
export function loadWalletPublicView(walletFile) {
  if (!walletFile) {
    throw new C1RunnerError('wallet file path is required');
  }
  const resolved = resolve(walletFile);
  if (!existsSync(resolved) || !statSync(resolved).isFile()) {
    throw new C1RunnerError('wallet file is missing');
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
      throw new C1RunnerError('wallet file does not contain a valid G… public address');
    }
    wallets.push({ address, secret });
  }
  if (wallets.length === 0) {
    throw new C1RunnerError('wallet file contains no usable public address');
  }
  return wallets;
}

function usage() {
  return [
    'Phase C · C1 Testnet-only register_public_keys runner',
    'Dry-run (default, offline):',
    '  node scripts/spp-c1-register-runner.mjs --dry-run',
    'Execute (requires both flags; not run by CI):',
    `  ${C1_AUTH_ENV}=1 node scripts/spp-c1-register-runner.mjs --execute --wallet-file PATH --spp-sdk-root SDK_WEB`,
  ].join('\n');
}

function printPlan(plan) {
  const lines = [
    'mode=dry-run',
    'signed=false',
    'broadcast=false',
    'network=offline-preflight',
    `operation=${plan.operation}`,
    `networkPassphrase=${plan.passphrase}`,
    `rpcUrl=${plan.rpcUrl}`,
    `deployment=${plan.deployment}`,
    `registryContractId=${plan.registry}`,
    `kdfDomain=${plan.kdfDomain}`,
    `wasmSource=${plan.wasm.source}`,
    `wasmSha256=${plan.wasm.wasmSha256}`,
    `userAddress=${plan.address || 'unset'}`,
    `statusCheck=${plan.status ? 'planned-read-only' : 'skipped'}`,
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

export function createC1SignSession() {
  return { txSigns: 0, messageSigns: 0, authSigns: 0 };
}

export function createC1RunToken() {
  return randomBytes(32).toString('hex');
}

/**
 * @param {unknown} provided
 * @param {string} expected
 */
export function assertC1BearerToken(provided, expected) {
  if (typeof provided !== 'string' || typeof expected !== 'string' || expected.length === 0) {
    throw new C1RunnerError('C1 run token is missing');
  }
  const left = Buffer.from(provided, 'utf8');
  const right = Buffer.from(expected, 'utf8');
  if (left.length !== right.length || !timingSafeEqual(left, right)) {
    throw new C1RunnerError('C1 run token is invalid');
  }
}

function contractIdOf(sdk, scAddress) {
  if (typeof scAddress === 'string' && scAddress.startsWith('C')) return scAddress;
  return sdk.Address.fromScAddress(scAddress).toString();
}

function assertRegisterFunction(functionName) {
  if (functionName !== C1_REGISTER_FUNCTION) {
    throw new C1RunnerError(
      `signer refused function "${functionName}"; expected register_public_keys/${C1_REGISTER_FUNCTION}`,
    );
  }
}

function assertRegisterContract(contractId, expected = C1_REGISTRY_CONTRACT_ID) {
  if (contractId !== expected) {
    throw new C1RunnerError('signer refused a contract other than the pinned public_key_registry');
  }
}

/**
 * @param {string} message
 * @param {ReturnType<typeof resolveC1Deployment>} [pins]
 */
export function assertC1SignMessage(message, pins = resolveC1Deployment()) {
  if (message === pins.kdfMessage) return;
  const lines = message.split('\n');
  if (
    lines.length === 5 &&
    lines[0] === 'Privacy Pool Key Registration [v1]' &&
    lines[1] === `Registry: ${pins.registry}` &&
    /^Account: G[A-Z2-7]{55}$/.test(lines[2] ?? '') &&
    /^Note key: 0x[0-9a-f]{64}$/.test(lines[3] ?? '') &&
    /^Encryption key \(Ed25519\): 0x[0-9a-f]{64}$/.test(lines[4] ?? '')
  ) {
    return;
  }
  throw new C1RunnerError(`signer refused a SEP-53 message outside ${pins.kdfDomain} KDF/registration`);
}

/**
 * @param {any} sdk
 * @param {string} input
 * @param {string} passphrase
 * @param {string} boundAccount
 */
export function assertC1RegisterTransaction(sdk, input, passphrase, boundAccount, pins = resolveC1Deployment()) {
  if (passphrase !== C1_TESTNET_PASSPHRASE) {
    throw new C1RunnerError('signer refused a non-Testnet passphrase');
  }
  let parsed;
  try {
    parsed = sdk.TransactionBuilder.fromXDR(input, passphrase);
  } catch {
    throw new C1RunnerError('transaction XDR is invalid for Stellar Testnet');
  }
  if (parsed instanceof sdk.FeeBumpTransaction) {
    throw new C1RunnerError('fee-bump transactions are not allowed');
  }
  if (parsed.source !== boundAccount) {
    throw new C1RunnerError('transaction source does not match the bound account');
  }
  if (parsed.operations.length !== 1) {
    throw new C1RunnerError(`expected exactly one operation, got ${parsed.operations.length}`);
  }
  const fee = Number.parseInt(String(parsed.fee), 10);
  if (!Number.isInteger(fee) || fee <= 0 || fee > C1_MAX_FEE_STROOPS) {
    throw new C1RunnerError(`transaction fee (${fee} stroops) exceeds the C1 ceiling of ${C1_MAX_FEE_STROOPS} stroops`);
  }
  const op = parsed.operations[0];
  if (op?.type !== 'invokeHostFunction') {
    throw new C1RunnerError('operation is not invokeHostFunction');
  }
  const invoke = op.func?.invokeContract;
  if (!invoke || op.func?.type !== 'hostFunctionTypeInvokeContract') {
    throw new C1RunnerError('host function is not invokeContract');
  }
  assertRegisterContract(contractIdOf(sdk, invoke.contractAddress), pins.registry);
  assertRegisterFunction(String(invoke.functionName));
  assertC1EmbeddedRegisterAuth(sdk, op.auth, pins);
  return parsed;
}

/**
 * @param {any} sdk
 * @param {unknown} auth
 */
function assertC1EmbeddedRegisterAuth(sdk, auth, pins = resolveC1Deployment()) {
  if (auth == null) return;
  if (!Array.isArray(auth)) {
    throw new C1RunnerError('transaction auth is not a SorobanAuthorizationEntry list');
  }
  if (auth.length === 0) return;
  for (const entry of auth) {
    const root = entry?.rootInvocation;
    const fn = root?.function ?? root?.function_;
    const typeName = String(fn?.type ?? fn?.switch?.()?.name ?? '');
    if (typeName !== 'sorobanAuthorizedFunctionTypeContractFn') {
      throw new C1RunnerError('embedded auth invocation is not a contract function');
    }
    const contractFn = fn?.contractFn ?? fn?.contractFn?.();
    if (!contractFn) {
      throw new C1RunnerError('embedded auth invocation is not a contract function');
    }
    assertRegisterContract(contractIdOf(sdk, contractFn.contractAddress), pins.registry);
    assertRegisterFunction(String(contractFn.functionName));
    const subs = root?.subInvocations ?? [];
    if (!Array.isArray(subs) || subs.length !== 0) {
      throw new C1RunnerError('register auth entry must not carry sub-invocations');
    }
  }
}

/**
 * @param {any} sdk
 * @param {string} input
 * @param {string} passphrase
 */
export function assertC1RegisterAuthEntry(sdk, input, passphrase, pins = resolveC1Deployment()) {
  if (passphrase !== C1_TESTNET_PASSPHRASE) {
    throw new C1RunnerError('signer refused a non-Testnet passphrase');
  }
  let preimage;
  try {
    preimage = sdk.xdr.HashIdPreimage.fromXDR(input, 'base64');
  } catch {
    throw new C1RunnerError('auth entry preimage XDR is invalid');
  }
  const typeName = String(preimage?.type ?? preimage?.switch?.()?.name ?? '');
  if (
    typeName !== 'envelopeTypeSorobanAuthorization' &&
    typeName !== 'envelopeTypeSorobanAuthorizationWithAddress'
  ) {
    throw new C1RunnerError('auth preimage is not a Soroban authorization');
  }
  const value = preimage.value ?? preimage.sorobanAuthorization?.() ?? preimage.sorobanAuthorizationWithAddress?.();
  const invocation = value?.invocation;
  const fn = invocation?.function ?? invocation?.function_;
  const contractFn = fn?.contractFn ?? fn?.contractFn?.();
  if (!contractFn) {
    throw new C1RunnerError('auth invocation is not a contract function');
  }
  const subs = invocation.subInvocations ?? [];
  if (subs.length !== 0) {
    throw new C1RunnerError('register auth entry must not carry sub-invocations');
  }
  assertRegisterContract(contractIdOf(sdk, contractFn.contractAddress), pins.registry);
  assertRegisterFunction(String(contractFn.functionName));
  return preimage;
}

export async function signRequest(sdk, keypair, body, passphrase, session = createC1SignSession(), pins = resolveC1Deployment()) {
  const kind = body?.kind;
  const input = body?.input;
  if (typeof input !== 'string' || input.length === 0) {
    throw new C1RunnerError('sign request is missing input');
  }
  if (passphrase !== C1_TESTNET_PASSPHRASE) {
    throw new C1RunnerError('signer refused a non-Testnet passphrase');
  }
  const optsPassphrase = body?.opts?.networkPassphrase;
  if (optsPassphrase && optsPassphrase !== C1_TESTNET_PASSPHRASE) {
    throw new C1RunnerError('signer refused a non-Testnet passphrase');
  }
  if (kind === 'message') {
    if (session.messageSigns >= C1_MAX_MESSAGE_SIGNATURES) {
      throw new C1RunnerError('C1 message signature cap exceeded');
    }
    assertC1SignMessage(input, pins);
    session.messageSigns += 1;
    const signature = keypair.sign(sep53Digest(input));
    return {
      signedMessage: Buffer.from(signature).toString('base64'),
      signerAddress: keypair.publicKey(),
    };
  }
  if (kind === 'transaction') {
    if (session.txSigns >= C1_MAX_TX_SIGNATURES) {
      throw new C1RunnerError('C1 allows max 1 transaction signature per run');
    }
    const parsed = assertC1RegisterTransaction(sdk, input, passphrase, keypair.publicKey(), pins);
    if (parsed instanceof sdk.FeeBumpTransaction) {
      throw new C1RunnerError('fee-bump transactions are not allowed');
    }
    if (parsed.source !== keypair.publicKey()) {
      throw new C1RunnerError('transaction source does not match the bound account');
    }
    session.txSigns += 1;
    parsed.sign(keypair);
    return {
      signedTxXdr: parsed.toXDR(),
      signerAddress: keypair.publicKey(),
    };
  }
  if (kind === 'auth_entry') {
    if (session.authSigns >= C1_MAX_AUTH_SIGNATURES) {
      throw new C1RunnerError('C1 auth signature cap exceeded');
    }
    const preimage = assertC1RegisterAuthEntry(sdk, input, passphrase, pins);
    session.authSigns += 1;
    const digest = sdk.hash(preimage.toXDR());
    const signature = keypair.sign(digest);
    return {
      signedAuthEntry: Buffer.from(signature).toString('base64'),
      signerAddress: keypair.publicKey(),
    };
  }
  throw new C1RunnerError('signer refused an unknown signature kind');
}

function contentType(filePath) {
  return MIME[extname(filePath)] ?? 'application/octet-stream';
}

export function safeJoin(root, rel) {
  if (typeof rel !== 'string' || rel.length === 0) {
    throw new C1RunnerError('refusing to serve an empty runtime path');
  }
  if (rel.includes('\0') || rel.includes('..')) {
    throw new C1RunnerError('refusing to serve a path outside the runtime root');
  }
  const base = resolve(root);
  const resolved = resolve(root, rel);
  if (resolved !== base && !resolved.startsWith(base + sep)) {
    throw new C1RunnerError('refusing to serve a path outside the runtime root');
  }
  return resolved;
}

export function c1RuntimeAllowlist() {
  const manifest = readJson(MANIFEST_PATH, 'SPP runtime manifest');
  return new Set(Object.keys(manifest.files ?? {}));
}

export function resolveC1RuntimeFile(root, rel) {
  let decoded = rel;
  try {
    decoded = decodeURIComponent(rel);
  } catch {
    throw new C1RunnerError('runtime path is not valid');
  }
  if (!c1RuntimeAllowlist().has(decoded)) {
    throw new C1RunnerError('runtime path is not on the C1 allowlist');
  }
  const joined = safeJoin(root, decoded);
  if (!existsSync(joined) || !statSync(joined).isFile()) {
    return null;
  }
  const realRoot = realpathSync(root);
  const realFile = realpathSync(joined);
  if (realFile !== realRoot && !realFile.startsWith(realRoot + sep)) {
    throw new C1RunnerError('runtime path escaped the SDK root via symlink');
  }
  return realFile;
}

/**
 * @param {import('node:http').IncomingHttpHeaders} headers
 * @param {number} port
 */
export function assertC1LocalRequest(headers, port) {
  const expectedHost = `127.0.0.1:${port}`;
  if (headers.host !== expectedHost) {
    throw new C1RunnerError('C1 host rejected a non-local Host header');
  }
  const origin = headers.origin;
  if (origin !== undefined && origin !== `http://127.0.0.1:${port}`) {
    throw new C1RunnerError('C1 host rejected a cross-origin request');
  }
  const fetchSite = headers['sec-fetch-site'];
  if (
    fetchSite !== undefined &&
    fetchSite !== 'same-origin' &&
    fetchSite !== 'none'
  ) {
    throw new C1RunnerError('C1 host rejected a cross-site request');
  }
}

/**
 * @param {unknown} contentType
 */
export function assertC1JsonContentType(contentType) {
  if (typeof contentType !== 'string') {
    throw new C1RunnerError('C1 host requires Content-Type application/json');
  }
  const normalized = contentType.trim().toLowerCase();
  if (normalized !== 'application/json' && normalized !== 'application/json; charset=utf-8') {
    throw new C1RunnerError('C1 host requires Content-Type application/json');
  }
}

export async function readBody(req, maxBytes = C1_MAX_BODY_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buf.length;
    if (size > maxBytes) {
      const error = new C1RunnerError('C1 host request body exceeds the size cap');
      error.statusCode = 413;
      throw error;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function writeC1Response(res, status, headers, body, securityHeaders = C1_SECURITY_HEADERS) {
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
  throw new C1RunnerError('headless Chrome is required for C1 execute and was not found');
}

async function waitForDebugger(child) {
  let stderr = '';
  const port = await new Promise((resolvePort, reject) => {
    const timer = setTimeout(() => reject(new C1RunnerError('Chrome debugger did not start')), 15000);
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
      reject(new C1RunnerError(`Chrome exited before debugger start (${code ?? 'null'})`));
    });
  });
  return port;
}

async function cdpNavigate(port, url) {
  const list = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
  const page = Array.isArray(list) ? list.find((entry) => entry.type === 'page') ?? list[0] : null;
  if (!page?.webSocketDebuggerUrl) {
    throw new C1RunnerError('Chrome page target is unavailable');
  }
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolveOpen, reject) => {
    ws.addEventListener('open', resolveOpen);
    ws.addEventListener('error', () => reject(new C1RunnerError('Chrome CDP socket failed')));
  });
  ws.send(JSON.stringify({ id: 1, method: 'Page.enable' }));
  ws.send(JSON.stringify({ id: 2, method: 'Page.navigate', params: { url } }));
  return ws;
}

async function runBrowserHost(input) {
  const sdk = await loadStellarSdk();
  const keypair = sdk.Keypair.fromSecret(input.secret);
  if (keypair.publicKey() !== input.address) {
    throw new C1RunnerError('wallet public address does not match the loaded key');
  }

  const pins = input.pins ?? resolveC1Deployment(input.deployment);
  const contractConfig = verifyC1PinnedDeployments(pins);
  const circuitLock = readJson(join(input.sdkRoot, 'dist/circuits/circuits.json'), 'circuits lock');

  let resultPayload = null;
  let port = 0;
  const runToken = createC1RunToken();
  const signSession = createC1SignSession();
  const bootnodeUrl = input.bootnodeUrl ?? null;
  const securityHeaders = c1SecurityHeaders(bootnodeUrl);
  const server = createServer(async (req, res) => {
    try {
      assertC1LocalRequest(req.headers, port);
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/') {
        writeC1Response(res, 200, { 'content-type': MIME['.html'] }, readFileSync(join(REPO_ROOT, 'scripts/spp-c1-register-host.html')), securityHeaders);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/host.mjs') {
        writeC1Response(res, 200, { 'content-type': MIME['.mjs'] }, readFileSync(join(REPO_ROOT, 'scripts/spp-c1-register-host.mjs')), securityHeaders);
        return;
      }
      if (req.method === 'GET' && url.pathname === '/config') {
        writeC1Response(res, 200, { 'content-type': MIME['.json'] }, JSON.stringify({
          operation: input.operation,
          userAddress: input.address,
          rpcUrl: input.rpcUrl,
          networkPassphrase: input.passphrase,
          registryContractId: input.registry,
          deployment: pins.id,
          contractConfig,
          circuitLock,
          runToken,
          bootnodeUrl,
        }), securityHeaders);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/sign') {
        assertC1JsonContentType(req.headers['content-type']);
        assertC1BearerToken(req.headers[C1_RUN_TOKEN_HEADER], runToken);
        if (input.operation !== 'register_public_keys') {
          throw new C1RunnerError('status mode refused a signature request');
        }
        const body = JSON.parse(await readBody(req));
        const signed = await signRequest(sdk, keypair, body, input.passphrase, signSession, pins);
        writeC1Response(res, 200, { 'content-type': MIME['.json'] }, JSON.stringify(signed), securityHeaders);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/result') {
        assertC1JsonContentType(req.headers['content-type']);
        assertC1BearerToken(req.headers[C1_RUN_TOKEN_HEADER], runToken);
        resultPayload = JSON.parse(await readBody(req));
        writeC1Response(res, 200, { 'content-type': MIME['.json'] }, JSON.stringify({ ok: true }), securityHeaders);
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/runtime/')) {
        const rel = url.pathname.slice('/runtime/'.length);
        const filePath = resolveC1RuntimeFile(input.sdkRoot, rel);
        if (!filePath) {
          writeC1Response(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'missing', securityHeaders);
          return;
        }
        res.writeHead(200, { ...securityHeaders, 'content-type': contentType(filePath) });
        createReadStream(filePath).pipe(res);
        return;
      }
      writeC1Response(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'missing', securityHeaders);
    } catch (error) {
      const status = error && typeof error === 'object' && 'statusCode' in error && error.statusCode === 413
        ? 413
        : 400;
      writeC1Response(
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
  const userData = mkdtempSync(join(tmpdir(), 'spp-c1-chrome-'));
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
    while (!resultPayload && Date.now() - started < 180000) {
      await new Promise((resolveWait) => setTimeout(resolveWait, 250));
    }
    if (!resultPayload) {
      throw new C1RunnerError('C1 host timed out before reporting a result');
    }
    if (!resultPayload.ok) {
      throw new C1RunnerError(resultPayload.error || 'C1 host failed');
    }
    return resultPayload;
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    chrome.kill('SIGKILL');
    server.close();
    rmSync(userData, { recursive: true, force: true });
    try {
      const raw = keypair.rawSecretKey();
      if (raw && typeof raw.fill === 'function') raw.fill(0);
    } catch {
      // Best-effort wipe; never print key material.
    }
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
      throw new C1RunnerError(`register_public_keys failed on ledger ${tx.ledger ?? 'unknown'}`);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 1500));
  }
  return { ledger: null, status: 'SUBMITTED' };
}

/**
 * @param {string[]} argv
 * @param {NodeJS.ProcessEnv} [env]
 */
export async function runC1Register(argv, env = process.env) {
  const args = parseArgs(argv);
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return 0;
  }

  const authorized = resolveAuthorization({ execute: args.execute, env });
  const pins = resolveC1Deployment(args.deployment);
  const rpcUrl = assertTestnetRpcUrl(args.rpcUrl);
  const passphrase = assertTestnetPassphrase(args.passphrase);
  const registry = assertRegistryContractId(args.registry, pins.registry);
  const bootnodeUrl = args.bootnodeUrl == null ? null : assertC1BootnodeUrl(args.bootnodeUrl);
  verifyC1PinnedDeployments(pins);
  if (args.address && !G_ADDRESS.test(args.address)) {
    throw new C1RunnerError('address must be a Stellar G… public key');
  }

  if (!authorized) {
    const wasm = verifySppWasmIntegrity({ sdkRoot: args.sdkRoot, requireCircuits: false });
    let address = args.address;
    if (args.walletFile) {
      const wallets = loadWalletPublicView(args.walletFile);
      address = wallets[0].address;
      for (const wallet of wallets) wallet.secret = '';
    }
    printPlan({
      operation: 'register_public_keys',
      passphrase,
      rpcUrl,
      registry,
      wasm,
      address,
      status: args.status,
      deployment: pins.id,
      kdfDomain: pins.kdfDomain,
    });
    return 0;
  }

  if (!args.walletFile) {
    throw new C1RunnerError('execute requires --wallet-file with an explicit path');
  }
  const wasm = verifySppWasmIntegrity({ sdkRoot: args.sdkRoot, requireCircuits: true });
  const wallets = loadWalletPublicView(args.walletFile);
  const selected = args.address
    ? wallets.find((wallet) => wallet.address === args.address)
    : wallets[0];
  if (!selected) {
    throw new C1RunnerError('requested address is not present in the wallet file');
  }
  if (!selected.secret) {
    throw new C1RunnerError('wallet file is missing signing material for the selected address');
  }

  try {
    const hostResult = await runBrowserHost({
      operation: 'register_public_keys',
      address: selected.address,
      secret: selected.secret,
      sdkRoot: wasm.root,
      rpcUrl,
      passphrase,
      registry,
      bootnodeUrl,
      pins,
      deployment: pins.id,
    });

    let ledger = null;
    let confirmation = hostResult.alreadyRegistered ? 'ALREADY_REGISTERED' : 'SUBMITTED';
    if (hostResult.txHash) {
      const sdk = await loadStellarSdk();
      const confirmed = await confirmTx(sdk, rpcUrl, hostResult.txHash);
      ledger = confirmed.ledger;
      confirmation = confirmed.status;
    }

    const lines = [
      'mode=execute',
      'operation=register_public_keys',
      `userAddress=${selected.address}`,
      `registryContractId=${registry}`,
      `networkPassphrase=${passphrase}`,
      `rpcUrl=${rpcUrl}`,
      `txHash=${hostResult.txHash ?? 'none'}`,
      `ledger=${ledger ?? 'n/a'}`,
      `confirmation=${confirmation}`,
      `result=${hostResult.ok ? 'PASS' : 'FAIL'}`,
    ];
    process.stdout.write(`${sanitizeText(lines.join('\n'))}\n`);
    return hostResult.ok ? 0 : 1;
  } finally {
    selected.secret = '';
    for (const wallet of wallets) wallet.secret = '';
  }
}

const entry = process.argv[1] ? pathToFileURL(resolve(process.argv[1])).href : '';
if (entry && import.meta.url === entry) {
  runC1Register(process.argv.slice(2)).then(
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

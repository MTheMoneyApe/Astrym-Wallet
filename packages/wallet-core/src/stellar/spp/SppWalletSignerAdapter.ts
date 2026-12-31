import { claimRegistrationReceipt, type SppOperatorApprovalView } from './sppOperatorApproval.js';
import { registrationVerifier, sppSignPermissionEpoch } from './sppSignGate.js';
/**
 * Adapter: SOLANYM SoftwareSigner (vault HD) → stellar-private-payments WalletSigner.
 *
 * Every signature goes through {@link authorizeSppSignature} first. That gate
 * allowlists Testnet, requires a single-use user intent, and checks the
 * envelope (operation, amount, recipient, contract, function, tx.fee).
 * A disposable Testnet key plugs in as {@link SppDigestSigner}; it receives
 * only the authorized digest.
 *
 * Does not call Horizon/RPC. Secrets never logged.
 */

import { ed25519 } from '@noble/curves/ed25519.js';
import {
  FeeBumpTransaction,
  Networks,
  StrKey,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import type {
  SignAuthEntryResult,
  SignMessageResult,
  SignOptions,
  SignTransactionResult,
  WalletSigner,
} from 'stellar-private-payments';
import type { SoftwareSigner } from '../../signer/SoftwareSigner.js';
import { uint8ArrayToBase64 } from '../transaction/StellarTransactionClient.js';
import { hashSep53Message } from './sep53.js';
import {
  assertSppStorageUnlockSignatureStillPermitted,
  authorizeSppStorageUnlockSignature,
} from './sppStorageUnlockGate.js';
import {
  digestToHex,
  type ContextualSignatureGate,
  type SignatureAuthContext,
  type SignatureAuthorizationGate,
  type SignatureKind,
  type SignatureLease,
} from './signatureGate.js';
import {
  SppSignerError,
  assertSppSignatureStillPermitted,
  assertSppKeyDerivationSignatureStillPermitted,
  assertStellarTestnetPassphrase,
  authorizeSppKeyDerivationSignature,
  authorizeSppSignature,
  clearSppAstrymTestnetSignOpen,
  type SppDigestSigner,
} from './sppSignGate.js';

export type RegistrationPermit = Readonly<{ id: string }>;
const registrations = new WeakMap<RegistrationPermit, {
  account: string; check: () => void; verify: ReturnType<typeof registrationVerifier>;
}>();

export function openRegistrationPermit(view: SppOperatorApprovalView): RegistrationPermit {
  const valid = claimRegistrationReceipt(view);
  const b = view.binding;
  assertStellarTestnetPassphrase(b.networkPassphrase);
  if (!b.registryContractId || !b.registerNoteKeyHex || !b.registerEncryptionKeyHex ||
      b.registerNoteKeyHex === b.registerEncryptionKeyHex) throw new SppSignerError('Invalid registration keys');
  const permit = Object.freeze({ id: view.id });
  const epoch = sppSignPermissionEpoch();
  registrations.set(permit, {
    account: b.account,
    check: () => {
      valid();
      if (sppSignPermissionEpoch() !== epoch) throw new SppSignerError('Registration permission revoked');
    },
    verify: registrationVerifier({
      id: view.id, account: b.account, registryContractId: b.registryContractId,
      noteKeyHex: b.registerNoteKeyHex, encryptionKeyHex: b.registerEncryptionKeyHex,
      maxFeeStroops: b.maxFeeStroops, expiresAtMs: view.expiresAtMs,
    }),
  });
  return permit;
}

const signedRegistrations = new WeakMap<RegistrationPermit, string>();

export function claimSignedRegistration(permit: RegistrationPermit, account: string, envelope: string) {
  assertRegistrationPermit(permit, account);
  if (!envelope || signedRegistrations.get(permit) !== envelope) throw new SppSignerError('Unexpected signed registration');
  signedRegistrations.delete(permit);
}

export function closeRegistrationPermit(permit: RegistrationPermit): void {
  signedRegistrations.delete(permit);
  registrations.delete(permit);
}

export function assertRegistrationPermit(permit: RegistrationPermit, account: string) {
  const state = registrations.get(permit);
  if (!state || state.account !== account) throw new SppSignerError('Invalid registration permit');
  state.check();
  return state;
}

export type SppWalletSignerAdapterOptions = {
  registrationPermit?: RegistrationPermit;
  signer: SoftwareSigner;
  accountIndex: number;
  /** G… StrKey for the bound HD account (must match signer.getPublicKey(accountIndex)). */
  stellarAddress: string;
  /**
   * Fixed network passphrase for this adapter instance.
   * Defaults to Testnet. Callers cannot switch networks via SignOptions.
   */
  networkPassphrase?: string;
  authorizationGate: SignatureAuthorizationGate;
  /**
   * Raw digest signer. When omitted, the vault SoftwareSigner is used.
   * A disposable Testnet key sets this and still cannot bypass the gate.
   */
  digestSigner?: SppDigestSigner;
};

export { SppSignerError } from './sppSignGate.js';

export class SppWalletSignerAdapter implements WalletSigner {
  private readonly _signer: SoftwareSigner;
  private readonly _registration: RegistrationPermit | undefined;
  private readonly _accountIndex: number;
  private readonly _stellarAddress: string;
  private readonly _networkPassphrase: string;
  private readonly _gate: SignatureAuthorizationGate;
  private readonly _digestSigner: SppDigestSigner | null;

  constructor(options: SppWalletSignerAdapterOptions) {
    if (options.signer.chain !== 'stellar') {
      throw new SppSignerError('SppWalletSignerAdapter requires SoftwareSigner with chain "stellar"');
    }
    if (!StrKey.isValidEd25519PublicKey(options.stellarAddress)) {
      throw new SppSignerError('stellarAddress must be a valid Ed25519 G… StrKey', 'INVALID_REQUEST');
    }
    if (!Number.isInteger(options.accountIndex) || options.accountIndex < 0) {
      throw new SppSignerError('accountIndex must be a non-negative integer', 'INVALID_REQUEST');
    }
    const network = options.networkPassphrase ?? Networks.TESTNET;
    assertStellarTestnetPassphrase(network);
    this._signer = options.signer;
    this._registration = options.registrationPermit;
    this._accountIndex = options.accountIndex;
    this._stellarAddress = options.stellarAddress;
    this._networkPassphrase = network;
    this._gate = options.authorizationGate;
    this._digestSigner = options.digestSigner ?? null;
  }

  async getPublicKey(): Promise<string> {
    return this._assertBoundAccount();
  }

  async signMessage(message: string, opts?: SignOptions): Promise<SignMessageResult> {
    this._assertOptionalAddress(opts?.address);
    this._assertNetworkOption(opts?.networkPassphrase);
    if (typeof message !== 'string') {
      throw new SppSignerError('signMessage requires a string message', 'INVALID_REQUEST');
    }

    const authorization = this._authorize({
      kind: 'message',
      input: message,
      boundAccount: this._stellarAddress,
      networkPassphrase: this._networkPassphrase,
    });
    return this._withAuthorization(authorization.permissionEpoch, 'message', authorization.digest, async (assertBeforeSign) => {
      assertBeforeSign();
      const signature = await this._signDigest(authorization.permissionEpoch, authorization.digest, 'message');
      return {
        signedMessage: uint8ArrayToBase64(signature),
        signerAddress: this._stellarAddress,
      };
    });
  }

  /**
   * Sign only the exact upstream v3 privacy-key derivation message, after a
   * separate one-shot approval from the trusted wallet UI. This path does not
   * authorize transactions or turn on the broadcast gate.
   */
  async signKeyDerivationMessage(
    message: string,
    approvalToken: string,
    prepareGeneration: number,
    opts: SignOptions | undefined,
    assertApprovalCurrent: () => Promise<void>,
  ): Promise<SignMessageResult> {
    this._assertOptionalAddress(opts?.address);
    this._assertNetworkOption(opts?.networkPassphrase);
    if (typeof message !== 'string' || message.length === 0) {
      throw new SppSignerError('KDF derivation message is required', 'INVALID_REQUEST');
    }
    const authorization = authorizeSppKeyDerivationSignature({
      input: message,
      boundAccount: this._stellarAddress,
      networkPassphrase: this._networkPassphrase,
      approvalToken,
      prepareGeneration,
    });
    return this._withAuthorization(
      authorization.permissionEpoch,
      'message',
      authorization.digest,
      async (assertBeforeSign) => {
        await assertApprovalCurrent();
        assertBeforeSign();
        const signature = await this._signDigest(
          authorization.permissionEpoch,
          authorization.digest,
          'message',
          true,
          authorization.keyDerivationEpoch,
        );
        // A disconnect or generation change during local signing discards the
        // signature instead of returning it to the host for key derivation.
        await assertApprovalCurrent();
        assertBeforeSign();
        return {
          signedMessage: uint8ArrayToBase64(signature),
          signerAddress: this._stellarAddress,
        };
      },
      authorization.broadcastIndependent === true,
    );
  }

  /**
   * Sign the exact storage-key wrapping challenge under its own one-shot permit.
   * This path is independent of KDF and transaction/broadcast approvals.
   */
  async signStorageUnlockMessage(
    message: string,
    approvalToken: string,
    prepareGeneration: number,
    opts?: SignOptions,
  ): Promise<{ signedMessage: string; signerAddress: string }> {
    this._assertOptionalAddress(opts?.address);
    this._assertNetworkOption(opts?.networkPassphrase);
    if (typeof message !== 'string' || message.length === 0) {
      throw new SppSignerError('Storage unlock message is required', 'INVALID_REQUEST');
    }
    const authorization = authorizeSppStorageUnlockSignature({
      account: this._stellarAddress,
      message,
      prepareGeneration,
      approvalToken,
      networkPassphrase: this._networkPassphrase,
    });
    await this._assertBoundAccount();
    assertSppStorageUnlockSignatureStillPermitted(authorization.permissionEpoch);
    const signature = await this._signer.signMessage(authorization.digest.slice(), this._accountIndex);
    assertSppStorageUnlockSignatureStillPermitted(authorization.permissionEpoch);
    this._verifySignature(authorization.digest, signature);
    return {
      signedMessage: uint8ArrayToBase64(signature),
      signerAddress: this._stellarAddress,
    };
  }

  async signTransaction(xdrInput: string, opts?: SignOptions): Promise<SignTransactionResult> {
    this._assertOptionalAddress(opts?.address);
    this._assertNetworkOption(opts?.networkPassphrase);
    if (typeof xdrInput !== 'string' || xdrInput.length === 0) {
      throw new SppSignerError('signTransaction requires a non-empty XDR string', 'INVALID_REQUEST');
    }

    const authorization = this._authorize({
      kind: 'transaction',
      input: xdrInput,
      boundAccount: this._stellarAddress,
      networkPassphrase: this._networkPassphrase,
    });
    return this._withAuthorization(authorization.permissionEpoch, 'transaction', authorization.digest, async (assertBeforeSign) => {
      assertBeforeSign();
      const signature = await this._signDigest(authorization.permissionEpoch, authorization.digest, 'transaction');
      const parsed = TransactionBuilder.fromXDR(
        authorization.unsignedTransactionXdr ?? xdrInput,
        this._networkPassphrase,
      );
      if (parsed instanceof FeeBumpTransaction) {
        throw new SppSignerError('Fee-bump transactions are not supported by this adapter');
      }
      parsed.addSignature(this._stellarAddress, uint8ArrayToBase64(signature));
      const signedTxXdr = parsed.toXDR();
      if (this._registration) {
        assertRegistrationPermit(this._registration, this._stellarAddress);
        signedRegistrations.set(this._registration, signedTxXdr);
      }
      return {
        signedTxXdr,
        signerAddress: this._stellarAddress,
      };
    });
  }

  /**
   * Signs a Soroban authorization preimage only after the gate accepts its
   * networkId, address, contract, function, and intent.
   */
  async signAuthEntry(xdrInput: string, opts?: SignOptions): Promise<SignAuthEntryResult> {
    this._assertOptionalAddress(opts?.address);
    this._assertNetworkOption(opts?.networkPassphrase);
    if (typeof xdrInput !== 'string' || xdrInput.length === 0) {
      throw new SppSignerError('signAuthEntry requires a non-empty XDR string', 'INVALID_REQUEST');
    }

    const authorization = this._authorize({
      kind: 'auth_entry',
      input: xdrInput,
      boundAccount: this._stellarAddress,
      networkPassphrase: this._networkPassphrase,
    });
    return this._withAuthorization(authorization.permissionEpoch, 'auth_entry', authorization.digest, async (assertBeforeSign) => {
      assertBeforeSign();
      const signature = await this._signDigest(authorization.permissionEpoch, authorization.digest, 'auth_entry');
      return {
        signedAuthEntry: uint8ArrayToBase64(signature),
        signerAddress: this._stellarAddress,
      };
    });
  }

  /**
   * authorize(context) → assert → verify HD binding → fn(assertBeforeSign) → end in finally.
   * {@code assertBeforeSign} must be invoked immediately before SoftwareSigner.
   */
  private async _withAuthorization<T>(
    permissionEpoch: number,
    kind: SignatureKind,
    digest: Uint8Array,
    fn: (assertBeforeSign: () => void) => Promise<T>,
    allowApprovedKeyDerivation = false,
  ): Promise<T> {
    const context = this._buildContext(kind, digest);
    const approvable = this._gate as Partial<ContextualSignatureGate>;
    if (typeof approvable.approve === 'function') {
      approvable.approve(context);
    }
    let lease: SignatureLease;
    try {
      lease = this._gate.authorize(context);
    } catch (cause) {
      throw new SppSignerError(
        cause instanceof Error ? cause.message : 'Signature authorization denied',
      );
    }
    try {
      this._gate.assertActive(lease, context);
      await this._assertBoundAccount();
      const assertBeforeSign = (): void => {
        this._gate.assertActive(lease, context);
        this._checkPermission(permissionEpoch, allowApprovedKeyDerivation);
      };
      const result = await fn(assertBeforeSign);
      assertBeforeSign();
      return result;
    } finally {
      this._gate.end(lease);
      clearSppAstrymTestnetSignOpen();
    }
  }

  private _buildContext(kind: SignatureKind, digest: Uint8Array): SignatureAuthContext {
    return {
      kind,
      account: this._stellarAddress,
      networkPassphrase: this._networkPassphrase,
      payloadDigestHex: digestToHex(digest),
    };
  }

  private async _assertBoundAccount(): Promise<string> {
    const pub = await this._signer.getPublicKey(this._accountIndex);
    const encoded = StrKey.encodeEd25519PublicKey(pub);
    if (encoded !== this._stellarAddress) {
      throw new SppSignerError('Bound stellarAddress does not match derived public key for accountIndex');
    }
    return encoded;
  }

  private async _signDigest(
    permissionEpoch: number,
    digest: Uint8Array,
    kind: SignatureKind,
    allowApprovedKeyDerivation = false,
    keyDerivationEpoch?: number,
  ): Promise<Uint8Array> {
    this._checkPermission(permissionEpoch, allowApprovedKeyDerivation);
    if (allowApprovedKeyDerivation) {
      assertSppKeyDerivationSignatureStillPermitted(keyDerivationEpoch);
    }
    const signature = this._digestSigner
      ? await this._digestSigner.signDigest(digest.slice())
      : kind === 'message'
        ? await this._signer.signMessage(digest.slice(), this._accountIndex)
        : await this._signer.signTransaction(digest.slice(), this._accountIndex);
    this._checkPermission(permissionEpoch, allowApprovedKeyDerivation);
    if (allowApprovedKeyDerivation) {
      assertSppKeyDerivationSignatureStillPermitted(keyDerivationEpoch);
    }
    this._verifySignature(digest, signature);
    return signature;
  }

  private _verifySignature(digest: Uint8Array, signature: Uint8Array): void {
    const publicKey = StrKey.decodeEd25519PublicKey(this._stellarAddress);
    if (signature.length !== 64 || !ed25519.verify(signature, digest, publicKey, { zip215: false })) {
      throw new SppSignerError('SPP signature does not match the authorized digest and account');
    }
  }

  private _authorize(request: Parameters<typeof authorizeSppSignature>[0]) {
    if (!this._registration) return authorizeSppSignature(request);
    return assertRegistrationPermit(this._registration, this._stellarAddress).verify(request.kind, request.input);
  }

  private _checkPermission(epoch: number, derivation: boolean): void {
    if (!this._registration) return assertSppSignatureStillPermitted(epoch, derivation);
    if (derivation || epoch !== sppSignPermissionEpoch()) throw new SppSignerError('Registration scope mismatch');
    assertRegistrationPermit(this._registration, this._stellarAddress);
  }

  private _assertOptionalAddress(address: string | undefined): void {
    if (address === undefined) return;
    if (address !== this._stellarAddress) {
      throw new SppSignerError('Requested signer address does not match the bound Stellar account');
    }
  }

  /** Symmetric network lock: opts may omit or match; any other passphrase is rejected. */
  private _assertNetworkOption(networkPassphrase: string | undefined): void {
    if (networkPassphrase === undefined) return;
    if (networkPassphrase !== this._networkPassphrase) {
      throw new SppSignerError('Network passphrase does not match the adapter binding');
    }
  }
}

/** Verify a SEP-53 signature against a public key (uses production hasher — for convenience). */
export function verifySep53Signature(
  message: string,
  signatureBase64: string,
  publicKey: Uint8Array,
): boolean {
  const digest = hashSep53Message(message);
  const sig = Uint8Array.from(atob(signatureBase64), (c) => c.charCodeAt(0));
  return ed25519.verify(sig, digest, publicKey);
}

/**
 * Type-only view of stellar-private-payments@0.2.1.
 * The extension package does not depend on the SDK, so this imports the
 * declarations already installed for wallet-core. Erased at compile time.
 */
export type {
  Client,
  SignAuthEntryResult,
  SignMessageResult,
  SignOptions,
  SignTransactionResult,
  WalletSigner,
} from '../../../wallet-core/node_modules/stellar-private-payments/js/types/index.js';

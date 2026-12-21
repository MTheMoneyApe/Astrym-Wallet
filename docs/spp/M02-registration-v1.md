# Testnet registration v1

Base `cecef5647a42a42a1851e099a0a5eeeac553b68b`. See `git log -- docs/spp/M02-registration-v1.md`.

Review synchronizes the account through Nym. Registration requires a fully indexed,
absent entry and both public keys from the SDK. The worker re-reads both keys before
consuming a single-use operator receipt. It never uses KDF v3 bytes as registration
keys. Registration does not enable the general broadcast flag.

The vault checks the exact SEP-53 challenge. The subsequent register invocation
must contain matching keys, registry, owner, owner signature and encryption-key
signature. The normal fee, invocation, identity and replay checks apply. The
registry contract verifies the ownership proof. The worker forwards only the exact
signed envelope once through the Testnet Nym RPC. Unknown submissions retain a
local hash. The UI requires ledger confirmation and synchronized matching keys.

Run the wallet-core SppWalletSignerAdapter and extension sppHostNymFetchProxy
Vitest suites. Offline proof fixtures do not establish on-chain validity.
Live acceptance requires a Testnet vault, Nym, explicit consent, the transaction
hash and a fresh matching registry lookup after reopening. No live result claimed.

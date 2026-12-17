# M01 · Native Testnet signer

Base `d8669a8bd7b67ab382d5851787fe742af2e3748d`. Locate the implementation commit with
`git log -1 --diff-filter=A -- docs/spp/M01-native-signer.md`.

The SPP host passes message, auth preimage or unsigned transaction to the vault bridge.
The worker checks the trusted origin, Testnet, Nym and the active account. Standard
signatures require a ready session of the same generation before signing and before
returning. Storage unlock and v3 key derivation retain separate one-shot consents.
Each adapter call owns its permission epoch and checks its lease after signing.
Ed25519 verification binds the vault response to the original approved digest.
The remote signer checks response id, kind and address.

## Reproduce

- `pnpm --filter @solanym/wallet-core exec vitest run tests/stellar/spp/SppWalletSignerAdapter.test.ts`
- `pnpm --filter @solanym/extension exec vitest run tests/spp-host/sppHostRemoteSigner.test.ts tests/background/spp/sppHostBridgeHandlers.test.ts`
- Run T9 regression and both web builds against this commit.

These are offline checks. Registration, payment approval and RPC submission remain
separate. No Testnet transaction hash is claimed by this milestone.

Implementation commit `e20f6b6dfc4ce13f64082ebf99a9c9df3425234b`. The positive-path vault test checks Ed25519 independently for each signing format. It uses an offline proof-shaped XDR fixture, separate approvals for different authorization identities, and does not attest to on-chain registration.

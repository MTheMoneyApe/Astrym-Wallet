# M02 · Testnet registration verification

M01 merged at `ba34be5d0fe897bf53577983869cffe6959fad01`. Run `git log --oneline -- docs/spp/M02-registration.md` for the M02 commits.

A synchronized registry entry must identify the active address and match the locally derived note and encryption public keys. A mismatch prevents a successful transfer check. An incomplete index, unreadable key or account change never confirms registration. The popup receives status only.

Run `pnpm --filter @solanym/extension exec vitest run tests/spp-host/sppHostAccountQuery.test.ts tests/popup/SppPrivateSend.test.tsx tests/popup/SppAccountPanel.test.tsx`.

## Remaining acceptance criteria

The pinned SDK builds the ownership proof internally and calls signMessage before returning any signed envelope. The existing background registration handler expects a complete proof and owner signature before invoking that SDK method. A separate account-bound consent for the exact Registration v1 challenge must precede envelope approval. Derivation v3 cannot supply that signature. Registration submission must be restricted to the approved signed envelope via Nym, followed by ledger confirmation and a new registry sync. No transaction or ledger confirmation is claimed here.

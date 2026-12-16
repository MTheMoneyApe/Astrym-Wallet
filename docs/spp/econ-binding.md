# SPP payment economics binding (T-ECON-BIND)

Approvals for `deposit`, `transfer`, and `withdraw` must commit to the
simulated transaction the user reviewed. The Stellar signature digest stays
the transaction hash or the Soroban auth preimage hash. A separate intent
digest, `astrym-spp-econ-bind-v1`, is stored on the frozen approval. The sign
gate releases a signature digest only when the payload decodes to that same
digest. A field that differs from the approval fails closed.

`register_public_keys` is not a pool payment and does not carry this digest.
`sppPaymentIdentityChecksEnabled()` stays `false`, so production still refuses
to mint a payment approval. This document specifies the check that runs once
an approval exists. `sppBroadcastGate` stays unauthorized. There is no new
setter.

## Fields bound

The digest is SHA-256 over one UTF-8 record. Fields are joined by `\n` and
cannot contain newlines. Hex is lowercase. Integers are decimal, with a
leading `-` when negative and no `+`.

| Field | Source |
| --- | --- |
| domain | `astrym-spp-econ-bind-v1` |
| operation | `deposit`, `transfer`, or `withdraw` |
| account | G… source the user approved |
| networkPassphrase | `Test SDF Network ; September 2015` |
| poolContractId | pool the `transact` invokes |
| tokenContractId | deposit token; empty for transfer and withdraw |
| amountStroops | logical amount below |
| approvedRecipient | transfer/withdraw G… the user named; empty for deposit |
| extAmountStroops | decoded `ExtData.ext_amount` |
| poolFeeStroops | per-method application fee from `sppFeePolicy.ts` |
| txFeeCeilingStroops | per-method `tx.fee` cap, 15_000_000 (1.5 XLM) for every payment |
| txFeeStroops | exact `tx.fee` on the quote |
| publicAmountStroops | `ext_amount - poolFee`, signed, before field encoding |
| extRecipient | decoded `ExtData.recipient` |
| outputCommitment0Hex | proof `output_commitment0`, 32-byte big-endian |
| outputCommitment1Hex | proof `output_commitment1`, 32-byte big-endian |
| extDataHashHex | proof `ext_data_hash`, 32 raw bytes |
| proofScValXdr | canonical base64 of the proof `ScVal` |
| extDataScValXdr | canonical base64 of the ext_data `ScVal` |
| authTreeXdr | canonical base64 of the Soroban invocation tree |
| quoteTransactionXdr | canonical base64 of the unsigned simulated envelope |

Logical amount:

- deposit: `amountStroops = ext_amount - poolFee` (notes credited). The token `transfer` moves `ext_amount` into the pool.
- transfer: `ext_amount = 0` and `ExtData.recipient` is the pool contract. `amountStroops` is the private value the user named. `approvedRecipient` is that user's G… address. Neither equals `ext_amount`.
- withdraw: `amountStroops = -ext_amount` (tokens paid to the recipient). `approvedRecipient` equals `ExtData.recipient`.

Pool fee and the 1.5 XLM decision are different numbers, both bound:

- Application fee: `SPP_POOL_APPLICATION_FEE_STROOPS`, 1_000_000 stroops on each payment method. Upstream `public_amount` is `ext_amount - get_fee`, then encoded in the BN254 scalar field (`FIELD - |n|` when negative). The approval must use this fee. A quote whose proof `public_amount` encodes any other fee is rejected. This is not read from the chain at sign time.
- Network cap: `SPP_PROPOSED_MAX_FEE_STROOPS`, 15_000_000 stroops (1.5 XLM) for deposit, transfer, and withdraw, from the 2026-11-10 decision. The quote's `tx.fee` must be positive and at most the approved `maxFeeStroops`, which itself must sit at or under that cap. The exact `tx.fee` is inside the digest because the quote envelope is.

`ext_data_hash` is bound as the decoded 32 bytes. The contract's hash also covers the pool and token with a contract-specific function. This gate does not recompute that hash and does not verify the Groth16 proof.

## Output openings

Before a payment approval is minted, the host supplies an opening for each output: note public key, amount, and blinding, all little-endian field bytes. The gate recomputes Poseidon2(amount, note key, blinding) with leaf domain 1 and requires it to equal that output's commitment. One output must be the recipient note. For a transfer that is the registry note key and the approved amount. The other output must be the wallet's own note key and the expected change. Deposit credits the wallet note key. Withdraw keeps a change note under the wallet key and a zero note under the same key. A missing opening, a redirected key, a wrong amount, or a change note under a foreign key fails closed. Each encrypted output must be present; its SHA-256 is in the digest next to the opening, so the ciphertext cannot be swapped without a new approval. The X-Wing private key is not available here, so the ciphertext is not decrypted.

## Decoding

`transact` args are `[proof, ext_data, sender]`.

ExtData is an `ScMap` whose keys are exactly `encrypted_output0`, `encrypted_output1`, `ext_amount`, `recipient`, in that order, with no duplicates. Outputs are `Bytes`. `ext_amount` is `I256`. `recipient` is an `Address` (`G…` or `C…`).

The proof is an `ScMap` of either the classic key set or the GVK key set from `pool_proof_to_scval` / `pool_gvk_proof_to_scval` (`a`/`b`/`c` Groth16 limbs 64/128/64, two `U256` nullifiers, two output commitments, `U256` roots and `public_amount`, 32-byte `ext_data_hash`). GVK ciphertexts are maps `{c1,c2,c3,r{x,y}}` of `U256`, two outputs and two inputs. Any other key, order, count, ScVal arm, or limb length is rejected. Public inputs must be strictly below the BN254 scalar modulus. Map keys that are not symbols are rejected.

Auth shape:

- deposit: one sub-invocation, `token.transfer(account, pool, ext_amount)`, no further nesting.
- transfer and withdraw: no sub-invocations.
- exactly one Soroban authorization entry, and its tree equals the invoke.

The envelope is one `invokeHostFunction` of `transact`, source is the bound account, Testnet passphrase, no fee-bump, no signatures, no second operation.

## Verification points

1. `freezeIntent` decodes the quote, checks the rules above, and stores the canonical fields plus the digest. A quote that does not match the declared amount, fee, commitments, tree, or XDR is not minted.
2. `authorizeSppSignature` for `transaction` canonicalizes the presented envelope and requires it, the decoded proof, ext_data, commitments, amounts, fees, and auth tree to reproduce the stored digest.
3. `authorizeSppSignature` for `auth_entry` requires the preimage's invocation to reproduce the same proof, ext_data, and auth tree. The quote stays in the digest, so the auth signature is tied to the envelope approved at mint.
4. `assertSppPoolPaymentEconomicsBound(operation)` with no evidence still throws `SPP_POOL_ECONOMICS_NOT_VERIFIED`. Callers that only have an operation name, including the Nym payment path, stay fail-closed. With evidence, any mismatch throws the same code.

## Failure modes

| Mismatch | Result |
| --- | --- |
| Missing economics on a payment | `SPP_POOL_ECONOMICS_NOT_VERIFIED` |
| Changed `ext_amount` or logical amount | reject |
| Changed recipient address or either output commitment | reject |
| Changed pool fee, `public_amount`, or `tx.fee` | reject |
| Changed auth entry or invocation tree | reject |
| Extra operation, fee-bump, unexpected function, unknown ScVal | reject |
| `tx.fee` above the 1.5 XLM cap or the approved max | reject |
| Register | unchanged; no economics digest |

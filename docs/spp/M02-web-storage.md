# M02 · Web storage and internal messaging

Base `f992f19777cfff27668decfcedbe505d86aa53db`. See `git log -- docs/spp/M02-web-storage.md`.

Only the secure top-level production wallet document may use the embedded path.
The storage challenge includes the canonical HTTPS origin. Packaged storage keeps
its distinct extension origin. Existing encrypted records are never migrated.
The embedded host and worker use private in-process handlers with temporary object
identity. A URL or a clone of a sender does not grant that role. The web page
shares one JavaScript realm and requires trusted application code.

Run the wallet-core sppStorageUnlockGate tests and extension sppEmbeddedTransport
tests with Vitest. On Android check fresh consent, cancellation, reopening, an
account switch and a Nym disconnect. These live checks require the production
origin and a user-controlled vault. Registration and payment broadcasts remain gated.

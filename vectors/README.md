# Test vectors

Language-neutral test data for the Zu specifications (https://github.com/zuchiangmai/zu). Any implementation can load these files; `packages/zu` is checked against all of them.

| File | Covers | Written by |
|---|---|---|
| `cid.json` | DASL CIDs, valid and invalid strings | `scripts/vectors/independent.py`, which shares no code with `packages/zu` |
| `multikey.json` | Ed25519 public keys as multikey strings | the same Python script |
| `ed25519.json` | signing, and verifying under the strict rules of `specs/cryptography.md` | `scripts/vectors/ed25519.mjs`, with OpenSSL (`node:crypto`) only |
| `drisl.json` | DRISL as Zu narrows it: no floats, signed 64-bit integers, key order | by hand, from RFC 8949 |
| `path.json` | `zu://` URIs, types, keys, DIDs, handles | by hand, from the examples in the specifications |
| `record.json` | signed records, the reasons a record is invalid, which record a path refers to | `scripts/vectors/record.ts`, with `packages/zu` |
| `did.json` | Zu signing keys and handles read from DID documents, and which keys count at which time | by hand; keys and fragments computed with Python's hashlib |
| `svc.json` | service descriptions and inputs | the example of `specs/svc.md`, copied unchanged, and cases that follow from its rules |

`record.json` is the only file written by the implementation it tests. Every piece a record is made of is pinned by the files above, which were not.

## From elsewhere

`upstream/` holds files copied unchanged from other projects, at a fixed commit:

- `upstream/dasl-testing/`: CBOR fixtures of [hyphacoop/dasl-testing](https://github.com/hyphacoop/dasl-testing) at `a747efb6`, MIT licence (`LICENSE` there). Zu takes the cases tagged `basic`, `dag-cbor`, `dasl-cid` or `rfc8949`, and rejects three kinds of valid DRISL that Zu does not allow: floats, integers beyond signed 64 bits, and CIDs not made with SHA-256.
- `upstream/plc-directory/`: the audit logs of three DIDs as https://plc.directory served them on 2026-11-16. did:zu is did:plc v0.3.0 under another name, so these are operations written by another implementation: one log starts with a legacy `create`, and one belongs to `did:plc:ewvi7nxzyoun6zhxrhs64oiz`, whose identifier the specifications use as their example. They are public data.
- `upstream/ed25519-speccheck/`: `cases.json` of [novifinancial/ed25519-speccheck](https://github.com/novifinancial/ed25519-speccheck) at `65519336`, Apache-2.0 (`LICENSE` there). Under Zu's rules only case 3 is valid, the same result as Dalek's strict verification and libsodium in that project's `results.md`.
- `upstream/negentropy/`: `js/Negentropy.js` of [hoytech/negentropy](https://github.com/hoytech/negentropy) at `fe0bb8ad`, MIT licence (`LICENSE` there), the reference JavaScript implementation of the Negentropy protocol that `specs/sync.md` uses. It is code, not data: `packages/zu/test/negentropy-upstream.test.ts` runs it against `packages/zu` and requires every message of a comparison to be the same byte for byte. It handles timestamps with 32-bit integer operations, so that test keeps them below 2^30; timestamps in milliseconds are tested against `packages/zu` alone.

## Regenerating

```
python3 -I scripts/vectors/independent.py
node scripts/vectors/ed25519.mjs
node scripts/vectors/record.ts
```

Ed25519 signatures are deterministic, so regenerating gives the same files. A change to a vector is a change to what the protocol accepts; review it as one.

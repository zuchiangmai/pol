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
| `city.json` | working out a city's state from its governance records: the chain, forks, the state, office terms, who is what when | `scripts/vectors/city.ts`, with `packages/zu` |
| `did.json` | Zu signing keys and handles read from DID documents, and which keys count at which time | by hand; keys and fragments computed with Python's hashlib |
| `svc.json` | service descriptions and inputs | the example of `specs/svc.md`, copied unchanged, and cases that follow from its rules |

`record.json` and `city.json` are the only files written by the implementation they test. Every piece a record is made of is pinned by the files above, which were not; each case of `city.json` also states facts written by hand, and `scripts/vectors/city.ts` writes nothing when `packages/zu` disagrees with one.

## Reading `city.json`

`people` names the DIDs, and `keys` holds the one Zu signing key of each (from fixed seeds; never used for real data). Each case is one city, `city`:

- `records`: its `city/role` records, headers in DRISL as hex, in a shuffled order. `invitations`: the `city/invite` records current at their paths. `bodies`: the bodies by CID, as hex.
- A body that is not in `bodies`, is not DRISL, is not a map, or is not a `city/role` body as `specs/city.md` "The Records" defines it (a field of the wrong type, a `kind` software does not know) gives its record no effect. The record stays on the chain.
- `chain`: the CIDs in chain order (`specs/city.md` "The Chain"): the first record lists no governance record in `prev`, and each next one lists the last and has all its governance records in `prev` placed. When several could be next, the earliest `at` wins, then the lowest CID in binary; the others are `forks`, in the order they were passed over. A record that lists only a fork is on neither list.
- `state`: the six rules applied from the first record of the chain to the last: the residents, the roles of each person who holds one, and the proposals that have not passed (`opened` is the vote that opened one, `n` the coordinators in office just before it). A proposal closes `proposal_ms` after its `at`; a vote with a later `at` opens a new one.
- `terms`: who held which office when, from the `at` of the record that gave it until the `at` of the one that took it away (`null` while held).
- `at`: for times `t` (just before and at each record of the chain), the kinds each person in `people` is at `t`, which is the state after the records of the chain whose `at` is `t` or earlier. A person not listed is nothing at `t`.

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
node scripts/vectors/city.ts
```

Ed25519 signatures are deterministic, so regenerating gives the same files. For `city.json`, `scripts/vectors/city.test.ts` checks that it does. A change to a vector is a change to what the protocol accepts; review it as one.

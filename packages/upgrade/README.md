# `@pol/upgrade`: Upgrading from V0.2 to V0.3

Carries over city and resident data from V0.2 (`sibian-os`) into V0.3 (`pol`) so V0.3 replaces V0.2 in place at the same origin without anyone losing their identity, city standing, or authored records.

Basis: zumind 0134 (upgrade as an isolated plugin suite), 0139 (migrate record-only features first), 0141 (city key signs role grants), 0143 (device-first authority), 0159 (city readings split per represented record type), plus the 2026-11-18 migration study and 2026-11-20 upgrade plugin design in `zumind`. All migration schemas and conventions below are `pol`-local (`zumind 0110`), outside the Zu protocol spec.

## Four Invariants

1. **V0.2 storage is strictly read-only.** On the host, `@pol/upgrade/host` reads only top-level `*.jsonl`, `files/<64-hex>`, `sites/<16-hex>/<64-hex>` (garden and card blobs), and `did/<SCID>.witness.json` + `did/<SCID>.log.jsonl` (46-char SCID `did:webvh` logs) inside `KEEP`—never opening API secrets, `did/witness.key`, or `did/city.key`. In the browser, `@pol/upgrade/device` reads `sibian-os-keys` and `sibian-os-<16-hex>` without modifying or deleting anything.
2. **Idempotent re-runs.** Every migrated record path derives deterministically from its V0.2 ID, its body omits timestamps, and paths whose current body already matches are skipped. Importing the same V0.2 dataset twice signs zero records on the second run.
3. **Never forge author signatures.** Only a record's original author can re-sign it in V0.3. Until the author upgrades (or for non-personal records), the city seals the verbatim V0.2 bytes inside a city-signed `v02/record` envelope.
4. **Identities are created solely on the user's device.** The legacy key signs a successor statement (`id/successor { did }`) and the new `did:zu` signs `v02/from` pointing back (two-way key-continuity proof, analogous to PGP key transition statements and Mastodon `movedTo` / `alsoKnownAs`). The host never mints user identities.

## Record Tiers

| Tier | Signer | How Consumers Distinguish It |
|---|---|---|
| Native V0.3 record | Author `did:zu` | No `v02` field in `body` |
| Author-resigned V0.2 record | Author `did:zu` | `body.v02: { id, at, cut? }` (original ID, timestamp, truncated/dropped fields), backed by a verified `v02/from` |
| Sealed V0.2 archive | City DID | Type `v02/record`, `by === city`; `body.raw` verifies under V0.2 rules |
| City reading over archive | City DID | Type `v02-<ns>/<kind>` (`ev/event` → `v02-ev/event`), `by === city`; read-only projection yielded automatically once the author re-signs (or once the city re-imports an external event; `@pol/app-kit` `kinds/v02.ts`) |

Migration record schemas (`zumind 0110`):

| Type | Signer → `to` | Key | Body |
|---|---|---|---|
| `v02/record` | City → City | V0.2 ID (64-hex SHA-256) | `raw` (or `rawFile` blob ref when `raw > 900 KB`, keeping under Zu's 1 MiB body limit), `type`, `author`, integer `at`, `tags`, `check` (`"inception"` or `"host"`), and `files` blob refs |
| `v02/roster` | City → City | V0.2 city ID | Cutover snapshot `members: [{ id, roles }]` governing admission and listing unmigrated residents |
| `v02-<ns>/<kind>` | City → City | `asKey(author, type, key)` (opaque 64-hex SHA-256) | `{ type, key, author, at, body, from, listed? }` using placeholder `did:v02:<v02Id>` for all person DIDs so outputs stay deterministic |
| `v02/link` | City → City | V0.2 person ID | `{ id, did }` attesting the earliest verified `v02/from` claim so apps never trust unverified `v02/from` shapes |
| `v02/from` | Author `did:zu` → City | V0.2 person ID | `{ id, statement }` containing V0.2 v2 `id/successor { did }` bytes signed by the inception key (`K0`) or active `did:webvh` key (`Kj`) |

### Per-Type City Readings (`zumind 0159`)

Each city reading prefixes its target namespace with `v02-` (`asTypeOf` / `standsFor` in `records.ts` and `@pol/app-kit` `kinds/v02.ts`):
- `ev/*` (`ev/event`, `ev/join`, `ev/seen`, `ev/hosts`, `ev/ok`, `ev/review`, `ev/places`) → `v02-ev/*`
- `arc/*` (`arc/item`, `arc/file`, `arc/comment`) → `v02-arc/*`
- `tape/take` → `v02-tape/take`
- `site/*` (`site/card`, `site/page`, `site/index`) → `v02-site/*`
- `garden/name` → `v02-garden/name`
- `pod/show`, `pod/episode` → `v02-pod/show`, `v02-pod/episode`
- `notice/post` → `v02-notice/post`

Splitting types lets devices fetch only the slices an app needs (zumind 0158; Zu type namespaces allow hyphens up to 32 chars, leaving 28 chars for base namespaces). Legacy `v02/as` records on pre-0159 preview hosts are migrated once to `v02-<ns>/<kind>` and tombstoned on step 6.

## Host Pipeline (`@pol/upgrade/host`)

Runs only when enabled in host config; every pass is idempotent:

0. **Carry service keys, Social Layer credentials, and prepared gardens** (`src/carry.ts`, `src/prepared.ts`):
   - `keys`: copies `{ deepseek?, soniox?, openrouter?, justoneapi? }` from V0.2 `cities/<cityId>.json` into `svc-keys/<cityDid>.json` (`0600`, mapping `deepseek` → `ai` and `soniox` → `stt`) without overwriting keys already set in V0.3, emitting `svc/key` immediately.
   - `sola`: copies `sola/<cityId>.cred.json` into `sola/<cityDid>.json` if no V0.3 login exists (kept separate from `keys` so staging dry-runs never inherit live publishing credentials).
   - `prepared`: imports operator-staged gardens (`SIBIAN_PREPARED_GARDENS`) published at `/@<id>/` (`site/page` + `site/index` readings with `v02.by` and publication `v02.id`, zumind 0169), archiving all readable JSON files into `upgrade/prepared/` and serving `/.well-known/pol-upgrade/prepared/<oldId>` when the resident upgrades.
   - Reports only status codes (`carried` / `kept` / `none`), never secret values.
1. **Verify**: parses `KEEP/*.jsonl`, verifies JCS / v2 Ed25519 / v3 `eddsa-jcs-2022` signatures, deduplicates by ID, and tracks tag membership.
2. **Filter non-public records** (since V0.3 public stores hold no private records, zumind 0029): withholds `me:`-tagged records (except public `id/handle`), `id/sealed`, `id/index`, `link/know`, `name/pet`, `os/*`, `site/draft`, `health/*`, `hold` records, private/dropped `arc/*` blocks (per roster `items` verdicts, or conservatively marking third-party deletes `undecided` when absent), logging counts only.
3. **Seal (`v02/record`)**: signs public records and imports referenced SHA-256 files from `KEEP/files/` into host blobs.
4. **Roster (`v02/roster`)**: signs the V0.2 cutover roster snapshot exported via V0.2's own `polis.js`.
5. **City card (`pol/city`)**: initializes the city name from `polis/edit` / `polis/found` if unset (reporting uncarried V0.2 fields under `cityNotCarried`).
6. **Readings (`v02-<ns>/<kind>`)**: projects sealed records into V0.3 shapes (including non-resident Social Layer intake keys and all profile cards), updating changed bodies in place, tracking `stale` entries, and retiring any legacy `v02/as` paths.
7. **Default apps (`app/default`) & Social Layer skips (`sola/skip`)**: seeds `app/default { app, ok: true }` for matching `market/<name>` apps when unset, and signs city `sola/skip` records (including `series` tombstones) for trashed/skipped V0.2 Social Layer events so `sola-intake` never re-imports them.
8. **Admission & roles (`city/role`)**: when an upgrading resident submits their self-signed `join` backed by a valid `v02/from` on the roster, the city signs `admit-<last16>` and grants each roster role once (`v02-<role>-<oldId>`).
9. **Author handoff**: serves verified public V0.2 records for an author at `/.well-known/pol-upgrade/v02/<oldId>` alongside `id/did` logs so the user's device verifies, converts, and re-signs them locally.

**One old identity maps to at most one `did:zu`**: once an old ID has a valid `v02/link`, the host rejects `v02/from` claims from any other DID at `records/check` (`deny`).

## Device Pipeline & UI (`@pol/upgrade/device`, `@pol/upgrade/model`, `@pol/upgrade/client`)

1. **Discover legacy identity**: reads browser `sibian-os-keys` (`listOld` / `findOld`, keyring v1 seed `S = K0` or v2 signing key `Kj`) or parses a pasted recovery key (`parseOldKey`: `sibian-key-1:<base58>` or 52-char `PC...` backup code, kept strictly in memory).
2. **Deduplicate (`choose`)**: queries `pol-upgrade/link/<oldId>` and local verified links—returning `taken` (already linked to another key's DID; user signs in instead), `same` (reuses existing DID on this key, or `moved` if rotated away), `new` (safe to mint), or `wait` (offline or host still indexing; never mints split identities offline).
3. **Mint `did:zu`**: derives the Zu signing key (`Kj` for v2, `K1` from `S` for v1/seed) plus a fresh P-256 rotation/recovery key, submitting the genesis op to the PLC directory before persisting keys.
4. **Link (`v02/from`)**: signs `id/successor { did }` with the old key and wraps it in `v02/from`.
5. **Handle (`garden/name`)**: reclaims the reserved V0.2 handle via `takeName` once `v02/link` settles, or prompts `setName` if absent/taken.
6. **Standing (`city/role`)**: signs `join` locally once linked if on `v02/roster`, letting the host admit and restore offices.
7. **Convert & re-sign (`carryOver`)**: verifies local + host V0.2 records against `id/did` proofs, converts supported types, and writes via `ctx.store.write` (queuing offline; deferring cross-author refs until target authors upgrade).
8. **Office-gated records (`forOffice`)**: holds `sola/auto` and `sola/follow` until `ctx.city` confirms restored curator/coordinator office (zumind 0152), then signs them automatically at or after the role-grant timestamp.

### Step Model & Routes

`ctx.upgrade.model(...)` persists progress in `ctx.data` (`upgrade/steps` keyed by city DID, storing zero secret keys) with idempotent steps `identity` → `name` → `standing` → `records` → `intake` (`waiting` | `running` | `done` | `failed` | `offline`) and exponential retry (`1 s` to `30 s` for ~20 min) while awaiting host settlement.

`@pol/upgrade/client` (`upgrade-ui` in `pol-page`) mounts into `main` at `/upgrade` and `/upgrade/key` (entered automatically from Welcome when local V0.2 keys exist, from Login's legacy recovery-key link, or directly at `/upgrade`), rendering props-only screens (`key.tsx`, `identity.tsx`, `name.tsx`, `migrate.tsx`, `taken.tsx`) from `useGuide`.

## Per-Type Conversion Summary

- **Converted by city**: `polis/*` governance → `city/role` (on resident `join`) and initial `pol/city` name.
- **Converted by author (`did:zu`)**:
  - `notice/post` (excluding `notice/off`);
  - `ev/event` (+ author `ev/edit`, `ev/state`, excluding `removed` and `polis/trash`; preserves `tz`, `agenda`, `cover`, `tint`, `motif`, `crew`, `mods`, `guests`, `plan`, `approve`, `tags`, `medal`, `frame`, `src`, `srcHosts`, `image`, `stateFrom`, recording truncations in `v02.cut`), `ev/join`, `ev/seen` (from `ev/check`), `ev/hosts`, `ev/ok`, `ev/review` (from `polis/review`), `ev/places` (from `polis/places`);
  - `arc/item` (`link`, `note`) and `arc/file` (`image`, `file` with SHA-256 → blob CID and `data:` extraction) for public non-hidden city items, plus `arc/comment`;
  - `tape/take` (folding segments, marks, speaker names, slide turns, JSON transcript blob, and per-language translation blobs per `kinds/tape.ts`, plus companion `arc/item` `tape-<key>`);
  - `site/card` (from `id/profile` + `site/card`), `site/page` + `site/index` (`garden` or `static` from active root `site/tree`), `pod/show` + `pod/episode` (from `podcast` plot), and `garden/name` (from `id/handle`);
  - Social Layer settings (`src/convert-sola.ts`, skipped in city readings and yielding to any native V0.3 write): `sola/auto` (from `polis/sola`), `sola/follow`, `sola/rule`, `sola/bind`, `sola/pick`, `sola/skip`, and `sola/account` (from `polis/account`).
- **Sealed only (not converted)**: `tape/ask`, private `link/know` & `name/pet`, pseudonymous `live/*`, held `hack/*`, unmapped `polis/*` / `ev/*` / `arc/block` (`qa`, `deck`) / `app/*` / `os/*` / `l10n/*` / `sleep/*` / `id/*`.

## `did:webvh` Verification & Link Error Codes

For keyring v2 users holding rotated key `Kj`, `src/webvh.ts` replays `id/did` and `KEEP/did/<SCID>.*` under `did:webvh` v1.0 rules (SCID binding to `K0` at `u/<16-hex>`, hash chain, `eddsa-jcs-2022` update-key proofs and `nextKeyHashes` pre-rotation, monotonic `versionTime`, witness threshold, canonical earliest pre-rotated log, active `assertionMethod`).

`GET /.well-known/pol-upgrade/link/<oldId>` returns `{ state: "linked", did, key }`, `{ state: "none" }`, or `{ state: "refused", code, why }` with `code` in:
- `not-a-link`, `statement-unverified`, `statement-other-did` → retry upgrade;
- `statement-not-theirs` → switch to the device holding that identity;
- `no-did-log`, `did-log-invalid`, `did-deactivated` → upgrade using the recovery key or v1 keyring;
- `did-log-forked` → contact city operator;
- `key-not-current` → upgrade from the device holding the latest rotated key.

## Roster Export, Public Dry-Run, and Host Config

Export `roster.json` on a machine with a `sibian-os` checkout and a copy of `KEEP`:

```sh
node packages/upgrade/scripts/export-roster.mjs --v02 <sibian-os-dir> --keep <keep-copy-dir> --out roster.json [--city <cityId>]
```

Rehearse against public V0.2 endpoints without disk access:

```sh
node packages/upgrade/scripts/fetch-public.mjs --origin <v02-url> --out <empty-dir> [--pause <ms>]
```

Enable on the host via config patch (disabled by default in `pol-host`; rehearsed automatically by `scripts/rehearse-release.sh`):

```json
{ "op": "config", "id": "upgrade", "config": { "from": "/srv/v02/KEEP", "city": "<v02CityId>", "roster": "/srv/v02/roster.json", "keyFile": "<cityKeyFile>", "keys": "<optional cities/<id>.json>", "sola": "<optional sola/<id>.cred.json>" } }
{ "op": "disabled", "id": "upgrade", "disabled": false }
```

Import summaries write to `<dataDir>/upgrade/report.json` and `/.well-known/pol-upgrade/report` (`/.well-known/pol-upgrade/items` serves `items`, `trashed`, and `sola` IDs to upgrading devices).

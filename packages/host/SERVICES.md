# Calling City Host Services from Apps

City hosts provide built-in typed services—`ai`, `stt`, `art`, `link`, `live`, `shot`, `geo`, `sola`, `echo`, social publishing services (`@pol/svc-social`: `bsky`, `farcaster`, `x`, `ins`, `fb`, `threads`), `zutalk`, the city service toggle `switch` (`@pol/svc-switch`), and the coordinators' quota view `quota` (`@pol/svc-quota`)—defined under `packages/contract/src/svc/`. For host plugin architecture see [ARCHITECTURE.md](../../ARCHITECTURE.md) ("Kernel and default plugins"); exact schemas live on each `packages/contract/src/svc/<name>.ts` `description` and are served by CID at `/.well-known/zu-svc`.

## Usage

Declare required services in `inject` (or optional ones in `inject.optional`) as `svc.<name>` and invoke `call(method, input)`:

```ts
export const inject = ["views", "store", "svc.ai"];

async function summarize(ctx, note) {
  const { text } = await ctx["svc.ai"].call("chat", {
    messages: [{ role: "user", content: `Summarize into three bullet points: ${note}` }],
  });
  return text;
}
```

| Service | Quick Reference |
|---|---|
| `ai` | `await ctx["svc.ai"].call("chat", { messages, json: true })` |
| `stt` | `const { job } = await ctx["svc.stt"].call("start", { ref: cid })`, then poll `get { job }` until `done` |
| `art` | `const { job } = await ctx["svc.art"].call("start", { prompt, n: 4 })`, poll `get { job }` until `done`, read images via `ctx.files.read(ref)` |
| `link` | `await ctx["svc.link"].call("card", { url })` |
| `live` | `key` / `issue` (resident blind-signs a per-session POPRF pass) → unauthenticated `say` / `like` (co-signed anonymously by the city DID) |
| `shot` | `const { job } = await ctx["svc.shot"].call("start", { url })`, poll `get { job }` until `done`; screenshot blob CID is `ref` |
| `geo` | `await ctx["svc.geo"].call("find", { q })` |
| `sola` | `await ctx["svc.sola"].call("pull", { group })` |
| `bsky` / `farcaster` / `x` / `ins` / `fb` / `threads` | `await ctx["svc.x"].call("publish", { posts })` (`packages/contract/src/svc/social.ts`); coordinators configure platform OAuth/API credentials in Embassy via `keys` and `key { name, key }` (empty string falls back to host env vars; stored in host city keys, zumind 0179) |
| `echo` | `await ctx["svc.echo"].call("inspect", { url })`; coordinators run multi-channel discovery via `start`, `job`, `key`, and `caps` |
| `switch` | `await ctx["svc.switch"].call("set", { id: "social", on: true })`; coordinator-only `list` and `set` over operator-offered host service rows |
| `quota` | `await ctx["svc.quota"].call("person", { did })`; coordinator-only `overview`, `people`, `person`, `set-limit`, `reset` (see Quotas below) |

## Static & Runtime Typing

Built-in `ctx["svc.<name>"]` bindings carry full TypeScript types derived directly from each service `description` (`CityServices` in `@pol/contract/app`, re-exported by `@pol/app-kit`)—no codegen step required:

```ts
import type { CallInput, CallOutput } from "@pol/app-kit";

const got = await ctx["svc.geo"].call("find", { q }); // got.items: { label: string; place: string }[]
type Chat = CallInput<"svc.ai", "chat">;
```

- DRISL integers decode as `number | bigint` (values above `2^53` arrive as `bigint`; wrap timestamps/counts in `Number(x)` before arithmetic).
- Use `KeyedService` when sharing `state` / `key` management across `ai` and `stt` (as Embassy does).
- Schemas are validated on both ends: the host checks inputs before execution and outputs before replying, while the device's `checkedCall` validates inputs before sending (`bad` without network I/O) and outputs upon receipt (`broken` on malformed provider replies).
- **Adding a service**: export `description = service({ ... })` (`@pol/zu`), implement `provider(description, { ... }, allows)` (`@pol/host`), type shared call fragments with `as const satisfies CallShape`, and register the service in `CityServices` and `AppServices` in `packages/contract/src/app.ts`.

## Operational Rules

- Services listed in top-level `inject` are mandatory (the app refuses to start if the city lacks them); list optional services under `inject.optional` so local-first apps still boot offline (`check:market`).
- Timestamps are integer milliseconds (DRISL forbids floats).
- Pass large files by uploading blobs first and sending their CID (`ref` in `stt`), keeping inline `audio` under the host body limit (default 8 MiB).
- Asynchronous jobs (`stt`, `art`, `shot`) return `{ job }` immediately from `start` and complete via `get` (default `shot` timeout `timeoutMs` is 30 s; unreferenced `shot` blobs expire after 24 hours).

## Quotas and State Files

- Every quota is a meter a service registers on the host: `ctx.quota.meter({ service, id, label, unit, window, perPerson, perCity?, costMicrosPerUnit? })` returns `check(person, n)`, `take(person, n, cost?)`, `add(person, n, cost?)` and `giveBack(person, n, cost?)`; disposing the plugin takes the meter away. `window` is a UTC `day`, a UTC `month` or a `total`. Units are native: `ai` counts tokens (checks before the call, adds the reply's tokens after), `stt` seconds of audio, `art` images, `shot` shots, each social platform posts, `garden` stored bytes, `zutalk` micro-dollars a month and calls a day.
- One ledger per city, `<dataDir>/quota/<city>.sqlite`, holds the counts of the current window and a daily rollup kept 400 days (count and micro-dollars spent per person, meter and UTC day). On first start each meter with `carry` takes today's count from its old `svc-usage/<city>/<book>.sqlite` once.
- Limits come from each service's config; a coordinator's change (`set-limit`) goes to `<dataDir>/quota/<city>.limits.json`, applies at once, and the city signs a `pol/quota` record to its log, as it does for `reset`. Grants are `pol/grant` records `{ to, service, meter, amount, until }` signed by a coordinator to the city (ZuTalk's money keeps `talk/grant`); a grant counts if its signer was a coordinator when signing it (it stays in force after they step down, until it ends), an active grant raises that person's limit, an ended one stays in their grant history 30 days, and only its signer can remove it.
- Per-minute limits (`shot`, `geo`, `link`, `echo` `inspect`) stay in memory and are not meters; `echo` keeps its monthly discovery quota in `echo/<city>.json`.
- Social publishing queues (`social/<city>/queue.json`) and `echo` state write atomically via temp-file fsync + rename with `.bak` fallback (`state-file.ts`); corrupt files move aside to `.bad-<ts>`, answering `busy` if both primary and `.bak` fail.

## Social Layer Auto-Intake (`sola`)

When the `sola` host row sets `auto: true`, the host runs periodic public intake (`packages/svc-sola/src/sola-intake.ts`):
- **Authorization**: coordinators or curators sign `sola/auto` (keyed by group ID, `key` = city DID) alongside `sola/follow`. Authority is judged at signing time (zumind 0152), remaining valid if the signer later steps down.
- **Polling cycle** (`pullMs`, default 10 min, plus immediate runs on startup or grant/follow updates): pulls upcoming events matching selected tags without API keys, skipping already-imported/deleted events, `sola/skip` entries (signed by active reviewers or the city during V0.2 upgrade), city-originated `sola/sent` events, trashed series (`ev/trash` / `sola/skip` with `series`), cancelled events, and excluded recurring series—signing up to `maxNew` (default 60) `ev/event` records (`sola-<remoteId>`) per cycle with the city key and syncing upstream edits unless overridden locally.
- **Audit & stop**: writes `sola/host` status records (throttled to hourly when unchanged) and `<dataDir>/sola/<city>.intake.json`; stops importing and hides auto-imported events whenever `sola/auto` or `sola/follow` turns off.

## City-Toggled Host Services (`switch`)

Operators declare which host rows coordinators may toggle via `offer` on the `switch` row (zumind 0182):

```json
{ "op": "config", "id": "switch", "config": { "offer": { "ai": true, "link": true, "social": false } } }
```

- Naming unknown rows, required core rows (`http`, `records`, etc.), or `switch` itself fails fast at boot; unoffered rows answer `fixed`.
- Coordinator `set { id, on }` probes row startup first: if startup fails (e.g. missing browser for `shot` or invalid config), the host rolls the row back immediately, returns `unready` with diagnostic `text`, and writes no record. When healthy, the city signs `pol/svc` (`{ on, by }`) so state persists across restarts and connected devices hot-reload `zu-svc`.
- Turning `social` off preserves keys and `queue.json` on disk; upon re-enabling, jobs overdue beyond `lateMs` (default 2 min) fail as `MISSED_WHILE_OFF` rather than posting stale content. Read-only replicas rendered with `render-layer.ts --data` force an empty `offer` so replicated `pol/svc` records never start duplicate publishers.

## Error Codes

Failed calls throw an error carrying a stable `word` (`ARCHITECTURE.md`, "Device and host sync"):

| Word | Condition |
|---|---|
| `bad` | Invalid input (missing field, non-http(s) URL, query too short) |
| `deny` | Caller lacks permission (e.g. non-officeholder calling `sola/push`) |
| `none` | Service is not enabled on this city host |
| `big` | Payload exceeds size or message count limits |
| `full` | Per-minute or daily quota exhausted (persists across host restarts) |
| `busy` | Upstream provider unreachable/errored or city API key unconfigured (`text` explains which) |
| `gone` (`stt`) | Referenced audio blob or job ID not found on host |
| `blocked`, `unreachable` (`link`, `shot/start`) | Non-public IP / non-80,443 port, or target URL failed DNS/HTTP fetch |
| `refused` (`sola`) | Upstream Social Layer rejected the request (`text` carries upstream message) |
| `fixed` (`switch`) | Row is not offered for coordinator toggling by the host operator |

## Calling from Compartments

Compartmentalized apps receive `{ call }` on `ctx["svc.<name>"]`; for resident-gated services, the device kernel transparently attaches signed per-call auth (`specs/auth.md`) without exposing keys or prompting the user.

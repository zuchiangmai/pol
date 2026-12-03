# @pol/svc-social

This package manages its own semver independently of other packages.

## 0.1.6 — 2026-11-27

- When the service starts, mark scheduled posts whose due time passed while the service was off (including pending retries) as failed with `MISSED_WHILE_OFF` instead of publishing them late (zumind 0182); jobs overdue by at most `lateMs` (new option, default `120000` ms, range `0` to 1 hour) still publish to tolerate normal restarts. Log the count of failed missed jobs on the host and export `failMissed` for testing.

## 0.1.5 — 2026-11-26

- Allow coordinators to configure platform app credentials per city (zumind 0179): X `clientId` and `clientSecret`, Instagram `appId` and `appSecret`, and Farcaster `apiKey` (Neynar); Bluesky needs none. Store credentials in the host's city key file (`<records-root>/svc-keys/<city>.json`, mode `0600`), one entry per key named `<platform>.<name>` (matching `echo.<provider>` in `svc-echo`), never exposing them in records or RPC responses. Prefer city-configured keys and fall back to environment variables (`X_CLIENT_ID`, etc.) when unset. Restrict the new `keys` and `key` RPC calls to coordinators via both declarative wards and handler checks, and append a `pol/keys` audit record (keyed by platform) to the city log on update.
- Apply credential changes immediately without restarting: adapters resolve keys dynamically on each call (`liveAdapterEnv`), and `state` reports `authKind` from the live configuration.
- Log failures to sign the `pol/keys` city-log entry to the host log without leaving an unhandled Promise rejection (after keys are already persisted).

## 0.1.4 — 2026-11-26

- Retain completed scheduled jobs per user (keeping the latest 200 per user) rather than capping at 500 across the entire city, ensuring heavy publishing by others cannot evict a user's unread job receipts. Since each user can have at most 100 pending jobs and devices read back results before queuing new ones, all unread jobs fit within the 200-entry window.

## 0.1.3 — 2026-11-26

- Add account ownership (`resident` vs. `city`, zumind 0175): each owner can connect multiple accounts per platform, storing credentials at `social/<city>/<platform>/<owner>/<account>.json` and migrating legacy 0.1.2 `<platform>/<person>.json` files on first read. RPC calls accept `account` to select an account plus `owner: "city"` for city accounts; both remain optional when only one account is connected so older clients continue to work.
- Restrict connecting and disconnecting city accounts to coordinators, and gate publishing through city accounts via the new `cityWho` option (defaulting to coordinators), enforced both at call time via wards and again when scheduled jobs fire.
- Bind scheduled jobs to a specific account and execute them exclusively under that account; disconnecting an account clears only its own scheduled queue. Track each published post's ID, URL, and attempt count on the job, returning them alongside the scheduled payload from `queue` so devices can backfill receipts.
- Preserve partial progress when a thread fails mid-publish: return already-published posts in the result (with `error` on immediate publish and `partial` status on scheduled jobs) without re-sending them from the host.
- Support delayed retries in the scheduler configured via `retryDelayMs`.

## 0.1.2 — 2026-11-25

- Add native X API v2 chunked media upload (`/2/media/upload/{initialize,append,finalize}` with `media.write` scope) and automatic OAuth 2.0 `refresh_token` renewal to `xAdapter`; add async container `status_code === "FINISHED"` polling and 60-day long-lived token auto-renewal to `insAdapter`; add `refreshSession` automatic session renewal to `bskyAdapter`, persisting refreshed credentials across both direct RPC calls and background scheduled jobs.

## 0.1.1 — 2026-11-25

- Support validated in-site `returnTo` redirect paths across OAuth flows (returning directly to `/post` when authorization starts from `/post`), and allow Farcaster creators to supply a personal Neynar API key when linking an account.

## 0.1.0 — 2026-11-25

- Initial release of host-side multi-platform social publishing plugin `@pol/svc-social`, providing `bsky`, `farcaster`, `x`, and `ins` services with per-resident DID credential isolation, OAuth callbacks, quota guards, a JPEG media gateway, and a background scheduled-post runner.

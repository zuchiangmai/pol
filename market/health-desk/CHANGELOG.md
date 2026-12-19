# Health Desk

## 0.1.27 — 2026-12-19

- Added a Sleep Room section where staff see which rooms are occupied and can release one after a confirmation. It shows neither who is staying nor any reading, and refuses to release a room that changed hands since the page last updated.

## 0.1.26 — 2026-11-26

- Tighten the client plugin export allowlist in `src/client/index.ts` to expose only `inject` and `apply`.

## 0.1.25 — 2026-11-26

- Remove legacy `.v02` class dependencies from the QR scanner portal sheet, switching to `@pol/ui-kit` `Button`, `Sheet` error notices, and self-contained `.dk-scan-*` styles.

## 0.1.24 — 2026-11-25

- Spell out the full device name in offline notices: "VALD ForceDecks not connected or powered off" (per maintainer).

## 0.1.23 — 2026-11-25

- Make the top-bar title screen-reader-only whenever the city app switcher is present (since the switcher already displays the app name) and right-align trailing action buttons.

## 0.1.22 — 2026-11-25

- Show the specific reason when ForceDecks is unavailable on the board: display "ForceDecks not connected or powered off" when `detail` is `no_plate`, and "Unavailable" otherwise. When a device faults (unavailable) while an active lease is still in progress, show both—the fault reason alongside "Testing · <name> · <N> min elapsed"—and highlight the entire row in red to alert staff.

## 0.1.21 — 2026-11-25

- Mount the compact `city.switcher` top-left app switcher in both the board and detail top bars (falling back to the back-to-desk button when the shell factory is absent).

## 0.1.20 — 2026-11-25

- Add a ForceDecks device status row on the board (Idle, In use, Unavailable): when in use, show `"Testing · <full name from backend>"` and elapsed minutes, highlight in red past 1 hour with a reminder to return to the Profiles list on the device, and gracefully handle an empty `since` field when the backend has never heard from the device.

## 0.1.19 — 2026-11-25

- Default `desk: false` (hidden from the city home Desk by default; coordinators can enable "Show on home" under "Apps in this city" in Embassy).

## 0.1.18 — 2026-11-24

- Clear Biome React rule exemptions (complete hook dependencies, remove array-index keys, and avoid defining nested components/hooks inside components) with no visual or behavioral changes.

## 0.1.17 — 2026-11-24

- Replace legacy `as unknown` casts in `hpke.ts` with explicit buffer view conversions.

## 0.1.16 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.15 — 2026-11-24

- Import QR code and viewfinder components from `@pol/qr`; no behavioral changes.

## 0.1.14 — 2026-11-24

- Import health protocol utilities from `@pol/health-kit/account` and `@pol/health-kit/backend`; no behavioral changes.

## 0.1.13 — 2026-11-22

- Switch client plugin tests to `framed` from the new `@pol/page-testing` package (previously `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.12 — 2026-11-22

- Declare previously implicit direct dependencies in `package.json`: `@noble/curves`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react`. Manifest-only change; installed packages remain identical (previously pulled in transitively).
- Declaring `react` enables Biome's React rules for this package, surfacing 6 existing violations (incomplete/extra effect dependencies or array-index keys). Keep those rules disabled for this package in `biome.json` temporarily (matching prior behavior) and remove overrides one by one as each is fixed.

## 0.1.11 — 2026-11-21

- Commit the test suite to git (rules 21 and 23 in `docs/frontend-standards.md`): HTML snapshots for all five screens under `test/screens/` (loading, unauthorized, error, staff board, and admin board, backed by fixtures in `screens/data.ts`), loader-based integration tests in `client.test.tsx` (waiting for the model, registering on `main`, checking staff status with the backend, and unmounting cleanly on unload), and model unit tests in `desk.test.ts`.

## 0.1.10 — 2026-11-21

- Give Health Desk its own local-only account (`desk/account`) and sign every request as a JWS under the updated health backend protocol: drop `keys` and `city` from `inject`, add `random`, and remove the `health/desk` and `health/result` record types. Determine admin access by account ID; display a rotating 30-second desk QR code and account ID on the "Unauthorized" screen; authorize staff by scanning their desk QR code and entering a name (displaying names in the roster); request a backend counter-signature before sealing manual result entries; and remove result resending.

## 0.1.9 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` directly in the page for Workshop-designed `.btn` and `.field` input styles (previously loaded globally via `kiln.css` in `apps/web`).

## 0.1.8 — 2026-11-21

- Import viewfinder and QR helpers from `@pol/ui/qr` and the health backend URL helper from `@pol/app-kit/health-backend`; import-only change.

## 0.1.7 — 2026-11-21

- Declare Health Desk's own record types (`src/types.ts`, zumind 0168).

## 0.1.6 — 2026-11-21

- Rewrite in `dsh` style (P4). The model layer (`src/model.ts`, `desk.ts`) exposes local visitor notes and recent scans as sources, with actions to sign as staff (`health/desk` and `health/result`, signing without writing to the store), save notes, and record or clear recent scans; mutations run sequentially after the initial local read completes. Remove the headless fallback data page along with the `desk/visit` record type and its read/write permissions.
- Client plugin `src/client/` (`@pol-market/health-desk/client`): register the page on `main` with pure props-driven components. Convert the QR scanner modal to `Sheet` from `@pol/ui-kit` and render device QR codes in React matching V0.2 visuals; keep health backend calls, 5-second board polling while visible, HPKE encryption of manual results to the visitor's public key, camera access, printing, and city URL resolution inside `apply`. Rendered HTML matches the V0.2 view across every screen (comparison snapshots and tests kept local only).

## 0.1.5 — 2026-11-20

- Switch to `ctx.views` after Pol's legacy slot service was renamed to `views`. Bundles built against older Pol versions no longer run on new Pol and must upgrade to this release.

## 0.1.4 — 2026-11-20

- Reconnect to the health backend (matching the V0.2 API): route the board, visitor lookup, session start/stop, result submission, claiming, resending, and staff roster through the backend instead of writing `desk/*` and `health/result` records to the city. Sign every request and embedded result attestation (`health/desk`, `health/result`) with the staff member's key; authorize new staff by submitting their live identity QR code for backend verification. Keep visitor notes and recent scans local-only.

## 0.1.3 — 2026-11-20

- Localize app error messages into the viewer's language, replacing developer-facing English strings that exposed raw record types with translated product copy across all locales.

## 0.1.2 — 2026-11-19

- Restore the V0.2 Health Desk UI: Board, Unclaimed, and Device Codes tabs, plus QR check-in, test start, sleep-pod check-in, manual result entry, resending, and authorized staff management. Rendered by the Pol-bundled view (`packages/ui`) while `desk.ts` manages records and passes staff, devices/rooms, and active sessions in memory via `ctx.slots.show`.
- Staff authorization: city coordinators (admins) plus members authorized via coordinator-signed `desk/staff` records (honoring only incumbent coordinators).
- Write session starts (`desk/session`) and stops (`desk/stop`) to the city with only the device, timestamp, and opaque token—never the visitor's identity, so only someone holding the visitor's code can correlate it; coordinators configure devices and rooms via `desk/place`.
- Encrypt manual submissions client-side to the visitor's public key (HPKE, matching V0.2), delivering a ciphertext-only `health/result` record addressed to the visitor.
- Store visitor notes and recent scans strictly on the local device (`ctx.data`).
- Environments without custom views keep rendering the fallback page.

## 0.1.1 — 2026-11-19

- Update the Desk tile to use this app's V0.2 artwork and background color (setting the image name in manifest `icon`).

## 0.1.0

- Initial release: check in visitors by pasting their identity code and store visit notes locally, pending city lab service support for delivering results.

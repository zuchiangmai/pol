# Health

## 0.1.46 — 2026-12-19

- Made Sleep Room check-in exclusive: one person at a time, and an occupied room says so. A stay ends when the guest leaves or staff release the room.
- Kept every room sensor private to the current guest: nothing recorded before check-in is shown, and nightly results also need evidence that this guest was in bed.
- Added connected mattress data to current and past stays and to the Health Assistant's Sleep Room answers: bed presence, sleep stage, heart rate, bed temperature settings, and nightly sleep results.
- Kept shared mattress heart rate, HRV and breathing out of the sleep page, the dashboard and the assistant's general record search, and never ahead of a watch.
- Marked time in bed as possibly short after the mattress disconnects, and showed "No new result" for a score missing from the latest night.
- Removed the storage notice from the check-in page; it stays on the Sleep Room introduction and the privacy page.

## 0.1.45 — 2026-11-26

- Test-only fix for two intermittent 20s timeouts in `sync-lan.test.ts` ("channel closes after stall and two devices reconnect"): the simulated network previously stayed blackholed after channel close until the next 1s poll tick, dropping the immediate reconnect handshake with nothing left to wake it. Added `backOnClose` to restore connectivity as soon as the channel closes (previously failed 2/8 runs on dropped handshakes; now passes 20/20 consecutive runs including with an artificial 3s stall). Production sync code is unchanged.

## 0.1.44 — 2026-11-26

- Tightened the `src/index.ts` plugin entry export allowlist so internal compartment `Secrets` and `Scratch` storage handles are no longer exposed publicly.

## 0.1.43 — 2026-11-26

- Adopted the `"Morning Meadow"` dashboard theme (per 2026-11-26 design selection): full-bleed pre-blurred meadow backdrop (dusk variant in dark mode; pre-rendered 240×520 lossless WebP assets ~24 KB each under `backdrop/` pinned to the non-scrolling app root, avoiding runtime blur or `backdrop-filter`), translucent cards and Health ID button (falling back to opaque surfaces under reduced-transparency or high-contrast preferences), and 34px screen-reader-kept heading with 15px subtitle when Pol's app switcher already displays the app name. Other pages keep solid surfaces.
- Replaced the empty `"No data yet"` state on the dashboard with a `"Start tracking your health"` onboarding card offering lab report photo scan, Health ID QR, and in-place Apple Health import (matching the row in More), plus `"Link another device"` below and `"Encrypted and stored on this device"` under the title.
- Darkened secondary muted copy on the dashboard (`--h-muted2`) for legibility over the backdrop.
- Added two dashboard screen snapshots (empty state and single metric).
- Kept the onboarding card mounted while an Apple Health import sheet opened from it remains open (`onOpen` on `AppleRow`) so incoming imported records do not abruptly unmount the sheet and its `"Import complete"` confirmation.
- Sized the mobile dashboard Health ID button as a 44×44 circle.
- Stretched the pre-blurred backdrop (`100% 100%`) instead of `cover` so wide viewports show both sky and meadow rather than cropping to a narrow horizon strip.
- Rendered loading, locked-in-another-tab, and database-error states directly over the backdrop without a card wrapper, using primary body text color for contrast against the dark dusk backdrop.
- Added tests covering end-to-end Apple Health import from the onboarding card (`waitFor`-driven without fixed sleeps) and offline onboarding card availability.
- Redesigned desktop layout (`≥720px` app width) to `"Floating sidebar + category cards"` (modeled on desktop Apple Home): 288px floating left rail inset 12px from the window edge with 22px radius (wide enough to fit `"VALD ForceDecks Test Records"` on a single line), translucent on the dashboard (opaque when reduced transparency is requested) and solid elsewhere, with solid accent fill on the active route.
- Sidebar navigation: city app switcher at top (or desk back button + `"Health"` when standalone), `"Dashboard"`, `"Records"`, and `"More"`, a `"Reports"` group (`"Body Composition Report"` and `"VALD ForceDecks Test Records"`, shown once the database is open and matching records exist), an `"Other Devices"` group (`"LAN Sync"` and `"Link Another Device"`, also retained under `"More"`), and `"Health ID"` pinned at bottom; scrolls independently on short viewports (`min-height: 44px` per item, without `100dvh` overflow).
- On desktop, moved the app switcher out of the dashboard top bar into the sidebar, visibly rendering `"Dashboard"` (28px), and capped the onboarding card at 640px without duplicating `"Link another device"`.
- Adjusted multi-column breakpoints for the wider sidebar: category cards and seca report sections switch to 2 columns at `≥880px` (previously `720px`) and 3 columns at `≥1100px`.
- Updated screen snapshots and added sidebar routing, conditional report visibility (appearing upon receiving a seca scan), active-item highlighting, and offline rendering tests.

## 0.1.42 — 2026-11-26

- Removed legacy `.field.grow` class dependencies from the QR scanner sheet input, adding self-contained `.h-scan-in` styles and adopting `@pol/qr`'s built-in viewfinder styles.

## 0.1.41 — 2026-11-26

- Added `"Erase all data"` under `"Backup & Switch Device"` (per 2026-11-26 spec): typing `DELETE` (case-insensitive across all locales) wipes all local Health data back to a fresh install—both SQLite database files and Health's own storage (database key, Health account & ID code, linked-device log, LAN sync state, profile, and WHOOP connection)—while leaving other devices untouched, preserving downloaded OCR/ML models, and reloading the page (`wipe.ts`).
- Coordinates across open Health tabs to close databases and halt sync before wiping and reloading peers; if a frozen background mobile tab fails to release its lock, aborts deletion cleanly, prompts the user to close that tab, and reopens the database locally. Deletes the database before clearing secret storage so interrupted runs never leave an unopenable key-less database.
- Works even when the database fails to open (providing a clean recovery path), and newly generated storage keys purge stale ciphertext sealed under prior keys.

## 0.1.40 — 2026-11-25

1. Updated the app icon.
2. Isolated Health's storage management under its own compartment so switching signed-in accounts in Pol no longer disrupts Health storage.

## 0.1.39 — 2026-11-25

- Added a `"Version"` row under `"More › About"` displaying Health's `package.json` version for bug reports.

## 0.1.38 — 2026-11-25

- Fixed database lock contention (spurious `"Already open in another tab"` banners and unresponsive `"Use here"` clicks):
  - Closing the database drains queued worker requests, closes SQLite, releases OPFS handles, unlocks, and replies `closed` before terminating the worker (up to 1s), and reopening awaits any in-flight close—preventing rapid remounts from racing their own prior worker lock or truncating in-flight writes, while releasing locks cleanly if open fails.
  - Releases the database immediately on `pagehide` and `freeze` and reopens on `pageshow` (unless an import, export, or merge is actively running, or ownership was explicitly yielded to another tab) so frozen background tabs no longer hold locks while ignoring `"Use here"` handoffs.
  - Retries lock acquisition immediately when returning to the foreground without waiting for the 3s poll, and clearly displays `"Another tab is not responding"` with automatic retry feedback when a peer tab fails to answer.
  - Displays underlying error details in small text when the database cannot be opened or appears corrupted.
  - Reads and generates the database encryption key inside a cross-tab lock so two tabs opening simultaneously on first launch cannot race and overwrite the first tab's newly created database key.
- Standardized device naming to the full `"VALD ForceDecks"` across self-service check titles and steps, test record pages, dashboard rows, `"Weight (VALD ForceDecks)"`, privacy notices, and profile setup copy (`"VALD's cloud receives…"`), enforced by `copy-words.test.ts`.

## 0.1.37 — 2026-11-25

- Adapted the dashboard top bar to fit the city app switcher without wrapping the title one character per line: when the switcher is present, keeps the `"Health"` `<h1>` visually hidden for screen readers, moves `"Last updated"` to a line below the top bar, and collapses the mobile `"Health ID"` button to icon-only (preserving its accessible label).

## 0.1.36 — 2026-11-25

- Kept medical hardware brand names untranslated in English: updated ForceDecks step copy (`"Step off ForceDecks first and tap Zero Platforms"`, `"Step onto ForceDecks and hold still"`) and privacy copy (`"When testing on ForceDecks"`), verified by `copy-words.test.ts`.
- Added captionless WebP device photos (`devices/`, `device-photo.tsx`) directly beneath the device title on ForceDecks and seca self-service pages so scanning the wrong station QR is immediately obvious.
- Aligned the seca self-service flow with ForceDecks: shows the device photo and `"Start check"` up front, revealing step-by-step instructions only after starting and removing the pre-start how-to card.

## 0.1.35 — 2026-11-25

- Wired the compact top-left `city.switcher` app switcher into the home top bar (`back === "desk"`, falling back to the desk back button when running outside the shell).

## 0.1.34 — 2026-11-25

- ForceDecks self-service page: polls device status every 3s (with error backoff) while visible during profile setup and active sessions, displaying `"Device temporarily offline — please ask staff for help"` if the backend has heard nothing from the collector within 5s and clearing automatically once back online.
- Unified UI terminology on `"staff"` across the Health ID screen (`"Ready to show to staff"`) and privacy notice (`"visible to staff"`).

## 0.1.33 — 2026-11-25

- ForceDecks self-service page: automatically navigates to ForceDecks test records (`/health/fd`) when an active session ends after receiving results instead of staying on `"Check ended"` / `"Start check"`, and updated the result banner button to `"View test results"` linking to `/health/fd`.

## 0.1.32 — 2026-11-25

- Added ForceDecks test records (`/health/fd`, `fd-model.ts`): groups trials on the same device and test type within 15 minutes into a single session and highlights the best trial by impulse-momentum jump height. Defaults to the latest session (showing trial count, expandable per-trial details, delta arrow against the previous session's best jump, and a trend chart once 3+ sessions exist, with `"History"` in the top right). Added `"ForceDecks Test Records"` and latest best jump to the dashboard `"Strength & Jump"` card, kept `"ForceDecks"` untranslated in `"Weight (ForceDecks)"`, and added `fdTrials()` to the database layer.

## 0.1.31 — 2026-11-25

- Fixed reopening the ForceDecks page falsely announcing `"Results received for this check"`: pre-existing database rows read when reconstructing the handle advance the cursor without counting as new arrivals, and results arriving before tapping `"Start check"` report `"Previous check results received"`.

## 0.1.30 — 2026-11-25

- Updated seca self-service instructions: revised step 2 to `"After about a dozen seconds, BIA will appear on the device screen — tap the checkmark in the bottom right"` and added a pre-check reminder `"Remove your socks and step onto the device barefoot before measuring"`.

## 0.1.29 — 2026-11-25

- Rewrote the five seca self-service steps to match exact on-device screens (displayed both before starting and while waiting): tap `"Start check"` before stepping on → tap `"BIA"` with the green checkmark after ~10–15s → tap the bottom-right checkmark on `"Authorized personnel only"` → enter `"Date of birth"` and confirm so the device submits → report appears within ~30s (or refresh if needed).

## 0.1.28 — 2026-11-25

- Added ForceDecks force-plate self-service testing (`/health/s/<device>`): queries the backend to dispatch to seca or the new ForceDecks flow (reporting unknown, offline, or non-self-service stations directly). Registers a temporary profile on the device using birth year/month and sex (labeled on screen with timestamp + 4 random chars), verifies station availability before starting, lets the user pick the test type on-device (defaulting to Auto Detect), and fetches, decrypts, and imports results automatically while visible (bypassing pending review). Stores the active session handle under scratch key `fd` (cleared on profile or account change, with catch-up polls on app open and before switching). Added test-typed metric definitions (`x:fd/<type>/<metric>`, initially 15 CMJ metrics unit-verified against backend allowlists and shared test vectors), a `"Strength & Jump"` dashboard card (keeping force-plate weight separate from body-weight history and exporting under `"Activity & Fitness"`), and ForceDecks privacy copy.

## 0.1.27 — 2026-11-25

- Defaulted `desk: false` in the app manifest (hidden from the city home desk by default; coordinators can enable home-desk visibility in Embassy › City Apps).

## 0.1.26 — 2026-11-25

- Fully decoupled Health from `did:zu` identities: removed `store` and `city` injections and `me`/`city` model sources, pinned OPFS database directories, scratch partitions, and multi-tab channels to the device-scoped slot `device` so Health ID, seca self-service, and inbox sync persist normally even when signed out of `did:zu`, and removed `as unknown` exemptions in `deps.ts`.

## 0.1.25 — 2026-11-24

- Switched `space.ts` to subscribe to `ctx.city.source` instead of wildcard `ctx.store.watch({})`.

## 0.1.24 — 2026-11-24

- Imported `NameService` types from `@pol/names` and the device module map from `@pol/bundle-device/modules`; no behavior change.

## 0.1.23 — 2026-11-24

- Imported language, dictionary, and permission copy from `@pol/locale`; no behavior change.

## 0.1.22 — 2026-11-24

- Imported QR codes and viewfinder components from `@pol/qr`; no behavior change.

## 0.1.21 — 2026-11-24

- Imported Health protocol helpers from `@pol/health-kit/account` and `@pol/health-kit/backend`; no behavior change.

## 0.1.20 — 2026-11-24

- Added desktop-aligned merge rules (rounds 2 & 3), peer-to-peer LAN sync, and unified `"Link Another Device"`: validates foreign SQLite databases prior to merge (`trusted_schema = OFF`, `PRAGMA quick_check`, exact schema/object parity) and rebuilds daily aggregates outside peer-reported ranges; ported LAN sync from desktop (import manifests and digests, export bundles, device IDs, HLC-timestamped sync settings, interactive confirmation for first sync and bulk deletions, signaling encrypted with daily keys derived from the account master key, backend relay + LAN-only ICE candidate WebRTC restricted to one foreground tab per browser), hardened across five rounds of physical-device testing (60s stall timeout during active transfer and 120s awaiting bundle/`done` counting worker progress and buffered-amount drain, reconnect on stall, clean restart on duplicate peer `hello`, full-`hello` gating, and serialized session-open/frame queue); added `"More → Other Devices → LAN Sync"` (sending browser name as peer label) and `"Link Another Device"` (`"This is a new device → Show link code"` vs. `"Already using Health here → Scan link code"` with copyable `ZUHL1:` codes, retiring `SBHL1:`), updated copy, and added tests banning raw technical `"readings"` terminology.

## 0.1.19 — 2026-11-22

- Switched UI plugin tests to `framed` from `@pol/page-testing` (replacing `@pol/ui-layout/testing`) in `devDependencies`; test-only change.

## 0.1.18 — 2026-11-23

- Stripped `set_at` and `set_by` when merging previously unseen sources whose `set_at` lies more than one day in the future (matching desktop `714c46b`, preventing untrusted backups from poisoning future HLC timestamps); updated shared merge fixtures to `714c46b` (case 12).

## 0.1.17 — 2026-11-23

- Implemented deterministic commutative/idempotent database merge rules aligned with the desktop app (`docs/merge-fixes.md` v3: R1–R8, G1–G4, and P1–P4) in preparation for LAN sync:
  - R1: resolves differing rows within the same import deterministically by value (kind, value, end timestamp, timezone, detail, with `NULL` ordered first) rather than swapping back and forth; applies the same deterministic tie-breaking to genotypes and full-text entries while filling missing local full-text.
  - R2: promotes locally pending imports to confirmed when already confirmed on the peer, pulling rows and full-text without wiping local files if the peer lacks them.
  - R3: resolves source name and priority conflicts by highest `(set_at, set_by, priority, name)` where `set_at` is a decimal HLC string no more than 1 day in the future; stamps existing priority-customized sources lacking `set_at` once on open (`PRAGMA user_version = 1`).
  - R4: reports mismatched metrics in bytewise lexicographic order. R5: rebuilds daily aggregates for dates touched by merged corrections.
  - R6: assigns shared files deterministically to the lowest-`uid` import regardless of arrival order and adopts peer files when both sides are `done` and local storage lacks the blob.
  - R7: immediately purges and tombstones manual-entry imports superseded down to zero remaining rows so deleted values never resurrect from peers.
  - R8: stops remapping local spans through peer metric IDs when both sides are already `done`.
  - G1: rejects corrections dated more than 1 day in the future. G3: breaks printed-label-to-metric collisions in favor of the smaller metric code.
  - P1: rejects imports with untrusted `uid`s (future UUIDv7 timestamps, non-lowercase formatting, or non-UUIDs outside lab/manual/room sources); P2: re-verifies blob references at completion before pruning orphan files; P3: deduplicates and sorts requested blobs while restricting waveform pointers to `sha`; P4: includes rejected import and correction counts in merge reports.
- Added the shared desktop merge fixture suite (`test/fixtures/merge/` from `health` `ef08e0d` including `units.json`, verifying fixture parity when sibling repos are present) plus two-device tests for every rule including offline scenarios.

## 0.1.16 — 2026-11-23

- Reloaded the app's in-memory database snapshot before navigating from a completed seca self-service scan to the Body Composition Report so newly captured scans appear immediately without a manual page refresh; added an end-to-end app navigation test covering scan start, result ingest, and report rendering.

## 0.1.15 — 2026-11-22

- Added `"More → Other Devices → Link History"` (`link-log.ts`): records every device-linking ceremony participated in by this device (backend protocol 3.5)—direction (sent vs. received), date, and verification code—as a read-only list without rename or revoke actions (per 2026-11-22 spec). Stored encrypted with `box` as a single scratch value partitioned per Health account (never embedding account IDs in storage keys, excluded from backups, zero network calls): logged on the giver once the relay accepts the payload under the sealed AMK's account and on the receiver once the user confirms storage (ignoring unconfirmed, preempted, or failed attempts without blocking linking). Note copy clarifies that giver entries cannot know whether the peer finished confirming, logging starts with this version, and per-device revocation is not yet supported.

## 0.1.14 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@aztec/sqlite3mc-wasm`, `@huggingface/tokenizers`, `@noble/curves`, `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, `fflate`, `lucide-react`, `onnxruntime-web`, `pdfjs-dist`, and `react` (no lockfile resolution changes).

## 0.1.13 — 2026-11-21

- Fixed broken relative `node_modules` asset paths for the SQLite worker and PDF reader introduced during package relocation that prevented opening local databases in the browser; added a test asserting all resolved asset paths exist on disk.

## 0.1.12 — 2026-11-21

- Rewrote Health in dsh style: headless model (`src/model.ts` exposing `me`/`city` sources plus Health compartment secrets and scratch; `space.ts` refactored into a reactive source), removing `definePage` data pages and `health/reading`; migrated the UI into `src/client/` (`./client` export) from `packages/ui/src/views/health/`. Wired browser side effects (encrypted SQLite worker, backend client, inbox polling, QR scanner sheet, cross-tab database handoff, and Apple Health import progress) lazily inside `apply` (`wire.ts` on first page render), passing pure sources and actions to components, moving browser event listeners into `deps.ts`, converting legacy `.js` helpers to typed `lib/sig.ts`, `lib/clip.ts`, and `lib/site.ts` passing strict root typechecking, and adding composition tests (including plugin unload) plus seven HTML screen snapshots under `test/`.

## 0.1.11 — 2026-11-21

- Updated to Health backend protocol v0.1/v0.2: requests are now signed directly by the standalone Health account inside the Health view rather than the city `did:zu` key, removing `keys` permissions, `health/key`/`health/self`/`health/seca` envelope types, `detach`/`openResult` on `HealthApi`, and the duplicate outer Health ID page.

## 0.1.10 — 2026-11-21

- Declared package record schemas in `src/types.ts` (zumind 0168).

## 0.1.9 — 2026-11-20

- Migrated to `ctx.views` following Pol's slot service rename (packages built against older Pol versions require this update).

## 0.1.8 — 2026-11-20

- Reconnected the Health backend (matching V0.2 endpoints): registers the public key with the backend before displaying the Health ID QR, fetches lab results from the backend inbox instead of city `health/result` records, and wires self-service short codes, seca self-checks, WHOOP, and lab-sheet OCR models to the backend using silent user-signed envelopes (`@pol/app-kit/envelope` with `health/key`, `health/self`, `health/seca`) while verifying staff-signed results against signer DID documents.

## 0.1.7 — 2026-11-20

- Updated the Workshop summary to `"Track health metrics, import Apple Health, and store encrypted on your device"`, dropping mention of host-side photo OCR when unavailable.

## 0.1.6 — 2026-11-20

- Localized user-facing error messages into product language across all supported locales instead of exposing English developer strings or raw record type names.

## 0.1.5 — 2026-11-19

- Expanded the Workshop description covering tracked metrics, entry methods, local encrypted storage, backup, and export across 14 locales (English, Traditional Chinese, Japanese, Korean, Spanish, French, German, Portuguese, Russian, Hindi, Thai, Indonesian, Vietnamese, and Burmese).

## 0.1.4 — 2026-11-19

- Restored the V0.2 Workshop tagline (`"Track and store personal health data encrypted on your device"`) with translations across all supported locales instead of showing Simplified Chinese everywhere.

## 0.1.3 — 2026-11-19

- Preserved continuity for upgraded V0.2 users: reads the user's self-signed `v02/from` record (keyed by legacy V0.2 identity ID) so the Health view opens the existing local V0.2 Health database for that identity (falling back to automatic single-DB or last-active V0.2 identity discovery when absent or ambiguous; read-only, signs nothing).

## 0.1.2 — 2026-11-19

- Mounted the V0.2 Health app on view-capable clients (`packages/ui`): local encrypted SQLite database supporting manual entry, Apple Health import, lab report OCR, body composition, WHOOP, and export, supplied with the user's DID and city, Health compartment secrets (`health/secret` generated on first use to replace V0.2's `box` key) and scratch storage (`health/scratch`), and clinic-delivered `health/result` records tracked locally under `health/received` without signing any public records (exposing the public key only inside the user-presented Health ID QR).
- Existing local V0.2 Health databases open seamlessly in place using legacy site identity keys.

## 0.1.1 — 2026-11-19

- Restored the V0.2 app tile icon and background color (`icon` in manifest).

## 0.1.0

- Initial release: local-only tracking for weight, blood pressure, blood glucose, heart rate, and body temperature, plus a Health ID QR code for clinic desk scanning (pending city clinic result delivery).

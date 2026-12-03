# @pol/app-push

This package manages its own semver independently of other packages.

## 0.1.29 — 2026-11-26

- Test-only: raise setup and teardown hook timeouts for booting and tearing down a host + device pair per test in `push.test.ts` from the default 10s to 60s. CI failed twice within an hour on 2026-11-26 with `Hook timed out in 10000ms` (Verify runs on #41 and #45) on PRs that did not touch this package because two-worker CI runners can take over 10s to boot a host under load.

## 0.1.28 — 2026-11-24

- Replace the three transitional `allUnit` projections in `app-push` with pure incremental fold units `pushAppsUnit` and `pushWatchUnit` (`src/unit.ts`), and add `checkUnit` order-independence unit tests.

## 0.1.27 — 2026-11-24

- Connect the top bar to the shell factory slots `city.bar` and `city.line` (with `PageBar` fallback), remove the custom back-to-desk button and city badge, and update screen snapshots.

## 0.1.26 — 2026-11-24

- Remove the retired `v02` layer from `@layer` declarations.

## 0.1.25 — 2026-11-24

- Remove the deprecated `feed` (podcast subscription) entry from the service name map.

## 0.1.24 — 2026-11-24

- Replace legacy `projections.define` / `value` calls with `projections.register(allUnit(...))` and `settled()` when reading app listings and history.

## 0.1.23 — 2026-11-24

- Register projection units on demand while the Publish page is open to drive refreshes, removing direct `store/batch` listeners.

## 0.1.22 — 2026-11-24

- Add human-readable service labels for `art` (badge artwork generation) and `shot` (webpage screenshot) in app publishing and permission diffs.

## 0.1.21 — 2026-11-24

- Import the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; no behavioral changes.

## 0.1.20 — 2026-11-24

- Import locale helpers, dictionaries, and permission copy from `@pol/locale`; no behavioral changes.

## 0.1.19 — 2026-11-24

- Import manifest helpers and city projections from `@pol/contract/market` and `@pol/contract/city` instead of referencing device kernel code; no behavioral changes.

## 0.1.18 — 2026-11-21

- Update screen snapshots to match the new city status design: "Unsent" and "Sending" badges on records now carry the mini city signpost (`Unsent` in `@pol/ui-kit`).

## 0.1.17 — 2026-11-21

- Rename the app display name from legacy "Yard" to "Garden" across UI copy, descriptions, and comments (per 2026-11-21 maintainer decision).

## 0.1.16 — 2026-11-21

- Pin the clock in `page.test.tsx` to the fixture's `NOW` timestamp so relative labels like "2 days ago" on app rows do not break as wall-clock dates advance; no behavioral changes.

## 0.1.15 — 2026-11-21

- Move Publish-only design classes (category pills, monospace version strings, release status badges) from `apps/web/src/kiln.css` into the `parts` layer at the top of `push.css`, importing `@pol/ui-kit/kiln.css` first in the page.

## 0.1.14 — 2026-11-21

- Include an explicit empty `types` array in the handwritten manifest.

## 0.1.13 — 2026-11-20

- Rewrite Publish in `dsh` style as a dual-sided package (zumind 0160): the model layer in `src/` (`model.ts` types, `push.ts` implementation) exposes a single `push` source and actions `inspect`, `publish`, `release`, and `withdraw` as service `model.push`; the client layer in `src/client/` mounts pure props-driven React components on `main` (key `push`), registers `/push` on `ctx.layout`, and stores in-progress form drafts in the registration `store`. Remove the data-tree page, `ctx.views.register("push.page", …)`, and the `refresh` config option (re-reading locally whenever records change).
- Validate publishing, version bumps, withdrawals, reserved names, and overlong descriptions inside model actions, and perform zero reads until Publish is opened or an action is invoked.
- "Ask only when needed": stop pre-blocking signed-out users in the model. Guests can click "New app", fill out the form, and press Publish; writing delegates to the record store, which emits `store/no-identity` (opening the sign-in / create-identity sheet) and rejects with `auth`, surfacing the reason beneath the form as usual. Sign withdrawal records under the publisher's DID, and return an empty list for "My apps" when signed out.
- Remove the "Apps bundled with Pol" section, its bulk-publish action, and the `catalog` config option: built-in apps are published by the city out of the box and listed directly in Workshop under Pol's name rather than published individually by residents (per 2026-11-20 maintainer decision).
- Ship the client plugin as the `app-push-ui` row in `pol-page` and delete `@pol/ui`'s transitional wrapper (`src/pages/push.ts`, `shell.push`). Move `apps/web/src/push.css` to `src/client/push.css` (imported by the page while shared `kiln.css` remains shell-loaded), and make the version table scroll horizontally on narrow screens instead of overflowing the viewport.
- Intentional UI refinements: add a back-to-desk button on the left of the top bar (since the shell top bar no longer sits above Publish); turn list rows, back navigation, categories, colors, and icons into semantic `<button>` elements; use the UI kit `Menu` for "More"; badge unsent apps as "Unsent"; and announce error rows to screen readers.

## 0.1.12 — 2026-11-20

- Rename Pol's legacy slot service to `views`: update `inject` and call sites to `ctx.views` (freeing `slots` on the root context for `dsh`'s slot registry).

## 0.1.11 — 2026-11-20

- Live-update character counts, handle availability, publish button state, and card preview while typing; turn overlong descriptions red and block publishing instead of silently truncating; add "Edit" on app pages to update name, summary, category, or icon without re-uploading bundle files; localize categories; say "App bundle" instead of raw IDs and CIDs, and describe permissions in plain language; report "Reserved by system" for reserved handles and explain format rules on invalid input; remove the non-interactive "Install" button from preview cards; and label all form inputs for accessibility.

## 0.1.10 — 2026-11-20

- Copy `for` and `desk` from the bundle manifest into `app/listing` on initial publish, carrying forward the previous version's values on subsequent releases.

## 0.1.9 — 2026-11-19

- Reject reserved short names (`RESERVED_NAMES` in `@pol/device`, zumind 0151) on initial publish—both showing "Unavailable" in the form and rejecting in the publish action—while allowing existing apps previously published under reserved names to keep releasing updates.

## 0.1.8 — 2026-11-19

- Localize Publish copy in the viewer's language (`@pol/ui/words`), reusing V0.2 domains where available (matching V0.2 phrasing for "Delisted in this city" and "Only residents of this city can publish") and placing new strings in `pol-push`. Format relative times, file sizes, and read/write/sign lists via `fmt` (locale-aware conjunctions), including inside signature confirmation prompts.

## 0.1.7 — 2026-11-19

- Add the row of 24 city illustrations from V0.2 to the icon picker; selecting an illustration uses its own background palette and ignores the manual color picker above.

## 0.1.6 — 2026-11-18

- Automatically re-read and re-render when city records change locally.

## 0.1.5 — 2026-11-18

- Stop showing kernel confirmation prompts for app publishing and withdrawal on standard Pol devices (zumind 0142 rev.), while keeping the registered confirmation copy for device profiles that still require confirmation on those record types.

## 0.1.4 — 2026-11-18

- Point "View in Workshop" to `/workshop/app/<ID>` and set `about.home` to `/push`.

## 0.1.3 — 2026-11-18

- Add an "Apps bundled with Pol" section listing unpublished or updated apps from the page catalog so they can be published individually or all at once through the same publish action and confirmation flow (`catalog` config option).

## 0.1.2 — 2026-11-18

- Add `about` metadata (name, one-line summary, version, and home path).

## 0.1.1 — 2026-11-18

- Register confirmation copy for `app/listing` and `app/withdrawal` (zumind 0137) instead of passing `prompt` per write; requires `@pol/device` 0.2.1.

## 0.1.0 — 2026-11-18

- Initial release of "Publish" (zumind 0133, 0135): My Apps, New App (pick a bundle file first to extract required services and record types from code alongside a live Workshop card preview), App Detail (version history, View in Workshop, Release New Version, Withdraw / Republish), and Release New Version (highlighting services and record types added since the prior release), signing publishes and withdrawals through kernel confirmation prompts per `apps/web/design/push-ui.html`.

# @pol/app-passport

This package manages its own semver independently of other packages. Changes prior to 0.1.0 are treated as 0.0.x and are not backfilled individually.

## 0.1.41 — 2026-11-26

- Opened the passport directly to its inner pages for signed-out visitors on narrow mobile screens — landing on the pending invite page when an invite is held or the "Welcome" holder page otherwise — instead of pausing on the closed cover first.

## 0.1.40 — 2026-11-26

- Taught Passport's QR scanner to recognize new-device sign-in QR codes (`/.well-known/zu-relay/<room>#<pubkey>` and camera-redirected `/link?room=…` URLs), automatically closing the sheet and navigating to the "Link new device" confirmation page instead of falsely reporting "Invalid code".

## 0.1.39 — 2026-11-26

- Fixed paste-row wrapping and button styling regressions in the QR scanner portal sheet after global `.v02` styles were removed, adopting `@pol/ui-kit` `Button`, `Sheet` error slots, and self-contained `.pf-scan-*` styles.

## 0.1.38 — 2026-11-25

- Streamlined city admission and invite redemption: open-admission joins and invite claims trigger `sync.now` immediately to pull governance chain records, manual-admission cities reuse already-loaded `town` state instead of replaying redundant `readCity` reads, and visitor page buttons are unified as "Register / Sign in".

## 0.1.37 — 2026-11-25

- Persisted held pending invites (`held`) across same-tab reloads via `sessionStorage` (`pol.passport.held`), fixing lost invites when new users open an invite link and reload during identity creation or sign-in; exposed `heldInvite`, `claimHeld`, and `admission` on `ctx.passport` for one-step invite redemption and admission-mode branching in the onboarding flow.
- Skipped pointless 3-second polling delays on uninvited applications to manual-admission cities, added an optional self-introduction field (`note`) to `city/role` application records and the passport visitor visa page, added a "Sign in to existing account" link on the visitor visa page, and prompted users inside embedded app WebViews (such as WeChat) to open in their system browser.

## 0.1.36 — 2026-11-25

- Wired the shell `city.switcher` app switcher into the top-left of the Passport top bar (retaining the back button as a shell-less fallback).

## 0.1.35 — 2026-11-24

- Updated comments in `browser.ts`: the QR viewfinder now lives in `@pol/qr`, removing the stale `for now` note.

## 0.1.34 — 2026-11-24

- Narrowed and replaced the full-store `allUnit` listener in `app-passport` with the pure incremental fold unit `passportBookletUnit` (subscribing only to the 5 record types relevant to Passport), adding `checkUnit` order-independence unit tests.

## 0.1.33 — 2026-11-24

- Removed module-level `domain()` calls from `booklet.tsx` and `sheets.tsx`, injecting translation domains from client plugin `apply` via `PassportFace.words` instead.

## 0.1.32 — 2026-11-24

- Resolved all Biome React rule suppressions (completed hook dependency arrays, removed array-index keys, eliminated nested component/hook definitions); UI and behavior unchanged.

## 0.1.31 — 2026-11-24

- Driven booklet refreshes via local projection units and `keys/loaded`, removing direct `store.watch` listeners.

## 0.1.30 — 2026-11-24

- Switched to importing the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.29 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.28 — 2026-11-24

- Switched QR scanner imports to `@pol/qr`; behavior unchanged.

## 0.1.27 — 2026-11-24

- Imported `passportAt` from `@pol/contract/routes`, removing `@pol/ui-layout` code imports; behavior unchanged.

## 0.1.26 — 2026-11-24

- Imported city card constants and `readCity` from `@pol/contract/city`, removing device kernel imports; behavior unchanged.

## 0.1.25 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`), added to `devDependencies`; test-only change.

## 0.1.24 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@pol/ui-kit` and `react` (manifest-only cleanup; resolved packages unchanged).
- Temporarily disabled Biome's auto-enabled React rules for this package in `biome.json` (2 pre-existing hook dependency and index-key findings) so they can be fixed and re-enabled incrementally.

## 0.1.23 — 2026-11-21

- Registered Passport routes directly from its UI plugin (`ctx.layout.page`, key `app-passport`): `/passport` and subpaths (`/passport/visit/<city>`, `/passport/join/<city>#<code>`), keeping the tab title "Passport". When a URL carries an invite, the UI plugin hands it once to `ctx.passport.joinWith` while rendering nothing during handoff and replaces the URL with `/passport` so browser Back will not re-submit it. Previously the React layer (`pages/index.tsx` in `@pol/ui`) handled this via an untyped cast to `passport`; the UI plugin now `inject`s typed `Passport`, and unloading the plugin removes the routes cleanly. Added route, single-handoff, and unload tests (`test/client.test.tsx`).

## 0.1.22 — 2026-11-21

- Clipped the right end of the "Long-term" timeline bar on visa pages at the page border so it no longer overflows past the edge of the sheet (walkthrough S12).
- Imported `@pol/ui-kit/kiln.css` so Passport renders Workshop-designed `.btn` buttons.

## 0.1.20 — 2026-11-21

- Imported the QR viewfinder from `@pol/ui/qr` (replacing `@pol/ui/v02/ui`).

## 0.1.19 — 2026-11-21

- Adopted "ask only when needed" for identity prompts: claiming an invite, applying to join (`claim` and `ask` on the model), and applying from the city sheet via `ctx.passport.ask()` no longer silently abort when signed out — instead they pass the record write to the store, which emits `store/no-identity` to prompt the user before rejecting with `auth`, surfacing that rejection on the city's visa page and failing `ctx.passport.ask()` with it. Signed-out booklet rendering is unchanged ("Create identity" on visa pages), and presenting an identity code (`code`, which signs without writing to the store) still reports "No identity".

## 0.1.18 — 2026-11-21

- Removed recognition of Friends QR codes (`pol:meet:`) and the "This is a Friends code; scan it in Friends" message after Friends was retired on 2026-11-21 (zumind 0167); such codes now return the standard unrecognized-code error, while "Encounter" continues verifying identity codes without reading Friends records.
- Moved cover emblem `zuzalu-emblem.png` from `packages/ui/src/views/passport/` into `src/client/` and updated `passport.css` to reference it locally (asset unchanged; license review pending maintainer confirmation).

## 0.1.17 — 2026-11-21

- Rewrote in the dsh style (P3 "Passport"). Object layer exposes `model.passport` (`src/model.ts`) with two sources — the booklet (holder, ordered city pages, and past page count, re-reading local storage only on record/identity/known-city changes while preserving reference identity for unchanged slices) and the target page to turn to (held until acknowledged after receiving an invite) — plus five actions (`code`, `claim`, `ask`, `take`, `turned`), replacing imperative `holder()`, `pages()`, `now()`, and destructive `turnTo()` reads.
- Rendered the booklet from its own UI plugin `@pol/app-passport/client` (`src/client/`), registered in `main` under key `app-passport`; migrated presentation, encounter, and scanner sheets to `@pol/ui-kit` `Sheet` and sigils/QR codes to `Sigil` and `Qr`; isolated viewport measurement, arrow-key navigation, tab-strip wheel scrolling, reduced-motion checks, and camera viewfinder inside `browser.ts`; and moved the page-turn engine `book.ts` into this package scoped to the booklet container with `onOpen`. Every screen's HTML matches pre-migration snapshots character for character (`test/screens/`).
- Deleted the `passport.page` data-tree fallback, its standalone commemorative stamps module (`badges.ts`), and the handwritten DOM scanner sheet (`scan.ts`), and removed `slots` from the manifest.

## 0.1.16 — 2026-11-20

- Renamed pol's legacy slot service to `views`: updated `inject` and call sites to `ctx.views` (freeing root `slots` for dsh's slot registry).

## 0.1.15 — 2026-11-20

- Ordered active resident cities in the booklet (`inBooklet`) so the city hosted by the current site comes first right after the ribbon bookmark, keeping remaining cities in their existing order.

## 0.1.14 — 2026-11-20

- Added `ctx.passport.leave(city)` to leave a resident city (signing a self-departure record), and ensured every city remembered by the browser, inhabited by the user, or awaiting admission gets its own passport page (zumind 0157).

## 0.1.13 — 2026-11-20

- Passed a typed `api` to the new pol-shipped Passport view (`ctx.slots.show("passport", …)`): one page per city showing the holder's short name in that city (`garden/name`) and residency start date, keeping departed cities at the front with their departure date, while falling back to `passport.page` when no React layer is mounted (commemorative stamps omitted from the new view).

## 0.1.12 — 2026-11-20

- Added accessible screen-reader labels ("Page n") to passport page-turn indicator dots.

## 0.1.11 — 2026-11-20

- Removed the permanently empty "Residency Credential" page since pol has no residency program records.

## 0.1.10 — 2026-11-20

- Shown "Pending admission" with explanatory copy on the visa page after submitting an application (blocking duplicate submissions while pending), displayed the inviter's name when opening an invite link (or "Already a resident of this city" for current residents), displayed the city bio on visitor visas, hid raw DID strings beneath the holder's name, added accessible labels to icon buttons, and exposed `standing()` and `ask()` for the city sheet.

## 0.1.9 — 2026-11-20

- Hid the commemorative stamp count when zero, removed input-like border styling from the stamp row, and demoted "Identity Code" to a secondary button so "Present Visa" remains the sole primary CTA on screen.

## 0.1.8 — 2026-11-19

- Displayed the user's name on the holder page (from their profile card or legacy V0.2 carried card, matching V0.2 Passport), falling back to "Bearer" when unnamed.

## 0.1.7 — 2026-11-19

- Localized Passport copy into the viewer's language (`@pol/ui/words`): reused the V0.2 `passport` domain (aligning copy to "Export badge", "No residency programs in this city yet", and "Back to desk"), placed new strings in `pol-passport`, formatted stamp dates and counts via `fmt`, and localized the fallback name for unnamed cities ("This city").

## 0.1.6 — 2026-11-19

- Derived commemorative stamps directly from city `ev/*` records on read without storing separate claim records (`badgesOf` in `badges.ts`, matching `hostsOf` and `checkedIn` in `@pol/app-kit`): an unrevoked host check-in (`ev/seen` signed by an active host) for an event on the city calendar (curated or hosted by a curator/coordinator) counts as one stamp, since the host's check-in is already the authoritative proof.
- Added a "Stamps n" flip trigger on the front of each visa page opening a V0.2-style stamp album on the reverse (one postmark stamp per event with city name, event title, date, and sequential `No.01` numbering, plus total count on the holder page; custom artwork is omitted where pages do not render images, and "Export credential" explains that city-signed export is not yet supported).
- Shown "No residency credentials yet" on the "Residency Credential" page.

## 0.1.5 — 2026-11-19

- Implemented universal verification (`checkCode` in `check.ts`) requiring neither an identity nor residency in the target city: verifies the `pol/passport` header and payload, checks the cryptographic signature against the signer's DID document (`ctx.store.verify`), enforces a 90-second freshness window (allowing at most 60 seconds of forward clock skew), and checks resident/coordinator standing against locally available chain records for presented visas — reporting "Could not verify" rather than "Not a resident" when the local host lacks that city's chain.
- Exposed the "Identity Code" verification page (paste, verify, scan) even when signed out.
- Opened the "Encounter" sheet (upper half of V0.2's Encounter view) upon verifying a code, displaying their sigil, freshness, and presented city/standing; recognized identity codes in the QR scanner while guiding event tickets ("Have the host scan this code") and Friends codes appropriately.

## 0.1.4 — 2026-11-19

- Accepted invites via links and QR scans in addition to pasting: `readInvitation` parses `/join/<city>#<cid>.<hex>` (full URLs, path + hash, QR payloads, or bare pasted tokens) and recognizes legacy V0.2 invite links (`/join/<16-chars>#<seed>`, `/passport/join/…`) with a clear notice that V0.2 city IDs and keys cannot be converted.
- Added shell entry point `ctx.passport.joinWith(code)`: parks the invite unsigned on that city's visa page ("Pending visa") and turns the booklet there so signing happens only when the user taps "Claim visa" (or shows "Create identity" / "Sign in to existing account" when signed out).
- Wired "Scan invite code" and top-bar "Scan" to V0.2's scanner sheet with camera viewfinder and paste support.
- Populated passport city pages from the current city, every city where the user has signed an application, and any city targeted by a held invite.

## 0.1.3 — 2026-11-19

- Added `.net` to "Apply to join" since it awaits city acknowledgment, disabling it offline with the label "Apply to join · Requires internet".

## 0.1.2 — 2026-11-18

- Updated "Back to home", "Create identity", and "Sign in to existing account" links to path-based URLs, and set `about.home` to `/passport`.

## 0.1.1 — 2026-11-18

- Added `about` metadata (name, one-line summary, version, and home path).

## 0.1.0 — 2026-11-18

- Initial standalone release of Passport: carries forward V0.2's passport booklet (holder page, per-city visa pages, and identity code page) with visas derived from city chains and verifiable `pol/passport` QR identity codes.

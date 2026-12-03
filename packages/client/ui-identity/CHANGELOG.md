# @pol/ui-identity

This package manages its own semver independently of other packages.

## 0.1.41 — 2026-11-26

- Align with the one-account-one-Pod and multi-city isolation model:
  - `Held` persists the account's initial sync anchor `homeCity` and per-city profile buckets `profiles`; new-device QR authorization (`giver` / `receiver`) and recovery-key sign-in carry or anchor `homeCity` accordingly.
  - Signed-out visitors now use per-city read-only public caches (`pol-records:pub:<city>`, `pol-files:pub:<city>`) with purely in-memory, zero-disk personal state (`appsKey: ""`, `placesKey: ""`), so newly registered or newly signed-in accounts never inherit residual visitor state.
  - `purgeAccountStorage` delegates to `@pol/contract/pod` to disconnect the DID's disk directory handle store `pod-fs:<did>` before clearing in-browser `:did` databases (without deleting OS disk files or touching the standalone `health` database); added `BroadcastChannel("pol:account")` to keep account switches aligned across tabs automatically.

## 0.1.40 — 2026-11-26

- Fix end-to-end browser QR sign-in issues:
  - Added `normalizeLoginCode` and `uiIdentity.giveCode`: accepts `/link?room=…#<public-key>` URLs redirected from mobile cameras, and supports forwarding a new-device sign-in code from other QR scanners (such as Passport "Scan") directly to the `/give` confirmation page (signed-out devices are prompted to sign in first rather than silently redirecting to the desk).
  - Added a paste input for new-device sign-in links on `/give`, allowing standalone home-screen apps without an address bar or browsers without camera permission to authorize by pasting.
  - `/link` displays a prompt to open in the system browser when opened inside an embedded WebView such as WeChat; on the receiving device, directory verification network errors restore the retryable "Matches, sign in" state, and rejected verifications offer a "Regenerate" button.

## 0.1.39 — 2026-11-26

- Removed `.id-cam .cam-*` viewfinder styles duplicated from `@pol/qr`; removed dependencies on `.v02` / `.v2page` button classes from the "Me" sheet and recovery-key verification sheet in favor of self-contained styles.

## 0.1.38 — 2026-11-25

- Switched public city record and file stores in signed-out visitor mode (`accountScope`) to persistent storage (`pol-records:visitor`, `pol-files:visitor`, while keeping the personal draft store `pol-data` in memory) so visitors also get an instant local-first experience across reloads and offline browsing; `askWhenNeeded` clears gesture timestamps left by navigation clicks on route changes to prevent background requests on freshly opened plugin pages from triggering a spurious sign-in sheet.

## 0.1.37 — 2026-11-25

- Eliminated flicker and reload jank during the transition from "Create" to "Recovery Key":
  - Whether signing up as a visitor or adding another account while signed in (`?add=1`), `/new` → `/new/key` → `/new/join` → `/new/done` runs entirely in memory without page reloads (when adding an account, the city join request is signed and delivered directly to the host), and exiting the wizard uses `history.replaceState` plus a single quiet reload to eliminate the double flash of rendering the destination page before reloading.
  - `arrive()` synchronously sets `ready.key = true` when an unsaved-key identity is already in memory (eliminating a zero-height blank frame), `KeyPage` computes its title and wizard state synchronously via `usePanelInfo` (eliminating the "Recovery Key → Register" title jump), `still()` tracks both route and params to prevent async races between `replace` and `move`, and `/new` auto-redirects with `replace` to prevent back-button loops.
  - `<Making>` removes the duplicate progress bar overlapping `<Stages>` and row bounce animations, pins the initial identity snapshot in `Form`, and stably caches the recovery sheet QR image by content fields.

## 0.1.36 — 2026-11-25

- Unified site-wide "Register / Sign in" natural-language copy and the reload-free city onboarding wizard:
  - `/receive` displays saved local accounts, QR sign-in, and recovery-key sign-in flat on one page alongside a "Create new account" link, with `/receive/ways` redirecting into it; restricted-action sheets and wizard titles are unified as "Sign in / Register".
  - Fixed visual flicker while choosing a name on `/new`: pinned the four-segment progress bar steps and preview avatar seed, immediately allowed previously verified names when editing backward, showed a steady "Checking…" hint during verification, and removed the continuous shimmer animation on the progress bar.
  - Removed the mid-flow `location.reload()` when a visitor enters `/new/key` after creating an account (deferring persistent store mounting until leaving the wizard for the desk), removed stacked double progress bars on identity pages, and streamlined recovery-key backup into a two-step "Save key → Verify" flow (retaining password-manager-first ordering and in-page back navigation from the top bar).

## 0.1.35 — 2026-11-25

- Restored the top-bar back button (`goBack` on `city.bar`) across identity pages; in-page sub-steps on `/new/key` and `/recover` (save → learn, verify → save, confirm identity → input) step back via the top-bar back button.
- Restored the ordering of the two recovery-key backup methods with "Password manager" first and selected by default, followed by "Recovery sheet image" (`/new/key`, `/recover`, verification sheet, Settings › Identity › Recovery Key, and confirmation screens) to prioritize security hygiene; updated screen snapshots accordingly.

## 0.1.34 — 2026-11-25

- Improved the end-to-end registration, recovery, and city onboarding flow for new and returning users:
  - The join page (`/new/join`) automatically detects pending local city invitations (showing the inviter with a one-tap "Accept invite & join now" action) and the city's admission mode (open admission vs. manual review with an optional bio, automatically disabled offline with a connectivity hint); after receiving an identity via QR or recovering via key on a signed-in device, pending invitations automatically route to `/passport` for redemption while preserving and restoring deep-link return URLs (`pol:return-to`) via `sessionStorage`.
  - Recovery-key storage, verification, and account recovery defaulted to the mobile-gallery-friendly "Recovery sheet image", adding a long-press save hint and an "I've saved it" shortcut; password-manager verification removed the "Paste" shortcut to prevent fake saves and displays the exact saved username (`@handle` or `name · did`).
  - New-identity input automatically lowercases text and replaces the technical term "handle" with "name"; embedded WebViews such as WeChat show a prompt to open in the system browser (Safari / Chrome); wired `readKeys` into the V0.2 upgrade `keep` step.

## 0.1.33 — 2026-11-25

- Persisted the signed-out visitor app roster under the device-local key `pol.apps:device` (automatically inherited on first identity creation or sign-in when the account has no roster yet, while preserving the device roster); added the device-scoped data prefix `pol-data:device` and a one-time `migrateHealthToDevice` migration that losslessly moves existing `pol-data:<did>:health` keys, scratch data, and OPFS directories into device-scoped Health storage, so removing a `did:zu` account no longer deletes Health data.

## 0.1.32 — 2026-11-24

- Removed the retired `v02` layer from `@layer` declarations.

## 0.1.31 — 2026-11-24

- Added a one-shot `pol:quiet-boot` quiet restart flag (`./start`), written before store-switching reloads on account switch, sign-out, and new identity creation to skip the splash landing animation.

## 0.1.30 — 2026-11-24

- Focused the current account card via `onOpenAutoFocus` when opening the avatar sheet instead of focusing "Switch" or the red "Sign out" button.
- Switched keyring `used` timestamps to be monotonically increasing to prevent unstable ordering when saving or switching accounts within the same millisecond.

## 0.1.29 — 2026-11-24

- Added multi-account coexistence, one-tap sign-out back to a fresh visitor view, and local account removal without re-entering the recovery key:
  - Refactored the keyring (`keys.ts`) to store multiple accounts under `account:<did>` with `"current"` pointing to the active account, automatically migrating the legacy single-slot `"me"` entry and global `pol.apps`/`pol.places` on first boot (`./start`).
  - Separated "Sign out" from "Remove account from this device": "Sign out" (avatar sheet and Settings › Identity) clears only the active account pointer to return to a clean visitor view while keeping keys and recovery-key copies in the local account list without asking for the recovery key; "Remove account from this device…" (Settings › Identity and the sign-in account list) uses a two-click in-page confirmation to remove accounts that already confirmed a recovery key or signed in via QR and purges that `did`'s local stores without re-entering the recovery key, while prompting accounts that never saved their recovery key to back it up first or confirm removal anyway.
  - Added an add-account page (`/receive/add`), multi-account switching and adding in the avatar sheet, and one-tap account sign-in on `/receive` when local accounts exist; creating, QR-linking, or recovering a second account while signed in appends it to the keyring and switches into its isolated workspace without overwriting the previous account.

## 0.1.28 — 2026-11-24

- Removed unused `ReactNode` type import.

## 0.1.27 — 2026-11-24

- Reused the `hall.section` declaration from `SlotMap` and removed `ctx.slots as unknown` casts.

## 0.1.26 — 2026-11-24

- Imported `NameService` types from `@pol/names` and the device module map from `@pol/bundle-device/modules`; no behavior change.

## 0.1.25 — 2026-11-24

- Imported language, dictionary, and permission copy from `@pol/locale`; no behavior change.

## 0.1.24 — 2026-11-24

- Imported QR code and sigil components from `@pol/qr` and `@pol/ui-kit/tree`; no behavior change.

## 0.1.23 — 2026-11-24

- Imported pure helpers from `@pol/contract/routes` and `@pol/ui/helpers`, calling `listOld`/`oldApps` via `ctx.upgrade` instead of referencing `@pol/ui-layout` or `@pol/upgrade` code directly; no behavior change.

## 0.1.22 — 2026-11-24

- Imported `shortName`, `identityOf`, and `appId` from `@pol/contract` instead of referencing device kernel internals; no behavior change.

## 0.1.21 — 2026-11-23

- Fixed a page-reload race where the `UiIdentityService` constructor called `upgrading.resume()` before `keys.load()` unlocked `ctx.keys`, causing `upgrade/steps` to be treated as belonging to another identity, cleared, and kicking legacy-key users back to "Enter legacy recovery key": moved `upgrading.resume()` into `[Service.init]()` after `ctx.keys.load()`.

## 0.1.20 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`) in `devDependencies`; test-only change.

## 0.1.19 — 2026-11-22

- Imported QR geometry helpers from `@pol/contract/view` (previously in the device kernel); no behavior change.

## 0.1.18 — 2026-11-22

- On the "Welcome back" screen's current-city row: residents get a checkmark; visitors simply show "Visitor" without a checkmark.

## 0.1.17 — 2026-11-22

- Redesigned new-account registration and sign-in to match the upgrade flow (per the 2026-11-22 design spec): "Sign in" asks a single question up front with equal-width "Create identity" and "I already have an identity" buttons while demoting the legacy recovery-key option to a small footer link; "I already have an identity" (`/receive/ways`) shows two cards with QR scan first and badged "Fastest"; new identity creation runs in four stages (Name · Create · Recovery Key · Join City) under a segmented progress bar, rendering the live identity card as the name is typed and checking off key, DID, and name row by row during creation (`progress` on `make`), followed after the recovery key by "Apply to join this city" (`/new/join` via Passport's `ask`, with an option to browse first) and "Welcome" (`/new/done`); QR sign-in displays the identity card during numeric verification before landing on "Welcome back"; recovery-key sign-in presents both retrieval methods side by side, shows the target identity card and explains that other devices will be signed out, restores step by step, and finishes at "Welcome back" (`recover.find`). Shared flow components live in `client/journey.tsx`.

## 0.1.16 — 2026-11-22

- Rebuilt recovery-key backup per the 2026-11-22 design spec (assuming browser password-save prompts are unreliable, offering image backup as a second option, and encouraging password-manager copy via UX hierarchy rather than preachy copy): stopped relying on the browser's native "Save password?" prompt (which never fires in incognito, stops firing after dismissals, stays silent if already saved, and gives the page zero feedback). Two equal-sized side-by-side paths: **Password manager** comes first and is selected by default, showing the key in large type, "Copy key", and three rows guiding what to enter for website, username (handle · DID), and password, enabling "I've saved it" only after copying; **Recovery sheet image** renders a local PNG (`client/sheet.ts`, `OffscreenCanvas`) with city name, date, website, QR code (`zu-recovery:<DID>#<recovery-key>`, `sheetText`/`readSheet` in `recovery.ts`), account, four-character key groups, and warning copy, invoking the system share sheet (Save Image) on mobile or downloading on desktop. Next comes "Confirm it's saved" with the same two options defaulting to whichever was used: autofill or paste from the password manager, or pick the image to decode its QR code locally, explicitly reporting if an old key was entered or if the image belongs to another identity. The completion screen says simply "You can get this key back." Shared components (`client/keeping.tsx`) power new-identity setup, post-upgrade new key backup (`client/key.tsx`), Settings › Recovery Key (`section.tsx`: status and last-verified date, masked key by default, and two equal-sized cards with password manager primary), periodic verification sheets, and "Forgot key?" (`verify.tsx`); recovery-key sign-in can also pick a recovery sheet image directly to fill both account and key (`recover.tsx`). Simplified the desk reminder card to a single sentence plus "Save recovery key" opening the same flow, added `checked` (last-verified timestamp) to `Person`, and removed `KeyForm` along with its browser-prompt hint.

## 0.1.15 — 2026-11-21

- Added three-screen safekeeping reminders when saving a recovery key (per 2026-11-21 UX review): an intro screen listing three rules—save in a password manager, never share with anyone (support will never ask for it), and never screenshot or store it in chat; after saving and verifying, an added "Recovery key saved" screen reiterates safekeeping rules (keep only in your own password manager, never hand it over, and expect occasional verification checks) and exits only when pressing "Done". When arriving from the V0.2 upgrade flow (for a newly created `did:zu`), uses dedicated upgrade copy: "Your new recovery key" and "Your old recovery key is retired: stop using the key from the previous version and use this new recovery key if you switch or lose devices", keeping "new" in headings and prompting during confirmation to "Autofill the entry you just saved from your password manager (the account starting with did:zu)" since the legacy entry may still sit alongside it. Entering a legacy recovery key (`sibian-key-1:` or a person-os backup code) explicitly reports "This is your old recovery key and is no longer used. Please enter the new one (starting with p256)." New identity signing keys continue to be derived deterministically from the legacy key.

## 0.1.14 — 2026-11-21

- Clicking "Save to password manager" stays on the current step without advancing or stealing focus (fixing Chrome's "Save password?" bubble collapsing into the address-bar key icon whenever the view changes or an input takes focus, which previously hid the prompt until the user typed the key back in). All four entry points (new identity, desk card, settings, and "Forgot key?") stay put and display: "Click 'Save' in your browser's 'Save password' prompt. Didn't appear? Incognito windows cannot save passwords—copy the key and save it manually in your password manager." (Chrome silently drops `CredentialManagerImpl::Store` when `IsSavingAndFillingEnabled` is false off the record); the user then clicks "Next" or "Saved, verify now" manually.

## 0.1.13 — 2026-11-21

- Rebuilt periodic recovery-key verification after Signal's backup-key reminders (`VerifyBackupKeyReminderSchedule`, `buildVerifyBackupKeyMegaphone`, and `VerifyBackupPinScreen` in Signal-Android): two weeks after saving the recovery key on the originating device, and every six months (183 days) thereafter, a quiet card appears on the desk (bottom edge on mobile, bottom-right on desktop) reading "Verify your recovery key" / "We occasionally ask you to verify it so you know you can still find it." with "Verify" and "Snooze". "Snooze" is offered once for one week with a toast "We'll ask again in a week." "Verify" opens a UI-kit sheet ("Enter your recovery key" / "Autofill from your password manager, or paste.") showing whose key it is (city handle `zu://…`, or site profile URL `…/@name` when no handle exists); autofilling or pasting the full matching string auto-completes with a toast "Recovery key verified. Keep it safe.", while mismatches show "Incorrect recovery key". "Forgot key?" reveals the locally retained copy on the spot to copy, save to a password manager, and re-verify (`client/verify.tsx`). Fixed the save-recovery-key card so it only renders before initial save and no longer exposes both button groups at once due to grid display overriding `hidden`.
- Handles: when a city issues handles (`domain` in `garden`), `Person` exposes `handle`; the device holding the recovery key signs `zu://<handle>` into the first slot of `alsoKnownAs` in the user's DID document, re-signing on name changes to replace the old handle for this city while preserving handles from other cities after it (`handle.ts`, `specs/map.md`).
- Password manager entries use `"handle · DID"` as the username (`"name · DID"` when there is no handle, or bare `DID` when neither exists) so accounts stay human-recognizable and recoverable across renames just like V0.2 (`username` in `remember.tsx`); recovery-key sign-in accepts all of these formats as well as `zu://` and `@`-prefixed inputs (`accountOf` in `recover.ts`).

## 0.1.12 — 2026-11-21

- Retained the recovery key on the originating device where the identity was created (since users frequently forget recovery keys): after verifying autofill from a password manager, the local copy is kept rather than deleted, introducing the `kept` recovery-key state (backed up and retained locally). Settings › Recovery Key can reveal, re-save, and re-verify it anytime. Two weeks after verification and every six months thereafter, the desk card switches to "Confirm recovery key" (`nextCheck` in `recovery.ts`), snoozing for a week on "Later" and offering "Can't find recovery key?" to reveal and save the local copy. Signing out from the device wipes this local copy, so sign-out requires having verified the key within the past 10 minutes or prompts "Verify recovery key" first. Devices that already deleted their local copy remain in `"saved"` state without reminders.
- Fixed "Save to password manager" to reliably trigger browser save prompts in both Chrome and Safari: previously the form submission on the new-identity page was intercepted and went nowhere silently in Chrome and Safari while only Settings triggered Chrome. All three surfaces (new identity, desk card, and settings) now share `client/remember.tsx`: browsers with Credential Management (Chrome, Edge) call `navigator.credentials.store`, while others (Safari, Firefox) submit the real form from the user's click into a hidden `about:blank` iframe owned by the form without navigating the page or sending any network request (keys never leave the device). The username is the DID and neither field is `readonly`.

## 0.1.11 — 2026-11-21

- Added `login()` to `uiIdentity` to navigate to the sign-in page (`/receive`, with new-identity creation in its footer) for the desk's "Sign in" button when signed out.

## 0.1.10 — 2026-11-21

- Renamed the "Yard" app to "Garden" across UI copy, descriptions, and comments.

## 0.1.9 — 2026-11-21

- Placed button resets inside the save-recovery-key card into `@layer base` so `.btn` in UI-kit's `kiln.css` (`@layer parts`) overrides them again, restoring the thin border and font size on both card buttons (previously unlayered rules overrode `.btn`).
- Placed save-recovery-key card rules unlayered at the top of `identity.css` matching their original shell stylesheet specificity so `.save-remind p` continues to override `.id-warn` color while equal-specificity rules later in the package still win.
- Moved save-recovery-key card styles (`save-card.tsx`, `.save-remind*`) into `@layer parts` at the end of `client/identity.css` (originally in `apps/web/desk.css` and staged in `@pol/ui-desk` during the stylesheet migration); updated full-viewport layout references to point to `page-bar.css` in `@pol/ui-kit`.
- Imported the viewfinder and QR helpers from `@pol/ui/qr` (replacing `@pol/ui/v02/ui`), deleted the local `v02-ui.d.ts` shim (types now live in `@pol/ui`), imported `SITE_NAME` city naming rules from `@pol/app-kit` (`views/garden.ts` in `app-kit` was removed), and updated locale bundle paths in tests.

## 0.1.5 — 2026-11-21

- Signing out from the device navigates back to `/` and reloads the page so signing keys in the kernel, decrypted personal data, apps, and roles do not linger in memory—leaving a clean visitor desk for the next person on a shared device (audit M7: previously sign-out only deleted stored keys and required a manual refresh). Added a composition test verifying no keys remain, navigation returns to `/`, and the page reloads.
- Signing in via "Link new device": added a composition test verifying standard hooks (`useMe`, `useApps`) update reactively without a reload once keys arrive (audit M6: keys load directly into the kernel and emit `keys/loaded`).
- Creating a new identity opened on demand from another page (via ask-when-needed when attempting a signed write) returns to that originating page after saving the recovery key instead of dropping onto the desk; flows started from sign-in or recovery still land on the desk.
- Verified keyboard focus moves inside the "Me" sheet on open (UI-kit `Sheet`, covered by test).

## 0.1.4 — 2026-11-21

- Rewrote all identity pages in dsh-style React (P2 "Identity", zumind 0160) with no behavior change. The headless service `uiIdentity` (`src/`, zero React imports) owns keys (`keys.ts`) and four reactive models exposing sources and actions: current person and recovery-key location (`person.ts`, formerly `settings-api.ts`; exposes only DID, name, public key, and recovery-key state—never signing keys), identity creation (`create.ts`: checks city handle availability, creates identity, registers in PLC directory, claims name, and waits for city confirmation; creates nothing and leaves no half-created identity if the city or directory is unreachable), cross-device link receive and give (`link.ts`: new-device code and countdown, 6-digit verification code, rejects mismatches or directory discrepancies, prompts city and URL before single-button handoff), and recovery-key sign-in (`recover.ts`: validates input before rotating into a fresh local signing key and revoking keys on other devices). Pure logic in `recovery.ts`, `link-check.ts`, `keeper.ts`, and `wire.ts` is unchanged: confirmation accepts only the complete recovery key, and sign-out is blocked when the recovery key exists only on this device.
- UI plugin (`src/client/`, module `@pol/ui-identity/client`): eight props-only page components (`/new`, `/new/key`, `/receive`, `/receive/scan`, `/recover`, `/give`, `/link`, `/login`) registered under their existing keys and routes (`shell.new`, etc.); each visit starts on navigation enter and tears down on leave (stopping code polling and `/login` opener listeners), keeping multi-step wizard state per visit so refresh and back restart cleanly as before. Clipboard, legacy viewfinder, password manager, home-screen title, `/login` opener/`postMessage`, and persistent-storage requests live inside `apply`. Top bars and divider lines render via `ui-city` factory slots `city.bar` and `city.line` (`renderFactorySlot` with city badge, falling back to UI-kit `PageBar` when `ui-city` is absent). The "Me" sheet uses UI-kit `Sheet` in `shell.overlay`, opened from the desk avatar via `ctx.uiIdentity.openMe()`. The save-recovery-key reminder card mounts in `shell.overlay` (desk-only) rather than inside `ui-desk`. Routing legacy users without a V0.3 identity from the desk to the upgrade flow now runs here (`toUpgrade()`, desk-only, idempotent across duplicate checks), removing the transitional hook in `ui-desk` along with legacy `meSheet` and `saveRemind`. Moved Settings › Identity from `@pol/ui` into `hall.section` (`id: identity`, order 0, same host props), switched QR rendering to UI-kit `Qr`, and unified locale registration for ask-when-needed and unregistered-identity sheets under `pol-identity`. Network-dependent actions (create, recover, sign in with an existing device) read `useLink`: when offline they disable and append `" · Requires internet"` instead of using the `.net` class, and when the identity is unregistered they trigger `ctx.registration.need()`.
- Implemented "Identity unregistered" surfaces across Settings › Identity and the avatar sheet: when the device's identity is missing from the PLC directory, Settings › Identity shows `"PLC registration · Unregistered ›"` under the profile card (triggering `ctx.registration.need()`), and the "Me" sheet subtitle switches to `"Identity unregistered"`. Hidden during normal operation, driven by `ctx.registration.source`, with English and script-generated Traditional Chinese translations and screen snapshots for both views.
- Intentional visual updates (with snapshots updated in the same commit): QR codes use kernel encoding; the "Me" sheet uses UI-kit `Sheet` (titled "Identity" with top-right close, centered on desktop); Settings › Advanced lists the DID and public key inline without a collapsible toggle; `/login`'s "Authorize" button is primary; offline network-dependent buttons use standard disabled opacity rather than a gray `.net` fill.
- Removed handwritten DOM modules (`pages.ts`, `dom.ts`, `kit.ts`, `key-flow.ts`, `link-pages.ts`, `recover-page.ts`, `save-card.ts`, `settings-api.ts`), unused `me-name.ts` and its strings/tests, `DomPage` usage, legacy welcome/sheet rules in `identity.css`, and this package's two exemption rows; trimmed `v02-ui.d.ts` down to legacy viewfinder and QR declarations still used by Events and Health desk.
- Tests: model tests (`person`, `create`, `link`, `recovery`, `keeper`), component tests (`pages.test.tsx`), screen snapshots (`screens.test.tsx`, asserting signing keys never appear in any format on any screen), framed client plugin tests (`client.test.tsx`), English copy tests (`words.test.tsx`), and end-to-end `page`-profile composition tests against an in-process host and PLC directory (`compose.test.ts`: create-to-desk, recovery-key rotation revoking old devices, two-device QR linking, offline abort, and plugin unload).

## 0.1.3 — 2026-11-21

- Added the "Identity unregistered" sheet (`client/register.tsx`, `registerer.ts`, registered in `shell.overlay`): when the PLC directory does not have this device's identity and the device cannot self-heal automatically, overlays a prompt asking for the recovery key ("This identity is missing from PLC, so your posts cannot be published right now."), a recovery-key field paired with the DID for password-manager autofill, and "Re-register" / "Later" actions. Opens automatically once per session when detected by the kernel; after clicking "Later", reopens only on explicit `registration/needed` events (tapping "Identity unregistered" beside the city name or clicking an action that requires a city reply). Invalid text or another identity's key reports "Recovery key does not match", directory network failures report "Could not connect to PLC. An internet connection is required.", in-flight registration disables actions with "Registering on PLC…", and the sheet dismisses automatically once registered or observed back in the directory.

## 0.1.2 — 2026-11-21

- Responds to kernel `registration/recovery-key` requests (`lendRecoveryKey` in `wire.ts`) whenever this source still holds an unbacked-up recovery key locally, allowing the device to re-register itself automatically if the PLC directory loses the identity.

## 0.1.1 — 2026-11-21

- Switched missing-identity handling to ask-when-needed: moved plugin `ui-identity` to `@pol/ui-identity/client`, starting the service first and registering UI surfaces following `ui-layout`. Hooks the kernel capability event `store/no-identity`: if the user clicked or pressed a key within the past 10 seconds, opens a UI-kit sheet in `shell.overlay` ("Welcome to this city" / "There is no identity on this device yet.", with Sign in and Create identity buttons) before rejecting the write, while background writes fail silently without prompting. Navigating to create/sign-in, dismissing, changing routes, or unloading the plugin resolves the prompt. Implemented as a props-only component (`src/client/ask.tsx`) driven by a reactive source (`src/client/asker.ts`). Removed the handwritten welcome card under the desk and renamed `welcome()` to `toUpgrade()`, keeping only the V0.2 legacy-identity upgrade redirect. Added `test/ask.test.tsx` and `test/screens/ask.html`.

## 0.1.0 — 2026-11-20

- Initial package. Plugin `ui-identity` (authorized only for `garden/name` records) and service `ctx.uiIdentity`: local key storage (`keys.ts`, moved from `apps/web/src/keys.ts`; falls back to in-memory storage when IndexedDB is unavailable just like the device record store `auto`, scoped to the service instance rather than module globals) loaded into `ctx.keys` during `Service.init` before any page renders; shell adapter for Settings › Identity (`settings-api.ts`); V0.2 upgrade continuation (`wire.ts`); and persistent browser storage request once an identity exists (`keeper.ts`, split out of `shell/installed.ts`).
- Migrated handwritten DOM views verbatim from `apps/web` prior to React rewrite: create identity and save recovery key, sign in (QR and recovery key), link new device (both sides), cross-origin sign-in popup, desk welcome overlay, avatar "Me" sheet, and save-recovery-key reminder card (`pages.ts`, migrated from `main.ts`'s `create`, `keyPage`, `receive`, `receiveScan`, `recoverPage`, `give`, `linkPage`, `loginPage`, `welcome`, `meSheet`, `saveRemind`, and `identity/*`). Registered pages into `main` via `@pol/ui/dom-page` and routes into `ctx.layout`, re-rendering only the active page once the city name resolves, and detaching `/login`'s `message` listener on route leave. Migrated tests alongside.

# Embassy

## 0.1.46 — 2026-11-27

- Added switches to the "Host Services" card (zumind 0182): services delegated by the server operator for the city to toggle now render a `@pol/ui-kit/switch` toggle on the right; turning one on takes effect immediately, while turning one off opens a confirmation sheet ("Disable …?") explaining the impact in one sentence (e.g., for Social Publishing: residents will no longer be able to post or schedule, and scheduled posts will not be sent when due) before disabling. Non-delegated services still show "Enabled" or "Disabled" badges plus a "Managed by server operator" note. Rows disable interaction while toggling.
- Added a "Social Publishing" row (X, Instagram, Bluesky, Farcaster) to the card, changed the summary count to `enabled / total`, and appended any extra rows returned by the host after the built-in ones.
- Styled switches in Embassy's olive green (matching "Enabled") and allowed service descriptions to wrap cleanly on narrow viewports without truncation.
- Model: coordinators fetch `svc.switch` `list` on first read and call `set` via `setService(id, on)`; if a locally received city-signed `pol/svc` record is newer than the host's last response, its state takes precedence; when the device service registry fires `services/changed`, visible services and their API key rows reload so enabling Social Publishing reveals platform key rows without a page refresh. Restricted visibility and toggling to coordinators (enforced in both the model and the host RPC).
- Folded city-signed `pol/svc` records (latest per service row) in the projection unit and bumped unit version to 2; added `svc.switch` to `inject.optional`.
- Updated `foundations` and `foundations-none` snapshots, added `foundations-fixed` (no host-delegated toggles) and `sheet-service-off` snapshots, and added model, unit, and page tests (including offline coverage).

## 0.1.45 — 2026-11-27

- Added an inline-editable single-line "City Tagline" field (up to 60 characters) between the city name and bio on the "City Profile" appearance card, saved through the same path as name and bio (`edit("tagline", …)` writing `pol/card`), and added `tagline` read/write support in `card.ts` with the same constraints as the host. Updated the "Search Result Preview" title to render "Name · Tagline" when present, with updated helper copy ("Drawn from the city's name, tagline, and bio. …"). `pol/card` edits that only change the tagline do not add city log entries (which track only name and bio changes). Updated `profile*` snapshots and added `profile-tagline`.

## 0.1.44 — 2026-11-26

- Stored city logos as square PNGs (zumind 0180): the full image is proportionally scaled to fit within 192×192, centered with transparent padding and no cropping, falling back to 144×144 if the `data:` URI exceeds 120,000 characters (guaranteed under 120k in the worst case, eliminating JPEG fallback). Previously logos were stored as max-256px WebP images, which search engines reject as favicons. Replaced `shrink` and `pack` in `lib/image.ts` with `squareLogo`, `fitSquare`, and `packSquare`.
- Updated the favicon in "Search Result Preview" to display the city logo whenever it qualifies as a valid site icon (`@pol/contract/logo`, sharing the host's exact rule) and fall back to the pol icon otherwise (including legacy WebP logos). Added `profile-logo` and `profile-logo-webp` snapshots.

## 0.1.43 — 2026-11-26

- Added social platform app credentials to the "API Keys" card under "Services & Keys" (zumind 0179): each social service running on the host adds a row (X, Instagram, Farcaster; Bluesky requires no app key) matching the AI and transcription rows — showing platform name, what the credential enables for the city, "City key" or "Host key" when configured, "Configured" or "Not configured" status, and a "Configure" or "Replace" button (without a "Check" button, since the host does not probe these credentials on its own).
- Clicking opens a sheet with password inputs for each required field (Client ID and Client Secret for X, App ID and App Secret for Instagram, Neynar API Key for Farcaster); all fields must be filled to save, saved secrets are never echoed back, and city-configured keys offer a "Remove" button to clear them at once and fall back to the host key. Restricted visibility and configuration to coordinators (checked in `setAppKeys` and again on the host).
- Recorded platform names (X, Instagram, Farcaster) in city log entries such as "Replaced X key".
- Added `svc.x`, `svc.ins`, and `svc.farcaster` to `inject.optional`; updated the `foundations` snapshot with the three new rows, added `sheet-app`, and added model and page tests.

## 0.1.42 — 2026-11-26

- Marked `settled` as `true` as soon as the local projection finishes its initial fold (preventing non-officeholder visitors from getting stuck on a skeleton screen when the host is unreachable), and switched action readiness checks from `slice.settled()` to `localReady(slice)`.

## 0.1.41 — 2026-11-26

- Hid the `‹ All` back link on wide screens when the left sidebar navigation is visible by raising selector specificity to `.em-back.em-allback` (fixing `.em-allback { display: none }` being overridden by a later `.em-back { display: inline-flex }`); mobile viewports still display it.
- Rendered `data-ph` placeholders ("City name", "City bio", "Name") in muted text on empty inline `Editable` fields that vanish as soon as typing begins, treating both untouched fields and fields left with a stray newline or `<br>` after deletion as empty (`data-empty`). Positioned the placeholder absolutely so the caret stays at the start of the line while an invisible copy reserves wrapped height when truly empty.
- Updated "City Profile" to match the design spec (zumind 0173): added explanatory copy beneath "List this city publicly" ("Listed on the server directory and indexable by search engines" when listed; "Hidden from the server directory and not indexed by search engines" when unlisted, wrapping cleanly); added a "Search Result Preview" card displaying the pol icon, city name (as site name and title), site origin (`origin()` passed from UI plugin `apply`), and city bio with dedicated fallback copy for empty bio or unlisted state, placed in the right column on wide screens with dark-mode styling; expanded confirmation copy for listing and unlisting. Added `profile-untold`, `profile-unlisted`, and `sheet-list` snapshots, updated `profile` and `sheet-open`, and added unit, UI plugin, and loader integration tests (including unload).

## 0.1.40 — 2026-11-26

- Removed legacy `.v02` class dependencies across all portal sheets (invite links, pending visas, application QR scanner, service keys, public listing settings, logo upload, and coordinator/curator/key-rotation proposals) in favor of self-contained `.em-sheet` styles.

## 0.1.39 — 2026-11-25

- Read optional self-introduction `note` fields from `city/role` admission requests in `embassyUnit` and `readTown`, displaying them in the "Admissions" pipeline and "Review one by one" cards; fixed legacy V0.2 Garden dead links (`/@${id.slice(0, 16)}`) on review cards and resident detail views to link to the resident's actual `@name` space in this city (or hide the link when no `@name` is registered).

## 0.1.38 — 2026-11-25

- Wired two-phase projection status `status.syncing`: renders the workbench immediately when governance records already exist locally, renders a two-column `<PageSkeleton variant="workbench">` instead of bare "Opening..." text while waiting for cold-start sync, and shows a centered `<EmptyState>` card with a "Back to desk" button when access is unauthorized, updating screen snapshots accordingly.

## 0.1.37 — 2026-11-24

- Split the oversized 1,249-line `client/work.tsx` by domain into `work.tsx` (overview and barrel exports), `work-intake.tsx` (admissions, individual review, invites), `work-people.tsx` (resident directory and lineage), and `work-admin.tsx` (roles, profile, city log); UI, exports, and behavior unchanged.

## 0.1.36 — 2026-11-24

- Resolved all Biome React rule suppressions (completed hook dependency arrays, removed array-index keys, eliminated nested component/hook definitions); UI and behavior unchanged.

## 0.1.35 — 2026-11-24

- Added pure projection unit `embassyUnit` (`src/units.ts`) folding the governance chain, invites, city profile, key change logs, and external records via `ctx.projections.register` + `derive`, removing manual re-reads, re-entrancy locks, and unused `readCard` / `readKeyChanges` / `readInvites` / `readElsewhere` helpers; added `checkUnit` tests and updated test chains to carry `prev` directly in record headers.

## 0.1.34 — 2026-11-24

- Removed deprecated `feed` (podcast subscription) from the city service list and UI.

## 0.1.33 — 2026-11-24

- Fixed trailing chevron orientation and icon selector scoping on the mobile "All" section list so leading section icons are no longer inadvertently shrunk and dimmed.

## 0.1.32 — 2026-11-24

- Removed remaining `as never` casts in `client/parts.tsx`.

## 0.1.31 — 2026-11-24

- Replaced legacy `as unknown` casts in client `index` and `face` with explicit type declarations.

## 0.1.30 — 2026-11-24

- Merged `embassy.today` and `embassy.apps` into the dsh `SlotMap` type declaration.

## 0.1.29 — 2026-11-24

- Driven refreshes in `embassy.ts` via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.28 — 2026-11-24

- Connected the top bar to the unified shell `city.bar` and `city.line`, removing the legacy single-city pseudo-switcher drawer and duplicate offline banner; displayed the current city name and role above the left sidebar and added a back link when navigating from "All" into a subsection on mobile.
- Added independent CSS query containers `emmain` (right pane) and `peoplelist` (resident list column), switching between the four-column table and compact rows based on the list column's own width so opening the detail drawer no longer crushes resident names to two or three characters.
- Expanded "Services & Keys" with `svc.art` (OpenRouter for commemorative stamp generation and Echo web search), key source badges (City key / Host key), model and account balance readouts, removing a city key to fall back to the host key, and a new "Host Services" card showing enabled status across all 8 host services; `probeKey` now checks only the clicked key.
- Displayed invite history and the city log expanded inline instead of behind click-to-expand disclosures, hid internal record types and CIDs from the city log, restored top-right close buttons on sheets, added a light backing pad behind invite QR codes for dark mode, and unified "Role / Office" terminology to "Standing".

## 0.1.27 — 2026-11-24

- Switched to importing the `NameService` type from `@pol/names` or device module tables from `@pol/bundle-device/modules`; behavior unchanged.

## 0.1.26 — 2026-11-24

- Switched language, dictionary, and permission copy imports to `@pol/locale`; behavior unchanged.

## 0.1.25 — 2026-11-24

- Switched QR viewfinder imports to `@pol/qr`; behavior unchanged.

## 0.1.24 — 2026-11-24

- Imported `shortName` from `@pol/contract/names`, removing device kernel imports; behavior unchanged.

## 0.1.23 — 2026-11-22

- Switched UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`), added to `devDependencies`; test-only change.

## 0.1.22 — 2026-11-22

- Declared previously implicit direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react` (manifest-only cleanup; resolved packages unchanged).
- Temporarily disabled Biome's auto-enabled React rules for this package in `biome.json` (7 pre-existing hook dependency and index-key findings) so they can be fixed and re-enabled incrementally.

## 0.1.21 — 2026-11-22

- Throttled consecutive local re-reads by 200 ms (via clock `pause`) when city records stream in batches during an active read so UI clicks stay responsive.

## 0.1.20 — 2026-11-21

- Updated screen snapshots to match the new city indicator style: "Unsent" and "Sending" badges on records now carry the small city signpost icon (`Unsent` from `@pol/ui-kit`).

## 0.1.19 — 2026-11-21

- Renamed "Homestead" to "Garden" (per maintainer decision on 2026-11-21) across UI copy, descriptions, and comments.

## 0.1.18 — 2026-11-21

- Imported `@pol/ui-kit/kiln.css` directly from pages rendering Workshop-designed `.btn` and `.field` controls (previously loaded globally via `apps/web`'s `kiln.css`).

## 0.1.17 — 2026-11-21

- Imported the QR viewfinder from `@pol/ui/qr` (replacing `@pol/ui/v02/ui`) and deleted the local `v02-ui.d.ts` shim; UI plugin import change only.

## 0.1.16 — 2026-11-21

- Declared package record types in `src/types.ts` (zumind 0168).

## 0.1.15 — 2026-11-21

- Rewrote in the DeepSeek Harness style (zumind 0160): the app exposes a model (`src/model.ts`, `src/embassy.ts`) with a single source (city state, viewer standing, city log, and host-reported key states) plus actions; record updates re-read local storage only while preserving reference identity for unchanged slices. Shipped the UI as `@pol-market/embassy/client`: props-only React components registered into `main`, declaring extension slots `embassy.today` and `embassy.apps` typed in the model, replacing raw HTML sheets with `@pol/ui-kit` `Sheet`, and isolating browser side effects (public origin, link copy/share, roster export, logo resizing, QR viewfinder, keyboard listeners) inside plugin `apply`. Every screen's layout, copy, and controls remain identical (`test/screens/`).
- Queried host service key states only when first recognizing the viewer as a coordinator, setting a key, or probing a key, rather than re-polling on every record change. Localized the "Visa code" unsupported notice in resident details instead of showing developer-facing English.
- Removed the unused data-tree page along with helpers only it used (leave-city, `outstanding`, etc.) and dropped the residency program route (pol has no such record type; navigating there now lands on Overview).

## 0.1.14 — 2026-11-20

- Displayed "Check failed" rather than "Not checked" when the host reports a key as `unreachable` (upstream provider unreachable during probe).

## 0.1.13 — 2026-11-20

- Typed `ai` and `stt` key state checks and updates through `KeyedService` (shared types for `state` and `key`); behavior unchanged.

## 0.1.12 — 2026-11-20

- Migrated to `ctx.views` following the rename of pol's legacy slot service. Bundles built against older pol versions will no longer run on new pol releases and must upgrade to this version.

## 0.1.11 — 2026-11-20

- Added curation review outcomes, default-install changes, and delistings to the city log; grouped name, bio, and logo edits under "Appearance" specifying which field changed.

## 0.1.10 — 2026-11-20

- Localized user-facing error messages across all supported languages, replacing developer-oriented English strings and raw record type names with product terminology.

## 0.1.9 — 2026-11-20

- Enabled "List this city publicly" (zumind 0153): coordinators can list or unlist the city under "City Profile" by signing a `pol/card` with `listed` to the city, recorded in the city log as "Listed this city publicly / Unlisted this city" matching V0.2. City short names remain unsupported.

## 0.1.8 — 2026-11-20

- Added `"for": ["coordinator", "inviter"]` to the manifest so desk tiles and Workshop cards appear only for coordinators and resident inviters (matching V0.2), removing hardcoded visibility checks from the shell and Workshop.

## 0.1.7 — 2026-11-20

- Enabled coordinators to choose the admission mode ("Review one by one" vs. "Open admission") under "Admissions", writing it to the city card and logging who changed it in the city log.

## 0.1.6 — 2026-11-20

- Surfaced AI and transcription service key states (Available, Invalid key, Quota exhausted, Not checked, Not configured) in Embassy so coordinators can configure, replace, and probe keys (sent directly to the host and never stored on the device), logging key replacements in the city log.

## 0.1.5 — 2026-11-19

- Enabled "City Profile" editing in Embassy: coordinators can update the city's name, bio, and logo by signing a `pol/card` to the city, updating immediately in the UI, queuing locally when offline, and recording an entry in the city log.

## 0.1.4 — 2026-11-19

- Enabled default installation when shipped with pol (matching V0.2 built-in apps that do not set `default: false`), with city coordinators able to turn it off in Workshop.

## 0.1.3 — 2026-11-19

- Rendered the V0.2 Embassy interface (`packages/ui/src/views/embassy/`) when the React layer is present: Operations (Today, Admissions, Individual Review, All Invites, Residents & Lineage, Roles, City Log) and Governance (Proposals, Coordinators, Foundations, Charter). Folded the city chain into the shape expected by the V0.2 view (`@pol/app-kit/views/embassy`): residents, pending applicants, invites, role holders with start dates and appointers, open proposals, and the city log.
- Implemented view actions signed per `specs/city.md`: creating invites (single-use, non-expiring, with secrets kept locally so links remain viewable), revoking one's own invites, admitting applicants, appointing/dismissing curators and inviters, voting on coordinators, stepping down, and leaving the city — re-verifying eligibility against the latest chain before signing.
- Kept invites created offline on the device marked "Unsent", while rejecting city governance records immediately when offline since they require city acceptance.
- Preserved V0.2 UI entries not yet implemented in pol (rejecting applications, pre-issued visas, multi-use or expiring invites, vetoes, objections, editing city profile/logo, application instructions, renaming residents, rotating identity keys, public listing and short names, city servers, API keys, sister cities, founding a city, residency programs) with clear explanations of what pol does not yet support when clicked.
- Kept the legacy data-tree page unchanged.

## 0.1.2 — 2026-11-19

- Updated the desk tile to use this app's V0.2 icon and background color (declaring the icon name in manifest `icon`).

## 0.1.1 — 2026-11-18

- Added two-step inline confirmation for high-consequence governance actions (zumind 0142) — leaving the city, stepping down as coordinator, proposing coordinator appointment/removal, and approving a proposal — explaining the consequence on first click before signing on the second (with cancel), and explicitly warning "This city will have no coordinators" when the sole coordinator steps down or leaves.
- Kept single-click signing for other actions (admitting applicants, appointing/removing curators and inviters, creating invites).

## 0.1.0

- Initial release: resident and role directory; coordinator admission of residents, appointment/dismissal of curators and inviters, and coordinator proposals and voting; inviter and coordinator invite creation and revocation; self-resignation and leaving the city — all derived from the city's record chain.

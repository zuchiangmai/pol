# Garden

## 0.1.45 — 2026-11-26

- Visitor route `/@<DID>` (linked from "Your Garden" / "Garden" in Archive): if that person has published a garden, redirects to their `/@<name>`; if it is the current device owner and they have not set up a garden yet, redirects to `/garden` so they can browse everyone's gardens (maintainer decision 2026-11-26). Uses `go` with `replace` so Back does not loop through `/@<DID>`; visitors without a garden still see "Garden not found". Renders a skeleton while city garden records have not finished loading on this device. Routing logic lives in `leadOf` in `read.tsx`.

## 0.1.44 — 2026-11-26

- Split local file readiness from background non-blocking `ctx.garden.mine()` queries, removing blocking waits on `slice.settled()` and host responses from initial render as well as `publish`, `unpublish`, `reshow`, `uploadSite`, and `open`; added end-to-end dead-host tests.

## 0.1.43 — 2026-11-26

- Removed legacy `.v02` class dependencies from the publish card handle input, version history sheet, and link/video form sheets, adding self-contained `.id-addr-in` and `.dr-*` styles.

## 0.1.42 — 2026-11-25

- Enabled true local-first zero-wait rendering: removed the gallery snapshot's initial gate on host quota checks (`word.checked` / `garden.mine`) so local records render immediately while quota fills asynchronously in the background; `/@<name>` (`open`) resolves directly from local `garden/name` and `site/*` records with zero network round-trips whenever present locally, falling back to the host only on a cache miss.

## 0.1.41 — 2026-11-25

- Wired the shell `city.switcher` app switcher into the top-left of the gallery header (keeping the back button as a shell-less fallback) for one-tap return to the desk or switching to other apps.

## 0.1.40 — 2026-11-25

- Turned the first gallery slot into a "My Garden" entry card: renders a minimal dashed `+` card when uncreated, a draft summary card when a draft exists, or a pinned live preview of the user's published site (deduplicated from remaining slots) with a quick `↗` link to `/@<name>`; simplified the top bar to `‹ Garden` and `Search...`.
- Unified the "My Garden" studio top bar: writing and standalone web modes share a centered `Write | Web` segmented control with a 6px green dot marking the currently live mode, plus a gentle note in the publish sheet that switching modes preserves version history.
- Added desktop/mobile preview switching in the standalone web studio and promoted the built-in AI site-builder prompt and 7-tool launcher to a primary card (updated prompt to cover `.zip` archive delivery).

## 0.1.39 — 2026-11-25

- Replaced bare "Opening..." text on the gallery (`/garden`) and visitor reader (`/@<name>`) with `<PageSkeleton variant="gallery">` (3-column gallery skeleton) and `<PageSkeleton variant="reader">` (letterhead skeleton), updating screen snapshots.

## 0.1.38 — 2026-11-25

- Activated gallery-browsing state on `onPointerDown` of exhibit cards so outer route capture unmounting the gallery early no longer prevents the bottom exhibit bar from appearing on `/@<name>`.

## 0.1.37 — 2026-11-25

- Fixed transient errors when `g.exhibits` is not yet populated during sandbox model hot-upgrades; fixed `/garden` re-renders resetting exhibit-browsing state and hiding the bottom bar on `/@<name>`; refined search placeholder copy and flexible width on 390px viewports.

## 0.1.36 — 2026-11-25

- Redesigned the Garden frontend: `/garden` is now a 3-column preloaded personal site gallery (published sites only, zero hover shift, bottom browse bar and Left/Right arrow navigation inside `/@<name>`); rebuilt the writing studio as a sidebar-free letterhead editor (three-item top bar, shell/paper surface separation, inline `site/card` masthead editing, hairline horizontal subpage tabs, unified white QR card sheet for publish/share with storage quota display, and no forced onboarding overlay or upfront mode fork).
- Allowed non-resident visitors who have claimed an `@<name>` handle to publish gardens (using the host's 10 MB visitor quota and appearing in the gallery).
- Connected standalone static site uploads (single HTML, folder, or `.zip` extraction, with live sandboxed previews for local and historical versions), storing files via `ctx.files` (`*/*` grant) and signing `site/index` (`kind: "static"`) served from `/.well-known/pol-garden/site/<name>/`.
- Fixed `/@name?v=<cid>` historical version viewing and the back action on unknown/offline garden pages.

## 0.1.35 — 2026-11-24

- Extracted constants, read-model types, and structural equality helpers from `src/site.ts` into `src/site-helpers.ts`; behavior and public exports unchanged.

## 0.1.34 — 2026-11-24

- Split the 2,627-line `client/editor.tsx` into 7 focused modules: `editor.tsx` (shell), `editor-meta.tsx` (metadata/kind/cover), `editor-ops.ts` (draft mutation helpers), `editor-text.tsx` (block container and rich-text editing), `editor-menus.tsx` (slash menu, toolbar, and style panel), `editor-blocks.tsx` (image/video/bookmark/table/attestation blocks), and `editor-contents.tsx` (sidebar outline and page menu); UI, exports, and behavior unchanged.

## 0.1.33 — 2026-11-24

- Resolved all Biome React rule suppressions (completed hook dependency arrays, removed array-index keys, and lifted nested component/hook definitions); UI and behavior unchanged.

## 0.1.32 — 2026-11-24

- Migrated `site.ts` to the pure projection unit `gardenUnit` (`src/units.ts`) and `derive()`, removing the transitional `sliceUnit` refresh and adding `checkUnit` order-independence tests.

## 0.1.31 — 2026-11-24

- Replaced remaining `as unknown` casts in `draft`, `site`, and the editor client with explicit type narrowing.

## 0.1.30 — 2026-11-24

- Updated `site.ts` to refresh via `ctx.projections.register(sliceUnit(...))` and `ctx.city.source`, removing wildcard `ctx.store.watch({})`.

## 0.1.29 — 2026-11-24

- Imported locale, dictionary, and permission copy from `@pol/locale`; no behavior change.

## 0.1.28 — 2026-11-24

- Imported QR code generation from `@pol/qr`; no behavior change.

## 0.1.27 — 2026-11-22

- Switched UI plugin tests to `framed` from `@pol/page-testing` (replacing `@pol/ui-layout/testing`) in `devDependencies`; test-only change.

## 0.1.26 — 2026-11-22

- Removed the top header bar (site title and "City" back link) on visitor pages so the entire viewport belongs to the author's site and untitled sites no longer fall back to "Garden". Screen snapshots can be regenerated with `KEEP_SCREENS=1`.

## 0.1.25 — 2026-11-22

- Listed previously undeclared direct dependencies in `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `@pol/zu`, `cordis`, `lucide-react`, `react`, and `react-dom`. Install graph unchanged.
- Temporarily disabled Biome's auto-enabled React rules for this package in `biome.json` across the 30 pre-existing lint sites (incomplete/extra effect dependencies, index keys, etc.), to be removed incrementally as each violation is fixed.

## 0.1.24 — 2026-11-22

- Restricted file-change reloads to own unsent local files so other people's images or transcripts fetched by Archive no longer trigger Garden reloads.

## 0.1.23 — 2026-11-21

- Updated screen snapshots for the new `Unsent` badge icon from `@pol/ui-kit` preceding "Unsent" / "Sending" labels.

## 0.1.22 — 2026-11-21

- Renamed the reader slot filled by visitor pages from `shell.person` to `garden.reader` (owned by the `@pol/garden` UI plugin).

## 0.1.21 — 2026-11-21

- Test: resident `/@<name>` routes and the `shell.person` reader slot are now registered by the `@pol/garden` UI plugin; added `@pol/garden` to `devDependencies` for tests.

## 0.1.20 — 2026-11-21

- Renamed the app to "Garden" (maintainer decision 2026-11-21): updated UI copy, descriptions, and comments.

## 0.1.19 — 2026-11-21

- Wrapped visitor pages `/@<name>` (including not-found, loading, and unpublished states) in `dr-read-frame` and `dr-read` alongside `dr-read-page` so column width, padding, and full-bleed theme backgrounds from `read.css` apply consistently with "My Garden".

## 0.1.18 — 2026-11-21

- Imported `@pol/ui-kit/kiln.css` directly in Garden pages for `.btn` and `.field` input styles (previously loaded globally from `apps/web`).

## 0.1.17 — 2026-11-21

- Stopped registering a placeholder `garden.read`: the shell checks whether `shell.person` has an entry to decide whether `/@<name>` renders a reader. Imported QR helpers from `@pol/ui/qr`.

## 0.1.16 — 2026-11-21

- Declared package record types in `src/types.ts` (zumind 0168).

## 0.1.15 — 2026-11-21

- Rewrote Garden in dsh style (P4): object layer exposes `src/model.ts` (three sources—drafts, own/resident published sites, and remaining onboarding steps—plus actions) reading purely from local state, dropping the data-tree page. UI plugin `src/client/` registers the editor, own site, and static upload views into `main` (key `garden`), fills `shell.person` for `/@<name>`, and mounts onboarding in `shell.overlay`; uses `Sheet` for all 12 sheets; renders published blocks via React nodes without raw HTML injection (sharing one renderer across live view, exported HTML, reader copy, and clipboard); moves file I/O, image compression, EXIF stripping, clipboard, download, share, QR, origin URL, and mobile keyboard handling into plugin `apply`. Matches pre-rewrite screen snapshots verbatim and drops V0.2-only features unused in Pol (staging drafts, cross-device drafts, podcast blocks, avatar picker, handle-based city entry).
- Prompt-on-demand auth: publishing and claiming a handle no longer pre-block signed-out users ("Please unlock identity first"); writes go directly to the record store, which emits `store/no-identity` and rejects with `auth`. Non-residents (including signed-out users) opening Garden still see the Passport check-in sheet first.

## 0.1.14 — 2026-11-20

- Migrated to `ctx.views` after Pol renamed the slot service to `views`. Bundles built against older Pol versions must upgrade to this release.

## 0.1.13 — 2026-11-20

- Scoped V0.2 migrated readings fetched from the city to site record kinds only (`v02-site/*`: cards, pages, and file manifests, zumind 0159) rather than pulling all city readings.

## 0.1.12 — 2026-11-20

- Marked Garden as `default` in its manifest so it installs with Pol out of the box and V0.2 `/@<name>` pages render in full rather than card-only fallback.

## 0.1.11 — 2026-11-20

- Allowed visitors to claim handles: removed the "Residents only" message and enabled the button for non-residents (zumind 0161).

## 0.1.10 — 2026-11-20

- Visitor page: static uploaded sites (`site/index` with `kind: "static"`) now pass the host URL (`upload`) to the view instead of showing "This garden has no content yet".

## 0.1.9 — 2026-11-20

- Consumed city-held V0.2 readings so migrated sites and cards continue displaying before authors re-sign, attributed to their linked DID (or stand-in DID before upgrade).
- Added optional `direction` and `blocks` (V0.2 card layout direction and grid blocks) to `site/card` and preserved them across republishes.

## 0.1.8 — 2026-11-20

- Localized user-facing error messages across all supported languages, replacing developer-facing English strings and raw record type names with product copy.

## 0.1.7 — 2026-11-20

- Prompted unnamed users to claim a handle inline when publishing instead of signing "Garden" as their public card name or emitting empty `/@` URLs; read handles from local records when offline and localized default subpage titles.

## 0.1.6 — 2026-11-19

- Restored the V0.2 Workshop tagline ("Personal website: edit directly, sign to publish") with translations for Simplified Chinese, Traditional Chinese, and English.

## 0.1.5 — 2026-11-19

- Stored images, covers, avatars, and uploaded videos locally first via `ctx.files`: each published `site/index` file entry and card avatar carries a `blob` reference accepted by the city host, while the editor reads blobs back locally by CID (`read`) and marks versions "Unsent" until file upload completes.
- Visitor page: provided `GardenReader` to `garden.read` in the shell's `shell.person` slot, resolving handles via the city host and reading published records locally while serving images and videos by CID via `os.file`.
- Connected optional link cards via `svc.link` (`canLook` is false when unavailable), filling title (unless customized), description, and site name.
- Kept clear notices for not-yet-available features: fetching remote link images (`imageFrom`) and static site hosting (`uploadSite`, pending path-based MIME serving on the host).

## 0.1.4 — 2026-11-19

- Added the V0.2 React rich-text editor and reader: Notion-style inline editing, slash-command blocks, subpages, table of contents, themes, undo/redo, and sheets for publish, share, more, version history, export, and import.
- Kept drafts strictly local (`ctx.data`) until "Publish" signs per-page `site/page` records (carrying V0.2 blocks plus plain text), a new `site/index` (pages, theme, files), and `site/card` when changed; unpublishing signs an `off` `site/index` while preserving history for republishing or restoring to draft.
- Supported offline publishing (saved locally as "Unsent" and synced on reconnect) and V0.2 quota-exceeded messaging ("Insufficient storage").
- Left explicit placeholders for media uploads (awaiting device `files.ts`) and host-backed staging drafts, link cards, and cross-device drafts.

## 0.1.3 — 2026-11-19

- Updated tile artwork to the V0.2 wheat-yellow Garden icon.
- Marked handle registration as requiring connectivity ("Claim name · Online required" when offline).

## 0.1.2 — 2026-11-18

- Marked handle registration records `confirmed` since first-come uniqueness is arbitrated by the host, reporting an offline notice immediately when disconnected.

## 0.1.1 — 2026-11-18

- Added "Name & Storage" under the card section to claim a handle (`garden/name`) and view `/@<name>` plus storage usage; switched card and page schemas to shared `@pol/app-kit` definitions.

## 0.1.0

- Initial release: personal card (name, bio, links) and pages signed by the user, supporting updates at the same key, unpublishing, and reading neighbors' gardens (public URLs pending site hosting; images pending file service).

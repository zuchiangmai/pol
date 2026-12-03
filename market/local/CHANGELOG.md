# Local

## 0.1.14 — 2026-11-26

- Remove legacy `.v02` class dependencies from the send-text portal sheet in favor of `@pol/ui-kit` `Button`, `Textarea`, and self-contained `.ld-sheet-acts` styles.

## 0.1.13 — 2026-11-25

- Point guest sign-in actions directly to `/new` ("Sign up") and `/receive` ("Log in") instead of the retired `/me` route.

## 0.1.12 — 2026-11-25

- Adopt the shell `city.switcher` app switcher in the top-left bar while keeping the back button as a shell-less fallback.

## 0.1.11 — 2026-11-24

- Import locale, dictionary, and permission copy from `@pol/locale`; behavior unchanged.

## 0.1.10 — 2026-11-22

- Switch client plugin tests to `framed` from `@pol/page-testing` (replacing `@pol/ui-layout/testing`) in `devDependencies`; test-only change.

## 0.1.9 — 2026-11-22

- Declare direct dependencies previously omitted from `package.json`: `@pol/device`, `@pol/ui`, `@pol/ui-kit`, `cordis`, and `react`. Resolved packages are unchanged.

## 0.1.8 — 2026-11-21

- Import `@pol/ui-kit/kiln.css` for `.btn` and `.field` input styles instead of relying on global `kiln.css` in `apps/web`.

## 0.1.7 — 2026-11-21

- Declare package-owned record types (`src/types.ts`, zumind 0168).

## 0.1.6 — 2026-11-20

- Rewrite as a dual-surface dsh package: domain model (`src/model.ts`, `src/history.ts` with `history` source and `note`/`open` actions) and client plugin (`src/client/`, registered in `main` under key `local`). Keep the page component pure props-only `.tsx`; move nearby-session attachment, PIN and geolocation, file reading/saving, and clipboard handling into plugin `apply` (`src/client/nearby.ts`) exposing a `nearby` source and actions; replace the text-input sheet with UI kit `Sheet`, and remove the `definePage` data page. Rendered HTML matches pre-migration output character for character (`test/screens/`).
- Automatically attach to the nearby network as soon as an identity is unlocked while the page is open, without requiring a reopen.

## 0.1.5 — 2026-11-20

- Migrate to `ctx.views` after Pol renamed its slot service to `views`. Requires the updated Pol runtime.

## 0.1.4 — 2026-11-20

- Localize user-facing error messages: replace developer-oriented English strings and raw record-type references with translated product copy across all supported languages.

## 0.1.3 — 2026-11-19

- Enable live transfers: `api.open` attaches to the optional device nearby transport (`ctx.near`) via `near.open("take", { topic: "local", ... })`, wiring nearby peers, incoming items, and sending to the V0.2 UI. Add `near.topics: ["local"]` permission; throw and display "Nearby service unavailable" when `ctx.near` is absent.
- Restore the V0.2 description: "Send files and text to nearby devices, end-to-end encrypted".
- On non-view tree pages, list past sent and received transfers when `ctx.near` is available instead of showing "Transfers not yet available".

## 0.1.2 — 2026-11-19

- Render the V0.2 Local UI when view rendering is available: title, 4-digit PIN, visibility selector, nearby peers (each with "File" and "Text" buttons), and received items below; show a welcome prompt with "Create identity" and "Log in" buttons linking to identity setup when signed out.
- Persist transfer history locally (`local/history` in `ctx.data`, up to 200 entries: peer, timestamp, transport path, file name/size, or text content) across sessions while keeping raw file blobs scoped to the receiving page session as in V0.2.
- Device-to-device transport (`api.open`: discovery, end-to-end encrypted channel, sending) is not yet wired and throws a descriptive error so the UI renders "Nearby service unavailable" as in V0.2.

## 0.1.1 — 2026-11-19

- Restore the V0.2 tile icon and background color (`icon` in the manifest).

## 0.1.0

- Initial release: static UI skeleton (nearby devices, send controls, received list) with send actions disabled pending direct peer transport.

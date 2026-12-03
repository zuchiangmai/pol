# @pol/ui-tree

This package manages its own semver independently of other packages.

## 0.1.9 — 2026-11-25

- Show a back button via `city.bar`'s `goBack` when viewing a sub-route of an app data-tree page (such as `/notes/42`), keeping the app switcher on the app's root route.

## 0.1.8 — 2026-11-25

- Render a silent `<PageSkeleton>` instead of "Opening…" text while an app UI plugin waits for a newly loaded model.

## 0.1.7 — 2026-11-24

- Import the `ViewService` type from `@pol/views`.

## 0.1.6 — 2026-11-24

- Import the `AppsService` and `AppStatus` types from `@pol/apps`.

## 0.1.5 — 2026-11-24

- Import locale, dictionary, and permission strings from `@pol/locale`; no behavior change.

## 0.1.4 — 2026-11-24

- Import `TreeView` from `@pol/ui-kit/tree`; no behavior change.

## 0.1.3 — 2026-11-24

- Import `APP_PAGE` and `decodedRest` from `@pol/contract/routes` and top-bar prop types from `ShellFactories` in `@pol/ui`, dropping direct code imports from `@pol/ui-city` and `@pol/ui-layout`; no behavior change.

## 0.1.2 — 2026-11-22

- Switch UI plugin tests to `framed` from the new `@pol/page-testing` package (replacing `@pol/ui-layout/testing`) and add it to `devDependencies`; test-only change.

## 0.1.1 — 2026-11-22

- Import data-tree types and `v` from `@pol/contract/view` (previously in the device kernel); no behavior change.

## 0.1.0 — 2026-11-21

- New package providing client row `ui-tree` (`@pol/ui-tree/client`, enabled by default): when an installed app has no custom view registered in `main`, render the data tree it publishes to `app.page` beneath the shell top bar (`city.bar`) and city divider line (`city.line`), with status messages when the app fails to start, awaits a newly upgraded bundle or permission consent, has no page, or is not installed ("Unable to open: …", "Opening…", "{version} requests additional permissions and awaits your approval", "This app has no page.", "This app is not installed."). Register the `/app/<ID>` route (key `shell.app`, `APP_PAGE` in `ui-layout`) and re-render whenever the app registers or updates its tree, the roster changes, the locale switches, or an action callback completes. Extracted verbatim from `@pol/ui`'s `pages/index.tsx` with no behavior change.

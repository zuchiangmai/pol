# @pol/city-head

This package manages its own semver independently of other packages.

## 0.1.3 — 2026-11-27

- When the city card includes a tagline (zumind 0180), render `<title>` and `og:title` on the home route (`/`) as `"Name · Tagline"` (`homeTitle` from `@pol/contract/routes`) while keeping just the city name on all other paths; `og:site_name` and JSON-LD `WebSite` `name` remain the city name alone. Emit `<meta name="pol:tagline">` on every page alongside `og:site_name` as a client-readable contract so the layout can format the home title before the city card loads.

## 0.1.2 — 2026-11-26

- When the city card logo qualifies as a site favicon (`iconTypeOf` from `@pol/contract/logo`: square PNG or JPEG, zumind 0180), rewrite `<link rel="icon">` in every page `<head>` to `/.well-known/pol-head/logo?v=<version>` with the matching `type`; leave `<link rel="icon">` untouched byte-for-byte when no logo is set or when the logo is WebP or non-square, and never modify `apple-touch-icon`. Change `Place.logo` to `{ path, icon }` (site-relative path plus favicon eligibility), keep `og:image` as site origin plus `path`, add `icon` to `Head`, and recompute logo version and favicon eligibility only when the logo changes.

## 0.1.1 — 2026-11-26

- Comment-only clarification: document that `og:site_name` doubles as a client-side signal indicating `<head>` was pre-populated with the city name (so landing leaves `document.title` alone and the layout reuses it until city state loads), and is therefore always emitted or omitted together with `<title>`.

## 0.1.0 — 2026-11-26

- Initial release (zumind 0173): populate HTML `<head>` metadata on the host from the city card before serving pages. `GET /.well-known/pol-head/page` reads the built `index.html` (`page` row option relative to the host working directory; mounts nothing when unset and throws at row load time if unreadable or missing `</head>`), replaces `<title>` with the city card `name`, injects `description`, `og:*`, and `twitter:card`, and—using the original request path forwarded by nginx in `X-Original-URI`—adds `canonical` and JSON-LD `WebSite` on the city home page. When the city card is unlisted (`listed: false`) or `noindex: true` is configured, inject `noindex`, send `X-Robots-Tag: noindex`, and omit URLs from the sitemap. Expose `robots.txt` and `sitemap.xml` endpoints, plus `logo` to serve the city card's `data:` logo as an image for `og:image` (immutable cache headers on versioned URLs with `ETag`). Resolve the site origin from the `cities` row `endpoint`, reflecting city card updates on the very next request.

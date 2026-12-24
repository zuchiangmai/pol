# Build and verify a Garden site

Use Node 24 with dependencies installed in Pol. From an external skill set `POL_ROOT` to the Pol checkout or use the portable renderer.

## Start with blank files

```sh
kit=.agents/skills/garden-creator-site
node "$kit/scripts/site.mjs" init ./my-site
```

Use a new or empty directory. `init` scaffolds `profile.json`, an empty `home.html`, starter `post.html`, `page.html`, and `tag.html` Mustache templates, and `public/`. Write the creator’s original `home.html` and adapt `post.html`, `page.html`, and `tag.html` to the same visual system. The `profile.json` fields are `name`, `tagline` in English and its translations `zh` and `th`. Use local relative references and keep only public assets in `public/`. Add the creator’s approved share image at `public/cover.jpg`. Keep notes and source evidence outside the upload.

```sh
node "$kit/scripts/site.mjs" build ./my-site
```

- `preview.html` opens your own work without simulated records. Append `#test` to enable the local test controls and fictional data. Remove the fragment to clear the data. Registration in the simulator makes no reservation.
- Package `dist/` (`home.html`, `post.html`, `page.html`, `tag.html`, preview `index.html`, `cover.jpg`, and public assets). The Garden compiler renders `/@<handle>` from `home.html`, works from `post.html`, evergreen pages from `page.html`, and tags/series from `tag.html`, without exposing raw template source files publicly. Building never uploads or signs records.
- Studio can use `home.html` as editable Mustache source. The build uses the Pol `bakeStaticSite` renderer.

## Data contract

Keep the initial HTML and sharing metadata in English. Gallery frames pass `?garden-lang=en|zh|th`. A full page follows the device language with English fallback. Verify an English gallery on a Chinese device, including opening the full page.

| Hook | Behavior |
| --- | --- |
| `data-garden-home` | The reader reuses the name and mark in the home link. Keep both together. A portrait elsewhere can carry `data-owner`. |
| `data-bind="profile.name"`, `data-intro` | Editable name and localized tagline. |
| `data-locale`, `data-i` | One language control. Text translations use a JSON array in English, Chinese, Thai order. |
| `data-garden-portfolio="events"` or `"articles"` | Activates the bridge. A button opens a collection. A container receives entries and hides when empty. Start hidden. |
| `data-collection-title` | Optional localized label inside the collection. |
| `template` and `data-output` | Direct children of a container for automatic rendering. Use `data-title`, `time[data-date]`, `data-action` and `button[data-open]` on elements you author. |

Use record IDs. Never match by title, assign authorship by upload, or insert raw HTML from records. Clear withdrawn credits immediately. The default reader shows details for an event with no linked manuscript. For an authorized site edition, use the same reader styling and navigation with a separate local document keyed to the exact past event. Never submit draft identifiers to the host. Keep live editions authoritative, drop the local entry on withdrawal, and leave future events unchanged.

Customize the reader through the inherited CSS properties `--lib-bg`, `--lib-ink`, `--lib-accent`, `--lib-rule`, `--lib-font`, `--lib-head`, `--lib-weight`, `--lib-kern`, `--prose`, `--event-bg` and `--event-radius`. Use `template[data-garden-art]` for a decorative motif in the inner pages. The reader exposes `#reading[data-page]` with `articles`, `events`, `article` and `event`. Scope page-specific selectors. Check text on each background. Keep images, scripts and fonts local.

Keep each template self-contained with local assets (fonts, CSS, images under `public/`). The compiler injects `<base target="_top">` and SEO/Open Graph `<head>` tags into every compiled HTML page, never copies `home.html` `<style>` blocks into inner templates, and serves non-HTML static assets with `Access-Control-Allow-Origin: *`.

Use these Mustache views in the 4-file theme:
- Shared across templates: `site` (`handle`, `title`, `basePath`, `homeHref`, `feedXmlHref`, `feedJsonHref`, `articlesFeedXmlHref`, `articlesHref` (empty with no works), `articlesLabel`, `llmsTxtHref`, `lang`) and `profile` (`name`, `bio`, `tagline`, `kicker`, `direction`, `avatarUrl`, `hasAvatar`, `links` with `label`/`url`/`email`/`showEmail`, `hasLinks`).
- `home.html`: `posts`/`hasPosts`, `articles`/`hasArticles` (`workKind === "article"` only), `recaps`/`hasRecaps` (`workKind === "recap"` only), `featured`/`hasFeatured`, `events`/`hasEvents` (`id`, `title`, `summary`, `date`, `startIso`, `endIso`, `startMs`, `endMs`, `place`, `hasPlace`, `status`, `isUpcoming`, `isLive`, `isPast`, `href`, `hasRecap`, `recapHref`, `recapTitle`, `recapSummary`, `actionHref`, `actionLabel`), `sets`/`hasSets`, `tags`/`hasTags`, `pages`/`hasPages`, `pagination`.
- `post.html`: `post` (`title`, `subtitle`, `hasSubtitle`, `summary`, `hasSummary`, `bodyHtml`, `date`, `publishedIso`, `updatedIso`, `workKind`, `isArticle`, `isRecap`, `typeLabel`, `postClass`, `bylineText`, `credits` with `roleLabel`/`name`/`href`/`hasHref`, `publicTags` deduplicated against `typeLabel`, `hasPublicTags`, `coverUrl`, `hasCover`, `eventTitle`, `eventHref`, `hasEvent`, `series` with `setTitle`/`setHref`/`prevTitle`/`prevHref`/`hasPrev`/`nextTitle`/`nextHref`/`hasNext`, `hasSeries`).
- `page.html`: `page` (`slug`, `href`, `lang`, `title`, `summary`, `hasSummary`, `postClass`, `bodyHtml`) and `post`.
- `tag.html`: `collection` (`kind`, `isTag`, `isSet`, `isPage`, `isArticles`, `kicker`, `slug`, `href`, `title`, `description`, `hasDescription`, `countLabel`, `posts`, `hasPosts`, `externalItems`, `hasExternalItems`) and `pagination`.
- `/@<handle>/articles` lists every public article and recap in `tag.html`, in each language the works have. The compiler replaces the `collection.posts` section with its illustrated `.g-articles` rows, styled by `--lib-accent`, `--lib-rule`, `--lib-font`, `--lib-head` and `--lib-weight`. Link to it with `{{&site.articlesHref}}`. A page or static file named `articles` replaces it.

### Contacts and live collections

For approved public links, set optional `links` in `profile.json` to an array of objects with `label` and `url` (email address, mailto or HTTPS). Keep this list empty if withheld. Put the approved destinations into the design with `{{#links}}<a href="{{url}}">{{label}}</a>{{#email}}<span>{{email}}</span>{{/email}}{{/links}}`. Let readers select the address even without a mail client. Localize the invitation in context. Inspect actual destinations in the delivered file. Test removal and long labels without sending mail or making a booking. Do not add a contact form.

The standard events container shows three entries and adds a localized full list. Set `data-limit="N"` on that container to choose a positive count or `data-limit="all"` for a deliberate full list. A custom renderer gets every row. Test 0, 1, 3, 20 and 100 events without a reload. Open the last item, go back and withdraw all records. Check the opening, links and cover for stale counts, orphaned controls and outdated labels. A new article should change the corresponding row to reading in place. Keep site-only adaptations out of the author's works and opening. Verify the owner's public share identity in English, device language fallback and the absence of platform controls on a direct visit.

## Browser checks

For the kit’s standard hooks, run the following browser smoke test from an environment with Playwright and Chromium. Set `PLAYWRIGHT_MODULE` to the existing Playwright or playwright-core module directory and `CHROME_PATH` to the local browser executable if needed. A home page without the standard events container gets the four-file checks instead: overflow, approved contact links, four written templates and no script errors. This test blocks requests to remote servers and never submits a real registration. Adapt selectors for a custom renderer and inspect the actual visual results as well.

```sh
node "$kit/scripts/check.mjs" ./my-site
```

1. Verify the ordinary preview has zero simulated records. In the simulator switch between empty, upcoming, past without an article and published. Keep the same iframe. Verify separate actions on two events with the same title. Check that registering requires the visitor's click. Withdraw a published item while it is open. The reader must stop displaying it.
2. On desktop, at 390px and at 320px, click the symbol, the full name and the language menu. Test pointer, touch, keyboard navigation, Escape, back, a long title and reduced motion. Compare the mark, type and baselines across all views. Check horizontal overflow and focus after returning home.
3. Enter an article directly from a past event, then through Articles. Switch languages partway through the article. Check the title, contents, text, figures and original-language fallback. No extra edition controls. Check all displayed links, including direct home links. The normal content path stays inside the author page.
4. Test with the real bridge and Garden host when available. From the Pol root run `npx vitest run market/garden/test/reader.test.ts market/garden/test/portfolio.test.ts market/garden/test/static-baker.test.ts market/garden/test/client.test.tsx`. Inspect `market/garden/src/credits.ts`, `portfolio.ts`, `client/portfolio-frame.ts` and `portfolio-bridge.ts` when behavior changes. Verify public confirmation, seat aliasing and late files separately from the simulator. A local exercise never establishes a real registration or a public release.

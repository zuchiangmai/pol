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

- `preview.html` shows the homepage with rows titled “Sample”, with no rows and with twenty events. The samples are never in `dist/`.
- Package `dist/` (`home.html`, `post.html`, `page.html`, `tag.html`, `cover.jpg` and public assets). The city renders `/@<handle>` from `home.html`, works from `post.html`, other pages from `page.html` and lists from `tag.html`, and never serves the raw templates. `dist/index.html` is a fixed copy for a city that does not accept templates yet. Building never uploads or signs records.
- The build settles `profile.name`, `profile.tagline`, `profile.kicker` and `links` from `profile.json` with `bakeTemplate` in `market/garden/src/live-template.ts`. Every other tag stays for the city.

## Live events and works

```html
{{#hasEvents}}
<section id="events">
  <h2 data-i='["Events","活动","กิจกรรม"]'>Events</h2>
  {{#events}}
  <a class="row" href="{{&actionHref}}">
    <time data-date datetime="{{startIso}}" data-tz="{{tz}}">{{date}}</time>
    <span>{{title}}</span>
    <span data-word>{{actionLabel}}</span>
  </a>
  {{/events}}
</section>
{{/hasEvents}}
{{#hasPosts}}<a data-word href="{{&site.articlesHref}}">Articles</a>{{/hasPosts}}
```

The city fills these lists in again whenever an event, a `Recap` or an `Article` is published, changed or withdrawn. Nothing else on the page updates by itself. Never type a real event title, date or count into a template.

- `events` runs from the newest to the oldest. `actionHref` and `actionLabel` already choose the `Recap` for a finished event that has one, registration for an upcoming event and the details page for the rest. Use `isUpcoming`, `isLive`, `isPast` and `hasRecap` as sections when the design treats them differently.
- `articles` holds only the owner's own originals. `recaps` holds talk and panel `Recap` works, which belong on their event rows. `site.articlesHref` opens the full list that the city builds from `tag.html`.
- A long list needs a design. Test zero, three and twenty rows.
- Do not put a section tag between the attributes of an element, such as `<img {{#w}}width="{{w}}"{{/w}}>`. The city drops it. Put the section around the whole element.
- `data-garden-portfolio`, `data-open`, `data-output`, `data-collection-title` and `data-garden-home` belonged to a retired in-page reader. They do nothing now. The build and the delivery check refuse `data-garden-portfolio`.

## Three languages

Put one empty `<span data-locale></span>` in the header of every template. The build turns it into the shared language button and adds its script. It follows the visitor's device, keeps the choice while they move between pages and opens the matching edition of a work. Never write a second language control.

- `data-i='["English","简体中文","ไทย"]'` translates the plain text of an element. Write the English text into the element as well.
- `data-word` translates the words that the city writes, such as `{{actionLabel}}`, `{{typeLabel}}`, `{{status}}` and `{{roleLabel}}`.
- `<time data-date datetime="…">` shows the date in the reader's language.
- A script of your own can listen for `site:locale` on `window`. Its `detail.locale` is `en`, `zh-Hans` or `th`.

The city passes `?garden-lang=en|zh|th` for labels and `?article=<language>` for the text of a work. Keep the initial HTML and sharing metadata in English. A page without either follows the device language with English fallback.

## Data contract

Keep each template self-contained with local assets (fonts, CSS, images under `public/`). The compiler injects `<base target="_top">` and SEO/Open Graph `<head>` tags into every compiled HTML page, never copies `home.html` `<style>` blocks into inner templates, and serves non-HTML static assets with `Access-Control-Allow-Origin: *`. An edition listed by the city is authoritative. Never insert raw HTML from records or submit draft identifiers to the host.

Use these Mustache views in the 4-file theme:
- Shared across templates: `site` (`handle`, `title`, `basePath`, `homeHref`, `feedXmlHref`, `feedJsonHref`, `articlesFeedXmlHref`, `articlesHref` (empty with no works), `articlesLabel`, `llmsTxtHref`, `lang`) and `profile` (`name`, `bio`, `tagline`, `kicker`, `direction`, `avatarUrl`, `hasAvatar`, `links` with `label`/`url`/`email`/`showEmail`, `hasLinks`).
- `home.html`: `posts`/`hasPosts`, `articles`/`hasArticles` (`workKind === "article"` only), `recaps`/`hasRecaps` (`workKind === "recap"` only), `featured`/`hasFeatured`, `events`/`hasEvents` (`id`, `title`, `summary`, `date`, `startIso`, `endIso`, `startMs`, `endMs`, `place`, `hasPlace`, `status`, `isUpcoming`, `isLive`, `isPast`, `href`, `hasRecap`, `recapHref`, `recapTitle`, `recapSummary`, `actionHref`, `actionLabel`), `sets`/`hasSets`, `tags`/`hasTags`, `pages`/`hasPages`, `pagination`.
- `post.html`: `post` (`title`, `subtitle`, `hasSubtitle`, `summary`, `hasSummary`, `bodyHtml`, `date`, `publishedIso`, `updatedIso`, `workKind`, `isArticle`, `isRecap`, `typeLabel`, `postClass`, `bylineText`, `credits` with `roleLabel`/`name`/`href`/`hasHref`, `publicTags` deduplicated against `typeLabel`, `hasPublicTags`, `coverUrl`, `hasCover`, `eventTitle`, `eventHref`, `hasEvent`, `series` with `setTitle`/`setHref`/`prevTitle`/`prevHref`/`hasPrev`/`nextTitle`/`nextHref`/`hasNext`, `hasSeries`).
- `page.html`: `page` (`slug`, `href`, `lang`, `title`, `summary`, `hasSummary`, `postClass`, `bodyHtml`) and `post`.
- `tag.html`: `collection` (`kind`, `isTag`, `isSet`, `isPage`, `isArticles`, `kicker`, `slug`, `href`, `title`, `description`, `hasDescription`, `countLabel`, `posts`, `hasPosts`, `externalItems`, `hasExternalItems`) and `pagination`.
- `/@<handle>/articles` lists every public article and recap in `tag.html`, in each language the works have. The compiler replaces the `collection.posts` section with its illustrated `.g-articles` rows, styled by `--lib-accent`, `--lib-rule`, `--lib-font`, `--lib-head` and `--lib-weight`. Link to it with `{{&site.articlesHref}}`. A page or static file named `articles` replaces it.

### Contacts

For approved public links, set optional `links` in `profile.json` to an array of objects with `label` and `url` (email address, mailto or HTTPS). Keep this list empty if withheld. Put the approved destinations into the design with `{{#links}}<a href="{{&url}}">{{label}}</a>{{#showEmail}}<span>{{email}}</span>{{/showEmail}}{{/links}}`. Let readers select the address even without a mail client. Localize the invitation in context. Inspect actual destinations in the delivered file. Test removal and long labels without sending mail or making a booking. Do not add a contact form.

## Browser checks

Run the browser check from an environment with Playwright and Chromium. Set `PLAYWRIGHT_MODULE` to the existing Playwright or playwright-core module directory and `CHROME_PATH` to the local browser executable if needed.

```sh
node "$kit/scripts/check.mjs" ./my-site
```

It opens the homepage at 1280, 390 and 320 px with sample rows, with none and with twenty events, switches all three languages and reports overflow, visible template tags, script errors, network requests and missing contacts. It blocks remote servers and never submits a real registration. It does not judge the design or open the inner pages.

1. Compare the opening, the event rows and the lists at every width. Test pointer, touch, keyboard navigation, Escape, back, a long title and reduced motion.
2. Check the inner pages with real works in a development city. Open a `Recap` from its past event row and an `Article` from the full list. Switch languages partway. Check the title, text, figures, original-language fallback and the way home.
3. Add an event after publishing. It must appear on the homepage without another delivery. Withdraw a work. It must disappear.
4. When this kit or the renderer changes, run `npx vitest run market/garden/test/live-template.test.ts market/garden/test/studio-draft.test.ts packages/svc-agent/test/garden-skill.test.ts packages/app-kit/test/garden-compiler.test.ts` from the Pol root. A local exercise never establishes a real registration or a public release.

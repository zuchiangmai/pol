# Build and deliver a Garden draft

Run from `/workspace`. Set `kit=/opt/pol-agent/skills/garden-creator-site` in each shell. The tools are preinstalled. Use fresh working paths for each site.

## Restore an existing site

Read `inputs/Selected-Garden.json` for the current file mapping. With a selection, run `node "$kit/files.mjs" --restore` once. It prints a fresh revision directory containing `index.html` and the selected assets in their original subdirectories. Without a selection, copy only the intended site's last delivered files to a fresh directory. Never copy all inputs into a site.

Inspect long lines in sections without printing image payloads. Edit and deliver the revision directory only. Skip initialization and template rendering. Proceed to **Inspect and deliver**.

## Build a new site

Run `node "$kit/scripts/site.mjs" init work/site`. Fill `profile.json` with `name`, an English `tagline` and its translations in `zh` and `th`. Write `home.html` and matching `post.html`, `page.html`, and `tag.html` Mustache templates with English titles, descriptions, viewports and local assets under `public/`, plus `public/cover.jpg` (1200 × 630, prepared with pol-py Pillow from approved material). Avoid external loads, inline event attributes, network calls and browser storage. Use genuine outbound destinations only for deliberate navigation. The Garden compiler renders `/@<handle>` from `home.html`, works from `post.html`, evergreen pages from `page.html`, and tags/series from `tag.html`, keeping raw template files private.

- Integrate a home link with `data-garden-home`, name and mark, one `span[data-locale]` and hidden buttons with `data-garden-portfolio="articles"` and `data-garden-portfolio="events"` into the header. An approved portrait can carry `data-owner`.
- Use `<p data-intro>{{profile.tagline}}</p>` for the introduction. Localize plain text with `data-i='["English","简体中文","ไทย"]'`. Start in English. Use the shared language control across all views.
- Show live events on the homepage when present. Integrate this hook in your own layout. Test zero, one and 20+ entries.

```html
<section data-garden-portfolio="events" hidden>
  <h2 data-collection-title>Events</h2>
  <template><button data-open><time data-date></time><span data-title></span><span data-action></span></button></template>
  <div data-output></div>
</section>
```

Keep the live collection bindings even when empty. Show only the owner's `Author` originals (`Article`) in `Articles`, and attach talk or panel `Recap` works (verified `Speaker` byline, never an editor, city or assistant) to their matching past event rows. For a requested `Recap`, the past event row itself must enter the in-site reader. Check the event's Archive shelf. A PDF, `Slides` deck, `Audio` recording, or `Replay` player is a source and cannot replace a `Recap`. Never hand-write unreviewed static HTML prose inside the site bundle for a missing talk `Recap`; route authorized talk sources through the unified `Recap` pipeline (`press` + multimodal fact review) and match verified private preview payloads by exact past event ID, removing any entry when the event disappears. Do not catalogue every attachment, invent a `Recap` or `Article`, freeze live records in the HTML or replace an available in-site edition with an outbound link. Check the published edition, original-language fallback, figures (with uncaptioned on-site room photos and captioned data/mechanism slides) and return path when available.

The bridge handles language, live records, sign-up confirmation, event details and opening finished events' linked articles in place. Style the reader with `--lib-bg`, `--lib-ink`, `--lib-accent`, `--lib-font`, `--lib-head`, `--event-radius` and `--prose`. Provide keyboard focus, reduced motion, readable contrast and comfortable touch targets.

Run `node "$kit/scripts/site.mjs" build work/site` after every source change. Inspect the cover and check the reader, all three languages, long lists and withdrawals. Only `preview.html#test` uses fictional records. For the standard hooks run the browser checks with

```sh
PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_MODULE=/opt/pol-agent/node_modules/playwright node "$kit/scripts/check.mjs" work/site
```

### Contacts and live collections

For approved public links, set optional `links` in `profile.json` to an array of objects with `label` and `url` (email address, mailto or HTTPS). Keep this list empty if withheld. Put the approved destinations into the design with `{{#links}}<a href="{{url}}">{{label}}</a>{{#email}}<span>{{email}}</span>{{/email}}{{/links}}`. Let readers select the address even without a mail client. Localize the invitation in context. Inspect actual destinations in the delivered file. Test removal and long labels without sending mail or making a booking. Do not add a contact form.

The standard events container shows three entries and adds a localized full list. Set `data-limit="N"` on that container to choose a positive count or `data-limit="all"` for a deliberate full list. A custom renderer gets every row. Test 0, 1, 3, 20 and 100 events without a reload. Open the last item, go back and withdraw all records. Check the opening, links and cover for stale counts, orphaned controls and outdated labels. A newly published `Recap` should change the corresponding past event row to reading in place while keeping `Articles` strictly for `Author` originals. Verify the owner's public share identity in English, device language fallback and the absence of platform controls on a direct visit.

## Inspect and deliver

Set `site` to the restored revision directory or the new site's `dist` folder. Keep screenshots outside it.

```sh
node "$kit/capture.mjs" "$site" work/screens
node "$kit/files.mjs" "$site"
```

Use `read` to view `work/screens/desktop.jpg` and `work/screens/mobile.jpg`. Inspect the opening composition, text contrast, image crops, line breaks and spacing in each. Check the language button against its own background. On a contrasting header, scope its color locally and keep the open menu readable. The file check validates static HTML and limits, then prints a files array. Verify all local references. Include one root `index.html` and only its public assets under the same directory, up to 19 files, 16 MiB each and 24 MiB total. Exclude working notes, sources, screenshots, test previews and archives.

For a localized edit or one below the opening, identify the smallest changed block with a unique `#id` or `.class` shared across languages. Run `node "$kit/capture.mjs" "$site" work/screens "#notes"` with that selector. Check the additional `desktop-en.jpg`, `desktop-zh.jpg`, `desktop-th.jpg` and matching `mobile-*.jpg` images. Set `"gardenFocus":"#notes"` next to `"files"` in the tool call. Each view is captured afresh from the delivery files.

Call `pol_deliver_draft` with the actual printed files, a specific title and a short summary of the work and outstanding checks. Use the same format for every revision.

```json
{"kind":"report","title":"Personal site","summary":"Updated the opening photograph.","body":{"garden":true,"text":"Updated the opening photograph."},"files":[{"path":"work/site/dist/index.html"},{"path":"work/site/dist/cover.jpg"}]}
```

# Build and deliver a Garden draft

Run from `/workspace`. Set `kit=/opt/pol-agent/skills/garden-creator-site` in each shell. The tools are preinstalled. Use fresh working paths for each site.

## Restore an existing site

Read `inputs/Selected-Garden.json` for the current file mapping. With a selection, run `node "$kit/files.mjs" --restore` once. It prints a fresh revision directory with the selected templates or page and their assets in the original subdirectories. Without a selection, copy only the intended site's last delivered files to a fresh directory. Never copy all inputs into a site.

A site with `home.html` is live. Edit its templates and keep every `{{…}}` tag that the request does not touch. Inspect long lines in sections without printing image payloads. Edit and deliver the revision directory only. Skip initialization and the build. Proceed to **Inspect and deliver**.

A site with only `index.html` is a fixed page. New events and works never appear on it. When the page shows events or works, or uses `data-garden-portfolio`, move it to live templates as part of the revision and say so in the summary.

1. Run `node "$kit/scripts/site.mjs" init work/site` and fill `profile.json` from the page.
2. Copy the page to `work/site/home.html` and its assets to `work/site/public/`. Replace each old block or fixed row of events and works with the lists under **Build a new site**. Replace the old language control with an empty `<span data-locale></span>`. Leave the rest of the design unchanged.
3. Give `post.html`, `page.html` and `tag.html` the same colours, type and header. Build, compare the opening with the selected version and deliver `work/site/dist`.

## Build a new site

Run `node "$kit/scripts/site.mjs" init work/site`. Fill `profile.json` with `name`, an English `tagline` and its translations in `zh` and `th`. Write four Mustache templates in one visual system, with English titles, descriptions, viewports and local assets under `public/`, plus `public/cover.jpg` (1200 × 630, prepared with pol-py Pillow from approved material). Avoid external loads, inline event attributes, network calls and browser storage. Use genuine outbound destinations only for deliberate navigation.

| Template | Page |
| --- | --- |
| `home.html` | `/@<handle>`, the homepage |
| `post.html` | Every `Article` and `Recap`, with its text in `{{{post.bodyHtml}}}` |
| `page.html` | Other pages, with their text in `{{{page.bodyHtml}}}` |
| `tag.html` | Lists: all works, one tag or one series, with `{{#collection.posts}}` |

`init` writes working versions of the last three. Restyle them to match the homepage and keep their tags. The build settles `{{profile.name}}`, `{{profile.tagline}}`, `{{profile.kicker}}` and `{{#links}}` from `profile.json`. Use `<p data-intro>{{profile.tagline}}</p>` for the introduction in three languages. Link home with `{{&site.homeHref}}`.

### Live events and works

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

Show only the owner's `Author` originals (`Article`) as articles, and attach talk or panel `Recap` works (verified `Speaker` byline, never an editor, city or assistant) to their past event rows. Check the event's Archive shelf. A PDF, `Slides` deck, `Audio` recording or `Replay` player is a source and cannot replace a `Recap`. Never hand-write unreviewed static HTML prose inside the site bundle for a missing talk `Recap`; route authorized talk sources through the unified `Recap` pipeline (`press` + multimodal fact review). Do not catalogue every attachment or invent a `Recap` or `Article`.

### Three languages

Put one empty `<span data-locale></span>` in the header of every template. The build turns it into the shared language button and adds its script. It follows the visitor's device, keeps the choice while they move between pages and opens the matching edition of a work. Never write a second language control.

- `data-i='["English","简体中文","ไทย"]'` translates the plain text of an element. Write the English text into the element as well.
- `data-word` translates the words that the city writes, such as `{{actionLabel}}`, `{{typeLabel}}`, `{{status}}` and `{{roleLabel}}`.
- `<time data-date datetime="…">` shows the date in the reader's language.
- A script of your own can listen for `site:locale` on `window`. Its `detail.locale` is `en`, `zh-Hans` or `th`.

Provide keyboard focus, reduced motion, readable contrast and comfortable touch targets.

### Build and check

Run `node "$kit/scripts/site.mjs" build work/site` after every source change. Then run the browser check. It opens the homepage at three widths with sample rows, with none and with twenty events, switches all three languages and reports overflow, script errors and missing contacts.

```sh
PLAYWRIGHT_BROWSERS_PATH=0 PLAYWRIGHT_MODULE=/opt/pol-agent/node_modules/playwright node "$kit/scripts/check.mjs" work/site
```

Rows titled “Sample” stand in for the owner's events and works in the preview, the screenshots and the draft that the owner opens. They are never in the delivered files.

### Contacts

For approved public links, set optional `links` in `profile.json` to an array of objects with `label` and `url` (email address, mailto or HTTPS). Keep this list empty if withheld. Put the approved destinations into the design with `{{#links}}<a href="{{&url}}">{{label}}</a>{{#showEmail}}<span>{{email}}</span>{{/showEmail}}{{/links}}`. Let readers select the address even without a mail client. Localize the invitation in context. Inspect actual destinations in the delivered file. Test removal and long labels without sending mail or making a booking. Do not add a contact form.

## Inspect and deliver

Set `site` to the restored revision directory or the new site's `dist` folder. Keep screenshots outside it.

```sh
node "$kit/capture.mjs" "$site" work/screens
node "$kit/files.mjs" "$site"
```

Use `read` to view `work/screens/desktop.jpg` and `work/screens/mobile.jpg`. Inspect the opening composition, text contrast, image crops, line breaks and spacing in each. Check the language button against its own background. On a contrasting header, scope its color locally and keep the open menu readable. The file check validates static HTML and limits, then prints a files array. Verify all local references. Deliver the four templates and only their public assets under the same directory, up to 19 files, 16 MiB each and 24 MiB total. The list leaves out `dist/index.html`. It is a fixed copy for a city that does not accept templates yet. Deliver it in place of the templates only when `pol_deliver_draft` asks for one `index.html`, and tell the owner that events and works will not appear until the site is delivered again. Exclude working notes, sources, screenshots, test previews and archives.

For a localized edit or one below the opening, identify the smallest changed block with a unique `#id` or `.class` shared across languages. Run `node "$kit/capture.mjs" "$site" work/screens "#notes"` with that selector. Check the additional `desktop-en.jpg`, `desktop-zh.jpg`, `desktop-th.jpg` and matching `mobile-*.jpg` images. Set `"gardenFocus":"#notes"` next to `"files"` in the tool call. Each view is captured afresh from the delivery files.

Call `pol_deliver_draft` with the actual printed files, a specific title and a short summary of the work and outstanding checks. Use the same format for every revision.

```json
{"kind":"report","title":"Personal site","summary":"Updated the opening photograph.","body":{"garden":true,"text":"Updated the opening photograph."},"files":[{"path":"work/site/dist/home.html"},{"path":"work/site/dist/post.html"},{"path":"work/site/dist/page.html"},{"path":"work/site/dist/tag.html"},{"path":"work/site/dist/cover.jpg"}]}
```

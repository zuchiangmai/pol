# Build, Verify, and Deliver a Garden Draft

Work inside `/workspace/bots/<botId>/` and set `SKILL_DIR` in each `bash` call to this `garden-creator-site` skill directory (where `scripts/files.mjs` and `scripts/capture.mjs` live). Use fresh working paths for every site (for example `work/site` and `work/screens`).

## 1. Restore an Existing Site for Revision

Check `inputs/Selected-Garden.json` when revising a selected draft. With a selection manifest present, run:

```sh
node "$SKILL_DIR/scripts/files.mjs" --restore
```

It prints a fresh `revision-*` directory containing `index.html` and the selected assets in their original subdirectories. Without a selection manifest, copy only the target site's latest delivered directory to a fresh revision path (or clarify via `ask_user({ prompt, options })` if ambiguous). Never copy unrelated workspace inputs into a site directory.

Inspect sections selectively without dumping binary/base64 payloads, edit the revision directory directly with `edit` / `write`, and proceed to **Inspect and Deliver**.

## 2. Author a New Site

Create a clean output directory (`work/site/dist/`) containing one root `index.html`, local stylesheet/script/font/image assets, and a `1200 × 630` share image (`cover.jpg`, prepared from approved visual material with standard Python Pillow or ImageMagick in `bash`). When building a multi-template Garden theme, maintain `profile.json` (`name`, English `tagline`, `zh` and `th` translations, optional `links`) alongside `home.html`, `post.html`, `page.html`, and `tag.html`, compiling the homepage preview to `dist/index.html`.

Enforce strict static isolation:
- Zero external subresource loads (`https://` / `//` scripts, stylesheets, fonts, images, iframes, or CSS `url()`).
- Zero inline event handler attributes (`onclick`, `onload`, etc.).
- Zero network calls (`fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`) and zero browser storage (`localStorage`, `sessionStorage`, `indexedDB`).
- Genuine outbound `https://` or `mailto:` URLs appear only on deliberate `<a href="...">` navigation links.

### Required Hooks, Localization, and Live Collections

- **Header**: include a home link with `data-garden-home`, owner name/mark, one `<span data-locale></span>` language control mount, and hidden portfolio triggers `data-garden-portfolio="articles"` and `data-garden-portfolio="events"`. An approved portrait may carry `data-owner`.
- **Introduction & trilingual copy**: set `<html lang="en">`, place the tagline in `<p data-intro>...</p>`, and localize UI strings with `data-i='["English","简体中文","ไทย"]'` using the shared header language switcher across all views.
- **Live events hook**: keep the live events binding intact even when empty, and test 0, 1, 3, 20, and 100 entries plus withdrawals:

```html
<section data-garden-portfolio="events" hidden>
  <h2 data-collection-title>Events</h2>
  <template><button data-open><time data-date></time><span data-title></span><span data-action></span></button></template>
  <div data-output></div>
</section>
```

Set optional `data-limit="N"` or `data-limit="all"` on the events section when controlling initial row count. Show only `Author` originals (`Article`) in `Articles`, and attach verified talk/panel `Recap` works (`Speaker`) directly to their matching past event rows so clicking the row enters the in-site reader (`dialog` or `#reading`).

Style the reader with `--lib-bg`, `--lib-ink`, `--lib-accent`, `--lib-font`, `--lib-head`, `--event-radius`, and `--prose`. Provide visible keyboard focus, `prefers-reduced-motion` support, WCAG contrast (`>= 4.5` for body copy and `.loc-trigger`, `>= 3.0` for large display type), and comfortable mobile touch targets.

### Public Contacts

Render approved public destinations as `<a href="{{url}}">{{label}}</a>` paired with selectable visible email text when linking `mailto:`. Localize invitation labels naturally across English, Chinese, and Thai. Never add a contact form.

## 3. Inspect and Deliver

Set `site` to the restored revision folder or `work/site/dist`, keeping screenshots outside `$site`:

```sh
node "$SKILL_DIR/scripts/files.mjs" "$site"
node "$SKILL_DIR/scripts/capture.mjs" "$site" work/screens
```

- `scripts/files.mjs` validates static HTML safety rules and bundle limits (`index.html` at root, up to 19 files, max 16 MiB per file, max 24 MiB total; zero working notes, screenshots, or private `sources.md` inside `$site`) and prints the verified file manifest JSON.
- `scripts/capture.mjs` renders `$site` completely offline in Chromium at desktop (`1280 × 840`) and mobile (`390 × 844`), failing fast on script errors, external network attempts, broken images, horizontal overflow, or insufficient contrast on `[data-intro]` and `[data-locale] .loc-trigger`.

For any edit below the opening fold, inside a reader dialog, or across translations, pass a unique `#id` or `.class` selector shared across languages:

```sh
node "$SKILL_DIR/scripts/capture.mjs" "$site" work/screens "#notes"
```

Use `read` to visually inspect `work/screens/desktop.jpg` and `work/screens/mobile.jpg` (plus `desktop-en.jpg`, `desktop-zh.jpg`, `desktop-th.jpg`, `mobile-en.jpg`, `mobile-zh.jpg`, and `mobile-th.jpg` when focused). Verify composition, image crops, line breaks, language switcher legibility against its local header surface, and reader dialog return controls.

### Deliver Preview Card & Optional Live Garden Publish

1. **Surface the preview deliverable** to chat via `attach_artifact` (re-attaching the same `name` automatically increments `v1 -> v2`):
   ```json
   {
     "path": "/workspace/bots/<botId>/work/site/dist/index.html",
     "name": "personal-garden-site",
     "kind": "html",
     "description": "Personal Garden site draft verified across EN/ZH/TH on desktop and mobile."
   }
   ```
2. **Publish to live Garden records only upon explicit owner request** via `codemode`:
   - Call `connectors.call("city", "records_publish", { type: "site/page" | "site/work" | "site/index", key, body })`.
   - When `agentDid` holds an active `site/grant`, the connector signs offline immediately; otherwise it parks a `DeviceWork` user signature card for the owner to approve on their device.

# Garden site kit

Run from the Pol checkout that contains the Garden portfolio bridge. The scripts use Node 24 and the repository’s installed dependencies. A portable copy can include a bundled build of the same renderer. An external project skill can also run from the workspace with `POL_ROOT` pointing at that checkout.

## Start one site

```sh
kit=.agents/skills/garden-creator-site
node "$kit/scripts/site.mjs" init ./my-site folio
node "$kit/scripts/site.mjs" build ./my-site
```

`folio` and `signal` are two fictional demonstrations. One is an illustrated map. Follow the stops, enlarge a street and pan along the river. The other is a record sleeve with a list of sessions and a turntable that synthesizes three short loops on demand. Treat these as examples of wiring only. Redraw the composition from the actual work of the new author. The command creates an empty project directory or uses an empty one. Edit `profile.json`, replace the example copy in `home.html`, and build again. The package should express the creator’s own direction. You can replace all of its markup outside the live hooks. Add an approved cover under `public/cover.jpg` for sharing. Only put public assets in `public/`. Keep relative asset paths and an ordinary HTML home file.

- Open `preview.html` locally for an uninterrupted view. Add `#test` to the URL to show the test controls. They simulate changes while the page stays open, using a sandboxed site and fictional records. Registration displays a receipt in the simulator. It makes no reservation.
- `dist/index.html` is the built Garden entry point. The portfolio is supplied by its host. No test data or simulator is included. Use only `dist/` for a site package. Directly opening this file outside Garden intentionally has no live feed.
- For a Studio integration keep `home.html` as the editable Mustache source. The script uses the current `bakeStaticSite` transformation and removes the initial placeholder letter. It never uploads, updates a profile or signs records.

## Live hooks

Keep English in the initial document, including the title, description and share image. The reader accepts the hall’s `?garden-lang=en|zh|th` preview hint, otherwise follows the primary device language, falling back to English. In the full site respect the reader’s language changes. Check the hall with an English interface on a Chinese device and verify the English preview and Chinese full site independently.

Put the one real brand inside a `header` home link with `data-garden-home`. Keep the symbol inline as SVG or an image. Include text. The reader reuses it and returns the visitor to the same creator. A portrait elsewhere can carry `data-owner`. Use `data-bind="profile.name"` on editable name text. Translate simple text spans using `data-i='["Read","阅读","อ่าน"]'`. The bridge manages locale, includes the matching edition and escapes content. Supply no additional language switch.

```html
<nav>
  <button type="button" data-garden-portfolio="articles" hidden></button>
  <button type="button" data-garden-portfolio="events" hidden></button>
  <span data-locale></span>
</nav>
<section data-garden-portfolio="events" hidden>
  <h2 data-collection-title></h2>
  <template>
    <button type="button" data-open>
      <time data-date></time>
      <span data-title></span>
      <span data-action></span>
    </button>
  </template>
  <div data-output></div>
</section>
```

The template and output must be direct children. Keep labels inside the section so they disappear when empty. Change the collection key to `articles` for a separate home reading index. The reader handles the public records. Never search by title or replace a creator with an uploader. Never insert raw HTML from records. A finished event without a valid manuscript stays a detail card. Removing a credit must remove the item.

Customize the reader through the inherited CSS properties `--lib-bg`, `--lib-ink`, `--lib-accent`, `--lib-rule`, `--lib-font`, `--lib-head`, `--lib-weight`, `--lib-kern`, `--prose`, `--event-bg` and `--event-radius`. Use `template[data-garden-art]` for a decorative motif in the inner pages. The reader exposes `#reading[data-page]` with `articles`, `events`, `article` and `event`. Scope page-specific selectors. Check text on each background. Keep images, scripts and fonts local.

For a custom layout register a `garden:portfolio` listener on `window` before the bridge connects. Its detail contains sorted `events`, grouped `articles`, `locale` and `open(id)`. Reconcile updates, including empty arrays, and call `open` only after a deliberate user action. Prefer template hooks when possible. Keep records and images in the existing host channel. The registration button requests confirmation from the trusted host. Site HTML must never implement its own registration writes.

## Browser checks

For the kit’s standard hooks, run the following browser smoke test from an environment with Playwright and Chromium. Set `PLAYWRIGHT_MODULE` to the existing Playwright or playwright-core module directory and `CHROME_PATH` to the local browser executable if needed. This test blocks requests to remote servers and never submits a real registration. Adapt selectors for a custom renderer and inspect the actual visual results as well.

```sh
node "$kit/scripts/check.mjs" ./my-site
```

1. In the simulator switch between empty, upcoming, past without an article and published. Keep the same iframe. Verify separate actions on two events with the same title. Check that registering requires the visitor's click. Withdraw a published item while it is open. The reader must stop displaying it.
2. On desktop, at 390px and at 320px, click the symbol, the full name and the language menu. Test pointer, touch, keyboard navigation, Escape, back, a long title and reduced motion. Compare the mark, type and baselines across all views. Check horizontal overflow and focus after returning home.
3. Enter an article directly from a past event, then through Articles. Switch languages partway through the article. Check the title, contents, text, figures and original-language fallback. No extra edition controls. Check all displayed links, including direct home links. The normal content path stays inside the author page.
4. Test with the real bridge and Garden host when available. From the Pol root run `npx vitest run market/garden/test/reader.test.ts market/garden/test/portfolio.test.ts market/garden/test/static-baker.test.ts market/garden/test/client.test.tsx`. Inspect `market/garden/src/credits.ts`, `portfolio.ts`, `client/portfolio-frame.ts` and `portfolio-bridge.ts` when behavior changes. Verify public confirmation, seat aliasing and late files separately from the simulator. A local exercise never establishes a real registration or a public release.

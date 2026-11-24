# Zu and pol: the architecture PDF

The source of `../zu-and-pol-architecture.pdf`: 32 pages, 3b1b style, text in ASD-STE100.

| File | Holds |
|---|---|
| `lib.mjs` | colours (one colour, one meaning), drawing helpers |
| `pages-a.mjs` | pages 1–16: cover, legend, goal, map, identity, records, host |
| `pages-b.mjs` | pages 17–32: sync, login, city, services and passes, pol, status |
| `build.mjs` | writes `index.html`, prints the PDF with headless Chrome (a profile of its own) |
| `ste.mjs` | checks the text against a subset of ASD-STE100 |
| `theme.css`, `fonts/` | page layout, CMU Serif |

Build, then check the text:

```bash
node /Users/kant/pol/docs/architecture/build.mjs --png /tmp/zu-pdf-png
```

```bash
node /Users/kant/pol/docs/architecture/ste.mjs
```

`--png <dir>` also renders each page to a PNG (needs `pdftoppm`). Check the pages by eye after each change: the helpers estimate text widths and do not measure them.

Facts on the pages come from the Zu specifications (`zuchiangmai/zu`, v0.3.8 and the unreleased city and cap drafts), the adopted decisions of zumind up to 0125, and pol at `22d6b9c`. Update the status pages (31, 32) when either changes.

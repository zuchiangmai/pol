import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type CssExempt, check, type Exempt } from "./check-ui.ts";
import { localeHashId } from "./i18n-audit.ts";

let root: string;
afterEach(() => rmSync(root, { recursive: true, force: true }));

function repo(files: Record<string, string>, exempt: Exempt[]): string {
  root = mkdtempSync(join(tmpdir(), "check-ui-"));
  for (const [path, text] of Object.entries({ ...files, "scripts/check-ui-exempt.json": JSON.stringify(exempt) })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const PAGE = "market/board/src/client/page.tsx";
const CLEAN = `export function Page({ useBoard }) { return <p>{useBoard((b) => b.text)}</p>; }`;
const QUERY = `export function Page() { return <p>{document.querySelector(".x")?.textContent}</p>; }`;
const SUBSCRIBES = `export function Page({ source }) { useEffect(() => source.subscribe(() => {}), [source]); return null; }`;
const FETCHES = `export function Page() { useEffect(() => { fetch("/x"); }, []); return null; }`;

test("an interface plugin that keeps the standard passes", () => {
  expect(check(repo({ [PAGE]: CLEAN, "market/board/src/index.ts": "export const name = 'board';" }, []), [])).toEqual([]);
});

test("a component that queries the page, subscribes itself, or fetches fails, naming the file, the rule and the item", () => {
  expect(check(repo({ [PAGE]: QUERY }, []), [])).toEqual([
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx: dom-query \(standard 6\)/),
  ]);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: SUBSCRIBES }, []), [])[0]).toMatch(/self-subscribe \(standard 7\)/);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: FETCHES }, []), [])[0]).toMatch(/browser-in-component \(standard 6\)/);
});

test("an object layer that imports React, a .js file in an interface, and dsh outside @pol/ui fail", () => {
  const found = check(
    repo(
      {
        "market/board/src/index.ts": `import { useState } from "react";`,
        "market/board/src/client/old.js": "export const x = 1;",
        "packages/x/src/a.ts": `import { createSlotRenderer } from "@deepseek-ai/dsh-client-ui-renderer";`,
      },
      [],
    ),
    [],
  );
  expect(found.map((p) => p.split(" ")[1])).toEqual(expect.arrayContaining(["react-in-object", "js-in-client", "dsh-import"]));
});

test("what is listed passes; an entry that breaks nothing any more, or one main's list does not have, fails", () => {
  const listed: Exempt = { file: PAGE, rule: "dom-query", why: "not rewritten yet" };
  expect(check(repo({ [PAGE]: QUERY }, [listed]), [listed])).toEqual([]);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: CLEAN }, [listed]), [listed])).toEqual([expect.stringContaining("breaks it no more")]);
  rmSync(root, { recursive: true, force: true });
  expect(check(repo({ [PAGE]: QUERY }, [listed]), [])).toEqual([
    expect.stringContaining("is not in origin/main's list; the list only shrinks"),
    expect.stringContaining("1 entries, origin/main's has 0; the list only shrinks"),
  ]);
  rmSync(root, { recursive: true, force: true });
  const folder: Exempt = { file: "market/board/src/client/", rule: "dom-query", why: "not rewritten yet" };
  expect(check(repo({ [PAGE]: QUERY }, [folder]), [folder])).toEqual([]);
});

test("a package under packages/client/ is an interface plugin: all of its src/ is checked as one", () => {
  const found = check(
    repo(
      {
        "packages/client/ui-x/src/picker.tsx": QUERY,
        "packages/client/ui-x/src/index.ts": `import { useState } from "react";`,
      },
      [],
    ),
    [],
  );
  expect(found).toEqual([expect.stringMatching(/^packages\/client\/ui-x\/src\/picker\.tsx: dom-query \(standard 6\)/)]);
});

test("a page drawn by hand is the shell's in packages/client/ as in apps/web; the look's row and a testing helper are not pages", () => {
  const HAND = `export const page = () => document.createElement("div");`;
  const found = check(
    repo(
      {
        "apps/web/src/main.ts": HAND,
        "packages/client/ui-x/src/page.ts": HAND,
        "packages/client/ui-theme/src/index.ts": HAND,
        "packages/client/ui-x/src/testing.ts": HAND,
        "market/board/src/client/index.ts": HAND,
      },
      [],
    ),
    [],
  );
  expect(found.filter((p) => p.includes("hand-dom")).map((p) => p.split(":")[0])).toEqual([
    "apps/web/src/main.ts",
    "packages/client/ui-x/src/page.ts",
  ]);
});

test("code that moved keeps its entry by saying where it was; the list is never longer than main's", () => {
  const MOVED = "packages/client/ui-x/src/picker.tsx";
  const before: Exempt[] = [{ file: PAGE, rule: "dom-query", why: "not rewritten yet" }];
  const moved: Exempt = { file: MOVED, rule: "dom-query", why: "not rewritten yet", was: PAGE };
  expect(check(repo({ [MOVED]: QUERY }, [moved]), before)).toEqual([]);
  rmSync(root, { recursive: true, force: true });
  const elsewhere: Exempt = { ...moved, rule: "dom-query", was: "market/other/src/client/page.tsx" };
  expect(check(repo({ [MOVED]: QUERY }, [elsewhere]), before)).toEqual([expect.stringContaining("the list only shrinks")]);
  rmSync(root, { recursive: true, force: true });
  const second: Exempt = { file: "packages/client/ui-y/src/picker.tsx", rule: "dom-query", why: "not rewritten yet", was: [PAGE] };
  expect(check(repo({ [MOVED]: QUERY, [second.file]: QUERY }, [moved, second]), before)).toEqual([
    expect.stringContaining("2 entries, origin/main's has 1; the list only shrinks"),
  ]);
});

test("a style sheet in apps/web, or a stylesheet its page links, fails; a package's own sheet and the page's inline style pass", () => {
  const found = check(
    repo(
      {
        "apps/web/src/main.ts": "export {};",
        "apps/web/src/page.css": ".x { color: red; }",
        "apps/web/index.html": '<head><style>#landing { inset: 0; }</style><link rel="stylesheet" href="/src/page.css" /></head>',
        "market/board/src/client/board.css": ".board { color: red; }",
        [PAGE]: CLEAN,
      },
      [],
    ),
    [],
  );
  expect(found).toEqual([
    expect.stringMatching(/^apps\/web\/index\.html: web-style \(standard 27\)/),
    expect.stringMatching(/^apps\/web\/src\/page\.css: web-style \(standard 27\)/),
  ]);
  rmSync(root, { recursive: true, force: true });
  const clean = repo(
    { "apps/web/src/main.ts": "export {};", "apps/web/index.html": "<head><style>#landing { inset: 0; }</style></head>" },
    [],
  );
  expect(check(clean, [])).toEqual([]);
});

test("page-shell requires both city.bar and city.line on pages registered in main, exempting ui-desk, garden reader, and health", () => {
  const regMain = `export function apply(ctx) { ctx.slots.register({ name: "main", key: "board", store: s }, Page); }`;
  const storeDef = `import { defineStore } from "@pol/ui"; export const s = defineStore(() => ({ x: 0 }), () => ({}));`;
  const missingLine = `export function Page({ renderFactorySlot }) { return <>{renderFactorySlot("city.bar", { title: "B" })}</>; }`;
  const fullShell = `export function Page({ renderFactorySlot }) { return <>{renderFactorySlot("city.bar", { title: "B" })}{renderFactorySlot("city.line", {})}</>; }`;

  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: missingLine,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^market\/board\/src\/client\/index\.ts: page-shell \(standard 16\)/)]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: fullShell,
          "packages/client/ui-desk/src/client/index.ts": `export function apply(ctx) { ctx.slots.register({ name: "main", key: "shell.desk" }, Desk); }`,
          "packages/garden/src/client/index.ts": `export function apply(ctx) { ctx.slots.register({ name: "main", key: "garden-site" }, Site); }`,
          "market/health/src/client/index.ts": `export function apply(ctx) { ctx.slots.register({ name: "main", key: "health" }, Health); }`,
        },
        [],
      ),
      [],
    ),
  ).toEqual([]);
});

test("workshop-store requires market clients registered in main to pass a defineStore store", () => {
  const fullShell = `export function Page({ renderFactorySlot }) { return <>{renderFactorySlot("city.bar", { title: "B" })}{renderFactorySlot("city.line", {})}</>; }`;
  const noStoreReg = `export function apply(ctx) { ctx.slots.register({ name: "main", key: "board" }, Page); }`;
  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": noStoreReg,
          [PAGE]: fullShell,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^market\/board\/src\/client\/index\.ts: workshop-store \(standard 8\)/)]);
  rmSync(root, { recursive: true, force: true });

  const fakeStoreReg = `const store = {}; export function apply(ctx) { ctx.slots.register({ name: "main", key: "board", store }, Page); }`;
  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": fakeStoreReg,
          [PAGE]: fullShell,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^market\/board\/src\/client\/index\.ts: workshop-store \(standard 8\)/)]);
  rmSync(root, { recursive: true, force: true });

  const coreReg = `export function apply(ctx) { ctx.slots.register({ name: "main", key: "hall" }, Page); }`;
  expect(
    check(
      repo(
        {
          "packages/app-hall/src/client/index.ts": coreReg,
          "packages/app-hall/src/client/page.tsx": fullShell,
        },
        [],
      ),
      [],
    ),
  ).toEqual([]);
});

test("bare-han and untranslated-en enforce wrapped JSX strings and English pack coverage across manifests and t() calls", () => {
  const bareJsx = `export function Page({ renderFactorySlot }) { return <><span>未发送</span>{renderFactorySlot("city.bar", { title: "B" })}{renderFactorySlot("city.line", {})}</>; }`;
  const bareAttr = `export function Page({ renderFactorySlot }) { return <><input placeholder="搜索内容" />{renderFactorySlot("city.bar", { title: "B" })}{renderFactorySlot("city.line", {})}</>; }`;
  const storeDef = `import { defineStore } from "@pol/ui"; export const s = defineStore(() => ({ x: 0 }), () => ({}));`;
  const regMain = `export function apply(ctx) { ctx.slots.register({ name: "main", key: "board", locale: "board", store: s }, Page); }`;

  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: bareJsx,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^market\/board\/src\/client\/page\.tsx: bare-han \(standard 10\)/)]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: bareAttr,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^market\/board\/src\/client\/page\.tsx: bare-han \(standard 10\)/)]);
  rmSync(root, { recursive: true, force: true });

  const wrappedPage = `export function Page({ renderFactorySlot, t }) { return <><span>{t("已发布")}</span><span>{t("缺译句子")}</span>{renderFactorySlot("city.bar", { title: "B" })}{renderFactorySlot("city.line", {})}</>; }`;
  const enPack = {
    board: {
      [localeHashId("已发布")]: "Published",
      [localeHashId("看板", "manifest.name")]: "Board",
    },
    os: {},
  };
  const missingProblems = check(
    repo(
      {
        "packages/locale/src/locale/l10n/packs/en.json": JSON.stringify(enPack),
        "market/board/package.json": JSON.stringify({
          name: "@pol-market/board",
          pol: { name: "board", title: "看板", summary: "团队看板简介" },
        }),
        "market/board/src/client/index.ts": regMain,
        "market/board/src/client/store.ts": storeDef,
        [PAGE]: wrappedPage,
      },
      [],
    ),
    [],
  );
  expect(missingProblems).toEqual([
    expect.stringMatching(/^market\/board\/package\.json: untranslated-en \(standard 10\).*团队看板简介/),
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx:1: untranslated-en \(standard 10\).*缺译句子/),
  ]);
  rmSync(root, { recursive: true, force: true });

  const fullPack = {
    board: {
      [localeHashId("已发布")]: "Published",
      [localeHashId("缺译句子")]: "Translated sentence",
      [localeHashId("看板", "manifest.name")]: "Board",
      [localeHashId("团队看板简介", "manifest.about")]: "Team board summary",
    },
    os: {},
  };
  expect(
    check(
      repo(
        {
          "packages/locale/src/locale/l10n/packs/en.json": JSON.stringify(fullPack),
          "market/board/package.json": JSON.stringify({
            name: "@pol-market/board",
            pol: { name: "board", title: "看板", summary: "团队看板简介" },
          }),
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: wrappedPage,
        },
        [],
      ),
      [],
    ),
  ).toEqual([]);
});

const SAMPLE_TOKENS = `@layer tokens {
  :root {
    --ui-bg: #f7f6f2;
    --ui-raised: #ffffff;
    --ui-ink: #14202b;
    --ui-muted: #5f6b75;
    --ui-accent: #2e6fa6;
  }
}`;

test("undefined-ui-var flags undefined --ui-* tokens across client CSS while allowing tokens.css, local declarations, comments, and health", () => {
  const problems = check(
    repo(
      {
        "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
        "market/board/src/client/board.css": ".card { background: var(--ui-surface, var(--ui-bg)); }",
        "packages/app-hall/src/client/hall.css": ".hall { color: var(--ui-missing); }",
        "packages/client/ui-kit/src/box.css": ".box { border-color: var(--ui-nope); }",
        "market/health/src/client/health.css": ".h { background: var(--ui-surface, #f7f6f3); }",
        "market/health-desk/src/client/health-desk.css": ".hd { color: var(--ui-surface, #111); }",
      },
      [],
    ),
    [],
  );
  expect(problems).toEqual([
    expect.stringMatching(
      /^packages\/client\/ui-kit\/src\/box\.css:1:26: undefined-ui-var \(standard 27\): var\(--ui-nope\).*Fix: .*--ui-bg/,
    ),
    expect.stringMatching(/^packages\/app-hall\/src\/client\/hall\.css:1:20: undefined-ui-var \(standard 27\): var\(--ui-missing\).*Fix: /),
    expect.stringMatching(/^market\/board\/src\/client\/board\.css:1:25: undefined-ui-var \(standard 27\): var\(--ui-surface\).*Fix: /),
  ]);
  rmSync(root, { recursive: true, force: true });

  const clean = check(
    repo(
      {
        "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
        "market/board/src/client/board.css": `
          /* var(--ui-ghost) is ignored in comments */
          .card {
            --ui-local-tint: color-mix(in srgb, var(--ui-ink) 10%, transparent);
            background: var(--ui-local-tint);
            color: var(--ui-ink);
          }
        `,
      },
      [],
    ),
    [],
  );
  expect(clean).toEqual([]);
});

test("raw-css-color flags hardcoded hex/rgb/rgba/hsl/hsla literals while allowing tokens, transparent, currentColor, color-mix, ID selectors, strings, and comments", () => {
  const problems = check(
    repo(
      {
        "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
        "market/board/src/client/hex.css": ".a { background: var(--ui-bg, #f7f6f3); }",
        "market/board/src/client/rgb.css": ".b { color: rgba(20, 32, 43, 0.5); }",
        "packages/app-hall/src/client/hsl.css": ".c { border-color: hsl(210 50% 40%); }",
        "packages/client/ui-kit/src/hsla.css": ".d { background: hsla(210, 50%, 40%, 0.4); }",
        "market/health/src/client/health.css": ".h { color: #ff0000; }",
        "market/health-desk/src/client/health-desk.css": ".hd { color: rgb(1, 2, 3); }",
      },
      [],
    ),
    [],
  );
  expect(problems).toEqual([
    expect.stringMatching(
      /^packages\/client\/ui-kit\/src\/hsla\.css:1:18: raw-css-color \(standard 27\): hardcoded CSS color literal 'hsla\(\.\.\.\)'.*Fix: /,
    ),
    expect.stringMatching(
      /^packages\/app-hall\/src\/client\/hsl\.css:1:20: raw-css-color \(standard 27\): hardcoded CSS color literal 'hsl\(\.\.\.\)'.*Fix: /,
    ),
    expect.stringMatching(
      /^market\/board\/src\/client\/hex\.css:1:31: raw-css-color \(standard 27\): hardcoded CSS color literal '#f7f6f3'.*Fix: /,
    ),
    expect.stringMatching(
      /^market\/board\/src\/client\/rgb\.css:1:13: raw-css-color \(standard 27\): hardcoded CSS color literal 'rgba\(\.\.\.\)'.*Fix: /,
    ),
  ]);
  rmSync(root, { recursive: true, force: true });

  const clean = check(
    repo(
      {
        "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
        "market/board/src/client/clean.css": `
          /* #ff0000 rgb(0, 0, 0) hsl(0, 0%, 0%) */
          #app {
            background: color-mix(in srgb, var(--ui-ink) 10%, transparent);
            border: 1px solid currentColor;
            color: var(--ui-ink);
          }
          .badge::before {
            content: "#123456 rgba(0, 0, 0, 0.5)";
            background-image: url("data:image/svg+xml,<svg fill='#ffffff'/>");
          }
        `,
      },
      [],
    ),
    [],
  );
  expect(clean).toEqual([]);
});

test("check-ui-css-exempt.json ratchets legacy CSS token violations monotonically", () => {
  const CSS_FILE = "market/board/src/client/board.css";
  const ONE_COLOR = ".a { color: #112233; }";
  const TWO_COLORS = ".a { color: #112233; background: #445566; }";
  const CLEAN_CSS = ".a { color: var(--ui-ink); }";
  const listed: CssExempt = { file: CSS_FILE, rule: "raw-css-color", max: 1 };

  expect(
    check(
      repo(
        {
          "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
          [CSS_FILE]: ONE_COLOR,
          "scripts/check-ui-css-exempt.json": JSON.stringify([listed]),
        },
        [],
      ),
      [],
      [listed],
    ),
  ).toEqual([]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
          [CSS_FILE]: TWO_COLORS,
          "scripts/check-ui-css-exempt.json": JSON.stringify([listed]),
        },
        [],
      ),
      [],
      [listed],
    ),
  ).toEqual([expect.stringMatching(/2 raw CSS color literals exceed ratcheted max 1/)]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
          [CSS_FILE]: CLEAN_CSS,
          "scripts/check-ui-css-exempt.json": JSON.stringify([listed]),
        },
        [],
      ),
      [],
      [listed],
    ),
  ).toEqual([expect.stringContaining("breaks it no more: take the entry out")]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "packages/client/ui-theme/src/tokens.css": SAMPLE_TOKENS,
          [CSS_FILE]: ONE_COLOR,
          "scripts/check-ui-css-exempt.json": JSON.stringify([listed]),
        },
        [],
      ),
      [],
      [],
    ),
  ).toEqual([
    expect.stringContaining("is not in origin/main's list; the list only shrinks"),
    expect.stringContaining("1 entries, origin/main's has 0; the list only shrinks"),
  ]);
});

test("page-shell catches route-conditional null suppression of city.bar or city.line while allowing renderFactorySlot prop guards", () => {
  const regMain = `export function apply(ctx) { ctx.slots.register({ name: "main", key: "board", store: s }, Page); }`;
  const storeDef = `import { defineStore } from "@pol/ui"; export const s = defineStore(() => ({ x: 0 }), () => ({}));`;
  const suppressedBar = `export function Page({ sub, renderFactorySlot }) { const bar = !sub ? renderFactorySlot("city.bar", { title: "B" }) : null; return <>{bar}{renderFactorySlot("city.line", {})}</>; }`;
  const guardedBar = `export function Page({ env }) { const bar = env.renderFactorySlot ? env.renderFactorySlot("city.bar", { title: "B" }) : null; const line = env.renderFactorySlot ? env.renderFactorySlot("city.line", {}) : null; return <>{bar}{line}</>; }`;

  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: suppressedBar,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^market\/board\/src\/client\/index\.ts: page-shell \(standard 16\)/)]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "market/board/src/client/index.ts": regMain,
          "market/board/src/client/store.ts": storeDef,
          [PAGE]: guardedBar,
        },
        [],
      ),
      [],
    ),
  ).toEqual([]);
  rmSync(root, { recursive: true, force: true });

  expect(
    check(
      repo(
        {
          "packages/client/ui-multi/src/index.ts": `import { GoodPage } from "./good.tsx"; import { BarePage } from "./bare.tsx"; export function apply(ctx) { ctx.slots.register({ name: "main", key: "good" }, GoodPage); ctx.slots.register({ name: "main", key: "bare" }, BarePage); }`,
          "packages/client/ui-multi/src/good.tsx": `export function GoodPage({ renderFactorySlot }) { return <>{renderFactorySlot("city.bar", { title: "G" })}{renderFactorySlot("city.line", {})}</>; }`,
          "packages/client/ui-multi/src/bare.tsx": `export function BarePage() { return <div className="v2page"><main /></div>; }`,
        },
        [],
      ),
      [],
    ),
  ).toEqual([expect.stringMatching(/^packages\/client\/ui-multi\/src\/index\.ts: page-shell \(standard 16\)/)]);
});

test("no-suspense-null, no-client-lazy-suspense, no-blank-page-gate, and no-data-home reject lazy Suspense, blank page gates, and legacy data-home buttons", () => {
  expect(
    check(
      repo(
        {
          "packages/app-x/src/client/index.ts": `import { createElement, Suspense } from "react"; export const X = (p) => createElement(Suspense, { fallback: null }, p.children);`,
          "packages/app-y/src/client/index.ts": `import { lazy } from "react"; export const Y = lazy(() => import("./page.tsx"));`,
          "market/board/src/client/page.tsx": `export function BoardPage({ loaded, renderFactorySlot }) { if (!loaded) return null; return <div>{renderFactorySlot("city.bar", { title: "B" })}{renderFactorySlot("city.line", {})}</div>; }`,
          "market/spaces/src/client/page.tsx": `import { PageSkeleton } from "@pol/ui-kit/page-state"; export function SpacesPage({ renderFactorySlot }) { return <div>{renderFactorySlot("city.bar", { title: "S" })}{renderFactorySlot("city.line", {})}<PageSkeleton /></div>; }`,
          "packages/app-hall/src/client/lang.tsx": `import { PageSkeleton } from "@pol/ui-kit/page-state"; export function Lang() { return <PageSkeleton />; }`,
          "packages/app-vault/src/client/page.tsx": `import { PageSkeleton } from "@pol/ui-kit/page-state"; export function VaultPage({ renderFactorySlot }) { return <div>{renderFactorySlot("city.bar", { title: "V" })}{renderFactorySlot("city.line", {})}<PageSkeleton /></div>; }`,
          "market/ok/src/client/page.tsx": `import { SectionSkeleton } from "@pol/ui-kit/page-state"; export function OkPage({ loaded, renderFactorySlot }) { return <div>{renderFactorySlot("city.bar", { title: "O" })}{renderFactorySlot("city.line", {})}{loaded ? <main /> : <SectionSkeleton />}</div>; }`,
          "market/board/src/client/bar.tsx": `export const Home = () => <button type="button" data-home="">H</button>;`,
          "market/health/src/client/index.ts": `import { createElement, Suspense } from "react"; export const H = (p) => createElement(Suspense, { fallback: null }, p.children);`,
        },
        [],
      ),
      [],
    ),
  ).toEqual([
    expect.stringMatching(/^packages\/app-hall\/src\/client\/lang\.tsx: no-blank-page-gate \(standard 16\)/),
    expect.stringMatching(/^packages\/app-vault\/src\/client\/page\.tsx: no-blank-page-gate \(standard 16\)/),
    expect.stringMatching(/^packages\/app-x\/src\/client\/index\.ts: no-suspense-null \(standard 16\)/),
    expect.stringMatching(/^packages\/app-x\/src\/client\/index\.ts: no-client-lazy-suspense \(standard 16\)/),
    expect.stringMatching(/^packages\/app-y\/src\/client\/index\.ts: no-client-lazy-suspense \(standard 16\)/),
    expect.stringMatching(/^market\/board\/src\/client\/bar\.tsx: no-data-home \(standard 20\)/),
    expect.stringMatching(/^market\/board\/src\/client\/page\.tsx: no-blank-page-gate \(standard 16\)/),
    expect.stringMatching(/^market\/spaces\/src\/client\/page\.tsx: no-blank-page-gate \(standard 16\)/),
  ]);
});

test("auditEnglishPack enforces English webmanifests and Service.about coverage in packages", () => {
  const enPack = {
    os: {
      [localeHashId("时钟")]: "Clock",
    },
  };
  expect(
    check(
      repo(
        {
          "packages/locale/src/locale/l10n/packs/en.json": JSON.stringify(enPack),
          "apps/web/public/manifest.webmanifest": JSON.stringify({ name: "城邦", lang: "zh-CN" }),
          "packages/device/src/clock.ts": `export class Clock { static readonly about = { title: "时钟", summary: "告诉应用现在几点", version: "0.1.0" }; }`,
          "packages/boot/src/log.ts": `export const about = { title: "日志", summary: "打印这棵树的日志", version: "0.1.0" };`,
        },
        [],
      ),
      [],
    ),
  ).toEqual([
    expect.stringMatching(/^apps\/web\/public\/manifest\.webmanifest: untranslated-en \(standard 10\): "lang" must be "en"/),
    expect.stringMatching(/^apps\/web\/public\/manifest\.webmanifest: untranslated-en \(standard 10\): webmanifest contains Han/),
    expect.stringMatching(/^packages\/boot\/src\/log\.ts:1: untranslated-en \(standard 10\): about\.title "日志"/),
    expect.stringMatching(/^packages\/boot\/src\/log\.ts:1: untranslated-en \(standard 10\): about\.summary "打印这棵树的日志"/),
    expect.stringMatching(/^packages\/device\/src\/clock\.ts:1: untranslated-en \(standard 10\): about\.summary "告诉应用现在几点"/),
  ]);
  rmSync(root, { recursive: true, force: true });

  const completePack = {
    os: {
      [localeHashId("时钟")]: "Clock",
      [localeHashId("告诉应用现在几点")]: "Provide the current time to apps",
      [localeHashId("日志")]: "Log",
      [localeHashId("打印这棵树的日志")]: "Print logs for this component tree",
    },
  };
  expect(
    check(
      repo(
        {
          "packages/locale/src/locale/l10n/packs/en.json": JSON.stringify(completePack),
          "apps/web/public/manifest.webmanifest": JSON.stringify({ name: "Polis", lang: "en" }),
          "packages/device/src/clock.ts": `export class Clock { static readonly about = { title: "时钟", summary: "告诉应用现在几点", version: "0.1.0" }; }`,
          "packages/boot/src/log.ts": `export const about = { title: "日志", summary: "打印这棵树的日志", version: "0.1.0" };`,
        },
        [],
      ),
      [],
    ),
  ).toEqual([]);
});

test("enforces @layer on canonical shared stylesheets and unlayered CSS in workshop apps", () => {
  expect(
    check(
      repo(
        {
          "packages/client/ui-theme/src/tokens.css": ":root { --ui-ink: #14202b; }",
          "packages/client/ui-kit/src/kiln.css": ".kiln { color: var(--ui-ink); }",
          "market/board/src/client/board.css": "@layer parts { .board { color: var(--ui-ink); } }",
        },
        [],
      ),
      [],
    ),
  ).toEqual([
    expect.stringMatching(/^packages\/client\/ui-theme\/src\/tokens\.css: unlayered-shared-css \(standard 28\)/),
    expect.stringMatching(/^packages\/client\/ui-kit\/src\/kiln\.css: unlayered-shared-css \(standard 28\)/),
    expect.stringMatching(/^market\/board\/src\/client\/board\.css: layered-app-css \(standard 28\)/),
  ]);
});

test("enforces [no-client-thick-module], [no-client-service-call], and [no-slot-owner-callback] on packages with src/commands.ts", () => {
  const problems = check(
    repo(
      {
        "market/board/src/commands.ts": "export const commands = {};",
        "market/board/src/model.ts": `
          export interface BoardHostOwner {
            readonly id: string;
            readonly onPublish: (url: string) => Promise<void>;
          }
          export interface BoardPlaces {
            "board.host": { kind: "list"; scope: "root"; owner: BoardHostOwner };
            "board.wrapped": Readonly<{ readonly id: string; readonly onDone: () => void }>;
          }
        `,
        "market/board/src/client/face.ts": "export const makeFace = () => ({});",
        "market/board/src/client/extra.ts": `
          export default {
            inject: { optional: ["svc.stt"] },
            apply(subCtx) {
              const { store: s } = subCtx;
              return s;
            },
          };
        `,
        "market/board/src/client/arrow.ts": `
          export const apply = (appCtx) => {
            const { keys: k } = appCtx;
            return k;
          };
        `,
        "market/board/src/client/index.ts": `
          export const inject = { required: ["slots", "model.board"], optional: ["svc.ai"] };
          export function apply(appCtx) {
            const c = appCtx;
            const { files: f } = c;
            void f.read("cid");
            void c["garden"].of("did:zu:1");
          }
        `,
      },
      [],
    ),
    [],
  );

  expect(problems.some((p) => p.startsWith("[no-client-thick-module] market/board/src/client/face.ts:1:1") && p.includes("Fix:"))).toBe(
    true,
  );
  expect(problems.some((p) => p.startsWith("[no-client-service-call]") && p.includes("'svc.ai'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-client-service-call]") && p.includes("'svc.stt'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-client-service-call]") && p.includes("'store'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-client-service-call]") && p.includes("'keys'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-client-service-call]") && p.includes("'files'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-client-service-call]") && p.includes("'garden'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-slot-owner-callback]") && p.includes("'onPublish'") && p.includes("Fix:"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-slot-owner-callback]") && p.includes("'onDone'") && p.includes("Fix:"))).toBe(true);

  const clean = check(
    repo(
      {
        "packages/app-board/src/commands.ts": "export const commands = {};",
        "packages/app-board/src/model.ts": `
          export interface BoardPlaces {
            "board.host": { readonly episodeId: string };
          }
        `,
        "packages/app-board/src/client/index.ts": `
          import { bindCommands } from "@pol/ui/helpers";
          export const inject = ["slots", "model.board"];
          export function apply(ctx) {
            const store = makeStore();
            const cmds = bindCommands(ctx["model.board"].commands, "board");
            return { store, cmds };
          }
        `,
      },
      [],
    ),
    [],
  );
  expect(clean).toEqual([]);
});

test("enforces CLI-first client gates unconditionally on non-health plugins without src/commands.ts while exempting health apps", () => {
  const problems = check(
    repo(
      {
        "market/legacy/src/client/face.ts": "export const x = 1;",
        "market/legacy/src/client/index.ts": `
          export const inject = ["slots", "store"];
          export function apply(ctx) { return ctx.store; }
        `,
        "market/health/src/client/face.ts": "export const ok = 1;",
        "market/health-desk/src/client/face.ts": "export const ok = 1;",
      },
      [],
    ),
    [],
  );
  expect(problems.some((p) => p.startsWith("[no-client-thick-module] market/legacy/src/client/face.ts"))).toBe(true);
  expect(problems.some((p) => p.startsWith("[no-client-service-call] market/legacy/src/client/index.ts"))).toBe(true);
  expect(problems.some((p) => p.includes("market/health/"))).toBe(false);
  expect(problems.some((p) => p.includes("market/health-desk/"))).toBe(false);
});

test("auth-guard-awaits-boot flags workshop page.tsx sign-in and coordinator guards that omit useMe(loading) and useCity(loaded)", () => {
  const bad = check(
    repo(
      {
        "market/demos/src/client/page.tsx": `
          export function DemosPage({ useDemos, renderFactorySlot, t }) {
            const snap = useDemos((s) => s);
            const bar = renderFactorySlot("city.bar", { title: "Assistant" });
            return <div>{bar}{!snap.me ? <p>{t("Sign in to use Assistant.")}</p> : null}</div>;
          }
        `,
      },
      [],
    ),
    [],
  );
  expect(bad.some((p) => p.includes("auth-guard-awaits-boot"))).toBe(true);
  rmSync(root, { recursive: true, force: true });

  const clean = check(
    repo(
      {
        "market/demos/src/client/page.tsx": `
          export function DemosPage({ useDemos, useMe, useCity, renderFactorySlot, t }) {
            const snap = useDemos((s) => s);
            const loading = useMe((m) => m.loading === true);
            const loaded = useCity((c) => c.loaded);
            const bar = renderFactorySlot("city.bar", { title: "Assistant" });
            return <div>{bar}{!loading && loaded && !snap.me ? <p>{t("Sign in to use Assistant.")}</p> : null}</div>;
          }
        `,
      },
      [],
    ),
    [],
  );
  expect(clean.some((p) => p.includes("auth-guard-awaits-boot"))).toBe(false);
});

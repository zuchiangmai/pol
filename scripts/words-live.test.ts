import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { localeHashId } from "./i18n-audit.ts";
import { type Book, liveOf, lostSince, pruned, readBook } from "./words-live.ts";

const root = new URL("..", import.meta.url).pathname;

const book = (): Book => ({
  catalog: {
    hall: {
      live: { s: "活着" },
      dead: { s: "死了" },
      app: { s: "旧应用", ctx: "manifest.name" },
    },
    gone: { only: { s: "整域都没了" } },
  },
  meta: {
    hall: { key: ["live", "dead"], prev: { live: ["old1"], dead: ["old2"] } },
    gone: { key: ["only"] },
  },
  packs: {
    en: {
      hall: { live: "Alive", dead: "Dead", app: "Old app", old1: "Alive once", old2: "Dead once", stray: "Nobody", ctxed: "Said so" },
      gone: { only: "Gone" },
    },
  },
});

const ID: Record<string, string> = {
  活着: "live",
  死了: "dead",
  "manifest.name\u0004旧应用": "app",
  整域都没了: "only",
  只在包里: "stray",
  "某处\u0004带语境": "ctxed",
};
const hash = (s: string, ctx = ""): string => ID[ctx ? `${ctx}\u0004${s}` : s] ?? `?${s}`;

test("a sentence no longer said in the code leaves the catalogue, meta and every pack", () => {
  const out = pruned(book(), { said: new Set(["活着"]), pairs: new Set() }, hash);
  expect(out.book.catalog).toEqual({ hall: { live: { s: "活着" }, app: { s: "旧应用", ctx: "manifest.name" } } });
  expect(out.book.meta).toEqual({ hall: { key: ["live"], prev: { live: ["old1"] } } });
  expect(out.book.packs.en).toEqual({ hall: { live: "Alive", app: "Old app", old1: "Alive once" } });
  expect(out.dropped).toEqual({ sentences: 2, entries: 5 });
});

test("a line said in a context the code no longer writes leaves, with its pack entries", () => {
  const b = book();
  const withCtx: Book = { ...b, catalog: { hall: { ...b.catalog.hall, ctxed: { s: "带语境", ctx: "某处" } } } };
  const gone = pruned(withCtx, { said: new Set(["带语境"]), pairs: new Set() }, hash);
  expect(gone.book.catalog.hall?.ctxed).toBeUndefined();
  expect(gone.book.packs.en?.hall?.ctxed).toBeUndefined();
  const kept = pruned(withCtx, { said: new Set(["带语境", "某处"]), pairs: new Set() }, hash);
  expect(kept.book.catalog.hall?.ctxed).toEqual({ s: "带语境", ctx: "某处" });
});

test("an app's name or summary stays: records written before keep naming the app by it", () => {
  const out = pruned(book(), { said: new Set(), pairs: new Set() }, hash);
  expect(out.book.catalog.hall).toEqual({ app: { s: "旧应用", ctx: "manifest.name" } });
});

test("a pack entry with no catalogue line stays while the code says its sentence, or in the context the code says it in", () => {
  const out = pruned(book(), { said: new Set(["只在包里"]), pairs: new Set(["某处\u0004带语境"]) }, hash);
  expect(out.book.packs.en?.hall).toEqual({ app: "Old app", stray: "Nobody", ctxed: "Said so" });
});

test("the code's string literals and JSON values count as said, with the context each call gives", () => {
  const live = liveOf(root);
  expect(live.said.has("pol.langs")).toBe(true);
  expect(live.said.has("Follow browser")).toBe(true);
  expect(live.said.size).toBeGreaterThan(10_000);
  expect(live.pairs.size).toBeGreaterThan(300);
}, 120_000);

test("a page's inline script counts as said: the boot guard writes its words before any bundle loads", () => {
  const dir = mkdtempSync(join(tmpdir(), "words-live-"));
  try {
    mkdirSync(join(dir, "apps/web"), { recursive: true });
    writeFileSync(
      join(dir, "apps/web/index.html"),
      `<html><script id="boot-guard">const say = { retry: "只在页里" };</script><script type="module" src="/src/main.ts"></script></html>`,
    );
    expect(liveOf(dir).said.has("只在页里")).toBe(true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the repository's language files hold no sentence the code no longer says", () => {
  const out = pruned(readBook(root), liveOf(root));
  expect(out.dropped).toEqual({ sentences: 0, entries: 0 });
}, 120_000);

test("a translation taken out while the code still says its sentence is reported, and one moved or no longer said is not", () => {
  const dir = mkdtempSync(join(tmpdir(), "words-lost-"));
  const git = (...args: string[]): void => {
    execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], {
      stdio: "ignore",
    });
  };
  const hans = (domain: string, words: Readonly<Record<string, string>>): void => {
    mkdirSync(join(dir, "packages/locale/src/locale/l10n/hans"), { recursive: true });
    writeFileSync(
      join(dir, `packages/locale/src/locale/l10n/hans/${domain}.json`),
      JSON.stringify(Object.fromEntries(Object.entries(words).map(([s, text]) => [localeHashId(s), text]))),
    );
  };
  const code = (labels: Readonly<Record<string, string>>): void => {
    mkdirSync(join(dir, "market/demo/src"), { recursive: true });
    writeFileSync(join(dir, "market/demo/src/index.ts"), `export const LABELS = ${JSON.stringify(labels)};\n`);
  };
  try {
    git("init", "-q", "-b", "main");
    hans("demo", { Claimed: "已领取", Wednesday: "周三" });
    code({ claimed: "Claimed", day: "Wednesday" });
    git("add", "-A");
    git("commit", "-qm", "base");
    expect(lostSince(dir, "main")).toEqual([]);

    hans("demo", { Wednesday: "周三" });
    expect(lostSince(dir, "main")).toEqual([{ domain: "demo", id: localeHashId("Claimed"), text: "已领取" }]);

    hans("other", { Claimed: "已领取" });
    expect(lostSince(dir, "main")).toEqual([]);

    rmSync(join(dir, "packages/locale/src/locale/l10n/hans/other.json"));
    code({ day: "Wednesday" });
    expect(lostSince(dir, "main")).toEqual([]);

    rmSync(join(dir, "packages/locale/src/locale/l10n/hans/demo.json"));
    expect(lostSince(dir, "main")).toEqual([{ domain: "demo", id: localeHashId("Wednesday"), text: "周三" }]);
    expect(lostSince(dir, "no-such-branch")).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

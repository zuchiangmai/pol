import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type Book, liveOf, pruned, readBook } from "./words-live.ts";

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
  added: {
    hall: [
      { s: "新加的", en: "Added" },
      { s: "删掉的", en: "Removed" },
    ],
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
  新加的: "new",
  删掉的: "cut",
  只在包里: "stray",
  "某处\u0004带语境": "ctxed",
};
const hash = (s: string, ctx = ""): string => ID[ctx ? `${ctx}\u0004${s}` : s] ?? `?${s}`;

test("a sentence no longer said in the code leaves the catalogue, added.json, meta and every pack", () => {
  const out = pruned(book(), { said: new Set(["活着", "新加的"]), pairs: new Set() }, hash);
  expect(out.book.catalog).toEqual({ hall: { live: { s: "活着" }, app: { s: "旧应用", ctx: "manifest.name" } } });
  expect(out.book.added).toEqual({ hall: [{ s: "新加的", en: "Added" }] });
  expect(out.book.meta).toEqual({ hall: { key: ["live"], prev: { live: ["old1"] } } });
  expect(out.book.packs.en).toEqual({ hall: { live: "Alive", app: "Old app", old1: "Alive once" } });
  expect(out.dropped).toEqual({ sentences: 3, entries: 5 });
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

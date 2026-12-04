import { expect, test } from "vitest";
import { resolve } from "../src/locale/i18n.ts";

const layer = (locale: string, entries: Record<string, string>) => ({ domain: "clock", locale, tier: 4, entries, builtin: true });
const meta = { clock: { prev: { now: ["was"] } } };

test("a sentence said again keeps its earlier translation, marked stale, until it is translated anew", () => {
  const got = resolve(["ja"], [layer("ja", { was: "最初のバイト" })], meta);
  expect(got.get("clock")?.get("now")).toMatchObject({ text: "最初のバイト", stale: true });
});

test("the source language never falls back to an earlier sentence's words: the source says it now", () => {
  const got = resolve(["en"], [layer("en", { was: "First byte" })], meta);
  expect(got.get("clock")?.get("now")).toBeUndefined();
});

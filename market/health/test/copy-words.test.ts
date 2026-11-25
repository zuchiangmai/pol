// pol: words the owner keeps out of Health's Chinese text (owner 2026-11-24, as the desktop app's i18n check does):
// 读数 / 讀數 reads as inaccurate. Say 数据 or 条数据, or 指标 for a measure. Checked in every sentence Health gives
// t() and in the Traditional Chinese packs, which are made from the sources. 阅读数 (a view count) and 读数据 (to
// read data) are other words. Medical devices keep their English names (owner 2026-11-25): never 力板 for
// ForceDecks, here and in the desk's sentences, and the full name, VALD ForceDecks (owner 2026-11-25).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const BANNED = /(?<![阅閱閲])[读讀][数數](?![据據])/;
const root = join(import.meta.dirname, "..");
const packs = join(root, "..", "..", "packages", "locale", "src", "locale", "l10n", "packs");

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : [];
  });

it("no sentence of Health's says 读数", () => {
  const said = files(join(root, "src")).flatMap((f) =>
    [...readFileSync(f, "utf8").matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => `${f}: ${m[1]}`),
  );
  expect(said.length).toBeGreaterThan(100);
  expect(said.filter((s) => BANNED.test(s))).toEqual([]);
});

it("no Traditional Chinese pack says 讀數", () => {
  for (const name of ["zh-Hant.json", "zh-Hant-HK.json"]) {
    const pack = JSON.parse(readFileSync(join(packs, name), "utf8")) as Record<string, string>;
    expect(
      Object.values(pack).filter((s) => BANNED.test(s)),
      name,
    ).toEqual([]);
  }
});

it("no sentence of Health's or the desk's translates a device's name (力板)", () => {
  const said = [join(root, "src"), join(root, "..", "health-desk", "src")].flatMap((d) =>
    files(d).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => `${f}: ${m[1]}`)),
  );
  expect(said.filter((s) => s.includes("力板"))).toEqual([]);
});

it("names the device in full, VALD ForceDecks, in every sentence of Health's and the desk's", () => {
  const said = [join(root, "src"), join(root, "..", "health-desk", "src")].flatMap((d) =>
    files(d).flatMap((f) => [...readFileSync(f, "utf8").matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)].map((m) => `${f}: ${m[1]}`)),
  );
  expect(said.filter((s) => /(?<!VALD )ForceDecks/.test(s.slice(s.indexOf(": ") + 2)))).toEqual([]);
});

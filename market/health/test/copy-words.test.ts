import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { builtinPack } from "../../../packages/locale/src/locale/l10n/load.ts";

const BANNED = /(?<![阅閱閲])[读讀][数數](?![据據])/;
const root = join(import.meta.dirname, "..");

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

it("no Traditional Chinese pack says 讀數", async () => {
  for (const name of ["zh-Hant", "zh-Hant-HK"]) {
    const pack = (await builtinPack(name)) ?? {};
    const lines = [...Object.values(pack.health ?? {}), ...Object.values(pack["health-desk"] ?? {})];
    if (name === "zh-Hant") expect(lines.length, name).toBeGreaterThan(100);
    expect(
      lines.filter((s) => BANNED.test(s)),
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

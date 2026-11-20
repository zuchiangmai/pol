// An installed app answers at /<short name> (shell/addresses.ts), so every
// first part of an address that is someone else's is a reserved name
// (packages/device market.ts RESERVED_NAMES): the shell's routes, the React
// layer's V0.2 pages, and what the hosts answer outside the page. Read from
// the sources themselves, so a new page or a new location cannot slip past.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RESERVED_NAMES, SHORT_NAME } from "@pol/device";
import { expect, test } from "vitest";

const root = new URL("../../..", import.meta.url).pathname;
const read = (path: string): string => readFileSync(join(root, path), "utf8");
/** The names among `parts` an app could be published under. */
const names = (parts: Iterable<string>): string[] => [...new Set(parts)].filter((part) => SHORT_NAME.test(part)).sort();
const firsts = (source: string, pattern: RegExp): string[] => [...source.matchAll(pattern)].map((m) => m[1] ?? "");

test("the shell's own pages are reserved", () => {
  const main = read("apps/web/src/main.ts");
  const exact = firsts(main, /^ {2}"\/([a-z]+)": \{ draw:/gm);
  const prefixed = firsts(main, /^ {2}\["\/([a-z]+)\/",/gm);
  expect(exact).toContain("settings");
  expect(prefixed).toContain("app");
  expect(names([...exact, ...prefixed]).filter((name) => !RESERVED_NAMES.has(name))).toEqual([]);
});

test("the pages V0.2 had that lead elsewhere are reserved", () => {
  const ui = read("packages/ui/src/service.ts");
  const shell = firsts(/const SHELL_PAGES[^}]*\}/s.exec(ui)?.[0] ?? "", /^ {2}([a-z]+): "/gm);
  const pol = firsts(/const POL_PAGES[^;]*;/s.exec(ui)?.[0] ?? "", /"([a-z]+)"/g);
  const addresses = read("apps/web/src/shell/addresses.ts");
  const renamed = firsts(addresses, /\^\\\/([a-z]+)\(\\\/\|\$\)/g);
  const gone = firsts(/const V02_GONE[^;]*;/s.exec(addresses)?.[0] ?? "", /"([a-z.]+)"/g);
  expect(shell).toContain("kiln");
  expect(pol).toContain("workshop");
  expect(renamed).toEqual(["polis", "agora"]);
  expect(gone).toContain("proof");
  expect(names([...shell, ...pol, ...renamed, ...gone, "join", "visit", "link"]).filter((n) => !RESERVED_NAMES.has(n))).toEqual([]);
});

test("what the hosts answer outside the page is reserved", () => {
  const found: string[] = [];
  const pageless: string[] = [];
  for (const host of readdirSync(join(root, "deploy"))) {
    // Only a host that serves the page has apps at /<short name>; one that serves none (the test environment's
    // directory, deploy/devplc.zuzalu.ink) answers its own addresses without taking a name from any app.
    let conf = "";
    try {
      conf = read(`deploy/${host}/nginx.conf`);
    } catch {}
    if (conf !== "" && !/^\s*root \/srv\/pol\/site;/m.test(conf)) {
      pageless.push(host);
      continue;
    }
    for (const file of ["nginx.conf", "locations.inc"]) {
      let text: string;
      try {
        text = read(`deploy/${host}/${file}`);
      } catch {
        continue;
      }
      // A location that takes the whole first part (/market/, = /relay); not a file (/sw.js) and not one page under an
      // app's address (= /live/view, which 现场 does not use).
      found.push(...firsts(text, /location (?:= |\^~ )?\/([a-z0-9_-]+)\/? ?\{/g));
      // location ~ ^/(hub|relay|…)(/|$)
      for (const group of firsts(text, /location ~ \^\/\(([a-z0-9_|-]+)\)/g)) found.push(...group.split("|"));
    }
  }
  expect(found).toContain("market");
  expect(found).toContain("watcher");
  expect(pageless).toContain("devplc.zuzalu.ink");
  expect(names(found).filter((name) => !RESERVED_NAMES.has(name))).toEqual([]);
});

test("no app in market/ has a reserved name", () => {
  const apps = readdirSync(join(root, "market"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && SHORT_NAME.test(entry.name))
    .map((entry) => entry.name);
  expect(apps).toContain("health");
  expect(apps.filter((name) => RESERVED_NAMES.has(name))).toEqual([]);
});

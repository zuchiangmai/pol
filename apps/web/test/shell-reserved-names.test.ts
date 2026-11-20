// @vitest-environment happy-dom
//
// An installed app answers at /<short name> (ui-layout addresses.ts), so every
// first part of an address that is someone else's is a reserved name
// (packages/device market.ts RESERVED_NAMES): the shell's pages, as they
// register with the layout, V0.2's pages that lead elsewhere, and what the
// hosts answer outside the page. Read from where they are kept, so a new page
// or a new location cannot slip past.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RESERVED_NAMES, SHORT_NAME } from "@pol/device";
import * as renderer from "@pol/ui/renderer";
import { LayoutService, V02_PAGES } from "@pol/ui-layout";
import { V02_GONE } from "@pol/ui-layout/addresses";
import { Context } from "cordis";
import { expect, test } from "vitest";
import { ownPages } from "../src/shell/own-pages.ts";

const root = join(import.meta.dirname, "../../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
/** The names among `parts` an app could be published under. */
const names = (parts: Iterable<string>): string[] => [...new Set(parts)].filter((part) => SHORT_NAME.test(part)).sort();
const firsts = (source: string, pattern: RegExp): string[] => [...source.matchAll(pattern)].map((m) => m[1] ?? "");

test("the shell's own pages are reserved: the names their addresses take, read from the layout's table", async () => {
  const page = new Context();
  await page.plugin(renderer);
  await page.plugin(LayoutService);
  await page.plugin({
    name: "shell.pages",
    inject: ["layout"],
    apply(ctx: Context) {
      for (const own of ownPages(() => [])) ctx.layout.page(own);
    },
  });
  const layout = page.get("layout");
  const taken = [...(layout?.names() ?? [])];
  expect(taken).toContain("settings");
  expect(taken).toContain("app");
  expect(names(taken).filter((name) => !RESERVED_NAMES.has(name))).toEqual([]);
  // What the layout reserves is the kernel's list and the pages' own names.
  for (const name of taken) expect(layout?.reserved(name)).toBe(true);
  await page.fiber.dispose();
});

test("the pages V0.2 had that lead elsewhere are reserved", () => {
  const shell = Object.keys(V02_PAGES);
  const renamed = firsts(read("packages/client/ui-layout/src/addresses.ts"), /\^\\\/([a-z]+)\(\\\/\|\$\)/g);
  expect(shell).toContain("kiln");
  expect(renamed).toEqual(["polis", "agora"]);
  expect([...V02_GONE]).toContain("proof");
  expect(names([...shell, ...renamed, ...V02_GONE, "join", "visit", "link"]).filter((n) => !RESERVED_NAMES.has(n))).toEqual([]);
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

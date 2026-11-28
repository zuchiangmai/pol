// @vitest-environment happy-dom
//
// An installed app answers at /<short name> (ui-layout addresses.ts), so every
// first part of an address that is someone else's is a reserved name
// (packages/device market.ts RESERVED_NAMES): the shell's pages, as their
// rows register them with the layout when the page profile starts, V0.2's
// pages that lead elsewhere, and what the hosts answer outside the page. Read
// from where they are kept, so a new page or a new location cannot slip past.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { boot } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { RESERVED_NAMES, SHORT_NAME } from "@pol/device";
import { V02_PAGES } from "@pol/ui-layout";
import { SHIPPED_APPS, V02_GONE } from "@pol/ui-layout/addresses";
import type { Context } from "cordis";
import { expect, test, vi } from "vitest";

const root = join(import.meta.dirname, "../../..");
const read = (path: string): string => readFileSync(join(root, path), "utf8");
/** The names among `parts` an app could be published under. */
const names = (parts: Iterable<string>): string[] => [...new Set(parts)].filter((part) => SHORT_NAME.test(part)).sort();
const firsts = (source: string, pattern: RegExp): string[] => [...source.matchAll(pattern)].map((m) => m[1] ?? "");

/** Nothing answers here: the page starts from what it holds. */
const NOWHERE = "http://127.0.0.1:9";
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

test("the shell's own pages are reserved: the names their addresses take, read from the layout's table", async () => {
  const page = await boot(
    profiles.page,
    [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "insert", row: { id: "offline", name: "test-offline" } },
          ...(["link", "host", "garden"] as const).map((id) => ({ op: "config", id, config: { origin: NOWHERE } }) as const),
          ...(["store", "places"] as const).map((id) => ({ op: "config", id, config: { directory: NOWHERE, dev: true } }) as const),
        ],
      },
    ],
    // 工坊's, 设置's and 日志's rows are the device's; their code comes from the page's own table (src/main.ts), as here.
    {
      modules: {
        ...deviceModules,
        ...pageModules,
        "@pol/app-workshop": () => import("@pol/app-workshop"),
        "@pol/app-hall": () => import("@pol/app-hall"),
        "@pol/app-log": () => import("@pol/app-log"),
        "@pol/app-vault": () => import("@pol/app-vault"),
        "test-offline": async () => OFFLINE,
      },
    },
  );
  try {
    // The interface plugins of the device's rows (工坊's, 设置's, 日志's) come up once the row's model has.
    await page.loader.await();
    await vi.waitFor(
      () =>
        expect(
          page.ctx
            .get("layout")
            ?.pages()
            .map((p) => p.key),
        ).toEqual(expect.arrayContaining(["workshop", "app-hall", "app-log"])),
      { timeout: 5000 },
    );
    const layout = page.ctx.get("layout");
    // Each row of the page registered its own: the desktop, 便条, the identity pages, 工坊, 设置, 日志, the pages the
    // React layer draws.
    expect(layout?.pages().map((p) => p.key)).toEqual(
      expect.arrayContaining(["shell.home", "shell.notes", "shell.new", "shell.login", "workshop", "app-hall", "app-log", "shell.app"]),
    );
    const taken = [...(layout?.names() ?? [])];
    expect(taken).toContain("settings");
    expect(taken).toContain("app");
    expect(names(taken).filter((name) => !RESERVED_NAMES.has(name))).toEqual([]);
    // What the layout reserves is the kernel's list and the pages' own names.
    for (const name of taken) expect(layout?.reserved(name)).toBe(true);
  } finally {
    await page.dispose();
  }
});

test("the pages V0.2 had that lead elsewhere are reserved", () => {
  const shell = Object.keys(V02_PAGES);
  const renamed = firsts(read("packages/contract/src/routes.ts"), /\^\\\/([a-z]+)\(\\\/\|\$\)/g);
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

test("no app in market/ has a reserved name, and SHIPPED_APPS matches market/ manifests", () => {
  const dirs = readdirSync(join(root, "market"), { withFileTypes: true }).filter(
    (entry) => entry.isDirectory() && entry.name !== "dist" && entry.name !== "node_modules" && SHORT_NAME.test(entry.name),
  );
  const apps = dirs.map((entry) => entry.name);
  expect(apps).toContain("health");
  expect(apps).toContain("spaces");
  expect(apps).toContain("post");
  expect(apps.filter((name) => RESERVED_NAMES.has(name))).toEqual([]);
  const manifests = dirs
    .map((entry) => {
      const pkg = JSON.parse(read(`market/${entry.name}/package.json`)) as { pol?: { name?: string; title?: string } };
      return [pkg.pol?.name ?? entry.name, pkg.pol?.title ?? ""] as const;
    })
    .sort(([a], [b]) => a.localeCompare(b));
  expect([...SHIPPED_APPS].sort(([a], [b]) => a.localeCompare(b))).toEqual(manifests);
});

test("secondary shell client plugins lazy-load their page views while registering layout.page synchronously", () => {
  const targets = [
    { entry: "packages/app-push/src/client/index.ts", view: "./page.tsx" },
    { entry: "packages/app-log/src/client/index.ts", view: "./page.tsx" },
    { entry: "packages/upgrade/src/client/index.ts", view: "./guide.tsx" },
    { entry: "packages/app-passport/src/client/index.ts", view: "./booklet.tsx" },
  ] as const;
  for (const { entry, view } of targets) {
    const source = read(entry);
    expect(source, `${entry} should not statically import ${view} at runtime`).not.toMatch(
      new RegExp(`^import\\s+(?!type\\b)[^;\\n]*["']${view.replace(".", "\\.")}["']`, "m"),
    );
    expect(source, `${entry} should lazy-load ${view}`).toContain(`import("${view}")`);
    expect(source, `${entry} should keep layout.page synchronous`).toMatch(/layout\.page\(/);
  }
});

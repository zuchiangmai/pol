import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pageModules } from "@pol/bundle-page/modules";
import { build } from "vite";
import { expect, test } from "vitest";
import web from "../package.json" with { type: "json" };
import { moduleFiles } from "../release-assets.ts";

test("static release dependencies reject missing transitive CSS and terminate on cycles", () => {
  const graph = new Map([
    ["view.js", ["controls.js"]],
    ["controls.js", ["view.js", "tag.css"]],
  ]);
  expect(() => moduleFiles(graph, "demos", "view.js")).toThrow(/demos.*tag.css/);
  graph.set("tag.css", ["icon.svg"]);
  expect(() => moduleFiles(graph, "demos", "view.js")).toThrow(/demos.*icon.svg/);
  graph.set("icon.svg", []);
  expect(moduleFiles(graph, "demos", "view.js")).toEqual(["/view.js", "/controls.js", "/icon.svg", "/tag.css"]);
});

test("the shipped market release pins each entry to its static scripts, styles and nested assets", async () => {
  const outDir = mkdtempSync(join(tmpdir(), "pol-web-release-"));
  const read = (path: string) => readFileSync(join(outDir, path), "utf8");
  const prev = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    await build({ configFile: join(import.meta.dirname, "../vite.config.ts"), logLevel: "silent", build: { outDir } });
    const { release, modules, files, entries, external, rev, lazy } = JSON.parse(read("release-assets.json"));
    const version = JSON.parse(read("version.json"));
    expect(version.version).toBe(web.version);
    expect(release).toEqual({ version: web.version, commit: version.dirty ? "" : version.commit });
    expect(JSON.parse(read("precache.json"))).not.toContain("/release-assets.json");
    const expected = Object.keys(pageModules)
      .filter((key) => key.startsWith("@pol-market/") && !key.startsWith("@pol-market/health"))
      .map((key) => key.replace(/^@pol-market\/([^/]+)\/client$/, "@pol-view/$1"));
    expect(Object.keys(modules).sort()).toEqual(expected.sort());
    expect(read("index.html")).toContain(`"release":"${rev}"`);
    expect(external["@pol-view/events"]).toContain("react");
    expect(lazy.every((path: string) => files[path])).toBe(true);
    expect(Object.keys(entries).sort()).toEqual(expected.sort());
    expect(new Set(Object.values(entries)).size).toEqual(expected.length);
    const used = new Set<string>();
    for (const id of expected) {
      const paths: string[] = modules[id];
      expect(paths[0]).toBe(entries[id]);
      expect(paths[0]).toMatch(/^\/assets\/.+\.js$/);
      expect(new Set(paths).size).toBe(paths.length);
      for (const path of paths) used.add(path);
    }
    const demos: string[] = modules["@pol-view/demos"];
    expect(demos[0]).not.toBe(modules["@pol-market/demos"][0]);
    expect(demos.some((path) => path.includes("/tag-input-") && path.endsWith(".js"))).toBe(true);
    expect(demos.some((path) => path.includes("/tag-input-") && path.endsWith(".css"))).toBe(true);
    expect(demos.some((path) => path.endsWith(".wasm") && path.includes("/sqlite3-"))).toBe(true);
    expect(demos.some((path) => path.endsWith(".bcmap"))).toBe(false);
    expect(new Set(Object.keys(files))).toEqual(used);
    const digests: Record<string, string> = {};
    for (const path of used) {
      const bytes = readFileSync(join(outDir, path));
      const integrity = `sha256-${createHash("sha256").update(bytes).digest("base64")}`;
      expect(files[path]).toEqual({ bytes: bytes.byteLength, integrity });
      digests[path] = integrity;
    }
    const sw = read("sw.js");
    const assignment = /^self\.__POL_MODULE_ASSETS__ = (.+);$/m.exec(sw)?.[1];
    expect(JSON.parse(assignment ?? "{}")).toEqual(digests);
  } finally {
    process.env.NODE_ENV = prev;
    rmSync(outDir, { recursive: true, force: true });
  }
}, 180_000);

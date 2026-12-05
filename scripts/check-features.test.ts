import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Window } from "happy-dom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { actOnRef, formatSnapshot, inspectWorkshopApp, snapshotDom } from "./browse.ts";
import { buildFeatureMap, check as checkFeatures } from "./check-features.ts";
import { localeHashId } from "./i18n-audit.ts";

let tempDir: string | undefined;
afterEach(() => {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = undefined;
});

function fixtureRepo(files: Record<string, string>): string {
  tempDir = mkdtempSync(join(tmpdir(), "pol-features-"));
  for (const [rel, content] of Object.entries(files)) {
    const full = join(tempDir, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return tempDir;
}

describe("check-features structured feature map gate", () => {
  test("detects missing or drifted feature-map entries and missing main/client bundle wiring with Fix guidance", () => {
    const root = fixtureRepo({
      "packages/bundle-page/src/modules.ts": `export const pageModules = { "@pol-market/board": () => import("@pol-market/board"), "@pol-market/board/client": () => import("@pol-market/board/client") };`,
      "packages/client/ui-desk/package.json": JSON.stringify({ name: "@pol/ui-desk" }),
      "packages/client/ui-desk/src/index.ts": `export function apply(ctx: any) { ctx.layout.page({ key: "home", exact: ["/"] }); ctx.slots.register({ name: "main", key: "home" }, null); }`,
      "market/board/package.json": JSON.stringify({
        name: "@pol-market/board",
        pol: { name: "board", title: "Board", summary: "City notices", category: "Space", default: true },
      }),
      "market/board/src/client/index.ts": "export function apply() {}",
    });
    const missing = checkFeatures(root, false);
    expect(missing).toHaveLength(1);
    expect(missing[0]).toContain("Fix:");

    expect(checkFeatures(root, true)).toEqual([]);
    expect(checkFeatures(root, false)).toEqual([]);

    writeFileSync(
      join(root, "packages/bundle-page/src/modules.ts"),
      `export const pageModules = { "@pol-market/board/client": () => import("@pol-market/board/client") };`,
    );
    const unwiredMain = checkFeatures(root, false);
    expect(unwiredMain.some((p) => p.includes("dual-surface app main module is not registered") && p.includes("Fix:"))).toBe(true);

    writeFileSync(
      join(root, "packages/bundle-page/src/modules.ts"),
      `export const pageModules = { "@pol-market/board": () => import("@pol-market/board"), "@pol-market/board/client": () => import("@pol-market/board/client") };`,
    );
    writeFileSync(
      join(root, "market/board/package.json"),
      JSON.stringify({
        name: "@pol-market/board",
        pol: { name: "board", title: "Renamed Board", summary: "City notices", category: "Space", default: true },
      }),
    );
    const drifted = checkFeatures(root, false);
    expect(drifted.some((p) => p.includes('workshop app "board" metadata drifted') && p.includes("Fix:"))).toBe(true);
  });

  test("maps manifest title, summary, and category to English via en.json", () => {
    const titleSrc = "NoticesZh";
    const summarySrc = "SummaryZh";
    const root = fixtureRepo({
      "packages/locale/src/locale/l10n/packs/en.json": JSON.stringify({
        board: {
          [localeHashId(titleSrc, "manifest.name")]: "Notices",
          [localeHashId(summarySrc, "manifest.about")]: "City notices and updates",
        },
      }),
      "market/board/package.json": JSON.stringify({
        name: "@pol-market/board",
        pol: { name: "board", title: titleSrc, summary: summarySrc, category: "活动", default: true },
      }),
    });
    const map = buildFeatureMap(root);
    expect(map.apps).toEqual([
      {
        id: "board",
        package: "@pol-market/board",
        route: "/board",
        title: "Notices",
        summary: "City notices and updates",
        category: "Events",
        audience: ["resident"],
        defaultInstalled: true,
        bundledClient: false,
        offlineReady: true,
      },
    ]);
  });
});

describe("browse low-token DOM snapshot and workshop inspector", () => {
  test("assigns @eN interactive refs, formats compact output, and executes click and fill actions", () => {
    const win = new Window();
    try {
      win.document.body.innerHTML = `
        <section>
          <h1>City Bulletin</h1>
          <input placeholder="Notice title" value="" />
          <button type="button">Publish</button>
          <span hidden>secret hidden text</span>
        </section>
      `;
      let clicked = false;
      const btn = win.document.querySelector("button");
      btn?.addEventListener("click", () => {
        clicked = true;
      });
      const snap = snapshotDom(win.document.body, "Bulletin");
      expect(snap.headings).toEqual(["City Bulletin"]);
      expect(snap.textPreview).not.toContain("secret hidden text");
      expect(snap.elements.map((e) => `${e.ref}:${e.tag}:${e.label}`)).toEqual(["@e1:input:Notice title", "@e2:button:Publish"]);
      actOnRef(snap, { kind: "fill", ref: "@e1", value: "Water shutoff" });
      actOnRef(snap, { kind: "click", ref: "@e2" });
      expect(win.document.querySelector("input")?.value).toBe("Water shutoff");
      expect(clicked).toBe(true);
      expect(formatSnapshot(snap, { offline: true })).toContain('@e2 <button> "Publish"');
    } finally {
      win.close();
    }
  });

  test("mounts real @pol-market/bulletin offline with dead host, extracts @eN controls, and disposes with zero leaks", async () => {
    const errors: string[] = [];
    const spy = vi.spyOn(console, "error").mockImplementation((...args) => {
      errors.push(args.map(String).join(" "));
    });
    try {
      const repoRoot = join(import.meta.dirname, "..");
      const res = await inspectWorkshopApp({
        rootDir: repoRoot,
        appId: "bulletin",
        role: "coordinator",
        offline: true,
      });
      expect(res.snapshot.elements.length).toBeGreaterThan(0);
      expect(res.leakedUnitsAfterDispose).toBe(0);
      expect(res.leakedSlotsAfterDispose).toBe(0);
      expect(errors.filter((line) => line.includes("SlotErrorBoundary") || line.includes("useLink"))).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  }, 15_000);
});

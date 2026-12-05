import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { APP_ART } from "@pol/contract/market";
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

  test("enforces bundle-device modules, SHIPPED_APPS, POL_APPS, and unique APP_ART icons for built-in market apps", () => {
    const art = APP_ART.find((p) => p !== "p-passport" && p !== "p-pithos") ?? APP_ART[0];
    const root = fixtureRepo({
      "packages/bundle-page/src/modules.ts": `export const pageModules = { "@pol-market/board": () => import("@pol-market/board"), "@pol-market/board/client": () => import("@pol-market/board/client") };`,
      "packages/bundle-device/src/modules.ts": `export const marketObjectModules = {};`,
      "packages/contract/src/routes.ts": `export const V02_APPS = new Map([["bulletin", "Bulletin"]]);\nexport const SHIPPED_APPS = new Map([...V02_APPS]);`,
      "packages/upgrade/src/records.ts": `export const POL_APPS = ["bulletin"];`,
      "market/board/package.json": JSON.stringify({
        name: "@pol-market/board",
        pol: { name: "board", title: "Board", summary: "City notices", category: "工具", icon: art, default: false },
      }),
      "market/board/src/client/index.ts": "export function apply() {}",
      "market/polls/package.json": JSON.stringify({
        name: "@pol-market/polls",
        pol: { name: "polls", title: "Polls", summary: "Quick polls", category: "工具", icon: art, default: false },
      }),
    });
    expect(checkFeatures(root, true)).toEqual([]);
    const issues = checkFeatures(root, false);
    expect(issues.some((p) => p.includes("packages/bundle-device/src/modules.ts") && p.includes("@pol-market/board"))).toBe(true);
    expect(issues.some((p) => p.includes("SHIPPED_APPS") && p.includes('"board"'))).toBe(true);
    expect(issues.some((p) => p.includes("POL_APPS") && p.includes('"board"'))).toBe(true);
    expect(issues.some((p) => p.includes(`icon "${art}" is already used by built-in market app "board"`))).toBe(true);

    writeFileSync(
      join(root, "market/polls/package.json"),
      JSON.stringify({
        name: "@pol-market/polls",
        pol: { name: "polls", title: "Polls", summary: "Quick polls", category: "工具", icon: "p-passport", default: false },
      }),
    );
    const homeMark = checkFeatures(root, false);
    expect(homeMark.some((p) => p.includes('icon "p-passport" is reserved for home built-in apps'))).toBe(true);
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

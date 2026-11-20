// @vitest-environment happy-dom
//
// The upgrade's page in the shell: the shell draws nothing of it itself. Its
// two addresses are a page the React layer registers (packages/ui pages),
// drawn by the view the upgrade row shows (packages/upgrade) in `main`, and by
// nothing when the row shows none; the address then leads nowhere. The
// desktop and 登录 lead there only while that row shows its page
// (packages/client/ui-identity pages.ts, read as source: those pages are drawn
// by hand until P2 rewrites them).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { boot } from "@pol/boot";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { deviceModules, RESERVED_NAMES } from "@pol/device";
import { MISSING_PAGE } from "@pol/ui-layout";
import { GUIDE } from "@pol/upgrade/device";
import type { Context } from "cordis";
import { expect, test } from "vitest";

const root = join(import.meta.dirname, "../../..");
const pages = readFileSync(join(root, "packages/client/ui-identity/src/pages.ts"), "utf8");
/** The source of one of the identity pages' functions, up to the end of its body. */
const fn = (name: string): string => new RegExp(`^ {2}async function ${name}\\(.*?^ {2}}`, "ms").exec(pages)?.[0] ?? "";

/** Nothing answers here: the page starts from what it holds. */
const NOWHERE = "http://127.0.0.1:9";
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

test("/upgrade and /upgrade/key are drawn by the upgrade row's view, nothing else under them is, and no app can be published under the name", async () => {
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
    { modules: { ...deviceModules, ...pageModules, "test-offline": async () => OFFLINE } },
  );
  try {
    const layout = page.ctx.layout;
    /** The entries of `main` that may draw an address, best first. */
    const drawers = (address: string) => {
      layout.go(address);
      return layout.entriesAt(layout.panelInfo.getSnapshot());
    };
    expect(GUIDE).toBe("upgrade");
    const missing = { key: MISSING_PAGE, sub: "" };
    // The view under the row's name, at "" or "key"; with no such view in main the last one says nothing answers.
    expect(drawers("/upgrade")).toEqual([{ key: GUIDE, sub: "" }, missing]);
    expect(drawers("/upgrade/")).toEqual([{ key: GUIDE, sub: "" }, missing]);
    expect(drawers("/upgrade/key")).toEqual([{ key: GUIDE, sub: "key" }, missing]);
    // Exact addresses: one under them that is not one of the two is not the upgrade's.
    expect(drawers("/upgrade/else")).toEqual([missing]);
    expect(RESERVED_NAMES.has("upgrade")).toBe(true);
  } finally {
    await page.dispose();
  }
});

test("the desktop leads to the page someone V0.2 left an identity for, 登录 has the old recovery key as a third way, both only while the row shows its page", () => {
  const toUpgrade = fn("toUpgrade");
  expect(toUpgrade).toContain('!ui()?.has("upgrade")');
  expect(toUpgrade).toContain('layout.go("/upgrade", { replace: true })');
  // Coming back from the page is not led there again: the visitor's desktop is drawn instead.
  expect(toUpgrade).toContain('at().from === "/upgrade"');
  expect(pages).not.toContain("continue-page");
  expect(pages).not.toContain("continuePage");

  const receive = fn("receive");
  expect(receive).toContain('ui()?.has("upgrade") && choice(tId("我有旧版的恢复密钥"), tId("从旧版迁移身份"), "/upgrade/key", false)');
  expect(receive.indexOf('"/recover"')).toBeLessThan(receive.indexOf('"/upgrade/key"'));
});

test("the recovery key's screens, opened by the upgrade's page for a did:zu made there, come back to it", () => {
  const page = fn("keyPage");
  expect(page).toContain('const after = at().from === "/upgrade" ? "/upgrade" : "/";');
  // Whether the key is saved there or was saved already.
  expect(page).toContain("done: () => go(after),");
  expect(page).toContain('if (!held || person.recovery() !== "unsaved") return go(after);');
});

// @vitest-environment happy-dom
//
// The upgrade's page in the shell: the shell draws nothing of it itself. Its
// two addresses are a page the React layer registers (packages/ui pages),
// drawn by the view the upgrade row shows (packages/upgrade) in `main`, and by
// nothing when the row shows none; the address then leads nowhere. The
// desktop and 登录 lead there only while that row shows its page: that is
// ui-identity's, and tested there (packages/client/ui-identity test/client.test.tsx).

import { boot } from "@pol/boot";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import { deviceModules, RESERVED_NAMES } from "@pol/device";
import { MISSING_PAGE } from "@pol/ui-layout";
import { GUIDE } from "@pol/upgrade/device";
import type { Context } from "cordis";
import { expect, test } from "vitest";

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

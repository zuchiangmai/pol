// @vitest-environment happy-dom
//
// Real profile loader composition & offline test for @pol/app-pod + @pol/app-pod/client:
// boots `profiles.page` completely offline (`NOWHERE`), navigates to `/settings/pod`,
// verifies offline rendering & `.car` export, and verifies unloading `app-pod` removes
// both `model.pod` and the UI route/slot registration.

import { boot } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { pageModules } from "@pol/bundle-page/modules";
import { profiles } from "@pol/cli";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { POD_HOME } from "../src/index.ts";

vi.hoisted(() => {
  globalThis.localStorage?.setItem("pol.langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOWHERE = "http://127.0.0.1:9";
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

afterEach(() => {
  document.body.replaceChildren();
});

test("profiles.page boots Pod offline, renders /settings/pod, exports .car offline, and revokes registrations on unload", async () => {
  const page = await boot(
    profiles.page,
    [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "offline", name: "test-offline" } },
          ...(["link", "host", "garden"] as const).map((id) => ({ op: "config", id, config: { origin: NOWHERE } }) as const),
          ...(["store", "places"] as const).map((id) => ({ op: "config", id, config: { directory: NOWHERE, dev: true } }) as const),
          { op: "config", id: "store", config: { directory: NOWHERE, dev: true, keep: "memory" } },
          { op: "config", id: "files", config: { keep: "memory" } },
          { op: "config", id: "data", config: { space: "personal", keep: "memory" } },
          { op: "config", id: "data-health", config: { space: "health", keep: "memory" } },
        ],
      },
    ],
    {
      modules: {
        ...deviceModules,
        ...pageModules,
        "@pol/app-services": () => import("@pol/app-services"),
        "@pol/app-log": () => import("@pol/app-log"),
        "@pol/app-pod": () => import("../src/index.ts"),
        "@pol/app-pod/client": () => import("../src/client/index.ts"),
        "@pol/app-hall": () => import("@pol/app-hall"),
        "@pol/app-workshop": () => import("@pol/app-workshop"),
        "@pol/app-push": () => import("@pol/app-push"),
        "@pol/app-passport": () => import("@pol/app-passport"),
        "@pol/garden/device": () => import("@pol/garden/device"),
        "@pol/upgrade/device": () => import("@pol/upgrade/device"),
        "test-offline": async () => OFFLINE,
      },
    },
  );
  try {
    await page.loader.await();
    const box = document.createElement("div");
    document.body.append(box);
    const unmount = page.ctx.uiRenderer.mount(box);

    await vi.waitFor(() => {
      expect(
        page.ctx
          .get("layout")
          ?.pages()
          .map((p) => p.key),
      ).toContain("app-pod");
    });

    page.ctx.get("layout")?.go(POD_HOME);
    await vi.waitFor(() => {
      expect(box.textContent).toContain("个人数据舱（Pod）");
      expect(box.textContent).toContain("导出 .car");
    });

    // Offline export works without any network!
    const model = page.ctx.get("model.pod");
    expect(model).toBeDefined();
    const chunks = await model!.exportCar();
    expect(chunks.length).toBeGreaterThan(0);

    // Unload `app-pod` fiber -> `model.pod` goes away and `app-pod-ui` unregisters its page!
    page.loader.remove("app-pod");
    await vi.waitFor(() => {
      expect(page.ctx.get("model.pod")).toBeUndefined();
      expect(
        page.ctx
          .get("layout")
          ?.pages()
          .some((p) => p.key === "app-pod"),
      ).toBe(false);
    });

    unmount();
  } finally {
    await page.dispose();
  }
});

// @vitest-environment happy-dom

import { createReleaseBridge, type SoftwareAction } from "@pol/ui/fresh";
import { createPageRelease } from "@pol/ui/release";
import { expect, test, vi } from "vitest";

const release = { version: "1.2.3", commit: "abcd" };
const ids = ["@pol-market/events", "@pol-view/events"];
const entries = Object.fromEntries(ids.map((id) => [id, `/assets/plugins/abcd/${id}/client.js`]));
const platform = Object.fromEntries(ids.map((id) => [id, async () => ({ default: { shared: { n: 1 } } })]));

test("a saved Events factory can wait unevaluated until first use and leave with its styles", async () => {
  const evaluate = vi.fn();
  const save = vi.fn(async () => {});
  const load = vi.fn(async (url: string) => {
    const id = ids.find((name) => entries[name] === url);
    if (!id) throw new Error(url);
    window.__ModuleLoader__?.load({
      id,
      factory(require) {
        evaluate(id);
        return { id, shared: require("shared") };
      },
      meta: () => ({ stylesheets: { "a.css": { text: () => ".demo{}" } } }),
    });
  });
  const failed = vi.fn();
  const page = createPageRelease(release, {
    failed,
    entries,
    integrity: Object.fromEntries(Object.values(entries).map((u) => [u, "sha256-test"])),
    platform,
    load,
    save,
  });
  try {
    await page.prefetch("events");
    expect(save).toHaveBeenCalledWith("install", ids);
    expect(load).toHaveBeenCalledTimes(2);
    expect(evaluate).not.toHaveBeenCalled();
    expect(document.querySelector("[data-plugin]")).toBeNull();
    const view = page.modules["@pol-market/events/client"];
    const pair = await Promise.all([view?.(), view?.()]);
    expect(pair[0]).toBe(pair[1]);
    expect(pair[0]).toMatchObject({ id: ids[1], shared: { n: 1 } });
    expect(evaluate).toHaveBeenCalledTimes(1);
    expect(document.querySelector("[data-plugin]")?.textContent).toBe(".demo{}");
    expect(page.accepts({ ...release, commit: "new" })).toBe(false);
    expect(page.accepts(release)).toBe(true);
    page.failed("events");
    expect(failed).toHaveBeenCalledWith(ids);
    await page.remove("events");
    expect(save).toHaveBeenCalledWith("uninstall", ids);
    expect(document.querySelector("[data-plugin]")).toBeNull();
  } finally {
    await page.dispose();
  }
});

test("a failed software save never registers or evaluates its contents", async () => {
  const load = vi.fn();
  const save = vi.fn().mockRejectedValue(new Error("disk full"));
  const page = createPageRelease(release, {
    entries,
    integrity: Object.fromEntries(Object.values(entries).map((u) => [u, "sha256-test"])),
    platform,
    load,
    save,
  });
  try {
    await expect(page.prefetch("events")).rejects.toThrow("disk full");
    expect(load).not.toHaveBeenCalled();
  } finally {
    await page.dispose();
  }
});

test("cross-generation boot tolerates Missing release on open under old worker and replays open plus ready on controllerchange", async () => {
  delete document.documentElement.dataset.polReady;
  const swTarget = new EventTarget();
  let controllerUrl = "https://zuchiangmai.com/sw.js?files=2";
  let activeGeneration: "old" | "new" = "old";
  const calls: { readonly action: SoftwareAction; readonly ids?: readonly string[] | undefined }[] = [];

  const sw = Object.assign(swTarget, {
    get controller() {
      return { scriptURL: controllerUrl } as ServiceWorker;
    },
  });

  const software = vi.fn(async (action: SoftwareAction, nextIds?: string[]): Promise<void> => {
    calls.push({ action, ids: nextIds });
    if (activeGeneration === "old" && (action === "open" || action === "ready")) {
      throw new Error("Missing release");
    }
  });

  const bridge = createReleaseBridge({
    sw,
    workerPath: "/sw.js?files=2",
    doc: document,
    software,
  });

  const load = vi.fn(async (url: string) => {
    const id = ids.find((name) => entries[name] === url);
    if (!id) throw new Error(url);
    window.__ModuleLoader__?.load({
      id,
      factory(require) {
        return { id, shared: require("shared") };
      },
    });
  });

  const failed = vi.fn();
  const page = createPageRelease(release, {
    failed,
    entries,
    integrity: Object.fromEntries(Object.values(entries).map((u) => [u, "sha256-test"])),
    platform,
    load,
    save: bridge.save,
  });

  const viewId = "@pol-view/events";
  try {
    bridge.observeReady();
    const view = page.modules["@pol-market/events/client"];
    await expect(view?.()).resolves.toMatchObject({ id: viewId, shared: { n: 1 } });
    expect(failed).not.toHaveBeenCalled();

    document.documentElement.dataset.polReady = "1";
    await Promise.resolve();
    await Promise.resolve();

    expect(calls).toEqual([
      { action: "open", ids: [viewId] },
      { action: "ready", ids: undefined },
    ]);

    calls.length = 0;
    controllerUrl = "https://zuchiangmai.com/sw.js?files=2";
    activeGeneration = "new";
    swTarget.dispatchEvent(new Event("controllerchange"));
    await Promise.resolve();
    await Promise.resolve();

    expect(calls).toEqual([
      { action: "open", ids: [viewId] },
      { action: "ready", ids: undefined },
    ]);

    await expect(bridge.save("install", ids)).resolves.toBeUndefined();
    await bridge.save("uninstall", [viewId]);
    calls.length = 0;
    swTarget.dispatchEvent(new Event("controllerchange"));
    await Promise.resolve();
    expect(calls).toEqual([{ action: "ready", ids: undefined }]);
  } finally {
    delete document.documentElement.dataset.polReady;
    await page.dispose();
  }
});

test("specifiers mode + applyPlugin hot-swaps rev1 to rev2 including lazy chunks and stylesheets, and supports brand-new plugins", async () => {
  const rev1 = "111111111111111111111111";
  const rev2 = "222222222222222222222222";
  const revNew = "333333333333333333333333";
  const initialEntries = {
    "@pol-market/events": `/assets/plugins/${rev1}/@pol-market/events/client.js`,
    "@pol-view/events": `/assets/plugins/${rev1}/@pol-view/events/client.js`,
  };
  const chunk1 = `/assets/plugins/${rev1}/@pol-view/events/client.panel.1.js`;
  const chunk2 = `/assets/plugins/${rev2}/@pol-view/events/client.panel.1.js`;
  const initialIntegrity: Record<string, string> = {
    [initialEntries["@pol-market/events"]]: "sha256-m1",
    [initialEntries["@pol-view/events"]]: "sha256-v1",
    [chunk1]: "sha256-c1",
  };
  const loaded: { url: string; integrity: string }[] = [];
  const swUpdates: unknown[] = [];

  const load = vi.fn(async (url: string, integrity: string) => {
    loaded.push({ url, integrity });
    if (url === `/assets/plugins/${rev1}/@pol-market/events/client.js`) {
      window.__ModuleLoader__?.load({
        id: "@pol-market/events",
        factory(require) {
          return { rev: 1, kit: require("@pol/app-kit") };
        },
      });
      return;
    }
    if (url === `/assets/plugins/${rev1}/@pol-view/events/client.js`) {
      window.__ModuleLoader__?.load({
        id: "@pol-view/events",
        factory(require) {
          return {
            rev: 1,
            ui: require("@pol/ui"),
            loadPanel: () => require.async("./client.panel.1.js"),
          };
        },
        meta: () => ({ stylesheets: { "a.css": { text: () => ".v1{}" } } }),
      });
      return;
    }
    if (url === chunk1) {
      window.__ModuleLoader__?.load({
        id: "@pol-view/events",
        chunk: "client.panel.1.js",
        factory: () => ({ panelRev: 1 }),
      });
      return;
    }
    if (url === `/assets/plugins/${rev2}/@pol-market/events/client.js`) {
      window.__ModuleLoader__?.load({
        id: "@pol-market/events",
        factory(require) {
          return { rev: 2, kit: require("@pol/app-kit") };
        },
      });
      return;
    }
    if (url === `/assets/plugins/${rev2}/@pol-view/events/client.js`) {
      window.__ModuleLoader__?.load({
        id: "@pol-view/events",
        factory(require) {
          return {
            rev: 2,
            ui: require("@pol/ui"),
            loadPanel: () => require.async("./client.panel.1.js"),
          };
        },
        meta: () => ({ stylesheets: { "a.css": { text: () => ".v2{}" } } }),
      });
      return;
    }
    if (url === chunk2) {
      window.__ModuleLoader__?.load({
        id: "@pol-view/events",
        chunk: "client.panel.1.js",
        factory: () => ({ panelRev: 2 }),
      });
      return;
    }
    if (url === `/assets/plugins/${revNew}/@pol-market/clock/client.js`) {
      window.__ModuleLoader__?.load({
        id: "@pol-market/clock",
        factory(require) {
          return { fresh: true, kit: require("@pol/app-kit") };
        },
      });
      return;
    }
    if (url === `/assets/plugins/${revNew}/@pol-view/clock/client.js`) {
      window.__ModuleLoader__?.load({
        id: "@pol-view/clock",
        factory(require) {
          return { freshView: true, ui: require("@pol/ui") };
        },
      });
      return;
    }
    throw new Error(`Unexpected URL ${url}`);
  });

  let rejectUpdate = false;
  const updatePlugin = vi.fn(async (payload: unknown) => {
    if (rejectUpdate) throw new Error("SW verify failed");
    swUpdates.push(payload);
  });

  const page = createPageRelease(release, {
    entries: initialEntries,
    integrity: initialIntegrity,
    external: {
      "@pol-market/events": ["@pol/app-kit"],
      "@pol-view/events": ["@pol/ui"],
    },
    specifiers: {
      "@pol/app-kit": async () => ({ kit: true }),
      "@pol/ui": async () => ({ ui: true }),
    },
    load,
    save: vi.fn(async () => {}),
    updatePlugin,
  });

  try {
    const view1 = (await page.modules["@pol-market/events/client"]?.()) as {
      rev: number;
      ui: unknown;
      loadPanel: () => Promise<{ panelRev: number }>;
    };
    expect(view1.rev).toBe(1);
    expect(view1.ui).toEqual({ ui: true });
    expect(await view1.loadPanel()).toEqual({ panelRev: 1 });
    expect(document.querySelector("[data-plugin]")?.textContent).toBe(".v1{}");

    rejectUpdate = true;
    await expect(
      page.applyPlugin({
        name: "events",
        rev: rev2,
        entries: {
          "@pol-market/events": `/assets/plugins/${rev2}/@pol-market/events/client.js`,
          "@pol-view/events": `/assets/plugins/${rev2}/@pol-view/events/client.js`,
        },
        integrity: {
          [`/assets/plugins/${rev2}/@pol-market/events/client.js`]: "sha256-m2",
          [`/assets/plugins/${rev2}/@pol-view/events/client.js`]: "sha256-v2",
          [chunk2]: "sha256-c2",
        },
        external: {
          "@pol-market/events": ["@pol/app-kit"],
          "@pol-view/events": ["@pol/ui"],
        },
        lazy: [chunk2],
      }),
    ).rejects.toThrow("SW verify failed");
    expect(document.querySelector("[data-plugin]")?.textContent).toBe(".v1{}");

    rejectUpdate = false;
    await page.applyPlugin({
      name: "events",
      rev: rev2,
      entries: {
        "@pol-market/events": `/assets/plugins/${rev2}/@pol-market/events/client.js`,
        "@pol-view/events": `/assets/plugins/${rev2}/@pol-view/events/client.js`,
      },
      integrity: {
        [`/assets/plugins/${rev2}/@pol-market/events/client.js`]: "sha256-m2",
        [`/assets/plugins/${rev2}/@pol-view/events/client.js`]: "sha256-v2",
        [chunk2]: "sha256-c2",
      },
      external: {
        "@pol-market/events": ["@pol/app-kit"],
        "@pol-view/events": ["@pol/ui"],
      },
      lazy: [chunk2],
    });
    expect(swUpdates).toHaveLength(1);

    const view2 = (await page.modules["@pol-market/events/client"]?.()) as {
      rev: number;
      loadPanel: () => Promise<{ panelRev: number }>;
    };
    expect(view2.rev).toBe(2);
    expect(await view2.loadPanel()).toEqual({ panelRev: 2 });
    expect(loaded).toContainEqual({ url: chunk2, integrity: "sha256-c2" });
    expect(document.querySelector("[data-plugin]")?.textContent).toBe(".v2{}");

    await page.applyPlugin({
      name: "clock",
      rev: revNew,
      entries: {
        "@pol-market/clock": `/assets/plugins/${revNew}/@pol-market/clock/client.js`,
        "@pol-view/clock": `/assets/plugins/${revNew}/@pol-view/clock/client.js`,
      },
      integrity: {
        [`/assets/plugins/${revNew}/@pol-market/clock/client.js`]: "sha256-cm",
        [`/assets/plugins/${revNew}/@pol-view/clock/client.js`]: "sha256-cv",
      },
      external: {
        "@pol-market/clock": ["@pol/app-kit"],
        "@pol-view/clock": ["@pol/ui"],
      },
    });
    expect(await page.modules["@pol-market/clock"]?.()).toMatchObject({ fresh: true, kit: { kit: true } });
    expect(await page.modules["@pol-market/clock/client"]?.()).toMatchObject({ freshView: true, ui: { ui: true } });
  } finally {
    await page.dispose();
  }
});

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

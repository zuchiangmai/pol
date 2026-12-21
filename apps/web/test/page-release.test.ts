// @vitest-environment happy-dom

import { marketModuleId, pageModules } from "@pol/bundle-page/modules";
import { createPageRelease } from "@pol/ui/release";
import { expect, test, vi } from "vitest";

const release = { version: "1.2.3", commit: "abcd" };

test("only shipped market entry points join the release, with a distinct ID per model and view", () => {
  const names = Object.keys(pageModules).filter((name) => name.startsWith("@pol-market/") && !name.startsWith("@pol-market/health"));
  const ids = names.map(marketModuleId);
  expect(ids).not.toContain(undefined);
  expect(new Set(ids).size).toBe(names.length);
  expect(marketModuleId("@pol-market/clock")).toBe("@pol-market/clock");
  expect(marketModuleId("@pol-market/clock/client")).toBe("@pol-view/clock");
  for (const name of [
    "@pol-market/health",
    "@pol-market/health-desk/client",
    "@pol-market/health-kit",
    "@pol-market/demos/pinned/client",
    "@pol/ui/renderer",
    "@app/clock",
  ]) {
    expect(marketModuleId(name)).toBeUndefined();
  }
});

test("a cold view import cannot alias its model in the actual page table", async () => {
  const page = createPageRelease(pageModules, marketModuleId, release);
  try {
    expect(page.modules["@pol-market/health/client"]).toBe(pageModules["@pol-market/health/client"]);
    expect(page.modules["@pol-market/health-desk"]).toBe(pageModules["@pol-market/health-desk"]);
    const view = await page.modules["@pol-market/clock/client"]?.();
    const model = await page.modules["@pol-market/clock"]?.();
    expect(view).toMatchObject({ inject: ["slots", "model.clock"] });
    expect(model).toMatchObject({ name: "clock", inject: ["data", "clock", "city", "store"] });
    expect(view).not.toBe(model);
    expect(view).toBe(await page.modules["@pol-market/clock/client"]?.());
  } finally {
    await page.dispose();
  }
});

test("the upstream runtime owns lazy concurrent arrival, transport retry and page release pinning", async () => {
  const view = { apply: vi.fn() };
  const load = vi.fn().mockRejectedValueOnce(new Error("Failed to fetch dynamically imported module")).mockResolvedValue(view);
  const other = vi.fn();
  const source = { "@pol-market/clock/client": load, "@pol-market/clock": other };
  const page = createPageRelease(source, marketModuleId, release);
  try {
    expect(load).not.toHaveBeenCalled();
    const open = page.modules["@pol-market/clock/client"];
    expect(open).toBeDefined();
    const results = await Promise.all([open?.(), open?.(), open?.()]);
    expect(results).toEqual([view, view, view]);
    expect(load).toHaveBeenCalledTimes(2);
    expect(view.apply).not.toHaveBeenCalled();
    expect(other).not.toHaveBeenCalled();
    expect(page.accepts({ ...release, commit: "other" })).toBe(false);
    expect(page.accepts({ ...release, version: "2" })).toBe(false);
    expect(await open?.()).toBe(view);
    expect(page.accepts(release)).toBe(true);
  } finally {
    await page.dispose();
  }
});

test("an exhausted load stays retryable and carries the module and transport cause", async () => {
  const load = vi.fn().mockRejectedValue(new Error("Unable to preload CSS for tag-input.css"));
  const page = createPageRelease({ "@pol-market/demos/client": load }, marketModuleId, release);
  try {
    const open = page.modules["@pol-market/demos/client"];
    await expect(open?.()).rejects.toThrow(/@pol-view\/demos.*Unable to preload CSS/s);
    expect(load).toHaveBeenCalledTimes(2);
    load.mockResolvedValue({ apply() {} });
    await expect(open?.()).resolves.toHaveProperty("apply");
  } finally {
    await page.dispose();
  }
});

test("the production binding uses only this page's distinct entry paths and rejects an incomplete build", () => {
  const source = { "@pol-market/clock": vi.fn(), "@pol-market/clock/client": vi.fn() };
  const path = "/assets/routes/clock-AbCd1234.js";
  expect(() => createPageRelease(source, marketModuleId, release, null)).toThrow("Invalid release entry");
  expect(() => createPageRelease(source, marketModuleId, release, { "@pol-market/clock": path })).toThrow("@pol-view/clock");
  expect(() => createPageRelease(source, marketModuleId, release, { "@pol-market/clock": path, "@pol-view/clock": path })).toThrow(
    "@pol-view/clock",
  );
});

test("all real shipped views and models can materialize in view-first order without mounting an app", async () => {
  const names = Object.keys(pageModules).filter((name) => marketModuleId(name) && name.endsWith("/client"));
  const paths = Object.fromEntries(Object.keys(pageModules).map((name) => [marketModuleId(name), `/assets/${name}.js`]));
  const page = createPageRelease(pageModules, marketModuleId, release, paths);
  try {
    for (const name of names) {
      const view = await page.modules[name]?.();
      const model = await page.modules[name.slice(0, -7)]?.();
      expect(view, name).toHaveProperty("apply");
      expect(model, name).toHaveProperty("apply");
      expect(view, name).not.toBe(model);
    }
  } finally {
    await page.dispose();
  }
}, 60000);

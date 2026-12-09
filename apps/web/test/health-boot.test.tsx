// @vitest-environment happy-dom

import { boot } from "@pol/boot";
import { cachedCityLabel, isHealthStandalonePath } from "@pol/bundle-page";
import { healthModules } from "@pol/bundle-page/health-modules";
import { profiles } from "@pol/profiles";
import { afterEach, expect, test, vi } from "vitest";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.title = "";
  localStorage.clear();
  sessionStorage.clear();
  history.replaceState(null, "", "/");
});

test("isHealthStandalonePath matches only root-scoped /health routes", () => {
  expect(isHealthStandalonePath("/health")).toBe(true);
  expect(isHealthStandalonePath("/health/")).toBe(true);
  expect(isHealthStandalonePath("/health/more")).toBe(true);
  expect(isHealthStandalonePath("/health/whoop")).toBe(true);
  expect(isHealthStandalonePath("/health/s/seca-mbca-01")).toBe(true);
  expect(isHealthStandalonePath("/health/licenses")).toBe(true);
  expect(isHealthStandalonePath("/health/privacy")).toBe(true);

  expect(isHealthStandalonePath("/")).toBe(false);
  expect(isHealthStandalonePath("/health-desk")).toBe(false);
  expect(isHealthStandalonePath("/health-desk/board")).toBe(false);
  expect(isHealthStandalonePath("/zuchiangmai.com/health")).toBe(false);
  expect(isHealthStandalonePath("/did:zu:q4cm5j2xk7hvn3oaz6t2wplb/health")).toBe(false);
  expect(isHealthStandalonePath("/events")).toBe(false);
});

test("cachedCityLabel reads stored pol.city display name without network", () => {
  expect(cachedCityLabel(undefined)).toBe("");
  expect(cachedCityLabel(localStorage)).toBe("");
  localStorage.setItem("pol.city", JSON.stringify({ did: "did:zu:test", name: "ZuChiangMai" }));
  expect(cachedCityLabel(localStorage)).toBe("ZuChiangMai");
  localStorage.setItem("pol.city", "{not-json");
  expect(cachedCityLabel(localStorage)).toBe("");
});

test("profiles.health boots offline without city device kernel, renders /health, and exits cleanly to /", async () => {
  history.replaceState(null, "", "/health/privacy");
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("offline"));
  const assignSpy = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  const host = document.createElement("main");
  document.body.append(host);

  const app = await boot(
    profiles.health,
    [
      {
        source: "health-page",
        patches: [{ op: "config", id: "ui-layout", config: { prefix: "", standalone: true, siteName: "ZuChiangMai" } }],
      },
    ],
    { modules: healthModules },
  );

  try {
    expect(app.ctx.get("uiCity")).toBeUndefined();
    expect(app.ctx.get("apps")).toBeUndefined();
    expect(app.ctx.get("store")).toBeUndefined();
    expect(app.ctx.get("sync")).toBeUndefined();
    expect(app.ctx.get("keys")).toBeUndefined();
    expect(app.ctx.get("places")).toBeUndefined();
    expect(app.ctx.get("pod")).toBeUndefined();
    expect(fetchSpy).not.toHaveBeenCalled();

    const unmount = app.ctx.uiRenderer.mount(host);
    try {
      await vi.waitFor(() => expect(host.querySelector("[data-home]")).not.toBeNull(), { timeout: 5000 });
      await vi.waitFor(() => expect(document.title).toBe("PhysiMind · ZuChiangMai"), { timeout: 5000 });
      expect(fetchSpy).not.toHaveBeenCalled();

      app.ctx.layout.go("/health/licenses");
      expect(assignSpy).not.toHaveBeenCalled();
      expect(location.pathname).toBe("/health/licenses");

      (host.querySelector("[data-home]") as HTMLButtonElement).click();
      expect(assignSpy).toHaveBeenCalledWith("/");
      expect(sessionStorage.getItem("pol:quiet-boot")).toBe("1");
    } finally {
      unmount();
    }
  } finally {
    await app.dispose();
  }
});

// @vitest-environment happy-dom

import * as locale from "@pol/locale";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { type ReactNode, useEffect, useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as layoutClient from "../src/client/index.ts";
import { LayoutService } from "../src/index.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
  document.title = "";
  history.replaceState(null, "", "/");
});

test("the city shell loads a personal site from the host instead of drawing a missing page", async () => {
  history.replaceState(null, "", "/garden");
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  const replace = vi.spyOn(window.location, "replace").mockImplementation(() => undefined);
  const pushState = vi.spyOn(history, "pushState");

  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await root.use(LayoutService, { prefix: "" });

    root.layout.go("/@alice/first-post?article=th#part-1");
    expect(assign).toHaveBeenCalledWith("/@alice/first-post?article=th#part-1");
    root.layout.go("/@alice", { replace: true });
    expect(replace).toHaveBeenCalledWith("/@alice");
    expect(pushState).not.toHaveBeenCalled();
    expect(root.layout.panelInfo.getSnapshot().path).toBe("/garden");

    root.layout.go("/@alice#Gis8TV5vcIGSo7TF1uf4CQ");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(root.layout.panelInfo.getSnapshot()).toMatchObject({ path: "/@alice", hash: "#Gis8TV5vcIGSo7TF1uf4CQ" });

    root.layout.go("/settings");
    expect(assign).toHaveBeenCalledTimes(1);
    expect(pushState).toHaveBeenCalledWith(expect.anything(), "", "/settings");
  } finally {
    await root.fiber.dispose();
  }
});

test("standalone layout keeps registered paths in-page and delegates unregistered paths to location.assign", async () => {
  history.replaceState(null, "", "/health");
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  const pushState = vi.spyOn(history, "pushState");

  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await root.use(LayoutService, { prefix: "", standalone: true });

    root.layout.page({
      key: "health",
      exact: ["/health"],
      prefixes: ["/health/"],
      wide: true,
      title: () => "PhysiMind",
    });

    root.layout.go("/health/more");
    expect(assign).not.toHaveBeenCalled();
    expect(pushState).toHaveBeenCalledWith(expect.anything(), "", "/health/more");
    expect(root.layout.panelInfo.getSnapshot().path).toBe("/health/more");

    root.layout.go("/settings");
    expect(assign).toHaveBeenCalledWith("/settings");
    expect(sessionStorage.getItem("pol:quiet-boot")).toBe("1");

    sessionStorage.removeItem("pol:quiet-boot");
    root.layout.go("/");
    expect(assign).toHaveBeenCalledWith("/");
    expect(sessionStorage.getItem("pol:quiet-boot")).toBe("1");
  } finally {
    await root.fiber.dispose();
  }
});

function StubHealthPage(): ReactNode {
  return <div id="standalone-health">ok</div>;
}

test("Frame renders and updates document title when useCity is absent", async () => {
  history.replaceState(null, "", "/health");
  const root = new Context();
  const host = document.createElement("div");
  document.body.append(host);
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await root.use(layoutClient, { prefix: "", standalone: true, siteName: "ZuChiangMai" });

    root.layout.page({
      key: "health",
      exact: ["/health"],
      prefixes: ["/health/"],
      wide: true,
      title: () => "PhysiMind",
    });
    root.slots.inject("main", () => root.slots.register({ name: "main", key: "health" }, StubHealthPage));
    const unmount = root.uiRenderer.mount(host);
    try {
      await vi.waitFor(() => expect(host.querySelector("#standalone-health")?.textContent).toBe("ok"), { timeout: 5000 });
      await vi.waitFor(() => expect(document.title).toBe("PhysiMind · ZuChiangMai"), { timeout: 5000 });
    } finally {
      unmount();
    }
  } finally {
    await root.fiber.dispose();
  }
});

test("capture-phase click handler routes a[data-up] through layout.up once without double-firing bubble handlers", async () => {
  history.replaceState({ from: "/events" }, "", "/@ada");
  const backSpy = vi.spyOn(history, "back").mockImplementation(() => undefined);
  const pushSpy = vi.spyOn(history, "pushState");

  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await root.use(LayoutService, { prefix: "" });

    let bubbleRan = 0;
    const link = document.createElement("a");
    link.href = "/events";
    link.setAttribute("data-up", "/garden");
    link.addEventListener("click", (ev) => {
      if (ev.defaultPrevented) return;
      bubbleRan++;
      root.layout.up("/garden");
    });
    document.body.append(link);

    link.click();
    expect(backSpy).toHaveBeenCalledTimes(1);
    expect(pushSpy).not.toHaveBeenCalled();
    expect(bubbleRan).toBe(0);
  } finally {
    await root.fiber.dispose();
  }
});

let mountedGuardedMain = false;

function GuardedHealthPage(): ReactNode {
  mountedGuardedMain = true;
  return <div id="standalone-health">should-not-mount</div>;
}

const deferredState = {
  shown: false,
  listeners: new Set<() => void>(),
  reset() {
    this.shown = false;
    this.listeners.clear();
  },
  trigger() {
    this.shown = true;
    for (const fn of this.listeners) fn();
  },
};

function DeferredHealthPage(): ReactNode {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    deferredState.listeners.add(fn);
    return () => void deferredState.listeners.delete(fn);
  }, []);
  return deferredState.shown ? <div id="standalone-health">ready</div> : null;
}

test("standalone Frame renders a pop-out gate instead of mounting main when embedded in an iframe", async () => {
  history.replaceState(null, "", "/health/more");
  delete document.documentElement.dataset.polReady;
  vi.spyOn(window, "top", "get").mockReturnValue({} as Window);
  mountedGuardedMain = false;

  const root = new Context();
  const host = document.createElement("div");
  document.body.append(host);
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await root.use(layoutClient, { prefix: "", standalone: true, siteName: "ZuChiangMai" });
    root.layout.page({
      key: "health",
      exact: ["/health"],
      prefixes: ["/health/"],
      wide: true,
      title: () => "PhysiMind",
    });
    root.slots.inject("main", () => root.slots.register({ name: "main", key: "health" }, GuardedHealthPage));
    const unmount = root.uiRenderer.mount(host);
    try {
      await vi.waitFor(() => expect(host.querySelector(".pol-embed-gate")).not.toBeNull(), { timeout: 5000 });
      expect(mountedGuardedMain).toBe(false);
      expect(host.querySelector("#standalone-health")).toBeNull();
      const openLink = host.querySelector<HTMLAnchorElement>(".pol-embed-open");
      expect(openLink?.getAttribute("target")).toBe("_blank");
      expect(openLink?.getAttribute("rel")).toBe("noopener noreferrer");
      expect(openLink?.href).toContain("/health/more");
      await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"), { timeout: 5000 });
    } finally {
      unmount();
    }
  } finally {
    await root.fiber.dispose();
  }
});

test("Frame holds data-pol-ready while a standalone main entry renders nothing until real DOM mounts", async () => {
  history.replaceState(null, "", "/health");
  delete document.documentElement.dataset.polReady;
  deferredState.reset();

  const root = new Context();
  const host = document.createElement("div");
  document.body.append(host);
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    await root.use(layoutClient, { prefix: "", standalone: true, siteName: "ZuChiangMai" });
    root.layout.page({
      key: "health",
      exact: ["/health"],
      prefixes: ["/health/"],
      wide: true,
      title: () => "PhysiMind",
    });
    root.slots.inject("main", () => root.slots.register({ name: "main", key: "health" }, DeferredHealthPage));
    const unmount = root.uiRenderer.mount(host);
    try {
      await vi.waitFor(() => expect(deferredState.listeners.size).toBeGreaterThan(0), { timeout: 5000 });
      expect(host.querySelector("#standalone-health")).toBeNull();
      expect(document.documentElement.dataset.polReady).toBeUndefined();
      deferredState.trigger();
      await vi.waitFor(() => expect(host.querySelector("#standalone-health")?.textContent).toBe("ready"), { timeout: 5000 });
      await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"), { timeout: 5000 });
    } finally {
      unmount();
    }
  } finally {
    await root.fiber.dispose();
  }
});

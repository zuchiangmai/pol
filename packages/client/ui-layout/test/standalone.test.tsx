// @vitest-environment happy-dom

import * as locale from "@pol/locale";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import type { ReactNode } from "react";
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

test("standalone layout keeps registered paths in-page and delegates unregistered paths to location.assign", async () => {
  history.replaceState(null, "", "/health");
  const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  const pushState = vi.spyOn(history, "pushState");

  const root = new Context();
  try {
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    await root.plugin(LayoutService, { prefix: "", standalone: true });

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
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    await root.plugin(layoutClient, { prefix: "", standalone: true, siteName: "ZuChiangMai" });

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
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    await root.plugin(LayoutService, { prefix: "" });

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

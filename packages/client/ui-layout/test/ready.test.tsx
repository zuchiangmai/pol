// @vitest-environment happy-dom

import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

afterEach(() => {
  document.body.replaceChildren();
  delete document.documentElement.dataset.polBoot;
  delete document.documentElement.dataset.polReady;
  history.replaceState(null, "", "/");
});

function StubPage() {
  return <div>Events Ready</div>;
}

test("data-pol-ready waits until an installed lazy app mounts into the main slot", async () => {
  history.replaceState(null, "", "/events");
  const root = new Context();
  try {
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    root.provide("apps");
    root.set("apps", {
      list: () => [{ id: "events", name: "events", title: "活动", enabled: true }],
    });

    await framed(root, { label: "本城" });
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(root.layout.panelInfo.getSnapshot().activePanelId).toBe("events");
    expect(document.documentElement.dataset.polReady).toBeUndefined();

    root.slots.register({ name: "main", key: "events", locale: "pol-shell" }, StubPage);
    await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"), { timeout: 500 });
  } finally {
    await root.fiber.dispose();
  }
});

test("data-pol-ready lifts at the 600ms cap if an installed lazy app never mounts into main", async () => {
  history.replaceState(null, "", "/events");
  const root = new Context();
  try {
    await root.plugin(ViewService);
    await root.plugin(renderer);
    await root.plugin(locale);
    root.provide("apps");
    root.set("apps", {
      list: () => [{ id: "events", name: "events", title: "活动", enabled: true }],
    });

    await framed(root, { label: "本城" });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.documentElement.dataset.polReady).toBeUndefined();

    await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"), { timeout: 1200 });
  } finally {
    await root.fiber.dispose();
  }
});

// @vitest-environment happy-dom

import { AppsService } from "@pol/apps";
import { boot, type Profile } from "@pol/boot";
import { appId, type Listing } from "@pol/contract/market";
import { deviceModules } from "@pol/device";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as layoutClient from "../src/client/index.ts";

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
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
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
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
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

test("data-pol-ready marks ready immediately on arrival when the primary route app is already mounted in main", async () => {
  history.replaceState(null, "", "/events");
  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    root.provide("apps");
    root.set("apps", {
      list: () => [{ id: "events", name: "events", title: "活动", enabled: true }],
    });
    root.slots.inject("main", () => root.slots.register({ name: "main", key: "events", locale: "pol-shell" }, StubPage));

    await framed(root, { label: "本城" });
    await vi.waitFor(() => expect(document.documentElement.dataset.polReady).toBe("1"), { timeout: 200 });
    expect(root.layout.panelInfo.getSnapshot().activePanelId).toBe("events");
  } finally {
    await root.fiber.dispose();
  }
});

test.each([false, true])("layout activates Events on first navigation only (desktop preparation %s)", async (warmed) => {
  const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
  const eventsListing: Listing = {
    id: appId("pol", "events"),
    cid: "cid-events",
    publisher: "pol",
    name: "events",
    title: "活动",
    summary: "",
    version: "0.1.0",
    notes: "",
    code: "",
    grants: {},
    services: [],
    category: "活动",
    icon: "p-theatre",
    color: "rose",
    for: [],
    desk: true,
    at: 0,
  };
  const profile: Profile = {
    name: "test-events-transition-bench",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
          { op: "insert", row: { id: "locale", name: "@pol/locale" } },
          { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
          { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
        ],
      },
    ],
  };

  const prepared: string[] = [];
  const mounted: string[] = [];
  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/ui/renderer": async () => renderer,
      "@pol/locale": async () => locale,
      "@pol/ui-layout/client": async () => layoutClient,
      "@pol/apps": async () => AppsService,
      "@pol/apps/files": async () => ({
        prefetch: async (name: string) => void prepared.push(name),
        remove: async () => {},
      }),
      "@pol-market/events": async () => ({
        name: "events",
        apply(ctx: Context) {
          mounted.push("model");
          ctx.provide("model.events", { sources: {} });
        },
      }),
      "@pol-market/events/client": async () => ({
        name: "events-client",
        inject: ["slots", "model.events"],
        apply(ctx: Context) {
          mounted.push("view");
          ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "events" }, StubPage));
        },
      }),
    },
  });
  try {
    const { ctx } = running;
    const hasSlot = () => ctx.slots.entriesOfSlot("main").some((entry) => entry.options.key === "events");
    vi.useFakeTimers();
    ctx.layout.page({ key: "shell.home", exact: ["/"], title: () => undefined });
    await ctx.apps.applyDefaults(CITY, [eventsListing], new Set([eventsListing.id]));
    if (warmed) await vi.advanceTimersByTimeAsync(2500);
    expect(prepared).toEqual(warmed ? ["events"] : []);
    expect(mounted).toEqual([]);
    expect(hasSlot()).toBe(false);
    vi.useRealTimers();
    ctx.layout.go("/events/sunrise");
    await vi.waitFor(() => expect(hasSlot()).toBe(true));
    ctx.layout.go("/events/sunset");
    expect(mounted).toEqual(["model", "view"]);
    expect(ctx.layout.panelInfo.getSnapshot().rest).toContain("sunset");
  } finally {
    vi.useRealTimers();
    await running.dispose();
  }
});

test("a Workshop page belongs to its installed id, even when a bundled page has the same short name", async () => {
  const id = appId("did:zu:somebody", "events");
  history.replaceState(null, "", `/app/${id}`);
  const root = new Context();
  try {
    await root.use(ViewService);
    await root.use(renderer);
    await root.use(locale);
    root.provide("apps", {
      list: () => [
        { id: appId("pol", "events"), publisher: "pol", name: "events", enabled: true, title: "Events" },
        { id, uiKey: id, publisher: "did:zu:somebody", name: "events", enabled: true, title: "My events" },
      ],
    });
    const frame = await framed(root, { label: "Local city" });
    root.slots.register({ name: "main", key: "events" }, StubPage);
    root.slots.register({ name: "main", key: id }, () => <div>Independent view</div>);
    expect(root.layout.panelInfo.getSnapshot().app).toBe(id);
    await vi.waitFor(() => expect(frame.box.textContent).toContain("Independent view"));
    expect(frame.box.textContent).not.toContain("Events Ready");
    root.layout.go("/events");
    await vi.waitFor(() => expect(frame.box.textContent).toContain("Events Ready"));
  } finally {
    await root.fiber.dispose();
  }
});

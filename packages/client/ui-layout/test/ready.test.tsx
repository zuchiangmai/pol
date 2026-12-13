// @vitest-environment happy-dom

import { performance } from "node:perf_hooks";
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

test("layout.go('/events') activates the events slot synchronously after SW idle warm-up vs async cold mount (n=12)", async () => {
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

  const waitForEventsSlot = (ctx: Context): Promise<number> => {
    const has = (): boolean => ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "events");
    if (has()) return Promise.resolve(performance.now());
    return new Promise((resolve) => {
      const off = ctx.slots.subscribe("main", () => {
        if (has()) {
          off();
          resolve(performance.now());
        }
      });
    });
  };

  const measure = async (warmed: boolean): Promise<number> => {
    history.replaceState(null, "", "/");
    vi.stubGlobal("caches", {
      open: async () => ({ match: async () => undefined, put: async () => undefined }),
    });
    vi.stubGlobal("navigator", {
      serviceWorker: { controller: { state: "activated" } },
      language: "zh-Hans",
      languages: ["zh-Hans"],
    });
    if (warmed) vi.useFakeTimers();
    const running = await boot(profile, [], {
      modules: {
        ...deviceModules,
        "@pol/ui/renderer": async () => renderer,
        "@pol/locale": async () => locale,
        "@pol/ui-layout/client": async () => layoutClient,
        "@pol/apps": async () => AppsService,
        "@pol-market/events": async () => ({
          name: "events",
          apply(ctx: Context) {
            ctx.provide("model.events", { sources: {} });
          },
        }),
        "@pol-market/events/client": async () => ({
          name: "events-client",
          inject: ["slots", "model.events"],
          apply(ctx: Context) {
            ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "events" }, StubPage));
          },
        }),
      },
    });
    try {
      const apps = running.ctx.get("apps") as AppsService;
      await apps.applyDefaults(CITY, [eventsListing], new Set([eventsListing.id]));
      if (warmed) {
        await vi.advanceTimersByTimeAsync(2_500);
        vi.useRealTimers();
      }
      const start = performance.now();
      running.ctx.layout.go("/events");
      if (warmed) {
        expect(running.ctx.slots.entriesOfSlot("main").some((e) => e.options.key === "events")).toBe(true);
      }
      const end = await waitForEventsSlot(running.ctx);
      return end - start;
    } finally {
      vi.useRealTimers();
      await running.dispose();
      vi.unstubAllGlobals();
    }
  };

  const samples = 12;
  const cold: number[] = [];
  const warm: number[] = [];
  for (let i = 0; i < samples; i++) cold.push(await measure(false));
  for (let i = 0; i < samples; i++) warm.push(await measure(true));

  const median = (xs: readonly number[]): number => {
    const sorted = [...xs].sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length / 2)] ?? 0;
  };
  expect(median(warm)).toBeLessThan(median(cold));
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

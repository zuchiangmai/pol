// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import { withFrom } from "@pol/contract/routes";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import type { EntryProps } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import type { EventPhase, EventRole, EventSlotOwner, EventSurface } from "@pol-market/events";
import { Context } from "cordis";
import { act, createElement, type ReactNode, useSyncExternalStore } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { EchoFace } from "../src/client/page.tsx";
import { echoCommands } from "../src/commands.ts";
import { REFUSED } from "../src/echo.ts";
import * as echoApp from "../src/index.ts";
import type { Echo, EchoModel, EchoRecap } from "../src/model.ts";
import { makeEchoState } from "./fixtures.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const RES = "did:zu:resident";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;
const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "curator", "space-admin", "visitor"];
const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
const SURFACES: readonly EventSurface[] = ["public", "live", "prepare", "recap", "settings", "create", "drawer", "ticket"];

function plant(device: ReturnType<typeof start>, echoOn: boolean): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    at: START - 7 * 86_400_000,
    body: { title: "城邦夜谈", start: START, end: START + 3_600_000, place: "4Seas 大厅", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: TALK, to: CITY, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${TALK}~echo`,
    to: CITY,
    at: START - 86_400_000,
    body: { event: TALK, capability: "echo", enabled: echoOn },
  });
  device.seed(RES, { type: "live/say", key: "q1", to: CITY, at: START + 600_000, body: { event: TALK, text: "身份怎么带走？" } });
  device.seed(RES, {
    type: "post/note",
    key: "p1",
    to: CITY,
    at: START + 3_600_000,
    body: { segments: ["今晚聊了身份"], event: TALK, receipts: [{ platform: "bsky", id: "at://1", url: "https://bsky.app/1" }] },
  });
  device.seed(RES, {
    type: "echo/mention",
    key: "m1",
    to: CITY,
    at: START + 86_400_000,
    body: { of: TALK, url: "https://x.com/a/status/1", pf: "x", title: "夜谈回顾", via: "search", ai: "u" },
  });
}

function recapSnapshotPayload() {
  const base = makeEchoState();
  const rep = base.reports.get(TALK);
  const patchedRep = rep
    ? {
        ...rep,
        confirmed: [{ ...rep.confirmed[0], via: "post", post: { ref: `${RES}~p1`, credited: false } }],
        pending: [{ ...rep.confirmed[0], key: "m1", verdict: "u", via: "search" }],
      }
    : undefined;
  return JSON.stringify({
    echo: {
      loaded: true,
      city: { id: CITY, name: "Test" },
      me: HOST,
      viewerRole: "host",
      steward: false,
      events: base.events,
      myEvents: base.events,
      untrackedEvents: [],
      residents: [],
      badgeOptions: [],
      reports: patchedRep ? [[TALK, patchedRep]] : [],
      watches: base.watches,
      watchReports: [],
      periods: base.periods,
      categories: [],
      covers: [],
      service: null,
      jobs: [],
      accounts: [],
      contents: [],
      topics: [],
      people: [],
      sentiment: base.sentiment,
      discoveredAccounts: [],
    },
    recap: {
      loaded: true,
      rows: [[TALK, { event: TALK, inCity: 4, outside: 1, pending: 1 }]],
    },
    domainGraph: {
      accountsByDid: {},
      people: [],
      eventEchoes: {},
      workEchoes: {},
    },
  });
}

describe("the recap source", () => {
  test("has a row for an ended event with echo switched on while the city runs its echo service", async () => {
    const device = start(echoApp, {
      me: HOST,
      now: NOW,
      residents: [HOST, RES],
      services: { echo: async (call) => (call === "snapshot" ? { snapshot: recapSnapshotPayload() } : {}) },
    });
    try {
      device.office("coordinator", [COORD]);
      plant(device, true);
      await device.settle();
      const model = device.model<EchoModel>("echo");
      await vi.waitFor(() => expect(model.sources.recap.getSnapshot().rows.get(TALK)).toBeDefined());
      const row = model.sources.recap.getSnapshot().rows.get(TALK);
      expect(row?.inCity).toBeGreaterThan(0);
      expect(row?.pending).toBe(1);
      expect(row?.outside).toBe(1);
      expect(model.sources.echo.getSnapshot().reports.get(TALK)?.confirmed).toMatchObject([{ via: "post", post: { ref: `${RES}~p1` } }]);
    } finally {
      device.dispose();
    }
  });

  test("has a row even when an old switch says echo is off for the event, and none at all when the city does not run the service", async () => {
    const off = start(echoApp, {
      me: HOST,
      now: NOW,
      residents: [HOST, RES],
      services: { echo: async (call) => (call === "snapshot" ? { snapshot: recapSnapshotPayload() } : {}) },
    });
    try {
      off.office("coordinator", [COORD]);
      plant(off, false);
      await off.settle();
      const offModel = off.model<EchoModel>("echo");
      await vi.waitFor(() => expect(offModel.sources.recap.getSnapshot().rows.size).toBe(1));
    } finally {
      off.dispose();
    }

    const noService = start(echoApp, { me: HOST, now: NOW, residents: [HOST, RES] });
    try {
      noService.office("coordinator", [COORD]);
      plant(noService, true);
      await noService.settle();
      const bare = noService.model<EchoModel>("echo");
      await vi.waitFor(() => expect(bare.sources.recap.getSnapshot().loaded).toBe(true));
      expect(bare.sources.recap.getSnapshot().rows.size).toBe(0);
    } finally {
      noService.dispose();
    }
  });

  test("keeps the same snapshot when an unrelated record arrives", async () => {
    const device = start(echoApp, {
      me: HOST,
      now: NOW,
      residents: [HOST, RES],
      services: { echo: async (call) => (call === "snapshot" ? { snapshot: recapSnapshotPayload() } : {}) },
    });
    try {
      device.office("coordinator", [COORD]);
      plant(device, true);
      await device.settle();
      const model = device.model<EchoModel>("echo");
      await vi.waitFor(() => expect(model.sources.recap.getSnapshot().rows.size).toBe(1));
      const before = model.sources.recap.getSnapshot();
      device.seed(RES, { type: "pod/show", key: "podcast", to: CITY, body: { title: "x", about: "" } });
      await device.settle();
      expect(model.sources.recap.getSnapshot()).toBe(before);
    } finally {
      device.dispose();
    }
  });
});

const RECAP: EchoRecap = { loaded: true, rows: new Map([[TALK, { event: TALK, inCity: 14, outside: 27, pending: 3 }]]) };
const NONE: EchoRecap = { loaded: true, rows: new Map() };

function modelOf(state: Echo, recap: EchoRecap) {
  const nope = async (): Promise<never> => {
    throw new Error("unused");
  };
  const echoCell = cell(state);
  const prefCell = cell({ period: "30d" as const, sort: "start" as const, intro: false });
  const recapCell = cell(recap);
  const model: EchoModel = {
    sources: { echo: echoCell, pref: prefCell, recap: recapCell },
    domainGraph: cell({ accountsByDid: {}, people: [], eventEchoes: {}, workEchoes: {} }),
    commands: echoCommands({
      refused: REFUSED,
      readEcho: async () => echoCell.getSnapshot(),
      readPref: async () => prefCell.getSnapshot(),
      setPref: nope,
      saveSeed: nope,
      saveWatch: nope,
      deleteWatch: nope,
      saveAccount: nope,
      setAccountEntities: nope,
      removeAccount: nope,
      saveEventStructure: nope,
      addLink: nope,
      judge: nope,
      importReelPlays: nope,
      revisit: nope,
      keep: nope,
      saveNote: nope,
      publishNote: nope,
      suggest: nope,
      listen: nope,
      listenWatch: nope,
      stop: nope,
      refreshService: async () => {},
      setProviderKey: nope,
      saveCaps: nope,
    }),
    pollJob: async () => {},
  };
  return { model, recapCell };
}

const owners = cell<EventSlotOwner | undefined>(undefined);
const subscribe = (fn: () => void): (() => void) => owners.subscribe(fn);

function Host({ renderSlot }: Pick<EntryProps<"main", object, "events.recap">, "renderSlot">): ReactNode {
  const o = useSyncExternalStore(subscribe, owners.getSnapshot);
  return createElement(
    "div",
    { className: "ev-host" },
    o ? createElement("div", { className: "ev-recap" }, renderSlot("events.recap", o)) : null,
  );
}

const ownerOf = (role: EventRole, phase: EventPhase, surface: EventSurface, sub = TALK): EventSlotOwner => ({
  event: { city: CITY, event: sub },
  sub,
  role,
  phase,
  surface,
  from: `/events/${sub}/manage`,
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  owners.set(undefined);
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

async function mount(recap: EchoRecap, state: Echo = makeEchoState()) {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const { model, recapCell } = modelOf(state, recap);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.echo", model) }, "echo"));
  await app;
  root.slots.register(
    { name: "main", key: "events", children: { "events.recap": { kind: "list", scope: "root" } }, inject: () => ({}) },
    Host,
  );
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.recap").map((e) => e.options.id)).toEqual(["echo"]));
  frame.open("events");
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host")).not.toBeNull());
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "echo");
  return { app, box: frame.box, recapCell, face: entry?.inject?.() as unknown as EchoFace };
}

const anchorOf = (box: ParentNode): Element | null => box.querySelector('[data-slot="events.recap"]');

describe("the events.recap row", () => {
  test("shows a host the in-city and outside counts, what waits to be confirmed, and the full report with a way back", async () => {
    const { box } = await mount(RECAP);
    await act(async () => owners.set(ownerOf("host", "after", "recap")));
    await settle();
    const row = box.querySelector(".ec-recap");
    expect(row?.textContent).toContain("14");
    expect(row?.textContent).toContain("27");
    expect(row?.textContent).toContain("待确认 3");
    const link = row?.querySelector("a");
    expect(link?.getAttribute("href")).toBe(withFrom(`/echo/e/${encodeURIComponent(TALK)}`, `/events/${TALK}/manage`));
  });

  test("is drawn only for a host or co-host on the recap after the event (role × phase × surface)", async () => {
    const { box } = await mount(RECAP);
    for (const role of ROLES)
      for (const phase of PHASES)
        for (const surface of SURFACES) {
          await act(async () => owners.set(ownerOf(role, phase, surface)));
          const shown = (role === "host" || role === "steward") && phase === "after" && surface === "recap";
          expect(anchorOf(box)?.childElementCount, `${role} ${phase} ${surface}`).toBe(shown ? 1 : 0);
        }
  }, 60_000);

  test("leaves no trace when echo is off for the event, the city runs no echo service, or the event is another", async () => {
    const { box, recapCell } = await mount(NONE);
    await act(async () => owners.set(ownerOf("host", "after", "recap")));
    await settle();
    expect(anchorOf(box)?.childElementCount).toBe(0);
    await act(async () => recapCell.set(RECAP));
    await act(async () => owners.set(ownerOf("host", "after", "recap", `${HOST}~other`)));
    await settle();
    expect(anchorOf(box)?.childElementCount).toBe(0);
    await act(async () => recapCell.set({ loaded: false, rows: RECAP.rows }));
    await act(async () => owners.set(ownerOf("host", "after", "recap")));
    await settle();
    expect(anchorOf(box)?.childElementCount).toBe(0);
  });

  test("goes away with the app and leaves the recap empty", async () => {
    const { app, box } = await mount(RECAP);
    await act(async () => owners.set(ownerOf("host", "after", "recap")));
    await settle();
    expect(box.querySelector(".ec-recap")).not.toBeNull();
    await app.dispose();
    await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.recap")).toEqual([]));
    await settle();
    expect(box.querySelector(".ec-recap")).toBeNull();
    expect(box.querySelector(".ev-recap")?.textContent).toBe("");
  });

  test("the report page goes back to a safe ?from= and refuses an unsafe one", async () => {
    const { face } = await mount(RECAP);
    history.replaceState(null, "", `/echo/e/x?from=${encodeURIComponent(`/events/${TALK}/manage`)}`);
    expect(face.backTo("/")).toBe(`/events/${TALK}/manage`);
    for (const bad of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "/ok\u0000"]) {
      history.replaceState(null, "", `/echo/e/x?from=${encodeURIComponent(bad)}`);
      expect(face.backTo("/"), bad).toBe("/");
    }
  });
});

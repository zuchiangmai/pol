// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import { withFrom } from "@pol/contract/routes";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import type { EntryProps } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { EventPhase, EventRole, EventSlotOwner, EventSurface } from "@pol-market/events";
import { Context } from "cordis";
import { act, createElement, type ReactNode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PostNext, PostPromote } from "../src/client/event.tsx";
import * as client from "../src/client/index.ts";
import { eventDraftAddress } from "../src/client/route.ts";
import { postCommands } from "../src/commands.ts";
import type { PostEventRow, PostEvents, PostModel, PostSnapshot } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:city";
const TALK = "did:zu:host~talk";
const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "curator", "space-admin", "visitor"];
const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
const SURFACES: readonly EventSurface[] = ["public", "live", "prepare", "recap", "settings", "create", "drawer", "ticket"];
const PLACES = ["events.promote", "events.next"] as const;
type Place = (typeof PLACES)[number];

const ROW: PostEventRow = {
  event: TALK,
  title: "城邦夜谈",
  start: 0,
  end: 1,
  place: "4Seas 大厅",
  cancelled: false,
  materials: ["did:zu:bob~notes", "did:zu:bob~photo"],
};
const ON: PostEvents = { loaded: true, rows: new Map([[TALK, ROW]]) };
const NONE: PostEvents = { loaded: true, rows: new Map() };

const SNAP: PostSnapshot = {
  now: 0,
  zoneMinutes: 0,
  me: "did:zu:host",
  aiAvailable: false,
  platforms: [],
  slotTimes: ["12:00"],
  drafts: [],
  posted: [],
  replies: [],
  loadingReplies: false,
};

function modelOf(events: PostEvents) {
  const nope = async (): Promise<never> => {
    throw new Error("unused");
  };
  const studioCell = cell(SNAP);
  const eventsCell = cell(events);
  const ops = {
    readStudio: async () => studioCell.getSnapshot(),
    createDraft: nope,
    saveDraft: nope,
    duplicateDraft: nope,
    deleteDraft: nope,
    togglePinDraft: nope,
    setSlotTimes: nope,
    uploadMedia: nope,
    publishDraft: nope,
    scheduleDraft: nope,
    unscheduleDraft: nope,
    takeDownNote: nope,
    setCredits: nope,
    refreshConnections: async () => {},
    syncRecaps: async () => ({}),
    startPlatformAuth: nope,
    connectPlatform: nope,
    disconnectPlatform: nope,
    setAccountGrant: nope,
    revokeAccountGrant: nope,
    refreshReplies: async () => {},
    sendReply: nope,
    markRepliesSeen: nope,
    polishSegment: nope,
    loadTapeQuotes: nope,
    updateMaterialPrefs: nope,
    createDraftFromRefs: nope,
    createEventDraft: nope,
    splitTextToSegments: nope,
  };
  const model: PostModel = {
    sources: { studio: studioCell, tile: cell({ waiting: 0, label: "", unread: false }), events: eventsCell },
    commands: postCommands(ops),
  };
  return { model, eventsCell };
}

const owners = cell<EventSlotOwner | undefined>(undefined);
const subscribe = (fn: () => void): (() => void) => owners.subscribe(fn);

function Host({ renderSlot }: Pick<EntryProps<"main", object, Place>, "renderSlot">): ReactNode {
  const o = useSyncExternalStore(subscribe, owners.getSnapshot);
  if (!o) return createElement("div", { className: "ev-host" });
  return createElement(
    "div",
    { className: "ev-host" },
    createElement("div", { className: "ev-promote-slot" }, renderSlot("events.promote", o)),
    createElement("div", { className: "ev-next" }, renderSlot("events.next", o)),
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
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

async function mount(events: PostEvents) {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const { model, eventsCell } = modelOf(events);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.post", model) }, "post"));
  await app;
  root.slots.register(
    {
      name: "main",
      key: "events",
      children: { "events.promote": { kind: "list", scope: "root" }, "events.next": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    Host,
  );
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.next").map((e) => e.options.id)).toEqual(["post"]));
  frame.open("events");
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host")).not.toBeNull());
  return { app, box: frame.box, eventsCell };
}

const anchorOf = (box: ParentNode, place: Place): Element | null => box.querySelector(`[data-slot="${place}"]`);

describe("发布's rows in 活动", () => {
  test("the promote sheet offers a host a warm-up draft, and the recap a recap thread, each with the way back", async () => {
    const { box } = await mount(ON);
    await act(async () => owners.set(ownerOf("host", "before", "prepare")));
    await settle();
    const warm = anchorOf(box, "events.promote")?.querySelector("a");
    expect(warm?.textContent).toContain("发预热帖");
    expect(warm?.getAttribute("href")).toBe(withFrom(eventDraftAddress(TALK, "promote"), `/events/${TALK}/manage`));
    await act(async () => owners.set(ownerOf("steward", "after", "recap")));
    await settle();
    const recap = anchorOf(box, "events.next")?.querySelector("a");
    expect(recap?.textContent).toContain("用本场资料写复盘连帖");
    expect(recap?.textContent).toContain("2");
    expect(recap?.getAttribute("href")).toBe(withFrom(eventDraftAddress(TALK, "recap"), `/events/${TALK}/manage`));
  });

  test("each row is drawn only for a host or co-host in its place and phase (role × phase × surface)", async () => {
    const { box } = await mount(ON);
    for (const role of ROLES)
      for (const phase of PHASES)
        for (const surface of SURFACES) {
          await act(async () => owners.set(ownerOf(role, phase, surface)));
          const hosts = role === "host" || role === "steward";
          const promote = hosts && surface === "prepare" && (phase === "before" || phase === "day");
          const next = hosts && surface === "recap" && phase === "after";
          expect(anchorOf(box, "events.promote")?.childElementCount, `promote ${role} ${phase} ${surface}`).toBe(promote ? 1 : 0);
          expect(anchorOf(box, "events.next")?.childElementCount, `next ${role} ${phase} ${surface}`).toBe(next ? 1 : 0);
        }
  }, 60_000);

  test("leaves no trace when the event keeps 发布 off, is another event, is cancelled, or before the events are read", async () => {
    const { box, eventsCell } = await mount(NONE);
    const empty = (): void => {
      for (const place of PLACES) expect(anchorOf(box, place)?.childElementCount, place).toBe(0);
    };
    await act(async () => owners.set(ownerOf("host", "before", "prepare")));
    await settle();
    empty();
    await act(async () => eventsCell.set(ON));
    await act(async () => owners.set(ownerOf("host", "before", "prepare", "did:zu:host~other")));
    await settle();
    empty();
    await act(async () => eventsCell.set({ loaded: true, rows: new Map([[TALK, { ...ROW, cancelled: true }]]) }));
    await act(async () => owners.set(ownerOf("host", "before", "prepare")));
    await settle();
    empty();
    await act(async () => eventsCell.set({ loaded: false, rows: ON.rows }));
    await act(async () => owners.set(ownerOf("host", "after", "recap")));
    await settle();
    empty();
  });

  test("goes away with the app and leaves both places empty", async () => {
    const { app, box } = await mount(ON);
    await act(async () => owners.set(ownerOf("host", "before", "prepare")));
    await settle();
    expect(box.querySelector(".row-link")).not.toBeNull();
    await app.dispose();
    await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.promote")).toEqual([]));
    expect(root?.slots.entriesOfSlot("events.next")).toEqual([]);
    await settle();
    expect(box.querySelector(".row-link")).toBeNull();
    expect(box.querySelector(".ev-host")?.textContent).toBe("");
  });
});

test("in a closed city neither row is drawn", async () => {
  const t = domain("post");
  for (const closed of [undefined, 1]) {
    const box = document.createElement("div");
    document.body.append(box);
    const reactRoot = createRoot(box);
    const city = { did: CITY, name: "city", loaded: true, resident: true, roles: [], ...(closed ? { closed } : {}) };
    const props = {
      ...standardKit({ useCity: hookOf(city) }),
      sub: TALK,
      event: { city: CITY, event: TALK },
      from: `/events/${TALK}/manage` as const,
      useEvents: hookOf(cell(ON)),
      t,
    };
    await act(async () =>
      reactRoot.render(
        createElement(
          "div",
          null,
          createElement(() => PostPromote({ ...props, role: "host", phase: "before", surface: "prepare" })),
          createElement(() => PostNext({ ...props, role: "host", phase: "after", surface: "recap" })),
        ),
      ),
    );
    expect(box.querySelectorAll(".row-link"), String(closed)).toHaveLength(closed ? 0 : 2);
    act(() => reactRoot.unmount());
  }
});

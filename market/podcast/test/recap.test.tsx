// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import { withFrom } from "@pol/contract/routes";
import * as locale from "@pol/locale";
import { applyLanguages, appWords } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import type { EntryProps } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import type { EventPhase, EventRole, EventSlotOwner, EventSurface } from "@pol-market/events";
import { Context } from "cordis";
import { act, createElement, type ReactNode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { eventEpisodeAddress, PodcastRecap } from "../src/client/recap.tsx";
import { podcastCommands } from "../src/commands.ts";
import type { PodcastEvents, PodcastModel } from "../src/model.ts";
import { SNAPSHOT } from "./fixture.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:city";
const TALK = "did:zu:host~talk";
const ROLES: readonly EventRole[] = ["host", "steward", "crew", "attendee", "curator", "space-admin", "visitor"];
const PHASES: readonly EventPhase[] = ["before", "day", "after", "cancelled"];
const SURFACES: readonly EventSurface[] = ["public", "live", "prepare", "recap", "settings", "create", "drawer", "ticket"];

const ROW = { event: TALK, title: "城邦夜谈", start: Date.UTC(2026, 10, 17, 19), cancelled: false, takes: 3, durationMs: 4_500_000 };
const EVENTS: PodcastEvents = { loaded: true, rows: new Map([[TALK, ROW]]) };
const NONE: PodcastEvents = { loaded: true, rows: new Map() };

function modelOf(events: PodcastEvents) {
  const nope = async (): Promise<never> => {
    throw new Error("unused");
  };
  const studioCell = cell(SNAPSHOT);
  const eventsCell = cell(events);
  const ops = {
    readStudio: async () => studioCell.getSnapshot(),
    saveShow: nope,
    saveSoundKit: nope,
    createDraft: nope,
    setFields: nope,
    edit: nope,
    undo: nope,
    redo: nope,
    addSounds: nope,
    importTapeTake: nope,
    createEventDraft: nope,
    bin: nope,
    unbin: nope,
    deleteDraft: nope,
    recordExport: nope,
    storeAsset: nope,
  };
  const model: PodcastModel = {
    sources: { studio: studioCell, tile: cell({ waiting: 0, label: "", unread: false }), events: eventsCell },
    commands: podcastCommands(ops),
    ...ops,
    readAsset: async () => undefined,
  };
  return { model, eventsCell };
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
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

async function mount(events: PodcastEvents) {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const { model, eventsCell } = modelOf(events);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.podcast", model) }, "podcast"));
  await app;
  root.slots.register(
    { name: "main", key: "events", children: { "events.recap": { kind: "list", scope: "root" } }, inject: () => ({}) },
    Host,
  );
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.recap").map((e) => e.options.id)).toEqual(["podcast"]));
  frame.open("events");
  await vi.waitFor(() => expect(frame.box.querySelector(".ev-host")).not.toBeNull());
  return { app, box: frame.box, eventsCell };
}

const anchorOf = (box: ParentNode): Element | null => box.querySelector('[data-slot="events.recap"]');

test("shows a host how many recordings they may cut and opens 播客 on the event with a way back", async () => {
  const { box } = await mount(EVENTS);
  await act(async () => owners.set(ownerOf("host", "after", "recap")));
  await settle();
  const row = box.querySelector<HTMLAnchorElement>(".row-link");
  expect(row?.textContent).toContain("用本场录音剪辑播客");
  expect(row?.textContent).toContain("3 段录音");
  expect(row?.getAttribute("href")).toBe(withFrom(eventEpisodeAddress(TALK), `/events/${TALK}/manage`));
});

test("is drawn only for a host or co-host on the recap after the event (role × phase × surface)", async () => {
  const { box } = await mount(EVENTS);
  for (const role of ROLES)
    for (const phase of PHASES)
      for (const surface of SURFACES) {
        await act(async () => owners.set(ownerOf(role, phase, surface)));
        const shown = (role === "host" || role === "steward") && phase === "after" && surface === "recap";
        expect(anchorOf(box)?.childElementCount, `${role} ${phase} ${surface}`).toBe(shown ? 1 : 0);
      }
}, 60_000);

test("leaves no trace without a recording the person may read, for another event, or before loading", async () => {
  const { box, eventsCell } = await mount(NONE);
  await act(async () => owners.set(ownerOf("host", "after", "recap")));
  await settle();
  expect(anchorOf(box)?.childElementCount).toBe(0);
  await act(async () => eventsCell.set(EVENTS));
  await act(async () => owners.set(ownerOf("host", "after", "recap", "did:zu:host~other")));
  await settle();
  expect(anchorOf(box)?.childElementCount).toBe(0);
  await act(async () => eventsCell.set({ loaded: false, rows: EVENTS.rows }));
  await act(async () => owners.set(ownerOf("host", "after", "recap")));
  await settle();
  expect(anchorOf(box)?.childElementCount).toBe(0);
});

test("goes away with the app and leaves the recap empty", async () => {
  const { app, box } = await mount(EVENTS);
  await act(async () => owners.set(ownerOf("host", "after", "recap")));
  await settle();
  expect(box.querySelector(".row-link")).not.toBeNull();
  await app.dispose();
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.recap")).toEqual([]));
  await settle();
  expect(box.querySelector(".row-link")).toBeNull();
  expect(box.querySelector(".ev-recap")?.textContent).toBe("");
});

test("in a closed city the row is not drawn", async () => {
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
      useEvents: hookOf(cell(EVENTS)),
      t: appWords("podcast"),
      role: "host" as const,
      phase: "after" as const,
      surface: "recap" as const,
    };
    await act(async () => reactRoot.render(createElement(() => PodcastRecap(props))));
    expect(box.querySelectorAll(".row-link"), String(closed)).toHaveLength(closed ? 0 : 1);
    act(() => reactRoot.unmount());
  }
});

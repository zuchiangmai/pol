// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { EventsFace } from "../src/client/kit.ts";
import type { Ev, EventsModel, EventsSnap } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  localStorage.removeItem("sibian:site");
  document.body.replaceChildren();
});

const PLACES = [
  "events.live",
  "events.says",
  "events.materials",
  "events.poap",
  "events.record",
  "events.curate",
  "events.out",
  "events.new",
  "events.person",
];

function modelOf(): EventsModel {
  const snap: EventsSnap = {
    loaded: true,
    me: data.ME,
    world: new Map(data.EVENTS.map((e) => [e.id, e])),
    gone: new Set(),
    city: { id: data.CITY, name: data.CITY_NAME, loaded: true, members: new Set(data.RESIDENTS), member: true, reviewer: false },
    pref: { when: "up", view: "list", f: "all" },
    reviewSeen: { since: 0, ids: {} },
    joinSeen: { since: 0, ids: {} },
  };
  const no = async (): Promise<never> => {
    throw new Error("仅发起人可执行此操作");
  };
  return {
    sources: { events: cell(snap) },
    tile: cell({}),
    inRange: async () => [],
    setPref: async () => {},
    look: async () => {},
    create: no,
    copy: no,
    edit: no,
    state: no,
    setHosts: no,
    hostNow: async () => false,
    join: async () => {
      throw new Error("活动已开始，报名已截止");
    },
    leave: no,
    decide: no,
    checkIn: no,
    selfCheckIn: no,
    checkInMany: no,
    undoCheck: no,
    uncheck: no,
    uncheckMany: no,
    review: no,
    ticket: no,
    readTicket: no,
    uploadCover: no,
    covers: async () => [],
    linkCard: no,
    places: async () => [],
    importFrom: no,
    pushTo: no,
  };
}

async function up(m: EventsModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("events")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("events", m) }, "events"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("events")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "events");
  return { app, frame, face: entry?.inject?.() as unknown as EventsFace };
}

test("the plugin comes up with the app's model, draws 活动 in main, says a refusal in the person's words, and goes with the app", async () => {
  const { app, face, frame } = await up(modelOf());
  const { box } = frame;
  frame.open("events");
  await vi.waitFor(() => expect(box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".ev-calh h2")?.textContent).toBe(data.CITY_NAME);
  const search = box.querySelector('input[type="search"]') as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(search, "茶会");
  search.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect((box.querySelector('input[type="search"]') as HTMLInputElement).value).toBe("茶会"));
  frame.open("other");
  await vi.waitFor(() => expect(box.querySelector(".ev-app")).toBeNull());
  frame.open("events");
  await vi.waitFor(() => expect((box.querySelector('input[type="search"]') as HTMLInputElement)?.value).toBe("茶会"));
  const tea = face.latest(data.TEA) as Ev;
  await expect(face.join(tea)).rejects.toThrow("The event has started, so sign-up is closed");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ev-app")).toBeNull());
  expect(root?.ui.has("events")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "events")).toBe(false);
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  inject(name: string, callback: () => () => void): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const TestSlotBlock = ({ sub }: { readonly sub: string }): ReactNode => createElement("p", null, sub);

test("another app's block goes into each place 活动 leaves once 活动's page is there, and leaves with it", async () => {
  const { app } = await up(modelOf());
  const slots = root?.slots as unknown as AnyPlace;
  for (const name of PLACES) slots.inject(name, () => slots.register({ name, id: "other" }, TestSlotBlock));
  for (const name of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(name).map((e) => e.options.id)).toEqual(["other"]));
  await app.dispose();
  for (const name of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(name)).toEqual([]));
});

test("the address given to others is the city's, as its door last told this device; another site's address is not taken for it", async () => {
  const { face } = await up(modelOf());
  expect(face.publicUrl(`/events/${data.RUN}`)).toBe(`${location.origin}/events/${data.RUN}`);
  localStorage.setItem(
    "sibian:site",
    JSON.stringify({ at: location.origin, canonical: "https://city.example", aliases: ["https://old.example"] }),
  );
  expect(face.publicUrl(`/events/${data.RUN}`)).toBe(`https://city.example/events/${data.RUN}`);
  expect(face.ours("https://old.example/events/x")).toBe(true);
  expect(face.ours(`${location.origin}/events/x`)).toBe(true);
  expect(face.ours("https://elsewhere.example/events/x")).toBe(false);
});

test("events injects organizer event count into card.sections and cleans up on dispose", async () => {
  const { app, frame } = await up(modelOf());
  const slots = root?.slots as unknown as AnyPlace;
  slots.register(
    {
      name: "main",
      key: "CardHost",
      children: { "card.sections": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    ({ renderSlot }: { readonly renderSlot: (name: "card.sections", owner: { readonly did: string }) => ReactNode }) =>
      createElement("div", { className: "card-foot-test" }, renderSlot("card.sections", { did: data.ANN })),
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("card.sections").map((e) => e.options.id)).toEqual(["events"]));
  frame.open("CardHost");
  await vi.waitFor(() => expect(frame.box.querySelector(".cd-footprint")?.textContent).toMatch(/Hosted \d+ events? in this city/));

  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("card.sections")).toEqual([]));
});

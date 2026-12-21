// @vitest-environment happy-dom

import { cell, recordCodeMap } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { EventsFace } from "../src/client/kit.ts";
import { eventsCommands } from "../src/commands.ts";
import * as events from "../src/index.ts";
import type { Ev, EventsModel, EventsSnap } from "../src/model.ts";
import { takesNoRoom } from "./face.tsx";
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
  "events.strip",
  "events.next",
  "events.promote",
  "events.recap",
  "events.toolbox",
  "events.banner",
  "events.duties",
  "events.out",
  "events.new",
  "events.person",
];

function modelOf(over: Partial<EventsSnap> = {}): EventsModel {
  const snap: EventsSnap = {
    loaded: true,
    me: data.ME,
    world: new Map(data.EVENTS.map((e) => [e.id, e])),
    gone: new Set(),
    city: { id: data.CITY, name: data.CITY_NAME, loaded: true, members: new Set(data.RESIDENTS), member: true, reviewer: false },
    pref: { when: "up", view: "list", f: "all" },
    reviewSeen: { since: 0, ids: {} },
    joinSeen: { since: 0, ids: {} },
    ...over,
  };
  const no = async (): Promise<never> => {
    throw new Error("仅发起人可执行此操作");
  };
  const eventsCell = cell(snap);
  const commands = eventsCommands({
    readState: async () => {
      const cur = eventsCell.getSnapshot();
      return { snap: cur, now: data.AT, codes: recordCodeMap(cur.world.keys()) };
    },
    queryRange: async () => [],
    handles: async () => new Map(),
    setPref: async () => {},
    look: async () => {},
    create: no,
    copy: no,
    edit: no,
    pickSeason: no,
    setState: no,
    setHosts: no,
    refreshHost: async () => ({ isHost: false }),
    join: async () => {
      throw new Error("Choose an end time after the start time.");
    },
    leave: no,
    decide: no,
    checkin: no,
    selfCheckin: no,
    checkinMany: no,
    uncheck: no,
    uncheckMany: no,
    ticket: no,
    readTicket: no,
    uploadCover: no,
    covers: async () => [],
    linkCard: no,
    places: async () => [],
    importFrom: no,
    setCapability: no,
    saveRules: no,
    keepDraft: async () => {},
    draft: async () => "",
    submitForm: no,
  });
  return {
    sources: { events: eventsCell },
    tile: cell({}),
    commands,
  };
}

async function up(m: EventsModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "events")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.events", m) }, "events"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "events")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "events");
  return { app, frame, face: entry?.inject?.() as unknown as EventsFace };
}

test("the plugin comes up with the app's model, draws 活动 in main, says a refusal in the person's words, and goes with the app", async () => {
  const { app, face, frame } = await up(modelOf());
  const { box } = frame;
  frame.open("events");
  await vi.waitFor(() => expect(box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  await vi.waitFor(() => expect(box.querySelector(".ev-calh h2")?.textContent).toBe(data.CITY_NAME));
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
  await expect(face.join(tea.id)).rejects.toThrow("Choose an end time after the start time.");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ev-app")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "events")).toBe(false);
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

const CURATOR = "did:zu:curator";
const CuratorDuty = ({ role }: { readonly role: string }): ReactNode =>
  createElement("a", { className: "ev-duty", href: "/curate/inbox" }, createElement("span", null, `review ${role}`));
const NoDuty = (): ReactNode => null;

test("the duties place takes no room until an app gives a duty, and the duty leaves with its app", async () => {
  const city = {
    id: data.CITY,
    name: data.CITY_NAME,
    loaded: true,
    members: new Set([...data.RESIDENTS, CURATOR]),
    member: true,
    reviewer: true,
    curators: new Set([CURATOR]),
  };
  const { frame } = await up(modelOf({ me: CURATOR, city }));
  const { box } = frame;
  frame.open("events");
  await vi.waitFor(() => expect(box.querySelector(".ev-duties")).not.toBeNull(), { timeout: 5000 });
  const duties = (): Element | null => box.querySelector(".ev-duties");
  expect(duties()?.querySelector('[data-slot="events.duties"]')).not.toBeNull();
  expect(takesNoRoom(duties())).toBe(true);

  const quiet = root?.use({
    name: "quiet-duties",
    inject: ["slots"],
    apply: (c: Context) => void c.slots.inject("events.duties", () => c.slots.register({ name: "events.duties", id: "quiet" }, NoDuty)),
  });
  await quiet;
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.duties").length).toBe(1));
  expect(takesNoRoom(duties())).toBe(true);

  const curate = root?.use({
    name: "curate-duties",
    inject: ["slots"],
    apply: (c: Context) =>
      void c.slots.inject("events.duties", () => c.slots.register({ name: "events.duties", id: "curate" }, CuratorDuty)),
  });
  await curate;
  await vi.waitFor(() => expect(duties()?.querySelector("a.ev-duty")?.textContent).toBe("review curator"));
  expect(takesNoRoom(duties())).toBe(false);

  await curate?.dispose();
  await vi.waitFor(() => expect(duties()?.querySelector("a.ev-duty")).toBeNull());
  expect(root?.slots.entriesOfSlot("events.duties").map((e) => e.options.id)).toEqual(["quiet"]);
  expect(takesNoRoom(duties())).toBe(true);
  await quiet?.dispose();
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.duties")).toEqual([]));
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
  expect(frame.box.querySelector(".cd-footprint")?.firstElementChild?.textContent).toBe("Spoke at 1 event in this city");

  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("card.sections")).toEqual([]));
});

function gardenHost(event: string) {
  const slots = root?.slots as unknown as AnyPlace;
  slots.register(
    {
      name: "main",
      key: "AttendHost",
      children: { "garden.attend": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    ({
      renderSlot,
    }: {
      readonly renderSlot: (name: "garden.attend", owner: { readonly event: string; readonly here: string }) => ReactNode;
    }) => createElement("div", { className: "attend-test" }, renderSlot("garden.attend", { event, here: "/@author/notes" })),
  );
  return slots;
}

test.each([false, true])("a Garden visit needs an explicit click to register through Events (approval %s)", async (approve) => {
  const now = Date.now();
  const device = start(events, { city: data.CITY, me: data.GUEST, residents: [data.ANN, data.GUEST], now });
  const event = `${data.ANN}~room`;
  try {
    device.seed(data.ANN, {
      type: "ev/event",
      key: "room",
      to: data.CITY,
      at: now - 50_000,
      body: { title: "A close reading", place: "Room 2", start: now - 10_000, end: now + 600_000, about: "", scope: "public", approve },
    });
    await device.settle();
    const { app, frame } = await up(device.model<EventsModel>("events"));
    const slots = gardenHost(event);
    await vi.waitFor(() => expect(slots.entriesOfSlot("garden.attend").map((e) => e.options.id)).toEqual(["events"]));
    frame.open("AttendHost");
    const area = () => frame.box.querySelector(".attend-test");
    await vi.waitFor(() => expect(area()?.textContent).toContain("A close reading"));
    expect(area()?.textContent).toContain("Room 2");
    expect(device.records("ev/join")).toHaveLength(0);
    const join = area()?.querySelector<HTMLButtonElement>("button.btn.primary");
    expect(join?.textContent).toBe(approve ? "Apply to Attend" : "Sign Up");
    join?.click();
    await vi.waitFor(() => expect(device.records("ev/join").map((r) => [r.header.by, r.header.key])).toEqual([[data.GUEST, event]]));
    await vi.waitFor(() => expect(area()?.textContent).toContain(approve ? "Awaiting approval" : "Signed up"));
    expect(area()?.querySelector('a[href^="/events/"]')).toBeNull();
    area()?.querySelector<HTMLButtonElement>("button.link")?.click();
    await vi.waitFor(() => expect(area()?.textContent).toContain(approve ? "Apply to Attend" : "Sign Up"));
    await app.dispose();
    await vi.waitFor(() => expect(slots.entriesOfSlot("garden.attend")).toEqual([]));
  } finally {
    device.dispose();
  }
});

test("Garden only offers registration on a visible, open event and returns guests to the same site", async () => {
  const now = Date.now();
  const base = data.ev(data.TEA, data.ANN, "One more chapter", now + 3_600_000, {
    link: "https://example.org/meeting",
  });
  const model = modelOf({ me: "", world: new Map([[base.id, base]]) });
  const { frame } = await up(model);
  const slots = gardenHost(base.id);
  await vi.waitFor(() => expect(slots.entriesOfSlot("garden.attend")).toHaveLength(1));
  frame.open("AttendHost");
  const area = () => frame.box.querySelector(".attend-test");
  const signIn = () => area()?.querySelector<HTMLAnchorElement>("a.btn");
  await vi.waitFor(() => expect(signIn()?.textContent).toBe("Sign in to register"));
  expect(new URL(signIn()?.href ?? "").searchParams.get("from")).toBe("/@author/notes");
  expect(area()?.querySelectorAll("a")).toHaveLength(1);
  expect(area()?.querySelector("button")).toBeNull();

  const source = model.sources.events as ReturnType<typeof cell<EventsSnap>>;
  const change = (fields: Partial<Ev>, me = data.GUEST) => {
    source.set({ ...source.getSnapshot(), me, world: new Map([[base.id, { ...base, ...fields }]]) });
  };
  const shows = async (text: string) => vi.waitFor(() => expect(area()?.textContent).toContain(text));
  change({});
  await shows("Sign Up");
  area()?.querySelector<HTMLButtonElement>("button.btn.primary")?.click();
  await vi.waitFor(() => expect(area()?.querySelector('[role="alert"]')?.textContent).toBe("Choose an end time after the start time."));
  change({}, data.ANN);
  await shows("You’re hosting");
  expect(area()?.querySelector("button")).toBeNull();

  const full = { cap: 1, going: new Map([[data.BEN, data.rec("ev/join", data.BEN, now)]]) };
  change(full);
  await shows("List full");
  expect(area()?.querySelector("button")).toBeNull();
  change({ ...full, approve: true });
  await shows("Apply to Attend");
  change({ start: now - 20_000, end: now - 10_000 });
  await shows("Event ended");
  expect(area()?.querySelector("button")).toBeNull();
  change({ state: "cancelled" });
  await shows("This event was canceled.");
  expect(area()?.querySelector("button")).toBeNull();

  const hidden: Partial<Ev>[] = [
    { scope: "polis" },
    { scope: "link" },
    { pending: true },
    { review: "no" },
    { removed: true },
    { archived: true },
    { kind: "season" },
    { polis: "another-city" },
  ];
  for (const fields of hidden) {
    change({});
    await shows("One more chapter");
    change(fields);
    await shows("Event not found");
    expect(area()?.textContent).not.toContain("One more chapter");
    expect(area()?.querySelector("button,a")).toBeNull();
  }
});

interface DeskPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly {
    readonly options: { readonly id?: string; readonly label?: string | (() => string) };
    readonly inject?: () => unknown;
  }[];
}

interface WidgetOwner {
  readonly size: string;
  readonly mark: { readonly icon: string; readonly ground: string };
  readonly name: string;
}
interface QuickOwner {
  readonly mark: { readonly icon: string; readonly ground: string };
  readonly name: string;
  readonly close: () => void;
  readonly go: (href: string) => void;
}
type DrawsWidget = {
  (name: "desk.widget", owner: WidgetOwner, opts: { readonly only: string }): ReactNode;
  (name: "desk.quick", owner: QuickOwner, opts: { readonly only: string }): ReactNode;
};

const MARK = { icon: "p-theatre", ground: "p-theatre" };

function deskOf(slots: DeskPlace, ids: readonly string[], size: string): { widgets: () => string[]; quicks: () => string[] } {
  slots.register(
    {
      name: "main",
      key: "Desk",
      children: {
        "desk.widget": { kind: "list", scope: "root" },
        "desk.quick": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    ({ renderSlot }: { readonly renderSlot: DrawsWidget }) =>
      createElement(
        "div",
        { className: "desk-test" },
        ids.map((id) =>
          createElement(
            "div",
            { key: id, "data-widget": id },
            renderSlot("desk.widget", { size, mark: MARK, name: id }, { only: id }),
            createElement(
              "div",
              { "data-quick": id },
              renderSlot("desk.quick", { mark: MARK, name: id, close: () => {}, go: () => {} }, { only: id }),
            ),
          ),
        ),
      ),
  );
  return {
    widgets: () =>
      slots.entriesOfSlot("desk.widget").map((e) => {
        const { label } = e.options;
        const face = e.inject?.() as { readonly widget?: { readonly shape: string; readonly page?: string; readonly what: () => string } };
        const said = typeof label === "function" ? label() : label;
        return `${e.options.id}:${said}:${face.widget?.shape}:${face.widget?.page}:${face.widget?.what()}`;
      }),
    quicks: () => slots.entriesOfSlot("desk.quick").map((e) => String(e.options.id ?? "")),
  };
}

test("its five widgets and companion quick-look sheets go into desk.widget and desk.quick, are drawn there, and leave with the app", async () => {
  const { app, frame } = await up(modelOf());
  const ids = ["events/featured", "events/week", "events/next", "events/timeline", "events/seasons"] as const;
  const { widgets, quicks } = deskOf(root?.slots as unknown as DeskPlace, ids, "large");
  await vi.waitFor(() =>
    expect(widgets()).toEqual([
      "events/featured:City Now:large:events:Live venues and the next session under way",
      "events/week:This Week:medium:events:Seven-day rhythm of one-off talks and recurring series",
      "events/next:Up Next:large:undefined:What is on next across the city",
      "events/timeline:Today’s Pulse:wide:events:Today’s concurrency curve and venue timeline",
      "events/seasons:Seasons:medium:undefined:The city's Seasons on now or coming, with their events",
    ]),
  );
  expect(quicks()).toEqual([...ids]);
  frame.open("Desk");
  for (const id of ids) {
    await vi.waitFor(() => expect(frame.box.querySelector(`[data-widget="${id}"] .dc .dc-head`)).not.toBeNull(), { timeout: 5000 });
    await vi.waitFor(() => expect(frame.box.querySelector(`[data-quick="${id}"] .ev-q`)).not.toBeNull(), { timeout: 5000 });
  }
  expect(frame.box.querySelector('[data-widget="events/next"] .dc-head-title')?.textContent).toBe("events/next");
  await app.dispose();
  await vi.waitFor(() => expect(widgets()).toEqual([]));
  expect(quicks()).toEqual([]);
  expect(frame.box.querySelector(".desk-test .dc")).toBeNull();
});

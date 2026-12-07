// @vitest-environment happy-dom

import { cell, ref } from "@pol/app-kit";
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
import type { LiveFace } from "../src/client/page.tsx";
import { liveCommands } from "../src/commands.ts";
import * as live from "../src/index.ts";
import { REFUSED } from "../src/live.ts";
import type { LiveModel } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { liveOf } from "./screens/face.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

function modelOf(shape: data.Shape = {}) {
  const asked: unknown[][] = [];
  const note =
    (name: string) =>
    async (...args: unknown[]): Promise<void> =>
      void asked.push([name, ...args]);
  const liveCell = cell(liveOf(shape));
  const coreOps: Omit<LiveModel, "sources" | "commands"> = {
    say: async (...args) => {
      asked.push(["say", ...args]);
      throw new Error(REFUSED.writer);
    },
    like: note("like"),
    hide: note("hide"),
    restore: note("restore"),
    mark: note("mark"),
    unmark: note("unmark"),
    seal: note("seal"),
    draftAbout: async () => "",
    ask: note("ask"),
    poll: note("poll"),
  };
  const model: LiveModel = {
    sources: { live: liveCell },
    commands: liveCommands({
      refused: REFUSED,
      readLive: async () => liveCell.getSnapshot(),
      exportPack: async () => undefined,
      say: coreOps.say,
      like: coreOps.like,
      hide: coreOps.hide,
      restore: coreOps.restore,
      mark: coreOps.mark,
      unmark: coreOps.unmark,
      seal: coreOps.seal,
      draftAbout: coreOps.draftAbout,
      ask: coreOps.ask,
    }),
    ...coreOps,
  };
  return { model, asked };
}

async function up(m: LiveModel, language = "en") {
  vi.setSystemTime(data.NOW);
  await applyLanguages([language]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "live")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.live", m) }, "live"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "live")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "live");
  return { app, frame, face: entry?.inject?.() as unknown as LiveFace };
}

test("the plugin comes up with the app's model, draws 现场 in main, says a refusal in the person's words, and goes with the app", async () => {
  const { model, asked } = modelOf();
  const { app, face, frame } = await up(model);
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["live"]);
  const { box } = frame;
  frame.open("live");
  await vi.waitFor(() => expect(box.querySelector(".lv-card")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll(".lv-card b")].map((b) => b.textContent)).toEqual([data.TALK.title, data.MINE.title]);
  await face.like(data.TALK.id, "x", true);
  expect(asked).toEqual([["like", data.TALK.id, "x", true]]);
  await expect(face.say(data.TALK.id, "hi")).rejects.toThrow(/check in/i);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".lv-frame")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "live")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "live")).toBe(false);
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const ownerOf = (sub: string, phase: string, surface: string, role = "host") => ({
  key: { city: data.CITY.id, event: sub },
  sub,
  phase,
  surface,
  role,
  from: `/events/${sub}/manage`,
});

function TestEventPage({ renderSlot }: { readonly renderSlot: (name: string, owner: object) => ReactNode }): ReactNode {
  return createElement(
    "div",
    { className: "ev" },
    renderSlot("events.strip", ownerOf(data.TALK.id, "day", "public", "attendee")),
    renderSlot("events.next", ownerOf(data.PAST.id, "after", "recap")),
    renderSlot("events.recap", ownerOf(data.PAST.id, "after", "public", "visitor")),
    renderSlot("curate.review", { sub: data.TALK.id, city: data.CITY.id }),
  );
}

test("现场's parts go into the places an event's page leaves, draw there, and go with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model, "zh-Hans");
  const slots = root?.slots as unknown as AnyPlace;
  const PLACES = ["events.strip", "events.next", "events.recap", "curate.review"] as const;
  slots.register(
    {
      name: "main",
      key: "events",
      children: Object.fromEntries(PLACES.map((p) => [p, { kind: "list", scope: "root" }])),
      inject: () => ({}),
    },
    TestEventPage,
  );
  for (const place of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(place).map((e) => e.options.id)).toEqual(["live"]));
  const { box } = frame;
  frame.open("events");
  await vi.waitFor(() => expect(box.querySelector(".ev .lv-recap-c")?.getAttribute("href")).toMatch(/^\/live\/past\/all\?from=/), {
    timeout: 5000,
  });
  expect(box.querySelector(".ev .lv-pill")?.getAttribute("href")).toMatch(/^\/live\/talk\?from=/);
  expect(box.querySelector(".ev .lv-cu-a")?.getAttribute("href")).toBe("/live/talk/all");

  await app.dispose();
  for (const place of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(place)).toEqual([]));
  expect(box.querySelector(".lv-recap, .lv-cu, .lv-pill, .lv-next")).toBeNull();
  expect(box.querySelector(".ev a[href^='/live']")).toBeNull();
});

test("the room's back button follows a safe ?from= and refuses an unsafe one", async () => {
  const { model } = modelOf();
  const { face } = await up(model);
  history.replaceState(null, "", `/live/${data.TALK.id}?from=${encodeURIComponent("/events/x/manage")}`);
  expect(face.backTo(`/events/${data.TALK.id}`)).toBe("/events/x/manage");
  for (const bad of ["//evil.com", "https://evil.com", "javascript:alert(1)", "/\\evil.com", "manage"]) {
    history.replaceState(null, "", `/live/${data.TALK.id}?from=${encodeURIComponent(bad)}`);
    expect(face.backTo(`/events/${data.TALK.id}`)).toBe(`/events/${data.TALK.id}`);
  }
  history.replaceState(null, "", "/");
});

test("a room shown is followed: looked at once, polled every ten seconds while the page can be seen, and let go", async () => {
  const { model, asked } = modelOf();
  const { face } = await up(model);
  vi.useFakeTimers();
  const stop = face.follow(data.TALK.id);
  await vi.advanceTimersByTimeAsync(0);
  expect(asked).toEqual([["ask", data.TALK.id, false]]);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(asked.at(-1)).toEqual(["poll", data.TALK.id]);
  const seen = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  const before = asked.length;
  await vi.advanceTimersByTimeAsync(20_000);
  expect(asked).toHaveLength(before);
  seen.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
  expect(asked.at(-1)).toEqual(["ask", data.TALK.id, false]);
  stop();
  const after = asked.length;
  await vi.advanceTimersByTimeAsync(30_000);
  expect(asked).toHaveLength(after);
  seen.mockRestore();
});

test("without the city's AI a room shown asks nothing", async () => {
  const { model, asked } = modelOf({ ai: false });
  const { face } = await up(model);
  vi.useFakeTimers();
  const stop = face.follow(data.TALK.id);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(asked).toEqual([]);
  stop();
});

test("with no network, the page opens on the app's own model, shows what this device read first where the box goes, and writes", async () => {
  const NOW = data.NOW;
  const CITY = "did:zu:city";
  const HOST = "did:zu:host";
  const GUEST = "did:zu:guest";
  const EVENT = ref(HOST, "talk");
  const device = start(live, { me: GUEST, roles: [], residents: [HOST, GUEST], now: NOW, offline: true });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - 3_600_000, end: NOW + 3_600_000, place: "大厅", about: "", live: true },
  });
  device.seed(GUEST, { type: "ev/join", key: EVENT, to: CITY, body: {} });
  device.seed(HOST, {
    type: "ev/seen",
    key: `talk~${GUEST}`,
    to: CITY,
    at: NOW - 3_600_000,
    body: { who: GUEST, event: EVENT, how: "manual" },
  });
  device.seed(HOST, { type: "live/say", key: "s1", to: CITY, at: NOW - 60_000, body: { event: EVENT, text: "上次的" } });
  const model = device.model<LiveModel>("live");
  await device.settle();
  const { frame } = await up(model, "zh-Hans");
  const { box } = frame;
  frame.open("live", EVENT);
  await vi.waitFor(() => expect([...box.querySelectorAll(".lv-stream .lv-slip p")].map((p) => p.textContent)).toEqual(["上次的"]), {
    timeout: 5000,
  });
  expect([...box.querySelectorAll(".lv-primer .lv-slip p")].map((p) => p.textContent)).toEqual(["上次的"]);
  expect(box.querySelector(".lv-tx")).toBeNull();
  await model.say(EVENT, "这次的");
  await vi.waitFor(() =>
    expect([...box.querySelectorAll(".lv-stream .lv-slip p")].map((p) => p.textContent)).toEqual(["这次的", "上次的"]),
  );
  expect(box.querySelector(".lv-primer")).toBeNull();
  expect(box.querySelector(".lv-stream .lv-slip .unsent")).not.toBeNull();
  const draft = box.querySelector(".lv-tx") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(draft, "未发草稿");
  draft.dispatchEvent(new Event("input", { bubbles: true }));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".lv-frame")).toBeNull());
  frame.open("live", EVENT);
  await vi.waitFor(() => expect((box.querySelector(".lv-tx") as HTMLTextAreaElement | null)?.value).toBe("未发草稿"));
});

test("with no network, 观点 draws the summary this device has: a thought is liked and answered from its note on the wall, and both are kept here", async () => {
  const NOW = data.NOW;
  const CITY = "did:zu:city";
  const HOST = "did:zu:host";
  const GUEST = "did:zu:guest";
  const OTHER = "did:zu:other";
  const THIRD = "did:zu:third";
  const EVENT = ref(HOST, "talk");
  const device = start(live, { me: GUEST, roles: [], residents: [HOST, GUEST, OTHER, THIRD], now: NOW, offline: true });
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: { title: "圆桌", start: NOW - 3_600_000, end: NOW + 3_600_000, place: "大厅", about: "", live: true },
  });
  for (const who of [GUEST, OTHER, THIRD]) {
    device.seed(who, { type: "ev/join", key: EVENT, to: CITY, body: {} });
    device.seed(HOST, {
      type: "ev/seen",
      key: `talk~${who}`,
      to: CITY,
      at: NOW - 3_600_000,
      body: { who, event: EVENT, how: "manual" },
    });
  }
  device.seed(OTHER, { type: "live/say", key: "s1aaaaaa", to: CITY, at: NOW - 120_000, body: { event: EVENT, text: "先把场地定下来" } });
  device.seed(THIRD, { type: "live/say", key: "s2bbbbbb", to: CITY, at: NOW - 90_000, body: { event: EVENT, text: "账目先摊开" } });
  device.seed(HOST, {
    type: "live/view",
    key: EVENT,
    to: CITY,
    at: NOW - 60_000,
    body: {
      event: EVENT,
      t: NOW - 60_000,
      n: 2,
      views: [
        { id: 0, name: "场地", say: "先有地方", slot: 0, of: ["s1aaaaaa"] },
        { id: 1, name: "账目", say: "先说清钱", slot: 1, of: ["s2bbbbbb"] },
      ],
    },
  });
  const model = device.model<LiveModel>("live");
  await device.settle();
  const { frame } = await up(model, "zh-Hans");
  const { box } = frame;
  frame.open("live", `${EVENT}/all`);
  await vi.waitFor(() => expect(box.querySelector(".lv-tabs")).not.toBeNull(), { timeout: 5000 });
  [...box.querySelectorAll<HTMLElement>(".lv-tabs button")].find((b) => b.textContent === "观点")?.click();
  await vi.waitFor(() => expect(box.querySelector(".lv-vhead h2")?.textContent).toBe("2 人，2 种观点"));
  expect(box.querySelector(".lv-frame .lv")?.classList.contains("ui-tone-warm")).toBe(true);
  expect([...box.querySelectorAll("button.lv-bub b")].map((b) => b.textContent)).toEqual(["场地", "账目"]);
  box.querySelector<HTMLElement>(".lv-seg button:last-child")?.click();
  await vi.waitFor(() => expect(box.querySelector(".lv-wall")).not.toBeNull());
  const note = (): Element | null => box.querySelector(".lv-col.s0 .lv-note");
  expect(note()?.querySelector(":scope > p")?.textContent).toBe("先把场地定下来");

  note()?.querySelector<HTMLElement>("button.lv-like")?.click();
  await vi.waitFor(() => expect(note()?.querySelector("button.lv-like.on")?.textContent).toBe("1"));
  expect([...box.querySelectorAll(".lv-col.s0 .lv-col-hd > *")].map((x) => x.textContent)).toEqual(["", "场地", "你", "2 人"]);

  note()?.querySelector<HTMLElement>(".lv-differ")?.click();
  await vi.waitFor(() => expect(note()?.querySelector(".lv-reply .lv-tx")).not.toBeNull());
  const field = note()?.querySelector(".lv-reply .lv-tx") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, "先问问大家哪天有空");
  field.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.waitFor(() => expect(note()?.querySelector<HTMLButtonElement>(".lv-reply .lv-go")?.disabled).toBe(false));
  note()
    ?.querySelector(".lv-reply")
    ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() =>
    expect([...box.querySelectorAll(".lv-col.s0 .lv-answers p")].map((p) => p.textContent)).toEqual(["先问问大家哪天有空"]),
  );
  expect(box.querySelector(".lv-reply")).toBeNull();
  const room = model.sources.live.getSnapshot().rooms.get(EVENT);
  expect(new Map(room?.flow.map((x) => [x.text, [x.pending, x.ups, x.re]]))).toEqual(
    new Map([
      ["先把场地定下来", [false, 1, undefined]],
      ["账目先摊开", [false, 0, undefined]],
      ["先问问大家哪天有空", [true, 0, ref(OTHER, "s1aaaaaa")]],
    ]),
  );
});

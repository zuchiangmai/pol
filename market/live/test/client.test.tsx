// @vitest-environment happy-dom

import { cell, ref } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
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
import type { LiveFace } from "../src/client/face.ts";
import * as client from "../src/client/index.ts";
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
  const model: LiveModel = {
    sources: { live: cell(liveOf(shape)) },
    say: async (...args) => {
      asked.push(["say", ...args]);
      throw new Error(REFUSED.writer);
    },
    like: note("like"),
    hide: note("hide"),
    restore: note("restore"),
    mark: note("mark"),
    unmark: note("unmark"),
    seed: note("seed"),
    seal: note("seal"),
    draftAbout: async () => "",
    ask: note("ask"),
    poll: note("poll"),
  };
  return { model, asked };
}

async function up(m: LiveModel, language = "en") {
  vi.setSystemTime(data.NOW);
  await applyLanguages([language]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("live")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("live", m) }, "live"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("live")).toBe(true));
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
  expect(root?.ui.has("live")).toBe(false);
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
    renderSlot("events.toolbox", ownerOf(data.SEEDED.id, "before", "settings")),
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
  const PLACES = ["events.toolbox", "events.strip", "events.next", "events.recap", "curate.review"] as const;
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
  await vi.waitFor(
    () => expect(box.querySelector(".ev .lv-recap-c")?.getAttribute("href")).toMatch(new RegExp(`^/live/${data.PAST.id}/all\\?from=`)),
    {
      timeout: 5000,
    },
  );
  expect(box.querySelector(".ev .lv-pill")?.getAttribute("href")).toMatch(new RegExp(`^/live/${data.TALK.id}\\?from=`));
  expect([...box.querySelectorAll(".ev .lv-tool li span")].map((s) => s.textContent)).toEqual(["预算先公开草案", "每一项都写清楚谁来花"]);
  expect(box.querySelector(".ev .lv-cu-a")?.getAttribute("href")).toBe(`/live/${data.TALK.id}/all`);

  await app.dispose();
  for (const place of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(place)).toEqual([]));
  expect(box.querySelector(".lv-recap, .lv-seeds, .lv-cu, .lv-pill, .lv-next")).toBeNull();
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

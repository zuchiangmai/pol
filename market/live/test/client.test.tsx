// @vitest-environment happy-dom
//
// 现场's interface plugin on dsh's registry (client/index.ts): it comes up once
// the app hands its model, registers 现场's page under its name in `main` and
// its boxes in the places 活动 and 策展 leave (events.says, events.live,
// curate.review), says what an action throws in the person's words (here
// English), and goes, its entries with it, when the app unloads. While a room
// is shown it keeps the summary fresh, only while the page can be seen. With
// no network the page opens on the app's own model, shows what this device
// read, and writes.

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

/** A model as 现场 hands it over, kept in memory, saying what it was asked; writing is refused as a visitor's. */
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
      throw new Error(REFUSED.resident);
    },
    like: note("like"),
    hide: note("hide"),
    restore: note("restore"),
    seed: note("seed"),
    collect: async () => 0,
    ask: note("ask"),
    poll: note("poll"),
  };
  return { model, asked };
}

/** The page's layer under the layout's frame, the app handing `m` through the door, and the plugin; the clock at the made-up data's. */
async function up(m: LiveModel, language = "en") {
  vi.setSystemTime(data.NOW);
  await applyLanguages([language]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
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
  // Beside the shell's own pages (shell.*), the app's page under its name.
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["live"]);
  const { box } = frame;
  frame.open("live");
  await vi.waitFor(() => expect(box.querySelector(".lv-card")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll(".lv-card b")].map((b) => b.textContent)).toEqual([data.TALK.title, data.MINE.title]);
  await face.like(data.TALK.id, "x", true);
  expect(asked).toEqual([["like", data.TALK.id, "x", true]]);
  await expect(face.say(data.TALK.id, "hi")).rejects.toThrow(/residents/i);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".lv-frame")).toBeNull());
  expect(root?.ui.has("live")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "live")).toBe(false);
});

/** A registry that takes stand-ins for 活动's and 策展's pages, which declare the places they leave. */
interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

function TestEventPage({ renderSlot }: { readonly renderSlot: (name: string, owner: object) => ReactNode }): ReactNode {
  return createElement(
    "div",
    { className: "ev" },
    renderSlot("events.says", { sub: data.SEEDED.id }),
    renderSlot("events.live", { sub: data.PAST.id }),
    renderSlot("curate.review", { sub: data.TALK.id, city: data.CITY.id }),
  );
}

test("现场's boxes go into the places an event's page and 策展 leave, draw there, and go with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model, "zh-Hans");
  const slots = root?.slots as unknown as AnyPlace;
  const PLACES = ["events.says", "events.live", "curate.review"] as const;
  // An event's page, as 活动 leaves its places; and 策展's line for an event.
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
  await vi.waitFor(() => expect(box.querySelector(".ev .lv-recap-c")?.getAttribute("href")).toBe(`/live/${data.PAST.id}/all`), {
    timeout: 5000,
  });
  // The person's own event, before it: its 想法 box is shown, with the two they wrote.
  expect(box.querySelector(".ev .lv-seeds")?.hasAttribute("hidden")).toBe(false);
  expect([...box.querySelectorAll(".ev .lv-seeds li span")].map((s) => s.textContent)).toEqual(["预算先公开草案", "每一项都写清楚谁来花"]);
  expect(box.querySelector(".ev .lv-cu-a")?.getAttribute("href")).toBe(`/live/${data.TALK.id}/all`);

  await app.dispose();
  for (const place of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(place)).toEqual([]));
  expect(box.querySelector(".lv-recap, .lv-seeds, .lv-cu")).toBeNull();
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
  // Hidden, nothing is asked; shown again, it looks at once.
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

test("with no network, the page opens on the app's own model, shows what this device read, and writes", async () => {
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
  device.seed(HOST, { type: "live/say", key: "s1", to: CITY, at: NOW - 60_000, body: { event: EVENT, text: "上次的" } });
  const model = device.model<LiveModel>("live");
  await device.settle();
  const { frame } = await up(model, "zh-Hans");
  const { box } = frame;
  frame.open("live", EVENT);
  await vi.waitFor(() => expect([...box.querySelectorAll(".lv-feed .lv-slip p")].map((p) => p.textContent)).toEqual(["上次的"]), {
    timeout: 5000,
  });
  await model.say(EVENT, "这次的");
  await vi.waitFor(() => expect([...box.querySelectorAll(".lv-feed .lv-slip p")].map((p) => p.textContent)).toEqual(["这次的", "上次的"]));
  expect(box.querySelector(".lv-feed .lv-slip .unsent")).not.toBeNull();
  const draft = box.querySelector(".lv-tx") as HTMLTextAreaElement;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(draft, "未发草稿");
  draft.dispatchEvent(new Event("input", { bubbles: true }));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".lv-frame")).toBeNull());
  frame.open("live", EVENT);
  await vi.waitFor(() => expect((box.querySelector(".lv-tx") as HTMLTextAreaElement | null)?.value).toBe("未发草稿"));
});

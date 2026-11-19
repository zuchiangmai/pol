// @vitest-environment happy-dom
//
// 现场's view as the device draws it: V0.2's live page, given a room as the
// app would hand it over, kept in memory. It draws the running events, an
// event's thoughts, and the whole room; writing and liking reach the room.

import type { LiveEvent, LiveRoom, LiveState, Thought } from "@pol/app-kit/views/live";
import { guarded } from "@pol/boot/sandbox";
import { SlotService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../../src/index.ts";

// The words are V0.2's language packs; these tests read the source words (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;

beforeEach(async () => {
  root = new Context();
  await root.plugin(SlotService);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

/** Types into a field React holds the value of. */
function type(field: HTMLTextAreaElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

const ME = "did:zu:me";
const HOST = "did:zu:host";
const EVENT = `${HOST}~talk`;

/** A room as 现场 would hand it over, kept in memory. */
function room(me = ME) {
  const now = Date.now();
  const event: LiveEvent = {
    id: EVENT,
    title: "圆桌",
    start: now - 3_600_000,
    end: now + 3_600_000,
    tz: undefined,
    place: "大厅",
    polis: "did:zu:city",
    scope: "public",
    review: "ok",
    state: "",
    stateAt: 0,
    hosts: [HOST],
    mods: [],
    agenda: [],
    steps: [],
    going: new Set([ME]),
    here: new Set(),
  };
  const listeners = new Set<() => void>();
  const thoughts = new Map<string, Thought>();
  const put = (x: Omit<Thought, "ups" | "state" | "anon" | "marked" | "muted" | "named">): void =>
    void thoughts.set(x.id, { ...x, ups: x.likes.size, state: "open", anon: true, marked: false, muted: false, named: true });
  put({ id: "did:zu:other~a", by: "did:zu:other", at: now - 60_000, text: "先讲问题，再讲方案", likes: new Set(["did:zu:x"]), pending: false });
  const world = new Map([[EVENT, event]]);
  let state: LiveState = { says: new Map(thoughts) };
  const say = (): void => {
    state = { says: new Map(thoughts) };
    for (const listener of listeners) listener();
  };
  const calls: unknown[][] = [];
  const api: LiveRoom = {
    me,
    world: () => world,
    stateOf: () => state,
    look: () => {},
    onChange(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    mine: (_e, id) => id === me,
    myAlias: () => me,
    online: () => false,
    placed: (_e, s) => {
      const people = new Set<string>();
      for (const x of s.says.values()) for (const who of [x.by, ...x.likes]) people.add(who);
      const n = people.size;
      return { total: n, people: n, views: [], undecided: n, mine: null, seats: [{ key: "u", slot: -1, n }], of: new Map() };
    },
    async say(e, text, named) {
      calls.push(["say", e.id, text, named]);
      put({ id: `${me}~${thoughts.size}`, by: me, at: Date.now(), text, likes: new Set(), pending: true });
      say();
    },
    async like(e, thought, on) {
      calls.push(["like", e.id, thought.id, on]);
      const likes = new Set(thoughts.get(thought.id)?.likes);
      if (on) likes.add(me);
      else likes.delete(me);
      put({ ...thought, likes });
      say();
    },
    async hide(e, id) {
      calls.push(["hide", e.id, id]);
    },
    async restore() {},
    async seed() {},
    collect: async () => 0,
    aiOn: () => false,
    view: () => null,
    viewState: () => "",
    pending: () => 0,
    viewOnce: () => ({ view: null }),
    tick: () => "",
    ask: async () => {
      throw new Error("the city's AI service is not carried yet");
    },
    sttOn: () => false,
    onAir: () => false,
    captions: () => {
      throw new Error("the city's speech-to-text service is not carried yet");
    },
  };
  return { api, calls };
}

function place(path = ""): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path, went, go: (to) => went.push(`go:${to}`), to: (to) => went.push(`to:${to}`), home: () => went.push("home") };
}

const show = (api: LiveRoom) => root.plugin(guarded({ inject: ["slots"], apply: (ctx: Context) => void ctx.slots.show("live", api) }, "live"));

test("without an event, the page lists the events running now", async () => {
  await show(room().api);
  const box = root.ui.surface("live", place()) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".lv-card");
  expect(box.querySelector(".lv-card b")?.textContent).toBe("圆桌");
  expect(box.querySelector(".lv-card")?.getAttribute("href")).toBe(`/live/${EVENT}`);
});

test("an event's page shows its thoughts; writing one and liking another reach the app", async () => {
  const { api, calls } = room();
  await show(api);
  const box = root.ui.surface("live", place(EVENT)) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".lv-p1 .lv-slip");
  expect(box.querySelector(".lv-ev")?.textContent).toBe("圆桌");
  expect([...box.querySelectorAll(".lv-feed .lv-slip p")].map((p) => p.textContent)).toEqual(["先讲问题，再讲方案"]);
  // The writer is named; the like count is the number on the button.
  expect(box.querySelector(".lv-slip .lv-by span")?.textContent).toBe("…:other");
  expect(box.querySelector(".lv-slip .lv-like")?.textContent).toBe("1");

  // Like, under the person's name.
  (box.querySelector(".lv-slip .lv-like") as HTMLElement).click();
  await settle();
  expect(calls).toContainEqual(["like", EVENT, "did:zu:other~a", true]);
  expect(box.querySelector(".lv-slip .lv-like.on")?.textContent).toBe("2");

  // Write one, under the person's name: it goes to the top, marked as the person's and as not yet kept by the city.
  type(box.querySelector(".lv-tx") as HTMLTextAreaElement, "后半场留给提问");
  const named = [...box.querySelectorAll(".lv-seg button")].find((b) => b.textContent === "署名") as HTMLElement;
  named.click();
  await settle();
  box.querySelector(".lv-dock")?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await settle();
  expect(calls).toContainEqual(["say", EVENT, "后半场留给提问", true]);
  const slips = [...box.querySelectorAll(".lv-feed .lv-slip")];
  expect(slips.map((s) => s.querySelector("p")?.textContent)).toEqual(["后半场留给提问", "先讲问题，再讲方案"]);
  expect(slips[0]?.querySelector(".lv-tag")?.textContent).toBe("你");
  expect(slips[0]?.querySelector(".unsent")).not.toBeNull();
  expect((box.querySelector(".lv-tx") as HTMLTextAreaElement).value).toBe("");
});

test("the whole room: the seats, and a line saying the city has no summary of the views", async () => {
  await show(room().api);
  const box = root.ui.surface("live", place(`${EVENT}/all`)) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".lv-p2");
  expect(box.querySelector(".lv-tt b")?.textContent).toBe("全场");
  expect(box.querySelector(".lv-tt span")?.textContent).toBe("2 人在场");
  expect(box.querySelectorAll(".lv-hemi circle.u")).toHaveLength(2);
  expect(box.querySelector(".lv-p2 .lv-empty")?.textContent).toBe("暂无观点");
});

test("a link to the whole room goes through os.go, not the shell's own routes", async () => {
  await show(room().api);
  const at = place(EVENT);
  const box = root.ui.surface("live", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".lv-all");
  (box.querySelector(".lv-all") as HTMLElement).click();
  // No app named live is installed on this test device, so os.go leads to the workshop; the shell did not take the link.
  expect(at.went).toEqual(["to:/workshop"]);
});

// @vitest-environment happy-dom
//
// 广场's view, V0.2's wall, drawn by pol's React layer from what the app
// hands it: the bar, what is coming, one band per presented event with its
// material, and the sheet for choosing. Taps move with os.go to V0.2's
// addresses; choosing goes to the app's api.

import type { Band, PlazaApi, PlazaState } from "@pol/app-kit/views/plaza";
import { guarded } from "@pol/boot/sandbox";
import { SlotService } from "@pol/device";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { type Place, UiService } from "../../src/index.ts";

// The source words: the person here reads Simplified Chinese (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context;
let width: PropertyDescriptor | undefined;

beforeEach(async () => {
  // happy-dom lays nothing out: the wall is as wide as a desktop window, so it has its date spine and its tiles.
  width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  root = new Context();
  await root.plugin(SlotService);
  await root.plugin(UiService);
  // The installed apps V0.2's addresses lead to.
  (root as unknown as { provide(name: string, value: unknown): () => void }).provide("apps", {
    list: () => [
      { name: "plaza", id: "app-plaza" },
      { name: "archive", id: "app-archive" },
      { name: "events", id: "app-events" },
    ],
  });
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
  if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
};
const drawn = (box: HTMLElement, selector: string): Promise<void> => vi.waitFor(() => expect(box.querySelector(selector)).not.toBeNull(), { timeout: 5000 });

const START = Date.UTC(2026, 10, 15, 10);
const band = (id: string, title: string, start: number, kinds: ("link" | "text")[]): Band => ({
  id,
  title,
  start,
  end: start + 7_200_000,
  tz: "Asia/Shanghai",
  place: "屋顶",
  phase: "past",
  count: kinds.length,
  mats: kinds.map((kind, i) => ({
    id: `did:zu:res~${id}-${i}`,
    kind,
    title: kind === "link" ? "星图" : "读书笔记",
    body: kind === "text" ? "第三章讲公地。" : "",
    pic: "",
    w: 0,
    h: 0,
    dur: 0,
    pages: 0,
    site: "",
    n: 1,
    done: false,
    at: start,
  })),
  href: `/events/${id}`,
});

/** A wall as 广场 would hand it over, kept in memory. */
function wall(mine: boolean) {
  const listeners = new Set<() => void>();
  const shows: [string, boolean][] = [];
  const bands = [band("did:zu:host~stars", "观星夜", START + 86_400_000, ["link", "text"]), band("did:zu:host~books", "读书会", START, ["text"])];
  let marks = new Map(bands.map((b) => [b.id, true]));
  let state: PlazaState = {
    city: { id: "did:zu:city", name: "测试城", count: 12 },
    soon: [
      {
        id: "did:zu:host~next",
        title: "下周的",
        start: Date.now() + 7 * 86_400_000,
        tz: "",
        place: "广场",
        phase: "upcoming",
        href: "/events/did:zu:host~next",
      },
    ],
    bands,
    marks,
    mine,
  };
  const api: PlazaApi = {
    me: "did:zu:me",
    view: () => state,
    async show(id, on) {
      shows.push([id, on]);
      marks = new Map(marks).set(id, on);
      state = { ...state, marks };
      for (const listener of listeners) listener();
      return true;
    },
    open: () => () => undefined,
    watch(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return { api, shows };
}

function place(path = ""): Place & { readonly went: string[] } {
  const went: string[] = [];
  return { path, went, go: (to) => went.push(`go:${to}`), to: (to) => went.push(`to:${to}`), home: () => went.push("home") };
}

const show = (api: PlazaApi) => root.plugin(guarded({ inject: ["slots"], apply: (ctx: Context) => void ctx.slots.show("plaza", api) }, "plaza"));

test("the wall is drawn from what the app hands it, and a tap moves to V0.2's address", async () => {
  const { api } = wall(false);
  await show(api);
  const at = place();
  const box = root.ui.surface("plaza", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".pz-bar h1");

  // The bar: the app's name, the city, its residents.
  expect(box.querySelector(".pz-bar h1")?.textContent).toBe("plaza");
  expect(box.querySelector(".pz-city")?.textContent).toBe("测试城");
  expect(box.querySelector(".pz-count")?.textContent).toBe("12 位居民");
  // What is coming, and the bands, latest first, with their material.
  expect(box.querySelector(".pz-soon-card b")?.textContent).toBe("下周的");
  await drawn(box, ".pz-tile");
  expect([...box.querySelectorAll(".pz-band:not(.pz-gauge) h3")].map((h) => h.textContent)).toEqual(["观星夜", "读书会"]);
  expect(box.querySelector(".pz-sub")?.textContent).toBe("屋顶 · 2 件素材");
  expect([...box.querySelectorAll(".pz-tile")].map((a) => a.getAttribute("aria-label"))).toEqual(["星图", "读书笔记", "读书笔记"]);
  expect(box.querySelector(".pz-note .pz-q.pz-dim")?.textContent).toBe("第三章讲公地。");
  // Someone without the office does not choose.
  expect(box.querySelector(".pz-curate")).toBeNull();

  // A tile opens that piece in the archive; a band's key and a coming event open the event.
  (box.querySelector(".pz-tile") as HTMLElement).click();
  (box.querySelector(".pz-head .pz-btn") as HTMLElement).click();
  (box.querySelector(".pz-soon-card") as HTMLElement).click();
  (box.querySelector(".pz-also .pz-btn") as HTMLElement).click();
  expect(at.went).toEqual([
    "to:/app/app-archive/c/did:zu:host~stars/b/did:zu:res~did:zu:host~stars-0",
    "to:/app/app-events/did:zu:host~stars",
    "to:/app/app-events/did:zu:host~next",
    "to:/app/app-archive",
  ]);
});

test("a curator opens the sheet, and choosing goes to the app; the wall follows", async () => {
  const { api, shows } = wall(true);
  await show(api);
  const at = place();
  const box = root.ui.surface("plaza", at) as HTMLElement;
  document.body.append(box);
  await drawn(box, ".pz-curate");
  expect(box.querySelector(".pz-curate span")?.textContent).toBe("已呈现 2 场");
  (box.querySelector(".pz-curate button") as HTMLElement).click();
  expect(at.went).toEqual(["to:/app/app-plaza/pick"]);

  // At plaza/pick the sheet lists every event with material, one key each.
  root.ui.surface("plaza", place("pick"));
  await drawn(box, ".pz-pick");
  expect([...box.querySelectorAll(".pz-cands b")].map((b) => b.textContent)).toEqual(["观星夜", "读书会"]);
  const key = box.querySelector(".pz-cands li:last-child button") as HTMLElement;
  expect(key.textContent).toBe("已呈现");
  key.click();
  await settle();
  expect(shows).toEqual([["did:zu:host~books", false]]);
  expect(box.querySelector(".pz-curate span")?.textContent).toBe("已呈现 1 场");
  expect([...box.querySelectorAll(".pz-band:not(.pz-gauge) h3")].map((h) => h.textContent)).toEqual(["观星夜"]);
});

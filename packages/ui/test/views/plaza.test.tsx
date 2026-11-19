// @vitest-environment happy-dom
//
// 广场's view, V0.2's wall, drawn from what the app hands it: the bar, what
// is coming, one band per presented event with its material, and the sheet
// for choosing. Links are V0.2's addresses, for the shell to follow; pictures
// come through os.file; choosing goes to the app's api. A link with no
// picture is a line of title and host; a recording is a recording; times are
// in the event's zone; nothing is cut with an ellipsis. The view is drawn as
// the shell draws it, with `os` and `api`; the shell itself is ui.test.tsx's.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Band, PlazaApi, PlazaState, Soon } from "@pol/app-kit/views/plaza";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { VIEWS } from "../../src/views/index.ts";

// The source words: the person here reads Simplified Chinese (see ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let width: PropertyDescriptor | undefined;
let box: HTMLElement;
let root: Root;

beforeEach(() => {
  // happy-dom lays nothing out: the wall is as wide as a desktop window, so it has its date spine and its tiles.
  width = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  if (width) Object.defineProperty(HTMLElement.prototype, "clientWidth", width);
});

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let i = 0; i < 3; i++) await new Promise<void>((resolve) => setTimeout(resolve, 20));
  });
};

/** The part of the shell's `os` the wall uses; `went` is where os.go was asked to go, `files` the CIDs asked of os.file. */
function osFor(coordinator = false): ViewOs & { readonly went: string[]; readonly files: string[] } {
  const went: string[] = [];
  const files: string[] = [];
  const quiet = () => () => undefined;
  const os = {
    app: "plaza",
    manifest: { id: "plaza", name: "广场", reads: [], frame: "own" },
    title: () => "广场",
    me: () => ({ id: "did:zu:me", name: "" }),
    go: (path: string) => void went.push(path),
    file: async (cid: string) => {
      files.push(cid);
      return { url: `blob:${cid}`, release: () => {} };
    },
    onBatch: quiet,
    versionOf: () => 0,
    city: { ready: () => true, on: quiet, can: (what: string) => coordinator && what === "manage" },
    circle: { on: quiet },
    went,
    files,
  };
  return os as unknown as ViewOs & { readonly went: string[]; readonly files: string[] };
}

/** Draws the view that came with pol under the name 广场 shows it by. */
async function draw(os: ViewOs, api: PlazaApi, sub = ""): Promise<void> {
  const entry = VIEWS.get("plaza");
  if (!entry) throw new Error("no view is named plaza");
  const View = (await entry.load()) as unknown as (props: { os: ViewOs; api: PlazaApi; sub: string }) => React.ReactNode;
  await act(async () => root.render(<View os={os} api={api} sub={sub} />));
  await settle();
}

const START = Date.UTC(2026, 10, 15, 10);
const band = (id: string, title: string, start: number, kinds: ("link" | "text" | "image" | "audio")[]): Band => ({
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
    title: kind === "link" ? "星图" : kind === "image" ? "合影" : kind === "audio" ? "录音 · 观星夜" : "读书笔记",
    body: kind === "text" ? "第三章讲公地。" : "",
    pic: kind === "image" ? "bafkreiphoto" : "",
    picType: kind === "image" ? "image/jpeg" : "",
    w: kind === "image" ? 800 : 0,
    h: kind === "image" ? 600 : 0,
    dur: kind === "audio" ? 360_000 : 0,
    pages: 0,
    site: "",
    url: kind === "link" ? "https://www.example.org/sky" : "",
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

const $ = (selector: string): HTMLElement => {
  const found = box.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing at ${selector}`);
  return found;
};
const texts = (selector: string): string[] => [...box.querySelectorAll(selector)].map((el) => el.textContent ?? "");

test("the wall is drawn from what the app hands it, its links V0.2's addresses", async () => {
  const os = osFor();
  await draw(os, wall(false).api);

  // The bar: the app's name, the city, its residents.
  expect($(".pz-bar h1").textContent).toBe("广场");
  expect($(".pz-city").textContent).toBe("测试城");
  expect($(".pz-count").textContent).toBe("12 位居民");
  // What is coming, and the bands, latest first, with their material.
  expect($(".pz-soon-card b").textContent).toBe("下周的");
  expect(texts(".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜", "读书会"]);
  expect($(".pz-sub").textContent).toBe("屋顶 · 2 件素材");
  expect([...box.querySelectorAll(".pz-tile")].map((a) => a.getAttribute("aria-label"))).toEqual(["读书笔记", "读书笔记"]);
  expect($(".pz-note .pz-q.pz-dim").textContent).toBe("第三章讲公地。");
  // A link with no card picture is a line under the tiles: its title and host, no empty picture.
  expect(texts(".pz-lk b")).toEqual(["星图"]);
  expect(texts(".pz-lk span")).toEqual(["example.org"]);
  expect($(".pz-lk").getAttribute("href")).toBe("/archive/c/did:zu:host~stars/b/did:zu:res~did:zu:host~stars-0");
  // Someone without the office does not choose.
  expect(box.querySelector(".pz-curate")).toBeNull();

  // A tile opens that piece in the archive; a band's key and a coming event open the event; 档案馆 opens the archive.
  expect($(".pz-tile").getAttribute("href")).toBe("/archive/c/did:zu:host~stars/b/did:zu:res~did:zu:host~stars-1");
  expect($(".pz-head .pz-btn").getAttribute("href")).toBe("/events/did:zu:host~stars");
  expect($(".pz-soon-card").getAttribute("href")).toBe("/events/did:zu:host~next");
  expect(texts(".pz-also .pz-btn")).toEqual(["档案馆"]);
  expect($(".pz-also .pz-btn").getAttribute("href")).toBe("/archive");
  expect(os.went).toEqual([]);
});

test("a picture is drawn through os.file by its CID; a coordinator's 居民 leads to the embassy's residents", async () => {
  const os = osFor(true);
  const { api } = wall(false);
  const state = api.view();
  const pictured = band("did:zu:host~party", "合影会", START + 2 * 86_400_000, ["image", "text"]);
  Object.assign(state, { bands: [pictured, ...state.bands], marks: new Map([...state.marks, [pictured.id, true]]) });
  await draw(os, api);
  await vi.waitFor(() => expect(box.querySelector(".pz-tile img")?.getAttribute("src")).toBe("blob:bafkreiphoto"));
  expect(os.files).toContain("bafkreiphoto");
  const residents = [...box.querySelectorAll(".pz-also .pz-btn")].find((a) => a.textContent === "居民");
  expect(residents?.getAttribute("href")).toBe("/embassy/did:zu:city/people");
});

test("a curator opens the sheet, and choosing goes to the app; the wall follows", async () => {
  const os = osFor();
  const { api, shows } = wall(true);
  await draw(os, api);
  expect($(".pz-curate span").textContent).toBe("已呈现 2 场");
  act(() => $(".pz-curate button").click());
  expect(os.went).toEqual(["plaza/pick"]);

  // At plaza/pick the sheet lists every event with material, one key each.
  await draw(os, api, "pick");
  expect(texts(".pz-cands b")).toEqual(["观星夜", "读书会"]);
  const key = $(".pz-cands li:last-child button");
  expect(key.textContent).toBe("已呈现");
  act(() => key.click());
  await settle();
  expect(shows).toEqual([["did:zu:host~books", false]]);
  expect($(".pz-curate span").textContent).toBe("已呈现 1 场");
  expect(texts(".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜"]);
  expect($(".pz-cands li:last-child button").textContent).toBe("呈现");
});

test("a recording is drawn as one: 录音, a play mark and its length, not the recorder's words", async () => {
  const { api } = wall(false);
  const state = api.view();
  const taped = band("did:zu:host~taped", "观星夜", START + 3 * 86_400_000, ["audio"]);
  Object.assign(state, { bands: [taped], marks: new Map([[taped.id, true]]) });
  await draw(osFor(), api);
  expect($(".pz-audio .pz-lab").textContent).toBe("录音");
  expect($(".pz-audio .pz-dur").textContent).toBe("6:00");
  expect($(".pz-audio").textContent).not.toContain("时长");
});

test("接下来 writes an event's time in its own zone, with the zone only when the device's differs", async () => {
  const { api } = wall(false);
  const state = api.view();
  // Two days ahead at 04:00 UTC: 18:00 in Kiritimati, 14 hours ahead of UTC.
  const day = new Date(Date.now() + 2 * 86_400_000);
  const start = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 4);
  const soon = (id: string, tz: string): Soon => ({ id, title: id, start, tz, place: "", phase: "upcoming", href: `/events/${id}` });
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  Object.assign(state, { soon: [soon("far", "Pacific/Kiritimati"), soon("home", here), soon("none", ""), soon("odd", "Mars/Olympus")] });
  await draw(osFor(), api);
  const times = texts(".pz-soon-card time");
  expect(times[0]).toMatch(/ 18:00 \(GMT\+14:00\)$/);
  // The device's own zone, no zone named, a zone no one knows: the device's time, with no zone written.
  for (const t of times.slice(1)) expect(t).not.toContain("GMT");
});

test("the wall's words wrap: no style cuts them with an ellipsis or a line clamp", () => {
  const css = readFileSync(join(import.meta.dirname, "../../src/views/plaza/plaza.css"), "utf8");
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  expect(css).not.toMatch(/line-clamp/);
});

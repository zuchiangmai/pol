// @vitest-environment happy-dom
//
// 广场's page, given made-up sources and actions as its registration would
// give them: it follows the plaza and the minute without being told, its
// links are V0.2's addresses for the layout to follow, a picture is shown by
// its CID, 选择活动 goes to the sheet of choosing, a key there reaches `show`
// and the wall follows, and Esc or 关闭 leaves the sheet.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Band, Material, Plaza, PlazaEvent } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { PlazaPage } = await import("../src/client/page.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 10, 18, 12);
const START = Date.UTC(2026, 10, 15, 10);
const CITY = { id: "did:zu:city", name: "测试城", count: 12 };

let root: Root | undefined;
let box: HTMLElement;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

type Kind = "link" | "text" | "image" | "audio";

const material = (band: string, kind: Kind, i: number, at: number): Material => ({
  id: `did:zu:res~${band}-${i}`,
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
  at,
});

const event = (id: string, title: string, start: number, more: Partial<PlazaEvent> = {}): PlazaEvent => ({
  id,
  title,
  start,
  end: start + 2 * HOUR,
  tz: "Asia/Shanghai",
  place: "屋顶",
  state: "",
  href: `/events/${id}`,
  ...more,
});

const band = (id: string, title: string, start: number, kinds: readonly Kind[], shown = true): Band => ({
  ...event(id, title, start),
  count: kinds.length,
  mats: kinds.map((kind, i) => material(id, kind, i, start)),
  shown,
});

const STARS = band("did:zu:host~stars", "观星夜", START + DAY, ["link", "text"]);
const BOOKS = band("did:zu:host~books", "读书会", START, ["text"]);
const NEXT_WEEK = event("did:zu:host~next", "下周的", NOW + 7 * DAY, { tz: "", place: "广场" });

const plazaOf = (over: Partial<Plaza> = {}): Plaza => ({ city: CITY, coming: [NEXT_WEEK], bands: [STARS, BOOKS], mine: false, ...over });

interface Drawn {
  readonly went: string[];
  readonly shows: [string, boolean][];
  readonly asked: string[];
  readonly escape: { fn?: (() => void) | undefined };
}

/** Draws the page over `plaza` (a source or a value) at the minute `now`, a coordinator when `coordinator`. */
function draw(
  plaza: ReturnType<typeof cell<Plaza>> | Plaza,
  { sub = "", coordinator = false, now = cell(NOW) }: { sub?: string; coordinator?: boolean; now?: ReturnType<typeof cell<number>> } = {},
): Drawn {
  const drawn: Drawn = { went: [], shows: [], asked: [], escape: {} };
  const source = "getSnapshot" in plaza ? plaza : cell(plaza);
  const kit = standardKit({
    useCity: hookOf({ did: CITY.id, name: CITY.name, loaded: true, resident: true, roles: coordinator ? ["coordinator"] : [] }),
    useApps: hookOf([{ id: "p", name: "plaza", title: "广场", publisher: "pol", enabled: true }]),
    useFile: (cid: string) => {
      drawn.asked.push(cid);
      return `blob:${cid}`;
    },
    go: (address: string) => void drawn.went.push(address),
  });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const page = (
    <PlazaPage
      {...kit}
      sub={sub}
      usePlaza={hookOf(source)}
      useNow={hookOf(now)}
      show={async (id, on) => {
        drawn.shows.push([id, on]);
        const was = source.getSnapshot();
        source.set({ ...was, bands: was.bands.map((b) => (b.id === id ? { ...b, shown: on } : b)) });
        return true;
      }}
      onEscape={(fn) => {
        drawn.escape.fn = fn;
        return () => {
          if (drawn.escape.fn === fn) drawn.escape.fn = undefined;
        };
      }}
      t={domain("plaza")}
    />
  );
  act(() => root?.render(page));
  return drawn;
}

const $ = (selector: string): HTMLElement => {
  const found = box.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing at ${selector}`);
  return found;
};
const texts = (selector: string): string[] => [...box.querySelectorAll(selector)].map((el) => el.textContent ?? "");

test("the wall is drawn from the plaza, its links V0.2's addresses for the layout to follow", () => {
  const drawn = draw(plazaOf());

  // The bar: the app's name, the city, its residents.
  expect($(".pz-bar h1").textContent).toBe("广场");
  expect($(".pz-city").textContent).toBe("测试城");
  expect($(".pz-count").textContent).toBe("12 位居民");
  // What is coming, and the bands, latest first, with their material.
  expect($(".pz-soon-card b").textContent).toBe("下周的");
  expect(texts(".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜", "读书会"]);
  expect($(".pz-sub").textContent).toBe("屋顶 · 2 件素材");
  // Not measured yet (happy-dom lays nothing out): no tile is placed, and nothing says how many more.
  expect(box.querySelector(".pz-tile")).toBeNull();
  // A link with no card picture is a line under the tiles: its title and host, no empty picture.
  expect(texts(".pz-lk b")).toEqual(["星图"]);
  expect(texts(".pz-lk span")).toEqual(["example.org"]);
  expect($(".pz-lk").getAttribute("href")).toBe("/archive/c/did:zu:host~stars/b/did:zu:res~did:zu:host~stars-0");
  // Someone without the office does not choose, and only a coordinator has the residents.
  expect(box.querySelector(".pz-curate")).toBeNull();
  // A band's key and a coming event open the event; 档案馆 opens the archive.
  expect($(".pz-head .pz-btn").getAttribute("href")).toBe("/events/did:zu:host~stars");
  expect($(".pz-soon-card").getAttribute("href")).toBe("/events/did:zu:host~next");
  expect(texts(".pz-also .pz-btn")).toEqual(["档案馆"]);
  expect($(".pz-also .pz-btn").getAttribute("href")).toBe("/archive");
  expect(drawn.went).toEqual([]);
});

test("measured, a picture is shown by its CID and a tile opens the piece in the archive; a coordinator's 居民 leads to the embassy's residents", () => {
  const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  try {
    const party = band("did:zu:host~party", "合影会", START + 2 * DAY, ["image", "text"]);
    const drawn = draw(plazaOf({ bands: [party, STARS, BOOKS] }), { coordinator: true });
    expect($(".pz-tile img").getAttribute("src")).toBe("blob:bafkreiphoto");
    expect(drawn.asked).toContain("bafkreiphoto");
    expect($(".pz-tile").getAttribute("href")).toBe("/archive/c/did:zu:host~party/b/did:zu:res~did:zu:host~party-0");
    const residents = [...box.querySelectorAll(".pz-also .pz-btn")].find((a) => a.textContent === "居民");
    expect(residents?.getAttribute("href")).toBe("/embassy/did:zu:city/people");
  } finally {
    if (was) Object.defineProperty(HTMLElement.prototype, "clientWidth", was);
  }
});

test("a curator opens the sheet of choosing, and a key there reaches show; the wall follows", async () => {
  const plaza = cell(plazaOf({ mine: true }));
  const drawn = draw(plaza);
  expect($(".pz-curate span").textContent).toBe("已呈现 2 场");
  act(() => $(".pz-curate button").click());
  expect(drawn.went).toEqual(["/plaza/pick"]);
  act(() => root?.unmount());

  // At /plaza/pick the sheet lists every event with material, one key each.
  const picking = draw(plaza, { sub: "pick" });
  expect(texts(".pz-cands b")).toEqual(["观星夜", "读书会"]);
  const key = $(".pz-cands li:last-child button");
  expect(key.textContent).toBe("已呈现");
  expect(key.getAttribute("aria-pressed")).toBe("true");
  await act(async () => key.click());
  expect(picking.shows).toEqual([["did:zu:host~books", false]]);
  expect($(".pz-curate span").textContent).toBe("已呈现 1 场");
  expect(texts(".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜"]);
  expect($(".pz-cands li:last-child button").textContent).toBe("呈现");
  expect($(".pz-cands li:last-child button").hasAttribute("disabled")).toBe(false);
});

test("the sheet of choosing is left by 关闭 and by Esc; it is only a curator's", () => {
  const drawn = draw(plazaOf({ mine: true }), { sub: "pick" });
  act(() => $(".pz-x").click());
  drawn.escape.fn?.();
  expect(drawn.went).toEqual(["/plaza", "/plaza"]);
  act(() => root?.unmount());
  expect(drawn.escape.fn).toBeUndefined();

  // Someone who may not choose is shown the wall at /plaza/pick, and Esc is not taken.
  const other = draw(plazaOf(), { sub: "pick" });
  expect(box.querySelector(".pz-pick")).toBeNull();
  expect(other.escape.fn).toBeUndefined();
});

test("as the minute passes, an event that begins is drawn under way, and one that ends leaves 接下来", () => {
  const now = cell(NEXT_WEEK.start - 60_000);
  const going = band(NEXT_WEEK.id, "下周的", NEXT_WEEK.start, ["text"]);
  draw(plazaOf({ bands: [going] }), { now });
  expect(box.querySelector(".pz-chip")).toBeNull();
  act(() => now.set(NEXT_WEEK.start + 60_000));
  expect(texts(".pz-soon-card .pz-chip")).toEqual(["进行中"]);
  expect(texts(".pz-band:not(.pz-gauge) h3 .pz-chip")).toEqual(["进行中"]);
  act(() => now.set(NEXT_WEEK.end + 60_000));
  expect(box.querySelector(".pz-soon")).toBeNull();
  expect(box.querySelector(".pz-chip")).toBeNull();
});

test("a recording is drawn as one: 录音, a play mark and its length, not the recorder's words", () => {
  const was = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1000 });
  try {
    draw(plazaOf({ bands: [band("did:zu:host~taped", "观星夜", START + 3 * DAY, ["audio"])] }));
    expect($(".pz-audio .pz-lab").textContent).toBe("录音");
    expect($(".pz-audio .pz-dur").textContent).toBe("6:00");
    expect($(".pz-audio").textContent).not.toContain("时长");
  } finally {
    if (was) Object.defineProperty(HTMLElement.prototype, "clientWidth", was);
  }
});

test("接下来 writes an event's time in its own zone, with the zone only when the device's differs", () => {
  // Two days ahead at 04:00 UTC: 18:00 in Kiritimati, 14 hours ahead of UTC.
  const day = new Date(NOW + 2 * DAY);
  const start = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 4);
  const soon = (id: string, tz: string): PlazaEvent => event(id, id, start, { tz, place: "" });
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  draw(plazaOf({ coming: [soon("far", "Pacific/Kiritimati"), soon("home", here), soon("none", ""), soon("odd", "Mars/Olympus")] }));
  const times = texts(".pz-soon-card time");
  expect(times[0]).toMatch(/ 18:00 \(GMT\+14:00\)$/);
  // The device's own zone, no zone named, a zone no one knows: the device's time, with no zone written.
  for (const t of times.slice(1)) expect(t).not.toContain("GMT");
});

test("the wall's words wrap: no style cuts them with an ellipsis or a line clamp", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/plaza.css"), "utf8");
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  expect(css).not.toMatch(/line-clamp/);
});

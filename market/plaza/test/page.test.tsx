// @vitest-environment happy-dom

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import {
  DEFAULT_CONFIG,
  type Plaza,
  type PlazaConfig,
  type PlazaEvent,
  type ShowcaseEvent,
  type ShowcasePhoto,
  type ShowcaseResident,
} from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { PlazaPage } = await import("../src/client/page.tsx");
const { plazaStore } = await import("../src/client/store.ts");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const NOW = Date.UTC(2026, 10, 18, 12);
const START = Date.UTC(2026, 10, 14, 10);
const CITY = { id: "did:zu:city", name: "ZuChiangMai", count: 59, eventsTotal: 58, worksTotal: 142 };

let root: Root | undefined;
let box: HTMLElement;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const pic = (id: string, cid: string): ShowcasePhoto => ({
  id,
  cid,
  mime: "image/webp",
  url: "",
  w: 1200,
  h: 800,
});

const evBase = (id: string, title: string, start: number, more: Partial<PlazaEvent> = {}): PlazaEvent => ({
  id,
  title,
  start,
  end: start + 2 * HOUR,
  tz: "Asia/Bangkok",
  place: "4Seas 大厅",
  state: "",
  seriesKey: `title:${title.toLowerCase()}`,
  href: `/events/${id}`,
  ...more,
});

const showcase = (id: string, title: string, start: number, cids: readonly string[], over: Partial<ShowcaseEvent> = {}): ShowcaseEvent => ({
  ...evBase(id, title, start),
  photos: cids.map((cid, i) => pic(`${id}-${i}`, cid)),
  realPhotos: cids.length,
  count: cids.length || 1,
  people: 20,
  pinned: false,
  pinOrder: 0,
  explicit: "auto",
  shown: true,
  ...over,
});

const SANDBOX = showcase("did:zu:host~sandbox", "Nimman Innovation Sandbox", START + 3 * DAY, ["bafkrei1", "bafkrei2"], {
  pinned: true,
  pinOrder: 1,
  explicit: "shown",
});
const OPENING = showcase("did:zu:host~opening", "ETHChiangmai Opening", START + 2 * DAY, ["bafkrei3"]);
const MARKET = showcase("did:zu:host~market", "Nomad Market", START + DAY, ["bafkrei4"]);
const READING = showcase("did:zu:host~reading", "Zuzalu Library 共读", START, ["bafkrei5"]);
const NEXT_WEEK = evBase("did:zu:host~next", "AI 治理研讨", NOW + 2 * DAY, { tz: "", place: "一楼大厅" });

const RESIDENTS: readonly ShowcaseResident[] = [
  { did: "did:zu:andy", name: "Andy", role: "复旦大学历史地理博士", href: "/@andy", at: NOW - DAY },
];

const plazaOf = (over: Partial<Plaza> = {}): Plaza => ({
  city: CITY,
  config: DEFAULT_CONFIG,
  coming: [NEXT_WEEK],
  events: [SANDBOX, OPENING, MARKET, READING],
  residents: RESIDENTS,
  mine: false,
  ...over,
});

interface Drawn {
  readonly went: string[];
  readonly shows: [string, boolean, boolean | undefined][];
  readonly pins: [string, boolean][];
  readonly moves: [string, -1 | 1][];
  readonly covers: [string, string][];
  readonly configs: Partial<PlazaConfig>[];
  readonly asked: string[];
  readonly escape: { fn?: (() => void) | undefined };
}

function draw(
  plaza: ReturnType<typeof cell<Plaza>> | Plaza,
  {
    sub = "showcase",
    coordinator = false,
    now = cell(NOW),
    city,
  }: { sub?: string; coordinator?: boolean; now?: ReturnType<typeof cell<number>>; city?: ReturnType<typeof cell<CityNow>> } = {},
): Drawn {
  const drawn: Drawn = { went: [], shows: [], pins: [], moves: [], covers: [], configs: [], asked: [], escape: {} };
  const source = "getSnapshot" in plaza ? plaza : cell(plaza);
  const store = plazaStore().create();
  const kit = standardKit({
    useCity: hookOf(city ?? { did: CITY.id, name: CITY.name, loaded: true, resident: true, roles: coordinator ? ["coordinator"] : [] }),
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
  act(() =>
    root?.render(
      <PlazaPage
        {...kit}
        renderSlot={() => null}
        sub={sub}
        usePlaza={hookOf(source)}
        useNow={hookOf(now)}
        useStore={hookOf(store)}
        actions={store.actions}
        show={async (id, on, hideSeries) => {
          drawn.shows.push([id, on, hideSeries]);
          const was = source.getSnapshot();
          source.set({
            ...was,
            events: was.events.map((e) => (e.id === id ? { ...e, shown: on, explicit: on ? "shown" : "hidden" } : e)),
          });
          return { ok: true, data: { id, code: id, on, hideSeries: hideSeries === true } };
        }}
        star={async (id, on) => {
          const was = source.getSnapshot();
          source.set({ ...was, works: (was.works ?? []).map((w) => (w.id === id ? { ...w, starred: on } : w)) });
          return { ok: true, data: { id, starred: on } };
        }}
        pin={async (id, on) => {
          drawn.pins.push([id, on]);
          const was = source.getSnapshot();
          source.set({
            ...was,
            events: was.events.map((e) => (e.id === id ? { ...e, pinned: on, pinOrder: on ? 1 : 0, shown: true } : e)),
          });
          return { ok: true, data: { id, code: id, pinned: on } };
        }}
        movePin={async (id, dir) => {
          drawn.moves.push([id, dir]);
          return { ok: true, data: { id, code: id, direction: dir < 0 ? "up" : "down" } };
        }}
        setCover={async (id, cover) => {
          drawn.covers.push([id, cover]);
          const was = source.getSnapshot();
          source.set({
            ...was,
            events: was.events.map((e) => {
              if (e.id !== id) return e;
              const idx = e.photos.findIndex((p) => p.cid === cover || p.url === cover || p.id === cover);
              if (idx <= 0) return e;
              const copy = [...e.photos];
              const [chosen] = copy.splice(idx, 1);
              return chosen ? { ...e, photos: [chosen, ...copy] } : e;
            }),
          });
          return { ok: true, data: { id, code: id, cover } };
        }}
        configure={async (patch) => {
          drawn.configs.push(patch);
          const was = source.getSnapshot();
          const config = { ...was.config, ...patch };
          source.set({ ...was, config });
          return { ok: true, data: { config } };
        }}
        onEscape={(fn) => {
          drawn.escape.fn = fn;
          return () => {
            if (drawn.escape.fn === fn) drawn.escape.fn = undefined;
          };
        }}
        t={domain("plaza")}
      />,
    ),
  );
  return drawn;
}

const $ = (selector: string): HTMLElement => {
  const found = box.querySelector(selector);
  if (!(found instanceof HTMLElement)) throw new Error(`nothing at ${selector}`);
  return found;
};
const texts = (selector: string): string[] => [...box.querySelectorAll(selector)].map((el) => el.textContent ?? "");

test("renders ZuChiangMai masthead metrics, 3-frame Hero Bento, Live Scenes grid, Resident cards, and Upcoming", () => {
  const drawn = draw(plazaOf(), { coordinator: true });
  expect($(".pz-brand").textContent).toBe("ZuChiangMai");
  expect(texts(".pz-metric dd")).toEqual(["59", "58", "142"]);
  expect(texts(".pz-hero-title")).toEqual(["Nimman Innovation Sandbox", "ETHChiangmai Opening", "Nomad Market"]);
  expect(texts(".pz-scene-caption h3")).toEqual(["Zuzalu Library 共读"]);
  expect($(".pz-talent-card").getAttribute("href")).toBe("/@andy");
  expect($(".pz-talent-text b").textContent).toBe("Andy");
  expect($(".pz-soon-card b").textContent).toBe("AI 治理研讨");
  expect(drawn.asked).toContain("bafkrei1");
  expect(box.querySelector(".pz-curate")).toBeNull();
  expect(box.querySelector(".pz-card-ops")).toBeNull();
  const residentsLink = [...box.querySelectorAll(".pz-also .pz-btn")].find((a) => a.textContent === "居民");
  expect(residentsLink?.getAttribute("href")).toBe("/embassy/people");
});

test("clicking a Hero frame opens the in-place Lightbox, steps across photos, and closes on Escape", () => {
  const drawn = draw(plazaOf());
  act(() => $(".pz-hero-lead .pz-hero-card").click());
  expect($(".pz-lb-idx").textContent).toBe("1 / 2");
  expect($(".pz-lb-frame img").getAttribute("src")).toBe("blob:bafkrei1");
  expect($(".pz-lb-link").getAttribute("href")).toBe("/events/did:zu:host~sandbox");

  const nextBtn = [...box.querySelectorAll(".pz-lb-nav")].at(-1) as HTMLElement;
  act(() => nextBtn.click());
  expect($(".pz-lb-idx").textContent).toBe("2 / 2");
  expect($(".pz-lb-frame img").getAttribute("src")).toBe("blob:bafkrei2");

  act(() => drawn.escape.fn?.());
  expect(box.querySelector(".pz-lightbox")).toBeNull();
});

test("coordinators configure rules, pin/hide inline or in /plaza/pick, search events, and toggle sections", async () => {
  const plaza = cell(plazaOf({ mine: true }));
  const drawn = draw(plaza);
  expect($(".pz-curate-count").textContent).toBe("已呈现 4 场");
  expect($(".pz-curate button").textContent).toBe("配置广场");

  expect(texts(".pz-hero-lead .pz-card-ops button")).toEqual(["换封面", "已置顶", "撤下"]);
  const inlineCoverBtn = $(".pz-hero-lead .pz-card-ops button");
  act(() => inlineCoverBtn.click());
  const inlineOpts = [...box.querySelectorAll(".pz-hero-lead .pz-cover-opt")] as HTMLButtonElement[];
  expect(inlineOpts).toHaveLength(2);
  await act(async () => inlineOpts[1]?.click());
  expect(drawn.covers).toEqual([["did:zu:host~sandbox", "bafkrei2"]]);

  act(() => $(".pz-curate button").click());
  expect(drawn.went).toEqual(["/plaza/pick"]);
  act(() => root?.unmount());

  const picking = draw(plaza, { sub: "pick" });
  expect(texts(".pz-cands b")).toEqual(["Nimman Innovation Sandbox", "ETHChiangmai Opening", "Nomad Market", "Zuzalu Library 共读"]);

  const pickTabs = [...box.querySelectorAll(".pz-pick-tabs button")] as HTMLButtonElement[];
  act(() => pickTabs[1]?.click());
  expect(texts(".pz-slot-info b")).toEqual(["Nimman Innovation Sandbox", "ETHChiangmai Opening", "Nomad Market"]);
  act(() => pickTabs[0]?.click());

  const modeButtons = [...box.querySelectorAll(".pz-cfg-row:first-child .pz-seg button")] as HTMLElement[];
  await act(async () => modeButtons[1]?.click());
  expect(picking.configs).toEqual([{ mode: "manual" }]);

  const statsTog = [...box.querySelectorAll(".pz-tog")].find((b) => b.textContent?.includes("规模数字")) as HTMLElement;
  await act(async () => statsTog.click());
  expect(box.querySelector(".pz-metrics")).toBeNull();

  const lastButtons = [...box.querySelectorAll(".pz-cands li:last-child button")] as HTMLElement[];
  const [pinBtn, showBtn] = lastButtons;
  await act(async () => pinBtn?.click());
  expect(picking.pins).toEqual([["did:zu:host~reading", true]]);
  await act(async () => showBtn?.click());
  expect(picking.shows).toEqual([["did:zu:host~reading", false, true]]);
  expect($(".pz-curate-count").textContent).toBe("已呈现 3 场");

  act(() => $(".pz-x").click());
  picking.escape.fn?.();
  expect(picking.went).toEqual(["/plaza", "/plaza"]);
});

test("in a closed city the showcase stays and its curators change nothing: no 配置广场, no card controls, no /plaza/pick, a sentence where 设为封面 stood; reopened, they are back", () => {
  const open: CityNow = { did: CITY.id, name: CITY.name, loaded: true, resident: true, roles: ["coordinator"] };
  const city = cell<CityNow>({ ...open, closed: NOW - DAY });
  draw(plazaOf({ mine: true }), { sub: "pick", city });
  expect(texts(".pz-hero-title")).toEqual(["Nimman Innovation Sandbox", "ETHChiangmai Opening", "Nomad Market"]);
  expect(box.querySelector(".pz-curate")).toBeNull();
  expect(box.querySelector(".pz-card-ops")).toBeNull();
  expect(box.querySelector(".pz-pick")).toBeNull();
  act(() => $(".pz-hero-lead .pz-hero-card").click());
  expect($(".pz-lb-idx").textContent).toBe("1 / 2");
  expect(box.querySelector(".pz-lb-cover")).toBeNull();
  expect($(".pz-lb-say").textContent).toBe(domain("plaza")("这座城已关闭，不能再更改封面。"));

  act(() => city.set(open));
  expect($(".pz-lb-cover").textContent).toBe("当前封面");
  expect(box.querySelector(".pz-lb-say")).toBeNull();
  expect(box.querySelector(".pz-curate")).not.toBeNull();
  expect(box.querySelector(".pz-card-ops")).not.toBeNull();
  expect(box.querySelector(".pz-pick")).not.toBeNull();
});

test("as the minute passes, an unstarted auto event waits until start, then shows 进行中 and leaves 接下来 once ended", () => {
  const now = cell(NEXT_WEEK.start - 60_000);
  const liveHero = showcase(NEXT_WEEK.id, "AI 治理研讨", NEXT_WEEK.start, ["bafkreilive"], { tz: "" });
  draw(plazaOf({ events: [liveHero] }), { now });
  expect(box.querySelector(".pz-bento")).toBeNull();
  expect($(".pz-soon-card b").textContent).toBe("AI 治理研讨");

  act(() => now.set(NEXT_WEEK.start + 60_000));
  expect($(".pz-live-pill").textContent).toBe("进行中");
  expect(texts(".pz-soon-card .pz-chip")).toEqual(["进行中"]);

  act(() => now.set(NEXT_WEEK.end + 60_000));
  expect(box.querySelector(".pz-soon")).toBeNull();
  expect(box.querySelector(".pz-live-pill")).toBeNull();
  expect(texts(".pz-hero-title")).toEqual(["AI 治理研讨"]);
});

test("接下来 formats time in the event's own zone and appends GMT offset only when differing from viewer", () => {
  const day = new Date(NOW + 2 * DAY);
  const start = Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 4);
  const soon = (id: string, tz: string): PlazaEvent => evBase(id, id, start, { tz, place: "" });
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  draw(plazaOf({ coming: [soon("far", "Pacific/Kiritimati"), soon("home", here), soon("none", "")] }));
  const times = texts(".pz-soon-card time");
  expect(times[0]).toMatch(/ 18:00 \(GMT\+14:00\)$/);
  for (const t of times.slice(1)) expect(t).not.toContain("GMT");
});

test("no style truncates text with ellipsis or line-clamp", () => {
  const css = readFileSync(join(import.meta.dirname, "../src/client/plaza.css"), "utf8");
  expect(css).not.toMatch(/text-overflow:\s*ellipsis/);
  expect(css).not.toMatch(/line-clamp/);
});

test("topic priority rules reorder scenes, expose filter pills, render audio-backed stage cards, and configure rules in /plaza/pick", async () => {
  const qtm = showcase("did:zu:city~qtm", "Crypto: A Spectrum of Views", START, ["bafkreiqtm"], {
    realPhotos: 0,
    count: 0,
    organizer: "Questions That Matter",
    residentHosted: false,
    ruleId: "qtm",
  });
  const openingTalk = showcase("did:zu:host~eth26", "ETHChiangmai 2026 Opening", START + 4 * DAY, [], {
    realPhotos: 0,
    count: 3,
    ruleId: "ethchiangmai",
    materials: [
      { id: "t1", kind: "audio", title: "Vitalik Buterin", meta: "15:20", href: "/events/did:zu:host~eth26" },
      { id: "t2", kind: "audio", title: "Khun Bam (depa)", meta: "08:54", href: "/events/did:zu:host~eth26" },
    ],
  });
  const plaza = cell(plazaOf({ mine: true, events: [SANDBOX, openingTalk, MARKET, READING, qtm] }));
  draw(plaza);

  expect(texts(".pz-hero-title")).toEqual(["Nimman Innovation Sandbox", "ETHChiangmai 2026 Opening", "Nomad Market"]);
  expect(texts(".pz-stage-name")).toContain("Vitalik Buterin");

  expect(texts(".pz-scene-caption h3")).toEqual(["Crypto: A Spectrum of Views", "Zuzalu Library 共读"]);
  expect(texts(".pz-topic-pills button")).toEqual(["全部", "Questions That Matter"]);

  const qtmPill = [...box.querySelectorAll(".pz-topic-pills button")].find((b) => b.textContent === "Questions That Matter") as HTMLElement;
  act(() => qtmPill.click());
  expect(texts(".pz-scene-caption h3")).toEqual(["Crypto: A Spectrum of Views"]);

  const heroCards = [...box.querySelectorAll(".pz-hero-card")] as HTMLElement[];
  act(() => heroCards[1]?.click());
  expect(texts(".pz-lb-mat-title")).toEqual(["Vitalik Buterin", "Khun Bam (depa)"]);
  act(() => root?.unmount());

  const picking = draw(plaza, { sub: "pick" });
  const pickTabs = [...box.querySelectorAll(".pz-pick-tabs button")] as HTMLButtonElement[];
  act(() => pickTabs[2]?.click());
  const addRuleBtn = [...box.querySelectorAll(".pz-rules-head button")][0] as HTMLElement;
  act(() => addRuleBtn.click());
  expect(box.querySelector(".pz-rule-add")).not.toBeNull();
  const ruleToggle = [...box.querySelectorAll('.pz-rules-list button[role="switch"]')][0] as HTMLElement;
  expect(ruleToggle.textContent).toBe("已开启");
  await act(async () => ruleToggle.click());
  expect(picking.configs.length).toBe(1);
  expect(picking.configs[0]?.rules?.[0]?.on).toBe(false);
});

test("Material-Library-First /plaza/pick searches co-occurring speakers (Vitalik), surfaces untitled stage photos, and 1-click sets cover", async () => {
  const eth26 = showcase("did:zu:host~eth26", "ETHChiangmai 2026 Opening", START + 4 * DAY, ["bafkreibackdrop", "bafkreivitalikstage"], {
    photos: [
      { id: "p-back", cid: "bafkreibackdrop", mime: "image/jpeg", url: "", w: 1071, h: 1200, title: "HW0t9hjacAAWbNJ", real: true },
      { id: "p-vit", cid: "bafkreivitalikstage", mime: "image/jpeg", url: "", w: 1200, h: 849, title: "HW1Fb5IaIAASU5_", real: true },
    ],
    realPhotos: 2,
    count: 6,
    explicit: "hidden",
    shown: false,
    materials: [{ id: "t-v", kind: "audio", title: "Vitalik Buterin", meta: "15:20", href: "/events/did:zu:host~eth26" }],
    searchText: "Vitalik Buterin\nNimman Innovation Sandbox",
  });
  const flyerNoise: ShowcaseEvent = {
    ...evBase("did:zu:city~acx", "ACX Meetup", START + DAY),
    photos: [{ id: "acx#image", cid: "", mime: "", url: "https://example.org/acx.webp", w: 0, h: 0 }],
    realPhotos: 0,
    count: 0,
    people: 5,
    pinned: false,
    pinOrder: 0,
    explicit: "auto",
    shown: false,
  };
  const plaza = cell(plazaOf({ mine: true, events: [SANDBOX, eth26, flyerNoise] }));
  const picking = draw(plaza, { sub: "pick" });

  expect(texts(".pz-cands b")).toEqual(["Nimman Innovation Sandbox", "ETHChiangmai 2026 Opening"]);

  const searchInput = box.querySelector('input[type="search"]') as HTMLInputElement;
  const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    nativeSetter?.call(searchInput, "Vitalik");
    searchInput.dispatchEvent(new Event("input", { bubbles: true }));
    searchInput.dispatchEvent(new Event("change", { bubbles: true }));
  });

  expect(texts(".pz-cands b")).toEqual(["ETHChiangmai 2026 Opening"]);
  expect($(".pz-hit").textContent).toBe("命中：Vitalik Buterin");
  const photoCards = [...box.querySelectorAll(".pz-mat-card")] as HTMLButtonElement[];
  expect(photoCards).toHaveLength(2);

  await act(async () => photoCards[1]?.click());
  expect(picking.covers).toEqual([["did:zu:host~eth26", "bafkreivitalikstage"]]);
  expect(picking.shows).toEqual([["did:zu:host~eth26", true, undefined]]);
  expect(plaza.getSnapshot().events.find((e) => e.id === "did:zu:host~eth26")?.photos[0]?.cid).toBe("bafkreivitalikstage");
});

test("a long showcase draws the first cards of the events grid and the first rows of the text-only list, and more on asking", () => {
  const staged = Array.from({ length: 3 + 30 }, (_, i) => showcase(`did:zu:host~s${i}`, `Stage ${i}`, START - i * HOUR, [`bafkreis${i}`]));
  draw(plazaOf({ events: staged }));
  expect(box.querySelectorAll(".pz-scene-grid > *").length).toBe(24);
  const sceneMore = [...box.querySelectorAll<HTMLButtonElement>(".pz-shown button")];
  expect(sceneMore.map((b) => b.textContent)).toEqual(["再显示 6 场"]);
  act(() => sceneMore[0]?.click());
  expect(box.querySelectorAll(".pz-scene-grid > *").length).toBe(30);
  expect(box.querySelector(".pz-shown")).toBeNull();

  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const plain = Array.from({ length: 70 }, (_, i) => showcase(`did:zu:host~c${i}`, `Talk ${i}`, START - i * HOUR, []));
  draw(plazaOf({ events: plain }));
  expect(box.querySelectorAll(".pz-chronicle-row").length).toBe(50);
  const rowMore = box.querySelector<HTMLButtonElement>(".pz-shown button");
  expect(rowMore?.textContent).toBe("再显示 20 场");
  act(() => rowMore?.click());
  expect(box.querySelectorAll(".pz-chronicle-row").length).toBe(70);
});

test("the wall reads nearby covers only, holds arrivals while scrolled and removes withdrawals immediately", () => {
  const works = Array.from({ length: 100 }, (_, i) => ({
    id: "entry-" + i,
    blockId: "block-" + i,
    title: "Shot " + i,
    at: NOW - i,
    kind: "photo" as const,
    cover: pic("entry-" + i, "photo-" + i),
    creator: [{ name: "Only in detail" }],
  }));
  const first = works[0];
  if (!first) throw new Error("Missing fixture");
  const clip = {
    ...first,
    kind: "video" as const,
    id: "film",
    at: NOW + 1,
    video: { cid: "movie", mime: "video/mp4", durationMs: 2000 },
  };
  const source = cell(plazaOf({ works: [clip, ...works] }));
  const { asked } = draw(source, { sub: "" });
  expect(asked).toContain("photo-0");
  expect(asked).not.toContain("movie");
  expect(asked).not.toContain("photo-99");
  expect(box.textContent).not.toContain("Only in detail");
  expect(box.querySelector(".pz-work time")).toBeNull();
  const frame = box.querySelector<HTMLElement>(".pz-works");
  if (!frame) throw new Error("Missing wall");
  act(() => {
    frame.scrollTop = 650;
    frame.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  const arrival = { ...clip, id: "new", title: "Arrival", at: NOW + 2 };
  act(() => source.set(plazaOf({ works: [arrival, ...works] })));
  expect(box.querySelector(".pz-video")).toBeNull();
  const fresh = box.querySelector<HTMLButtonElement>(".pz-fresh");
  expect(fresh?.textContent).toContain("1");
  act(() => fresh?.click());
  expect(frame.scrollTop).toBe(0);
  expect(box.querySelector(".pz-fresh")).toBeNull();
  expect(box.querySelector(".pz-work")?.getAttribute("aria-label")).toContain("Arrival");
});

test("the wall opens with live controls while the local view recovers, preserving search and withholding stale content", () => {
  const photo = { id: "shot", blockId: "shot", title: "Garden", at: NOW, kind: "photo" as const, cover: pic("shot", "garden") };
  const city = cell<CityNow>({ did: CITY.id, name: CITY.name, loaded: false, resident: false, roles: [] });
  const source = cell(plazaOf({ works: [photo] }));
  const { asked } = draw(source, { sub: "", city });
  const input = $(".pz-main-find input");
  const pending = () => {
    expect($(".pz-directory").getAttribute("aria-busy")).toBe("true");
    expect(box.querySelector(".ui-sec-skel, .pz-empty, .pz-work, .pz-album")).toBeNull();
    expect(asked).toEqual([]);
  };
  pending();
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "Gard");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    source.set(plazaOf({ works: [photo], loaded: false }));
    city.set({ ...city.getSnapshot(), loaded: true });
  });
  pending();
  act(() => source.set(plazaOf({ works: [], syncing: true })));
  pending();
  act(() => source.set(plazaOf({ works: [photo], syncing: true })));
  expect($(".pz-main-find input")).toBe(input);
  expect(input.getAttribute("value")).toBe("Gard");
  expect(box.querySelector("[aria-busy=true]")).toBeNull();
  expect($(".pz-work").getAttribute("aria-label")).toContain("Garden");
  expect(asked).toContain("garden");
  act(() => source.set(plazaOf({ works: [] })));
  expect(box.querySelector(".pz-work")).toBeNull();
  expect(box.querySelector(".pz-empty")).not.toBeNull();
});

test("the first album and wall cover render without an intersection callback and stay visible in Latest sort", async () => {
  const work = {
    kind: "photo" as const,
    id: "shot",
    blockId: "shot",
    eventId: SANDBOX.id,
    title: "Garden",
    at: NOW,
    cover: pic("shot", "garden"),
  };
  draw(plazaOf({ works: [work] }), { sub: "" });
  expect($(".pz-album img").getAttribute("src")).toBe("blob:garden");
  expect($(".pz-work img").getAttribute("src")).toBe("blob:garden");
  await act(async () => {
    $(".pz-filters").focus();
    $(".pz-filters").click();
  });
  await act(async () => {
    const latestRadio = document.querySelector<HTMLElement>('.pz-sort input[value="latest"]');
    latestRadio?.click();
  });
  expect($(".pz-album img").getAttribute("src")).toBe("blob:garden");
});

test("stars are read-only outside the coordinator role, toggling never follows the card or moves the wall", async () => {
  const works = Array.from({ length: 4 }, (_, i) => ({
    id: `item${i}`,
    blockId: `block${i}`,
    title: `Work ${i}`,
    kind: "photo" as const,
    at: NOW - i,
    starred: i === 2,
  }));
  const kit = { did: CITY.id, name: CITY.name, loaded: true, resident: true };
  const city = cell<CityNow>({ ...kit, roles: ["curator"] });
  const source = cell(plazaOf({ mine: true, works }));
  const drawn = draw(source, { sub: "", city });
  expect(box.querySelector("button.pz-star")).toBeNull();
  expect(box.querySelectorAll("span.pz-star")).toHaveLength(1);
  act(() => city.set({ ...kit, roles: ["coordinator"] }));
  const hrefs = () => [...box.querySelectorAll(".pz-work")].map((x) => x.getAttribute("href"));
  const initial = hrefs();
  const toggle = $('button.pz-star[aria-pressed="true"]');
  expect(toggle.closest("a")).toBeNull();
  expect(toggle.title).toBe("取消加权");
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-pressed")).toBe("false");
  expect(source.getSnapshot().works?.some((w) => w.starred)).toBe(false);
  expect(hrefs()).toEqual(initial);
  await act(async () => toggle.click());
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  expect(hrefs()).toEqual(initial);
  expect(drawn.went).toEqual([]);
  act(() => city.set({ ...kit, roles: ["coordinator"], closed: NOW }));
  expect(box.querySelector("button.pz-star")).toBeNull();
  expect(box.querySelectorAll("span.pz-star")).toHaveLength(1);
});

test("coverless video tiles fall back to the video stream for preview and duration while covered videos keep fetching only posters", () => {
  const withCover = {
    id: "with-cover",
    blockId: "with-cover",
    title: "Covered Clip",
    at: NOW + 1,
    kind: "video" as const,
    cover: pic("with-cover", "poster-cid"),
    video: { cid: "with-cover-vid", mime: "video/mp4", durationMs: 3000 },
  };
  const coverless = {
    id: "coverless",
    blockId: "coverless",
    title: "IMG_1133",
    at: NOW + 2,
    kind: "video" as const,
    video: { cid: "coverless-mov", mime: "video/quicktime", durationMs: 0, size: 512_000 },
  };
  const oversizedCoverless = {
    id: "oversized-coverless",
    blockId: "oversized-coverless",
    title: "IMG_HEAVY",
    at: NOW + 3,
    kind: "video" as const,
    video: { cid: "heavy-coverless-mov", mime: "video/quicktime", durationMs: 12_000, size: 16_841_478 },
  };
  const { asked } = draw(plazaOf({ works: [oversizedCoverless, coverless, withCover] }), { sub: "" });
  expect(asked).toContain("poster-cid");
  expect(asked).not.toContain("with-cover-vid");
  expect(asked).toContain("coverless-mov");
  expect(asked).not.toContain("heavy-coverless-mov");

  const videoEl = box.querySelector<HTMLVideoElement>(".pz-video .pz-media video");
  expect(videoEl).not.toBeNull();
  expect(videoEl?.getAttribute("src")).toBe("blob:coverless-mov");
  expect(videoEl?.muted).toBe(true);

  if (!videoEl) throw new Error("Missing fallback video element");
  Object.defineProperty(videoEl, "duration", { configurable: true, value: 7.4 });
  act(() => {
    videoEl.dispatchEvent(new Event("loadedmetadata"));
  });
  const playBadges = [...box.querySelectorAll(".pz-play")].map((el) => el.textContent?.trim());
  expect(playBadges).toContain("0:08");
});

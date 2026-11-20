// @vitest-environment happy-dom
//
// 护照's view: the booklet turned sideways. Given a made-up api it draws the
// cover, the holder, a page per city in the order the plugin gave, and a blank
// page; the ribbon's mark in the dots stands before the first page that is not
// in the past. A page of the past keeps its days and has no button; where the
// person lives the button is 出示, on an invitation it is 入城. A guest gets
// the two ways in. On a wide screen the booklet lies open: the holder's page
// inside the cover, two pages a leaf, an arrow at each side, and under it the
// pages' names in place of the dots. (How the leaves turn is book.ts; its one
// rule that is a decision, when a leaf let go of turns over, is tested here by
// itself.)

import type { PassportApi, VisaPage } from "@pol/app-kit/views/passport";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { ViewOs } from "../../src/os.ts";
import { settles } from "../../src/views/passport/book.ts";
import { PassportView, widePage } from "../../src/views/passport/view.tsx";

// The words are V0.2's language packs; these tests read the source words (as in ui.test.tsx).
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 0, 1);
const page = (p: Partial<VisaPage> & Pick<VisaPage, "city" | "name" | "kind">): VisaPage => ({
  about: "",
  hue: 28,
  coordinator: false,
  here: false,
  handle: "",
  from: undefined,
  until: undefined,
  inviter: "",
  busy: false,
  error: "",
  ...p,
});

const CITIES: VisaPage[] = [
  page({ city: "did:zu:past", name: "山中城", kind: "past", handle: "old", from: T0, until: T0 + 61 * DAY }),
  page({ city: "did:zu:home", name: "宁曼城", kind: "resident", here: true, handle: "linxia", from: T0 + 100 * DAY }),
  page({ city: "did:zu:lead", name: "海边村", kind: "resident", coordinator: true, from: T0 + 120 * DAY }),
  page({ city: "did:zu:held", name: "清溪镇", kind: "held", inviter: "周屿" }),
];

function passport(over: Partial<PassportApi> = {}, cities: readonly VisaPage[] = CITIES, guest = false): PassportApi {
  return {
    holder: () => (guest ? { did: undefined, name: "" } : { did: "did:zu:me", name: "林夏" }),
    pages: () => cities,
    now: () => cities.filter((p) => p.kind === "past").length,
    turnTo: () => undefined,
    redoMs: 30_000,
    code: async () => "pol:code",
    claim: async () => {},
    ask: async () => {},
    take: async () => ({ kind: "no", why: "此码无效" }),
    reload: async () => {},
    watch: () => () => {},
    ...over,
  };
}

const draw = (api: PassportApi): HTMLElement => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const os = { sheet: () => () => {}, toast: () => {}, city: { now: () => null } } as unknown as ViewOs;
  act(() => root.render(<PassportView os={os} api={api} sub="" renderSlot={() => null} />));
  return box;
};

/** Draws it on a wide screen. happy-dom lays nothing out, so the view's box is told how wide it is. */
const drawWide = (api: PassportApi): HTMLElement => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => 1440 });
  try {
    return draw(api);
  } finally {
    Reflect.deleteProperty(HTMLElement.prototype, "clientWidth");
  }
};

/** The flat front of each leaf, in the booklet's order (a phone's width: one page a leaf). */
const fronts = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(".pf-leaf > .pf-ff > .pf-face")];
const titles = (box: HTMLElement): string[] => fronts(box).map((f) => f.querySelector("h3")?.textContent ?? (f.classList.contains("pf-cv") ? "封皮" : ""));

test("the booklet is the cover, the holder, a page per city in the order given, and a blank page; the ribbon's mark stands before the first page that is not past", () => {
  const box = draw(passport());
  expect(titles(box)).toEqual(["封皮", "林夏", "山中城", "宁曼城", "海边村", "清溪镇", ""]);
  expect(fronts(box).at(-1)?.textContent).toContain("新的一页");
  // Dots: one a page (the cover has none). The ribbon's mark is before the dot of 宁曼城, the fourth leaf turned.
  const dots = [...(box.querySelector(".pf-dots")?.children ?? [])].map((el) => el.className);
  expect(dots).toEqual(["pf-dot", "pf-dot pf-old", "pf-rb", "pf-dot", "pf-dot", "pf-dot pf-alert", "pf-dot"]);
});

test("a page of the past keeps its handle and its days and has no button; where the person lives it is 出示, with the day they came", () => {
  const box = draw(passport());
  const [, , past, home, lead] = fronts(box);
  expect(past?.className).toContain("pf-past");
  expect(past?.textContent).toContain("@old");
  expect(past?.textContent).toContain("共 61 天");
  expect(past?.querySelector("button")).toBeNull();
  expect(home?.textContent).toContain("@linxia");
  expect(home?.textContent).toContain("当前所在");
  expect(home?.textContent).toContain("长期");
  expect(home?.querySelector(".pf-seal")?.textContent).toBe("居民");
  expect(home?.querySelector("button")?.textContent).toContain("出示");
  expect(lead?.querySelector(".pf-seal")?.textContent).toBe("协调者");
});

test("出示 on a city's page asks for a code for that city; on the holder's page for the person alone", async () => {
  const code = vi.fn(async () => "pol:code");
  const box = draw(passport({ code }));
  const [, me, , home] = fronts(box);
  await act(async () => {
    home?.querySelector("button")?.click();
  });
  await vi.waitFor(() => expect(code).toHaveBeenCalledWith("did:zu:home"));
  expect(box.querySelector(".pf-sheet.pf-code")?.textContent).toContain("宁曼城 · 居民");
  await act(async () => {
    (box.querySelector(".pf-veil") as HTMLElement).click();
  });
  expect(box.querySelector(".pf-sheet")).toBeNull();
  await act(async () => {
    me?.querySelector("button")?.click();
  });
  await vi.waitFor(() => expect(code).toHaveBeenCalledWith(undefined));
});

test("an invitation's page says who invited and its one button is 入城, which uses it", async () => {
  const claim = vi.fn(async () => {});
  const box = draw(passport({ claim }));
  const held = fronts(box)[5];
  expect(held?.textContent).toContain("周屿 邀请你");
  expect(held?.querySelector(".pf-seal")?.className).toContain("pf-ghost");
  const button = held?.querySelector("button");
  expect(button?.textContent).toBe("入城");
  await act(async () => {
    button?.click();
  });
  expect(claim).toHaveBeenCalledWith("did:zu:held");
});

test("a guest's booklet has the two ways in, and an invitation they hold leads to making an identity", () => {
  const box = draw(passport({}, [page({ city: "did:zu:held", name: "清溪镇", kind: "held" })], true));
  const [, me, held] = fronts(box);
  expect(me?.textContent).toContain("欢迎");
  expect([...(me?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"))).toEqual(["/new", "/receive"]);
  expect(held?.querySelector("a")?.getAttribute("href")).toBe("/new");
  expect(held?.querySelector("button")).toBeNull();
});

test("a leaf let go of turns over when dragged a third of the way or flicked onward, and falls back otherwise", () => {
  expect(settles(0.5, 0, 1)).toBe(true);
  expect(settles(0.2, 0, 1)).toBe(false);
  // A quick flick the way the drag began carries it over; a flick back does not.
  expect(settles(0.1, -0.8, 1)).toBe(true);
  expect(settles(0.1, 0.8, 1)).toBe(false);
  expect(settles(0.1, 0.8, -1)).toBe(true);
});

test("lying open, the holder's page is inside the cover and each leaf after it carries two pages", () => {
  const box = drawWide(passport());
  expect(box.querySelector(".ppf")?.className).toContain("pf-wide");
  const leaves = [...box.querySelectorAll<HTMLElement>(".pf-leaf")];
  const title = (face: Element | null | undefined): string => face?.querySelector("h3")?.textContent ?? "";
  expect(title(leaves[0]?.querySelector(".pf-fb > .pf-ep > .pf-me"))).toBe("林夏");
  expect(leaves.slice(1).map((leaf) => [title(leaf.querySelector(".pf-ff > .pf-face")), title(leaf.querySelector(".pf-fb > .pf-face"))])).toEqual([
    ["山中城", "宁曼城"],
    ["海边村", "清溪镇"],
    ["", ""],
  ]);
  expect(leaves[3]?.querySelector(".pf-ff")?.textContent).toContain("新的一页");
  // The blank page's back is no page: the last leaf is not turned.
  expect(box.querySelector<HTMLElement>(".pf-book")?.dataset.last).toBe("3");
});

test("lying open, the names under the booklet are a group for each pair of facing pages, without the blank page; the ribbon's mark stands before the first that is not past", () => {
  const box = drawWide(passport());
  expect(box.querySelector(".pf-dots")).toBeNull();
  const row = [...(box.querySelector(".pf-idx > .pf-row")?.children ?? [])];
  expect(row.map((el) => (el.className === "pf-rb" ? "丝带" : [...el.querySelectorAll("button")].map((b) => b.textContent).join(" ")))).toEqual([
    "持有人 山中城",
    "丝带",
    "宁曼城 海边村",
    "清溪镇",
  ]);
  const name = (text: string): HTMLButtonElement =>
    [...box.querySelectorAll<HTMLButtonElement>(".pf-nm")].find((b) => b.textContent === text) as HTMLButtonElement;
  expect(name("山中城").className).toContain("pf-old");
  expect(name("清溪镇").className).toContain("pf-alert");
  // A name turns the booklet to its pages; at the last of them the arrow onward is off.
  const [back, onward] = [...box.querySelectorAll<HTMLButtonElement>(".pf-nav")];
  expect(back?.disabled).toBe(true);
  act(() => name("清溪镇").click());
  expect(box.querySelector(".pf-pair.pf-on")?.textContent).toBe("清溪镇");
  expect(back?.disabled).toBe(false);
  expect(onward?.disabled).toBe(true);
});

test("lying open with one pair of pages to name, the names are not shown; the blank page then faces the inside of the back cover", () => {
  const box = drawWide(passport({}, [CITIES[1] as VisaPage]));
  expect(box.querySelector(".pf-idx")?.className).toContain("pf-none");
  expect(box.querySelectorAll(".pf-leaf")).toHaveLength(2);
  expect(box.querySelector<HTMLElement>(".pf-book")?.dataset.last).toBe("2");
});

test("lying open, a page is as high as the window leaves room for, between 380 and 660, and leaves room for the arrows", () => {
  expect(widePage(1440, 900)).toBe(451);
  expect(widePage(1280, 720)).toBe(338);
  // A short window: the page is no lower than 380.
  expect(widePage(1440, 500)).toBe(268);
  // A narrow one: the arrows at the sides keep their room.
  expect(widePage(760, 900)).toBe(264);
});

// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { settles } from "../src/client/book.ts";
import { type PassportProps, widePage } from "../src/client/booklet.tsx";
import type { VisaPage, Wanted } from "../src/model.ts";
import { props, type Shape } from "./props.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { PassportPage } = await import("../src/client/booklet.tsx");

const roots: Root[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

const draw = (shape: Shape = {}, over: Partial<PassportProps> = {}): HTMLElement => {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  act(() => root.render(<PassportPage {...props(shape, over)} />));
  return box;
};

const fronts = (box: HTMLElement): HTMLElement[] => [...box.querySelectorAll<HTMLElement>(".pf-leaf > .pf-ff > .pf-face")];
const titles = (box: HTMLElement): string[] =>
  fronts(box).map((f) => f.querySelector("h3")?.textContent ?? (f.classList.contains("pf-cv") ? "封皮" : ""));

test("the booklet is the cover, the holder, a page per city in the order given, and a blank page; the ribbon's mark stands before the first page that is not past", () => {
  const box = draw();
  expect(titles(box)).toEqual(["封皮", "林夏", "山中城", "宁曼城", "海边村", "清溪镇", ""]);
  expect(fronts(box).at(-1)?.textContent).toContain("新的一页");
  const dots = [...(box.querySelector(".pf-dots")?.children ?? [])].map((el) => el.className);
  expect(dots).toEqual(["pf-dot", "pf-dot pf-old", "pf-rb", "pf-dot", "pf-dot", "pf-dot pf-alert", "pf-dot"]);
});

test("a page of the past keeps its handle and its days and has no button; where the person lives it is 出示, with the day they came", () => {
  const box = draw();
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

test("出示 on a city's page asks for a code for that city, and the sheet closes with Escape; on the holder's page the code is for the person alone", async () => {
  const code = vi.fn(async () => "pol:code");
  const box = draw({}, { code });
  const [, me, , home] = fronts(box);
  await act(async () => home?.querySelector("button")?.click());
  await vi.waitFor(() => expect(code).toHaveBeenCalledWith("did:zu:nimman"));
  expect(box.querySelector(".pf-sheet.pf-code")?.textContent).toContain("宁曼城 · 居民");
  await act(async () => {
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  expect(box.querySelector(".pf-sheet")).toBeNull();
  await act(async () => me?.querySelector("button")?.click());
  await vi.waitFor(() => expect(code).toHaveBeenCalledWith(undefined));
});

test("an invitation's page says who invited and its one button is 入城, which uses it; 申请加入 asks with the code typed", async () => {
  const claim = vi.fn(async () => {});
  const ask = vi.fn(async () => {});
  const box = draw({}, { claim });
  const held = fronts(box)[5];
  expect(held?.textContent).toContain("周屿 邀请你");
  expect(held?.querySelector(".pf-seal")?.className).toContain("pf-ghost");
  const button = held?.querySelector("button");
  expect(button?.textContent).toBe("入城");
  await act(async () => button?.click());
  expect(claim).toHaveBeenCalledWith("did:zu:creek");

  const visit = fronts(draw({ cities: data.VISITING }, { ask }))[2] as HTMLElement;
  const field = visit.querySelector("input") as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(field, "abc.123");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => visit.querySelector("button")?.click());
  expect(ask).toHaveBeenCalledWith("did:zu:nimman", "abc.123");
});

test("a city that closed while the person lived there is a page of the past marked 城已关闭, with its days and no 出示 (zumind 0184)", () => {
  const [, , closed, home] = fronts(draw({ cities: data.CLOSED }));
  expect(closed?.querySelector(".pf-k")?.textContent).toBe("签证城已关闭");
  expect(closed?.classList.contains("pf-past")).toBe(true);
  expect(closed?.textContent).toContain("共 80 天");
  expect(closed?.querySelector("button")).toBeNull();
  expect(home?.querySelector(".pf-here")?.textContent).toBe("当前所在");
  expect(home?.querySelector("button")?.textContent).toContain("出示");
});

test("while the city cannot be reached, 申请加入 is not pressed and says it needs the network", async () => {
  const ask = vi.fn(async () => {});
  const visit = fronts(draw({ cities: data.VISITING_OFFLINE }, { ask }))[2] as HTMLElement;
  const button = visit.querySelector("button") as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  expect(button.textContent).toBe("申请加入 · 要联网");
  await act(async () => button.click());
  expect(ask).not.toHaveBeenCalled();
});

test("a page being joined has its button down, and says what went wrong", () => {
  const held = fronts(draw({ cities: data.VISITING }))[4];
  expect(held?.querySelector("button")?.disabled).toBe(true);
  expect(held?.querySelector(".pf-bad")?.textContent).toBe("无法连接到城的主机");
});

test("a guest's booklet has the two ways in, opens straight to the inner page on a narrow screen, and an invitation they hold leads to making an identity or signing in", () => {
  const box = draw({ guest: true, cities: data.GUEST });
  const [, me, held] = fronts(box);
  expect(me?.textContent).toContain("欢迎");
  expect([...(me?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"))).toEqual(["/new", "/receive"]);
  expect([...(held?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href"))).toEqual(["/new", "/receive"]);
  expect(held?.querySelector("button")).toBeNull();
  expect(box.querySelector(".pf-cvl")?.classList.contains("pf-turned")).toBe(true);
  expect(box.querySelectorAll(".pf-dot")[1]?.classList.contains("pf-on")).toBe(true);

  const bareGuest = draw({ guest: true, cities: [] });
  expect(bareGuest.querySelector(".pf-cvl")?.classList.contains("pf-turned")).toBe(true);
  expect(bareGuest.querySelectorAll(".pf-dot")[0]?.classList.contains("pf-on")).toBe(true);
});

test("in an embedded WebView a guest sees the system-browser warning, and a manual-admission city accepts a self-introduction note", async () => {
  const embeddedBox = draw({ guest: true, cities: data.GUEST }, { embedded: () => true });
  const [, me, held] = fronts(embeddedBox);
  expect(me?.textContent).toContain("系统浏览器（Safari / Chrome）");
  expect(held?.textContent).toContain("系统浏览器（Safari / Chrome）");

  const ask = vi.fn(async () => {});
  const manualCity: VisaPage = { ...(data.VISITING[0] as VisaPage), admit: "manual" };
  const visit = fronts(draw({ cities: [manualCity] }, { ask }))[2] as HTMLElement;
  const fields = [...visit.querySelectorAll<HTMLInputElement>("input.pf-field")];
  expect(fields.map((f) => f.placeholder)).toEqual(["邀请码（可不填）", "自我介绍（可不填）"]);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(fields[1], "你好，我是林夏");
    fields[1]?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => visit.querySelector("button")?.click());
  expect(ask).toHaveBeenCalledWith(manualCity.city, "", "你好，我是林夏");
});

test("a leaf let go of turns over when dragged a third of the way or flicked onward, and falls back otherwise", () => {
  expect(settles(0.5, 0, 1)).toBe(true);
  expect(settles(0.2, 0, 1)).toBe(false);
  expect(settles(0.1, -0.8, 1)).toBe(true);
  expect(settles(0.1, 0.8, 1)).toBe(false);
  expect(settles(0.1, 0.8, -1)).toBe(true);
});

test("lying open, the holder's page is inside the cover and each leaf after it carries two pages", () => {
  const box = draw({ wide: true });
  expect(box.querySelector(".ppf")?.className).toContain("pf-wide");
  const leaves = [...box.querySelectorAll<HTMLElement>(".pf-leaf")];
  const title = (face: Element | null | undefined): string => face?.querySelector("h3")?.textContent ?? "";
  expect(title(leaves[0]?.querySelector(".pf-fb > .pf-ep > .pf-me"))).toBe("林夏");
  expect(
    leaves.slice(1).map((leaf) => [title(leaf.querySelector(".pf-ff > .pf-face")), title(leaf.querySelector(".pf-fb > .pf-face"))]),
  ).toEqual([
    ["山中城", "宁曼城"],
    ["海边村", "清溪镇"],
    ["", ""],
  ]);
  expect(leaves[3]?.querySelector(".pf-ff")?.textContent).toContain("新的一页");
  expect(box.querySelector<HTMLElement>(".pf-book")?.dataset.last).toBe("3");
});

test("lying open, the names under the booklet are a group for each pair of facing pages, without the blank page; the ribbon's mark stands before the first that is not past", () => {
  const box = draw({ wide: true });
  expect(box.querySelector(".pf-dots")).toBeNull();
  const row = [...(box.querySelector(".pf-idx > .pf-row")?.children ?? [])];
  expect(
    row.map((el) => (el.className === "pf-rb" ? "丝带" : [...el.querySelectorAll("button")].map((b) => b.textContent).join(" "))),
  ).toEqual(["持有人 山中城", "丝带", "宁曼城 海边村", "清溪镇"]);
  const name = (text: string): HTMLButtonElement =>
    [...box.querySelectorAll<HTMLButtonElement>(".pf-nm")].find((b) => b.textContent === text) as HTMLButtonElement;
  expect(name("山中城").className).toContain("pf-old");
  expect(name("清溪镇").className).toContain("pf-alert");
  const [back, onward] = [...box.querySelectorAll<HTMLButtonElement>(".pf-nav")];
  expect(back?.disabled).toBe(true);
  act(() => name("清溪镇").click());
  expect(box.querySelector(".pf-pair.pf-on")?.textContent).toBe("清溪镇");
  expect(back?.disabled).toBe(false);
  expect(onward?.disabled).toBe(true);
});

test("lying open with one pair of pages to name, the names are not shown; the blank page then faces the inside of the back cover", () => {
  const box = draw({ cities: [data.CITIES[1] as VisaPage], wide: true });
  expect(box.querySelector(".pf-idx")?.className).toContain("pf-none");
  expect(box.querySelectorAll(".pf-leaf")).toHaveLength(2);
  expect(box.querySelector<HTMLElement>(".pf-book")?.dataset.last).toBe("2");
});

test("lying open, a page is as high as the window leaves room for, between 380 and 660, and leaves room for the arrows", () => {
  expect(widePage(1440, 900)).toBe(451);
  expect(widePage(1280, 720)).toBe(338);
  expect(widePage(1440, 500)).toBe(268);
  expect(widePage(760, 900)).toBe(264);
});

test("lying open, an arrow key pressed on the page turns it, from the closed cover to where the ribbon lies; the wheel over the names is the plugin's", () => {
  let turn: Parameters<PassportProps["arrows"]>[0] | undefined;
  const rows: HTMLElement[] = [];
  const box = draw(
    { wide: true },
    {
      arrows: (fn) => {
        turn = fn;
        return () => {
          turn = undefined;
        };
      },
      sideways: (row) => {
        rows.push(row);
        return () => {};
      },
    },
  );
  expect(rows).toEqual([box.querySelector(".pf-idx")]);
  act(() => turn?.("ArrowRight", null));
  expect(box.querySelector(".pf-pair.pf-on")?.textContent).toBe("宁曼城海边村");
  act(() => turn?.("ArrowRight", box.querySelector(".pf-book")));
  expect(box.querySelector(".pf-pair.pf-on")?.textContent).toBe("宁曼城海边村");
  const listened = vi.fn(() => () => {});
  draw({}, { arrows: listened });
  expect(listened).not.toHaveBeenCalled();
});

test("asked to turn to a city, the booklet turns there once its page is there, and says it did", () => {
  const wanted = cell<Wanted | null>(null);
  const turned = vi.fn(async (n: number) => {
    if (wanted.getSnapshot()?.n === n) wanted.set(null);
  });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  roots.push(root);
  const base = props({ wide: true }, { turned });
  act(() => root.render(<PassportPage {...base} useWanted={hookOf(wanted)} />));
  expect(turned).not.toHaveBeenCalled();
  act(() => wanted.set({ city: "did:zu:nowhere", n: 1 }));
  expect(turned).not.toHaveBeenCalled();
  act(() => wanted.set({ city: "did:zu:creek", n: 2 }));
  expect(turned).toHaveBeenCalledExactlyOnceWith(2);
  expect(box.querySelector(".pf-pair.pf-on")?.textContent).toBe("清溪镇");
  expect(wanted.getSnapshot()).toBeNull();
});

test("scanning or pasting a device login code in ScanSheet hands it to giveCode and closes the sheet", async () => {
  const loginUrl =
    "https://city.test/.well-known/zu-relay/00112233445566778899aabbccddeeff#BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  const take = vi.fn(async (text: string) => ({ kind: "login" as const, code: text }));
  const giveCode = vi.fn(() => true);
  const box = draw({}, { take, giveCode });
  const scanBtn = [...box.querySelectorAll("button")].find((b) => b.getAttribute("aria-label") === "扫码");
  act(() => scanBtn?.click());
  const input = document.body.querySelector<HTMLInputElement>('input[placeholder="粘贴码"]');
  expect(input).not.toBeNull();
  await act(async () => {
    if (input) {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, loginUrl);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  });
  const confirmBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "确定");
  await act(async () => confirmBtn?.click());
  expect(take).toHaveBeenCalledWith(loginUrl);
  expect(giveCode).toHaveBeenCalledWith(loginUrl);
  expect(document.body.querySelector('input[placeholder="粘贴码"]')).toBeNull();
});

const asking = (hash: string): PassportProps["usePanelInfo"] =>
  hookOf({
    activePanelId: null,
    app: null,
    rest: "",
    missing: null,
    path: "/passport",
    search: "",
    hash,
    from: undefined,
    move: 0,
    moved: false,
    y: 0,
  });

test("an address ending in #scan opens the scanner, which takes the ask off the address once it took a code", async () => {
  const went: string[] = [];
  const take = vi.fn(async (text: string) => ({ kind: "login" as const, code: text }));
  draw(
    {},
    {
      usePanelInfo: asking("#scan"),
      go: (address, options) => void went.push(`${address} ${options?.replace}`),
      take,
      giveCode: () => true,
    },
  );
  const input = document.body.querySelector<HTMLInputElement>('input[placeholder="粘贴码"]');
  expect(input).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, "a-code");
    input?.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const confirmBtn = [...document.body.querySelectorAll("button")].find((b) => b.textContent === "确定");
  await act(async () => confirmBtn?.click());
  expect(went).toEqual(["/passport true"]);
});

test("an address ending in #code opens the person's code; with no ask the booklet opens no sheet", async () => {
  draw({}, { usePanelInfo: asking("#code") });
  await vi.waitFor(() => expect(document.body.querySelector(".pf-code .pf-qr svg")).not.toBeNull());
  act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  draw({}, { usePanelInfo: asking("") });
  expect(document.body.querySelector(".pf-code")).toBeNull();
  expect(document.body.querySelector('input[placeholder="粘贴码"]')).toBeNull();
});

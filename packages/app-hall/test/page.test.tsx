// @vitest-environment happy-dom

import { cell } from "@pol/app-kit/source";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Dump, HallFace, HallProps, Kept, Languages, Themes } from "../src/client/kit.ts";
import type { Hall, HallSectionOwner } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { HallFrame } = await import("./hall-frame.tsx");

let mounted: Root | undefined;
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

const waitUntil = async <T,>(read: () => T | null | undefined, limitMs = 10_000): Promise<T> => {
  const deadline = performance.now() + limitMs;
  while (true) {
    const hit = read();
    if (hit) return hit;
    if (performance.now() >= deadline) throw new Error("timed out waiting for element");
    await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  }
};

const HALL: Hall = {
  settled: true,
  data: data.DATA,
  files: data.FILES,
  signed: [],
  space: data.SPACE,
  city: data.CITY,
  host: data.HOST,
  cities: data.CITIES,
  apps: data.INSTALLED_APPS,
  services: data.ACTIVE_SERVICES,
};

const LANGUAGES: Languages = {
  cur: "",
  list: data.CHOICES.list,
  auto: data.CHOICES.auto,
  here: "zh-Hans",
  names: "zh-Hans",
  order: "简体中文",
  source: "zh-Hans",
};

const THEMES: Themes = {
  list: [
    { id: "pol.pages", title: "卡片", sketch: { phone: [[3, 6, 24, 11]], computer: [[14, 31, 36, 5, 8, 1]] } },
    { id: "pol.classic", title: "经典" },
  ],
  chosen: "pol.pages",
  devMode: true,
};

interface Drawn {
  readonly box: HTMLElement;
  readonly calls: string[];
  readonly said: [string, boolean][];
  readonly places: HallSectionOwner[];
}

async function draw(
  sub: string,
  over: Partial<Omit<HallFace, "hooks">> & { readonly hall?: Hall; readonly kept?: Kept | null; readonly themes?: Themes } = {},
): Promise<Drawn> {
  const calls: string[] = [];
  const said: [string, boolean][] = [];
  const places: HallSectionOwner[] = [];
  const { hall = HALL, kept = { persisted: false, can: true }, themes = THEMES, ...actions } = over;
  const face: Omit<HallFace, "hooks"> = {
    words: { os: domain("os"), kiln: domain("kiln"), "pol-services": domain("pol-services"), "pol-hall": domain("pol-hall") },
    named: (r) => r.app ?? r.type,
    recover: async () => {
      calls.push("recover");
      return { before: 12, after: 15 };
    },
    readSpace: async () => void calls.push("readSpace"),
    quiet: async (did, on) => void calls.push(`quiet ${did} ${on}`),
    forgetCity: async (did) => {
      calls.push(`forget ${did}`);
      return true;
    },
    leave: async (did) => void calls.push(`leave ${did}`),
    setSyncCity: async (did) => void calls.push(`sync ${did}`),
    exportCity: async (did) => {
      calls.push(`export ${did}`);
      return true;
    },
    removeCity: async (did) => {
      calls.push(`remove ${did}`);
      return 2;
    },
    setAppEnabled: async (id, on) => void calls.push(`appEnable ${id} ${on}`),
    updateApp: async (id) => void calls.push(`appUpdate ${id}`),
    uninstallApp: async (id) => void calls.push(`appUninstall ${id}`),
    keep: async () => {
      calls.push("keep");
      return true;
    },
    choose: (tag) => void calls.push(`choose ${tag}`),
    chooseTheme: (id) => void calls.push(`theme ${id}`),
    setDeveloperMode: (on) => void calls.push(`devMode ${on}`),
    coverage: async () => {
      calls.push("coverage");
      return data.COVERAGE.map((c) => ({ ...c, pct: 50, domains: c.domains.map((d) => ({ ...d, pct: 50 })) }));
    },
    exportPack: async (locale) => {
      calls.push(`export ${locale}`);
      return undefined;
    },
    copy: async () => true,
    ...actions,
  };
  const kit = standardKit({
    useMe: hookOf({ did: data.ME }),
    useName: ((did: string) => (did === data.ME ? data.ME_NAME : did)) as HallProps["useName"],
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    toast: (text, bad) => void said.push([text, bad === true]),
  });
  const companion = (owner: HallSectionOwner): ReactNode => {
    places.push(owner);
    return owner.place === "nav" ? (
      <a className="hl-item" href="/settings/hall/services">
        services
      </a>
    ) : (
      <p className="from-place">{owner.section}</p>
    );
  };
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () =>
    mounted?.render(
      <HallFrame
        {...kit}
        {...face}
        sub={sub}
        useHall={hookOf(cell(hall))}
        useLanguages={hookOf(LANGUAGES)}
        useKept={hookOf(kept)}
        useThemes={hookOf(themes)}
        companion={companion}
        t={domain("hall")}
      />,
    ),
  );
  await settle();
  return { box, calls, said, places };
}

const button = (box: Element, text: string): HTMLButtonElement => {
  const found = [...box.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
  if (!found) throw new Error(`no button ${text}`);
  return found;
};

test("the side has the name card, then 城, 语言, 主题, 数据 and 应用 with what is in each; 身份 and 服务 come in through hall.section", async () => {
  const { box, places } = await draw("");
  expect(box.querySelector(".hl-me")?.getAttribute("href")).toBe("/settings/hall/me");
  expect(box.querySelector(".hl-me b")?.textContent).toBe(data.ME_NAME);
  expect([...box.querySelectorAll(".hl-group > .hl-item")].map((a) => a.getAttribute("href"))).toEqual([
    "/settings/hall/cities",
    "/settings/hall/lang",
    "/settings/hall/theme",
    "/settings/hall/data",
    "/settings/hall/services",
    "/settings/hall/apps",
  ]);
  expect(box.querySelector(".hl-head h2")?.textContent).toBe("身份");
  expect(box.querySelector(".hl-sec.on .from-place")?.textContent).toBe("me");
  expect(places).toContainEqual({ section: "me", place: "pane", sub: "", home: "/settings/hall" });
  expect(places).toContainEqual({ section: "me", place: "nav", home: "/settings/hall" });
});

test("a section's own pages are handed on: /settings/hall/me/key gives 身份 the sub key, and 服务 its pane", async () => {
  const key = await draw("me/key");
  expect(key.box.querySelector(".hl-head.deep h2")?.textContent).toBe("身份");
  expect(key.box.querySelector(".hl-head .home")).toBeNull();
  expect(key.places).toContainEqual({ section: "me", place: "pane", sub: "key", home: "/settings/hall" });
  const services = await draw("services");
  expect(services.box.querySelector(".hl-head h2")?.textContent).toBe("服务");
  expect(services.places).toContainEqual({ section: "services", place: "pane", sub: "", home: "/settings/hall" });
  expect(services.box.querySelector(".hl-sec.on:last-child .from-place")?.textContent).toBe("services");
});

test("语言 counts how far each language is covered as it is shown, shows only ratios, and picks one", async () => {
  const { box, calls } = await draw("lang");
  expect(calls).toEqual(["coverage"]);
  expect(box.textContent).not.toContain("机翻");
  expect(box.textContent).not.toContain("原文");
  const links = [...box.querySelectorAll<HTMLAnchorElement>(".hl-langs .hl-lang")];
  expect(links.map((a) => a.getAttribute("href"))).toEqual([
    "/settings/hall/lang/en",
    "/settings/hall/lang/ja",
    "/settings/hall/lang/zh-Hans",
    "/settings/hall/lang/zh-Hant",
  ]);
  expect([...box.querySelectorAll(".hl-langs .hl-pct")].map((s) => s.textContent)).toEqual(["50%", "50%", "100%", "50%"]);
  const trigger = await waitUntil(() => box.querySelector<HTMLButtonElement>('button.hl-lang-pick[role="combobox"]'));
  expect(trigger.textContent).toBe("跟随浏览器");
  await act(async () => {
    trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  });
  const items = await waitUntil(() => {
    const found = [...document.querySelectorAll<HTMLElement>(".ui-select-item")];
    return found.length > 0 ? found : null;
  });
  expect(items[0]?.querySelector(".ui-select-hint")?.textContent).toBe("简体中文");
  const en = items.find((el) => el.textContent?.includes("English"));
  await act(async () => {
    en?.click();
  });
  expect(calls).toEqual(["coverage", "choose en"]);
});

test("下载待译文本 on /settings/hall/lang/<locale> asks for the text still to translate; a framed file is shown to copy; 上传语言包 says why not yet", async () => {
  const copied: string[] = [];
  const dump: Dump = { name: "sibian-ja.json", text: '{"locale":"ja"}' };
  const { box, calls, said } = await draw("lang/ja", {
    exportPack: async (locale) => {
      calls.push(`export ${locale}`);
      return dump;
    },
    copy: async (text) => {
      copied.push(text);
      return true;
    },
  });
  expect(box.querySelector(".hl-head.deep .home")).toBeNull();
  expect(box.querySelector(".hl-langhead b")?.textContent).toBe("日本語");
  expect(box.textContent).not.toContain("机翻");
  expect([...box.querySelectorAll(".hl-doms li > span:first-child")].map((s) => s.textContent)).toEqual(["hall", "os"]);
  await act(async () => button(box, "下载待译文本").click());
  await settle();
  expect(calls).toContain("export ja");
  const sheet = document.querySelector(".ui-sheet");
  expect(sheet?.querySelector(".ui-sheet-title")?.textContent).toBe("sibian-ja.json");
  expect(sheet?.querySelector("pre.hl-dump")?.textContent).toBe('{"locale":"ja"}');
  await act(async () => button(sheet as Element, "复制").click());
  expect(copied).toEqual(['{"locale":"ja"}']);
  expect(said.at(-1)).toEqual(["已复制", false]);
  await act(async () => button(box, "上传语言包").click());
  expect(said.at(-1)?.[0]).toMatch(/^上传语言包要把译文签成记录/);
  expect(said.at(-1)?.[1]).toBe(true);
});

test("数据 asks for the space as it is shown, and says it in 1000s with the amount used in bold", async () => {
  const { box, calls } = await draw("data");
  expect(calls).toEqual(["readSpace"]);
  const space = box.querySelector(".hl-space p");
  expect(space?.textContent?.replace(/\s+/g, " ")).toMatch(/^已用 88 ?kB，共 200 ?MB$/);
  expect(space?.querySelector("b")?.textContent).toMatch(/^88 ?kB$/);
  expect(box.textContent).toMatch(/zutest 为每位居民提供 200 ?MB。/);
});

test("找回 asks first in a sheet that names the host, reads again, and says how many records came back", async () => {
  const { box, calls, said } = await draw("data");
  await act(async () => button(box, "找回 ›").click());
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.textContent).toContain(data.HOST);
  expect(sheet.textContent).toContain("不删除这台设备上的任何东西");
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLElement).click());
  await settle();
  expect(calls).toEqual(["readSpace", "recover"]);
  expect(said.at(-1)).toEqual(["已找回 3 条记录", false]);
  expect(document.querySelector(".ui-sheet")).toBeNull();
});

test("找回 that cannot reach the host says so in the sheet, which stays open", async () => {
  const { box } = await draw("data", {
    recover: async () => {
      throw new Error("无法连接到本城，请联网后再试。");
    },
  });
  await act(async () => button(box, "找回 ›").click());
  await act(async () => (document.querySelector(".ui-sheet [data-yes]") as HTMLElement).click());
  await settle();
  expect(document.querySelector(".ui-sheet .ui-sheet-error")?.textContent).toBe("无法连接到本城，请联网后再试。");
});

test("防止浏览器清除 asks the browser to keep the data, and says so when it does not agree", async () => {
  const agreed = await draw("data");
  await act(async () => (agreed.box.querySelector('.hl-main [role="switch"]') as HTMLElement).click());
  expect(agreed.calls).toContain("keep");
  expect(agreed.said).toEqual([]);
  await act(async () => mounted?.unmount());
  const refused = await draw("data", { keep: async () => false });
  await act(async () => (refused.box.querySelector('.hl-main [role="switch"]') as HTMLElement).click());
  expect(refused.said).toEqual([["浏览器没有答应，空间不够时它可能清掉这些数据", true]]);
  await act(async () => mounted?.unmount());
  const kept = await draw("data", { kept: { persisted: true, can: true } });
  const on = kept.box.querySelector('.hl-main [role="switch"]') as HTMLButtonElement;
  expect([on.disabled, on.getAttribute("aria-checked")]).toEqual([true, "true"]);
});

test("two signatures of one kind at the same instant keep separate rows", async () => {
  const warning = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const record = { type: "me/box", at: 1494000000000 };
    const { box } = await draw("data", { hall: { ...HALL, signed: [record, { ...record }] } });
    const rows = [...box.querySelectorAll(".hl-rows li")].filter((item) => item.textContent?.startsWith(record.type));
    expect(rows).toHaveLength(2);
    expect(warning).not.toHaveBeenCalled();
  } finally {
    warning.mockRestore();
  }
});

test("最近签过的 says each record by the name the page gives it", async () => {
  const { box } = await draw("data", { hall: { ...HALL, signed: data.SIGNED } });
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows.slice(5)).toEqual([
    expect.stringMatching(/^黑客松/),
    expect.stringMatching(/^活动/),
    expect.stringMatching(/^city\/role/),
    "全部签名记录…",
  ]);
});

test("a city the person lives in: its dot can be turned off, and leaving it is pressed twice", async () => {
  const { box, calls } = await draw("cities/did%3Azu%3Achiangmai");
  await act(async () => (box.querySelector('.hl-main [role="switch"]') as HTMLButtonElement).click());
  const leave = (): HTMLButtonElement => [...box.querySelectorAll<HTMLButtonElement>("button.bad")].at(-1) as HTMLButtonElement;
  await act(async () => leave().click());
  expect(leave().textContent).toBe("再点一次：离开清迈");
  expect(calls).toEqual(["quiet did:zu:chiangmai true"]);
  await act(async () => leave().click());
  expect(calls).toEqual(["quiet did:zu:chiangmai true", "leave did:zu:chiangmai"]);
  expect(leave().textContent).toBe("离开这座城…");
});

test("cities with a confirmed handle link to /settings/hall/cities/<handle> and resolve by handle", async () => {
  const withHandle = HALL.cities.map((c) => (c.did === "did:zu:chiangmai" ? { ...c, handle: "zuchiangmai.com" } : c));
  const listView = await draw("cities", { hall: { ...HALL, cities: withHandle } });
  const hrefs = [...listView.box.querySelectorAll<HTMLAnchorElement>(".hl-cities a.hl-city")].map((a) => a.getAttribute("href"));
  expect(hrefs).toContain("/settings/hall/cities/zuchiangmai.com");
  await act(async () => mounted?.unmount());
  const detailView = await draw("cities/zuchiangmai.com", { hall: { ...HALL, cities: withHandle } });
  expect(detailView.box.textContent).toContain("清迈");
});

test("leaving that fails says why under the city; a city only visited is taken off the list instead", async () => {
  const { box } = await draw("cities/did%3Azu%3Achiangmai", {
    leave: async () => {
      throw new Error("无法连接到本城，请联网后再试。");
    },
  });
  const leave = (): HTMLButtonElement => [...box.querySelectorAll<HTMLButtonElement>("button.bad")].at(-1) as HTMLButtonElement;
  await act(async () => leave().click());
  await act(async () => leave().click());
  await settle();
  expect(box.querySelector("p.say.bad")?.textContent).toBe("无法连接到本城，请联网后再试。");
  await act(async () => mounted?.unmount());
  const visited = await draw("cities/did%3Azu%3Adali");
  await act(async () => button(visited.box, "从列表中移除 大理").click());
  expect(visited.calls).toEqual(["forget did:zu:dali"]);
});

test("a closed city has four rows only: how the person stood there, what is held, export, and removing it pressed twice", async () => {
  const { box, calls } = await draw("cities/did%3Azu%3Aseasideseasideseasidesea", {
    hall: { ...HALL, cities: [...data.CITIES, data.CLOSED] },
  });
  const rows = [...box.querySelectorAll(".hl-rows li")].map((li) => li.textContent);
  expect(rows).toEqual(["你在这里居民 · 共 80 天", "本机数据1284 条 ›", "导出这座城的数据导出 ›", "从本机移除 海边村"]);
  expect(box.querySelector(".hl-cityhead")?.textContent).toContain("已于 2026年11月20日关闭");
  expect(box.querySelector('.hl-main [role="switch"]')).toBeNull();
  expect(box.textContent).not.toContain("离开这座城");
  expect(box.querySelector(".hl-note")?.textContent).toBe("这座城已关闭。移除后，本机上这座城的数据无法再取回。");
  await act(async () => button(box, "导出 ›").click());
  expect(calls).toEqual(["export did:zu:seasideseasideseasidesea"]);
  const remove = (): HTMLButtonElement => box.querySelector("button.bad") as HTMLButtonElement;
  await act(async () => remove().click());
  expect(remove().textContent).toBe("再点一次：从本机移除海边村");
  expect(calls).toEqual(["export did:zu:seasideseasideseasidesea"]);
  await act(async () => remove().click());
  expect(calls).toEqual(["export did:zu:seasideseasideseasidesea", "remove did:zu:seasideseasideseasidesea"]);
  expect(remove().textContent).toBe("从本机移除 海边村");
});

test("an address in 城 that names no city kept here lists them all", async () => {
  const { box } = await draw("cities/%E0%A4%A");
  expect(box.querySelectorAll(".hl-city")).toHaveLength(data.CITIES.length);
});

test("应用 lists installed apps grouped by attention, active, and disabled, with no workshop redirect", async () => {
  const { box } = await draw("apps");
  expect(box.querySelector('a[href="/workshop"]')).toBeNull();
  expect([...box.querySelectorAll(".hl-app-main b")].map((b) => b.textContent)).toEqual(["回声", "档案馆", "水钟"]);
});

test("an installed app's page toggles enable, approves a waiting update, shows permissions/services, and uninstalls on second press", async () => {
  const { box, calls, said } = await draw("apps/pol%3Aecho");
  expect(box.textContent).toContain("读取活动和你的到场记录");
  expect(box.textContent).toContain("AI");
  expect(box.textContent).toContain("语音转写");
  expect(box.querySelector(".hl-app-pill.bad")?.textContent).toBe("不可用");

  await act(async () => (box.querySelector('.hl-main [role="switch"]') as HTMLButtonElement).click());
  expect(calls).toContain("appEnable pol:echo false");

  await act(async () => button(box, "同意并更新到 v0.1.26").click());
  expect(calls).toContain("appUpdate pol:echo");

  const uninstall = (): HTMLButtonElement => [...box.querySelectorAll<HTMLButtonElement>("button.bad")].at(-1) as HTMLButtonElement;
  await act(async () => uninstall().click());
  expect(uninstall().textContent).toBe("再点一次：卸载 回声");
  await act(async () => uninstall().click());
  expect(calls).toContain("appUninstall pol:echo");
  expect(said.map(([s]) => s)).toContain("已卸载 回声");
});

test("Sync picker in 数据 lists only open resident cities, switches Sync, and OpenCity / ClosedCity / unaffiliated states render cleanly", async () => {
  const { box, calls, said } = await draw("data", {
    hall: { ...HALL, syncCity: "did:zu:zutest", cities: [...data.CITIES, data.CLOSED] },
  });
  await act(async () => button(box, "更换 ›").click());
  await settle();
  const sheet = document.querySelector(".ui-sheet") as HTMLElement;
  expect(sheet.querySelector(".ui-sheet-title")?.textContent).toBe("同步");
  const options = [...sheet.querySelectorAll(".hl-sync-item b")].map((b) => b.textContent);
  expect(options).toEqual(["zutest", "清迈", "拜县"]);
  const chiangmaiBtn = [...sheet.querySelectorAll<HTMLButtonElement>(".hl-sync-item")].find((b) => b.textContent?.includes("清迈"));
  await act(async () => chiangmaiBtn?.click());
  await act(async () => (sheet.querySelector("[data-yes]") as HTMLButtonElement).click());
  await settle();
  expect(calls).toContain("sync did:zu:chiangmai");
  expect(said.at(-1)).toEqual(["已改由 清迈 同步", false]);

  await act(async () => mounted?.unmount());
  const openResident = await draw("cities/did%3Azu%3Achiangmai", {
    hall: { ...HALL, syncCity: "did:zu:zutest" },
  });
  await act(async () => button(openResident.box, "用于同步").click());
  await settle();
  expect(openResident.calls).toContain("sync did:zu:chiangmai");

  await act(async () => mounted?.unmount());
  const closedAnchor = await draw("cities/did%3Azu%3Aseasideseasideseasidesea", {
    hall: { ...HALL, syncCity: data.CLOSED.did, cities: [...data.CITIES, data.CLOSED] },
  });
  expect(closedAnchor.box.textContent).toContain("已关闭 · 更换 ›");

  await act(async () => mounted?.unmount());
  const nomadData = await draw("data", {
    hall: {
      ...HALL,
      syncCity: "",
      cities: [data.CITIES.find((c) => c.did === "did:zu:dali") as (typeof data.CITIES)[number], data.CLOSED],
    },
  });
  expect(nomadData.box.textContent).toContain("仅在本机 · 不属于任何城邦");

  await act(async () => mounted?.unmount());
  const nomadCities = await draw("cities", {
    hall: {
      ...HALL,
      syncCity: "",
      cities: [data.CITIES.find((c) => c.did === "did:zu:dali") as (typeof data.CITIES)[number], data.CLOSED],
    },
  });
  expect(nomadCities.box.querySelector(".hl-cities-empty")?.textContent).toBe("当前不属于任何城邦。");
});

test("主题 shows each theme the page is offered as a sketch of its home and its name, and picking one asks for it", async () => {
  const { box, calls } = await draw("theme");
  const group = box.querySelector(".hl-themes");
  expect(group?.getAttribute("role")).toBe("radiogroup");
  expect(box.querySelector('a[href="/settings/hall/theme"] .hl-peek')?.textContent).toBe("卡片");
  const rows = [...box.querySelectorAll<HTMLButtonElement>(".hl-themes button")];
  expect(rows.map((row) => row.querySelector("b")?.textContent)).toEqual(["卡片", "经典"]);
  expect(rows.map((row) => row.getAttribute("role"))).toEqual(["radio", "radio"]);
  expect(rows.map((row) => row.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  expect(rows.map((row) => row.tabIndex)).toEqual([0, -1]);
  expect(rows.map((row) => row.querySelector(".hl-pick svg") !== null)).toEqual([true, false]);
  expect(rows[0]?.querySelectorAll(".hl-sketch.phone rect:not(.screen)")).toHaveLength(1);
  expect(rows[0]?.querySelectorAll(".hl-sketch.phone rect.focal")).toHaveLength(1);
  expect(rows[0]?.querySelectorAll(".hl-sketch.computer rect:not(.screen)")).toHaveLength(8);
  expect(rows[0]?.querySelectorAll(".hl-sketch.computer rect.focal")).toHaveLength(0);
  expect(rows[1]?.querySelectorAll(".hl-sketch rect:not(.screen)")).toHaveLength(0);
  expect(rows[1]?.querySelector(".meta")).toBeNull();
  expect(box.querySelector(".hl-note")?.textContent).toBe("只在这台设备上生效。");
  await act(async () => rows[1]?.click());
  expect(calls).toContain("theme pol.classic");
  calls.length = 0;
  await act(async () => {
    rows[0]?.focus();
    rows[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  });
  expect(document.activeElement).toBe(rows[1]);
  expect(calls).toEqual(["theme pol.classic"]);
});

test("when developer mode is off or at most one theme is offered, 主题 is hidden from the side nav and /settings/hall/theme falls back to 身份", async () => {
  const locked: Themes = { ...THEMES, devMode: false };
  const { box, calls } = await draw("theme", { themes: locked });
  expect([...box.querySelectorAll(".hl-group > .hl-item")].map((a) => a.getAttribute("href"))).toEqual([
    "/settings/hall/cities",
    "/settings/hall/lang",
    "/settings/hall/data",
    "/settings/hall/services",
    "/settings/hall/apps",
  ]);
  expect(box.querySelector(".hl-head h2")?.textContent).toBe("身份");
  expect(box.querySelector(".hl-themes")).toBeNull();
  const toggle = box.querySelector<HTMLButtonElement>(".hl-dev button[role='switch']");
  expect(toggle?.getAttribute("aria-checked")).toBe("false");
  await act(async () => toggle?.click());
  expect(calls).toContain("devMode true");
});

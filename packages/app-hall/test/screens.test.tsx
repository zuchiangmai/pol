// @vitest-environment happy-dom
//
// 设置's page draws each screen as kept in screens/, under the made-up device
// in screens/data.ts given as sources, in the form screens/html.ts says: the
// side with the name card and the sections, each section, a city, a language
// opened, and the one sheet (从城的服务器找回) as its words and buttons. A
// change to how a screen looks shows here, and its kept HTML is changed with
// it, on purpose.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit/source";
import { pct } from "@pol/locale/languages";
import { kindOf } from "@pol/locale/perm";
import { appTitle, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { HallFace, HallProps, LangRow, Languages } from "../src/client/kit.ts";
import { type Hall, type HallApp, type HallCity, isSyncCandidate } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { kept, textOf } from "./screens/html.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { HallPage } = await import("../src/client/page.tsx");

const DIR = join(import.meta.dirname, "screens");

let mounted: Root | undefined;
afterEach(async () => {
  await act(async () => mounted?.unmount());
  mounted = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 10)));
};

interface Shape {
  readonly sub?: string;
  readonly me?: boolean;
  readonly settled?: boolean;
  readonly sent?: boolean;
  readonly space?: boolean;
  readonly signed?: boolean;
  readonly cities?: readonly HallCity[];
  readonly apps?: readonly HallApp[];
}

/** The languages as the made-up page has them: nothing picked, the page in the source language. */
const LANGUAGES: Languages = {
  cur: data.CHOICES.cur,
  list: data.CHOICES.list,
  auto: data.CHOICES.auto,
  here: "zh-Hans",
  names: "zh-Hans",
  order: "简体中文 → 英语",
  source: "zh-Hans",
};

const ROWS: readonly LangRow[] = data.COVERAGE.map((c) => ({ ...c, pct: pct(c), domains: c.domains.map((d) => ({ ...d, pct: pct(d) })) }));

/** 设置 over the made-up device, at `sub`. */
async function open({
  sub = "",
  me = true,
  settled = true,
  sent = false,
  space = true,
  signed = true,
  cities = data.CITIES,
  apps = [],
}: Shape = {}) {
  const hall: Hall = {
    settled,
    data: settled ? (sent ? data.SENT : data.DATA) : { records: 0, mine: 0, pending: 0, refused: 0 },
    files: settled ? (sent ? { kept: 3, pending: 0 } : data.FILES) : undefined,
    signed: signed ? data.SIGNED : [],
    space: space ? data.SPACE : undefined,
    city: data.CITY,
    host: data.HOST,
    ...(me ? { syncCity: cities.find(isSyncCandidate)?.did ?? "" } : {}),
    cities,
    apps,
    services: data.ACTIVE_SERVICES,
  };
  const face: Omit<HallFace, "hooks"> = {
    words: { os: domain("os"), kiln: domain("kiln"), "pol-services": domain("pol-services"), "pol-hall": domain("pol-hall") },
    named: (r) => (r.app && r.appName ? appTitle(r.appName, r.app) : r.app) || kindOf(r.type),
    recover: async () => ({ before: 12, after: 15 }),
    readSpace: async () => {},
    quiet: async () => {},
    forgetCity: async () => true,
    leave: async () => {},
    setSyncCity: async () => {},
    exportCity: async () => true,
    removeCity: async () => 0,
    setAppEnabled: async () => {},
    updateApp: async () => {},
    uninstallApp: async () => {},
    keep: async () => false,
    choose: () => {},
    coverage: async () => ROWS,
    exportPack: async () => undefined,
    copy: async () => true,
  };
  const kit = standardKit({
    useMe: hookOf({ did: me ? data.ME : undefined }),
    useName: ((did: string) => (did === data.ME ? data.ME_NAME : `…${did.slice(-6)}`)) as HallProps["useName"],
    useApps: hookOf(
      Array.from({ length: data.APPS }, (_, i) => ({ id: `a${i}`, name: `app${i}`, title: `应用${i}`, publisher: "pol", enabled: true })),
    ),
  });
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);
  await act(async () =>
    mounted?.render(
      <HallPage
        {...kit}
        {...face}
        sub={sub}
        useHall={hookOf(cell(hall))}
        useLanguages={hookOf(LANGUAGES)}
        useKept={hookOf({ persisted: null, can: false })}
        renderSlot={() => null}
        t={domain("hall")}
      />,
    ),
  );
  await settle();
  return box;
}

const press = async (box: Element, find: (b: HTMLElement) => boolean): Promise<void> => {
  const button = [...box.querySelectorAll<HTMLElement>("button")].find(find);
  if (!button) throw new Error("no such button");
  await act(async () => button.click());
  await settle();
};

const SCREENS: Readonly<Record<string, () => Promise<Element>>> = {
  side: () => open(),
  "no-one": () => open({ me: false }),
  "me-key": () => open({ sub: "me/key" }),
  services: () => open({ sub: "services" }),
  lang: () => open({ sub: "lang" }),
  "lang-open": () => open({ sub: "lang/ja" }),
  data: () => open({ sub: "data" }),
  "data-counting": () => open({ sub: "data", settled: false }),
  "data-sent": () => open({ sub: "data", sent: true, space: false, signed: false }),
  apps: () => open({ sub: "apps", apps: data.INSTALLED_APPS }),
  "app-detail": () => open({ sub: "apps/pol%3Aecho", apps: data.INSTALLED_APPS }),
  cities: () => open({ sub: "cities" }),
  "cities-none": () => open({ sub: "cities", cities: [] }),
  city: () => open({ sub: "cities/did%3Azu%3Achiangmai" }),
  "city-sure": async () => {
    const box = await open({ sub: "cities/did%3Azu%3Achiangmai" });
    await press(box, (b) => b.classList.contains("bad"));
    return box;
  },
  "city-last": async () => {
    const box = await open({ sub: "cities/did%3Azu%3Apai" });
    await press(box, (b) => b.classList.contains("bad"));
    return box;
  },
  "city-counting": () => open({ sub: "cities/did%3Azu%3Achiangmai", settled: false }),
  "city-visited": () => open({ sub: "cities/did%3Azu%3Adali" }),
  "city-waiting": () => open({ sub: "cities/did%3Azu%3Alanna" }),
  "city-own": () => open({ sub: "cities/did%3Azu%3Azutest" }),
  // A closed city (zumind 0184): four rows, no dot and no leaving; removing it from this device is pressed twice.
  "city-closed": () => open({ sub: "cities/did%3Azu%3Aseasideseasideseasidesea", cities: [...data.CITIES, data.CLOSED] }),
  "city-closed-sure": async () => {
    const box = await open({ sub: "cities/did%3Azu%3Aseasideseasideseasidesea", cities: [...data.CITIES, data.CLOSED] });
    await press(box, (b) => b.classList.contains("bad"));
    return box;
  },
};

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`设置's screen ${name}`, async () => {
    const out = kept(await draw());
    if (process.env.POL_SCREENS === "write") writeFileSync(join(DIR, `${name}.html`), out);
    expect(out).toBe(readFileSync(join(DIR, `${name}.html`), "utf8"));
  });
}

test("设置's sheet 从城的服务器找回 says its words and buttons", async () => {
  const box = await open({ sub: "data" });
  await press(box, (b) => b.textContent === "找回 ›");
  const sheet = document.querySelector(".ui-sheet");
  if (!sheet) throw new Error("no sheet");
  expect(`${textOf(sheet)}\n`).toBe(readFileSync(join(DIR, "recover.txt"), "utf8"));
});

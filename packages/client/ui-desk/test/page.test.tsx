// @vitest-environment happy-dom

import { type Cell, cell, type Source } from "@pol/app-kit";
import { v } from "@pol/contract/view";
import { domain } from "@pol/locale/words";
import type { AppEntry, CityNow, Me, TileNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { Looks, Widget } from "../src/desk.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { DeskPage } = await import("../src/client/page.tsx");
type Props = Parameters<typeof DeskPage>[0];

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const entry = (name: string, title: string, enabled = true): AppEntry => ({ id: `id-${name}`, name, title, publisher: "pol", enabled });

const LOOKS: Looks = {
  "id-events": { icon: "p-theatre", color: "rose", error: undefined, for: [], desk: true },
  "id-archive": { icon: "p-shelves", color: "clay", error: undefined, for: [], desk: true },
  "id-curate": { icon: "p-pinakotheke", color: "violet", error: undefined, for: ["coordinator", "curator"], desk: true },
  "id-plaza": { icon: "p-orchestra", color: "blue", error: undefined, for: [], desk: true },
  "id-live": { icon: "p-theatre", color: "ink", error: undefined, for: [], desk: false },
};

function keyedOf<T>(sources: ReadonlyMap<string, Source<T | undefined>>, drawn: Map<string, number>): Props["useTile"] {
  const none: Source<undefined> = { getSnapshot: () => undefined, subscribe: () => () => {} };
  return ((key: string, pick?: (value: T | undefined) => unknown) => {
    drawn.set(key, (drawn.get(key) ?? 0) + 1);
    const source = sources.get(key) ?? none;
    const value = useSyncExternalStore(source.subscribe, source.getSnapshot);
    return pick ? pick(value) : value;
  }) as Props["useTile"];
}

interface Setup {
  readonly me?: string | undefined;
  readonly apps?: readonly AppEntry[];
  readonly city?: Cell<CityNow>;
  readonly tiles?: ReadonlyMap<string, Source<TileNow | undefined>>;
  readonly widgets?: readonly Widget[];
  readonly drawn?: Map<string, number>;
  readonly go?: (address: string) => void;
  readonly openApp?: (id: string) => void;
  readonly openMe?: () => void;
  readonly login?: () => void;
  readonly canLogin?: boolean;
  readonly avatar?: { readonly file: { readonly hash: string; readonly mime: string; readonly size: number } };
}

async function draw(setup: Setup = {}): Promise<HTMLElement> {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const kit = standardKit({
    useMe: hookOf<Me>({ did: "me" in setup ? setup.me : "did:zu:ada" }),
    useAvatar: ((_did: string, pick?: unknown) =>
      typeof pick === "function" ? (pick as (v: Setup["avatar"]) => unknown)(setup.avatar) : setup.avatar) as Props["useAvatar"],
    useFile: (cid: string) => (cid ? `blob:${cid}` : undefined),
    useApps: hookOf(setup.apps ?? [entry("events", "活动"), entry("archive", "档案馆")]),
    useCity: hookOf(setup.city ?? cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: true, resident: true, roles: [] })),
    useTile: keyedOf(setup.tiles ?? new Map(), setup.drawn ?? new Map()),
    go: setup.go ?? (() => {}),
  });
  const renderFactorySlot = ((name: string): ReactNode => <i data-factory={name} />) as unknown as Props["renderFactorySlot"];
  await act(async () =>
    root?.render(
      <DeskPage
        {...kit}
        renderFactorySlot={renderFactorySlot}
        sub=""
        useLooks={hookOf(LOOKS)}
        useWidgets={hookOf(setup.widgets ?? [])}
        useCanLogin={hookOf(setup.canLogin ?? true)}
        words={{ os: domain("os"), passport: domain("passport"), hall: domain("hall"), kernel: domain("kernel") }}
        openApp={setup.openApp ?? (() => {})}
        openMe={setup.openMe ?? (() => {})}
        login={setup.login ?? (() => {})}
        report={() => {}}
        after={() => {}}
        t={domain("pol-shell")}
      />,
    ),
  );
  return box;
}

const names = (box: HTMLElement): string[] => [...box.querySelectorAll(".grid .tile span")].map((span) => span.textContent ?? "");

test("each tile reads what its own app says: one app's count changing draws that tile alone", async () => {
  const events = cell<TileNow | undefined>({ waiting: 2, label: "2 人待审批", unread: false });
  const archive = cell<TileNow | undefined>(undefined);
  const drawn = new Map<string, number>();
  const box = await draw({
    tiles: new Map([
      ["events", events],
      ["archive", archive],
    ]),
    drawn,
  });
  expect(box.querySelector('[aria-label="活动：2 人待审批"] .tile-count')?.textContent).toBe("2");
  const before = new Map(drawn);

  await act(async () => events.set({ waiting: 3, label: "3 人待审批", unread: true }));
  expect(box.querySelector('[aria-label="活动：3 人待审批：有新消息"] .tile-count')?.textContent).toBe("3");
  expect(drawn.get("events")).toBeGreaterThan(before.get("events") ?? 0);
  expect(drawn.get("archive")).toBe(before.get("archive"));

  await act(async () => archive.set({ waiting: 0, label: "", unread: true }));
  expect(box.querySelector('[aria-label="档案馆：有新消息"] .tile-dot')).not.toBeNull();
});

test("the tile of an app for the people who run the city waits for the city to be read and for the office, after the others", async () => {
  const city = cell<CityNow>({ did: "did:zu:city", name: "测试城", loaded: false, resident: true, roles: ["coordinator"] });
  const box = await draw({ apps: [entry("curate", "策展"), entry("events", "活动"), entry("archive", "档案馆")], city });
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "添加应用"]);
  await act(async () => city.set({ ...city.getSnapshot(), loaded: true }));
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "策展", "添加应用"]);
  await act(async () => city.set({ ...city.getSnapshot(), roles: [] }));
  expect(names(box)).toEqual(["护照", "活动", "档案馆", "添加应用"]);
});

test("an app turned off, or whose listing says it has no tile, has none; one not known yet has none until it is", async () => {
  const box = await draw({ apps: [entry("plaza", "广场", false), entry("live", "现场"), entry("nobody", "无名")] });
  expect(names(box)).toEqual(["护照", "添加应用"]);
});

test("the tiles open the passport, the app's page and the workshop", async () => {
  const go = vi.fn();
  const openApp = vi.fn();
  const box = await draw({ go, openApp });
  const tiles = [...box.querySelectorAll<HTMLButtonElement>(".grid .tile")];
  for (const tile of tiles) await act(async () => tile.click());
  expect(go.mock.calls).toEqual([["/passport"], ["/workshop"]]);
  expect(openApp.mock.calls).toEqual([["id-events"], ["id-archive"]]);
  expect(box.querySelector(".tile.add")?.getAttribute("title")).toBe("在工坊里装应用");
});

test("the city's button stands in the top; someone signed in has their mark, which opens their sheet, and what apps draw; someone with no identity has 登录", async () => {
  const widgets: Widget[] = [{ key: "weather#0", plugin: "weather", view: v("p", { class: "weather" }, "晴") }];
  const openMe = vi.fn();
  const box = await draw({ widgets, openMe });
  expect(box.querySelector("#desk .top > [data-factory='city.button'] + .me-slot > .me-btn")).not.toBeNull();
  const mark = box.querySelector<HTMLButtonElement>(".me-btn") as HTMLButtonElement;
  expect(mark.getAttribute("aria-label")).toBe("身份");
  expect(mark.querySelector("svg.sigil")).not.toBeNull();
  await act(async () => mark.click());
  expect(openMe).toHaveBeenCalledTimes(1);
  expect(box.querySelector("#desk .widgets .weather")?.textContent).toBe("晴");

  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const login = vi.fn();
  const go = vi.fn();
  const visitor = await draw({ me: undefined, widgets, login, go });
  expect(visitor.querySelector("#desk .widgets")).toBeNull();
  expect(visitor.querySelector(".me-btn")).toBeNull();
  const button = visitor.querySelector<HTMLButtonElement>(".me-slot > button.login-btn") as HTMLButtonElement;
  expect(button.textContent).toBe("登录");
  expect(button.type).toBe("button");
  await act(async () => button.click());
  expect(login).toHaveBeenCalledTimes(1);
  const signup = visitor.querySelector<HTMLButtonElement>(".me-slot > button.signup-btn") as HTMLButtonElement;
  expect(signup.textContent).toBe("注册");
  await act(async () => signup.click());
  expect(go).toHaveBeenCalledWith("/new");
  expect(openMe).toHaveBeenCalledTimes(1);

  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const alone = await draw({ me: undefined, canLogin: false });
  expect(alone.querySelector(".me-slot")?.childElementCount).toBe(0);
});

test("the desktop's top-right identity button renders the person's avatar when set and falls back to Sigil otherwise", async () => {
  const withAvatar = await draw({ avatar: { file: { hash: "bafkreiavatar", mime: "image/webp", size: 12 } } });
  expect(withAvatar.querySelector("#desk .me-btn img.ui-avatar")?.getAttribute("src")).toBe("blob:bafkreiavatar");
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();

  const withSigil = await draw({});
  expect(withSigil.querySelector("#desk .me-btn img.ui-avatar")).toBeNull();
  expect(withSigil.querySelector("#desk .me-btn svg.sigil")).not.toBeNull();
});

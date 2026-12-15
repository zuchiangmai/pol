// @vitest-environment happy-dom

import { type Cell, cell, type Source } from "@pol/app-kit";
import { v } from "@pol/contract/view";
import { domain } from "@pol/locale/words";
import type { AppEntry, CityNow, Me, TileNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { Looks } from "@pol/ui-kit/app-look";
import { act, type ReactNode, useSyncExternalStore } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { NowFeed } from "../src/client/now-rules.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { NowPage } = await import("../src/client/now.tsx");
type Props = Parameters<typeof NowPage>[0];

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
  readonly looks?: Looks;
  readonly drawn?: Map<string, number>;
  readonly go?: (address: string) => void;
  readonly openApp?: (id: string) => void;
  readonly openMe?: () => void;
  readonly login?: () => void;
  readonly canLogin?: boolean;
  readonly avatar?: { readonly file: { readonly hash: string; readonly mime: string; readonly size: number } };
  readonly now?: NowFeed | Cell<NowFeed>;
}

interface Ui {
  readonly page: number;
  readonly query: string;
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
  const ui = cell<Ui>({ page: 0, query: "" });
  const looks = hookOf(setup.looks ?? LOOKS);
  const renderFactorySlot = ((name: string): ReactNode => <i data-factory={name} />) as unknown as Props["renderFactorySlot"];
  await act(async () =>
    root?.render(
      <NowPage
        {...kit}
        renderFactorySlot={renderFactorySlot}
        sub=""
        useLooks={looks}
        useWidgets={hookOf([])}
        useNavigation={hookOf({
          pages: [],
          tiles: [{ key: "page.passport", title: domain("passport")("Passport"), path: "/passport", icon: "p-passport" }],
          add: { name: domain("os")("Add Apps"), title: domain("pol-shell")("Install apps from Workshop"), path: "/workshop" },
        })}
        useCanLogin={hookOf(setup.canLogin ?? true)}
        useNow={hookOf<NowFeed>(setup.now ?? { ready: false, at: 0, happenings: [], blocks: [], notices: [] })}
        useStore={hookOf(ui)}
        actions={{
          setPage: (page) => ui.set({ ...ui.getSnapshot(), page }),
          setQuery: (query) => ui.set({ ...ui.getSnapshot(), query }),
        }}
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

test("Now leaves only the account controls at the end of its header", async () => {
  const box = await draw({});
  expect(box.querySelector(".nw-me > [data-factory='city.search']")).toBeNull();
  expect(box.querySelector(".nw-me > [data-factory='identity.button']")).not.toBeNull();
});

test("此刻 draws the event under way, the sign-ups waiting, what comes next and what is new, then the board and the person's page, and each leads to its page", async () => {
  const H = 3_600_000;
  const at = new Date(2026, 11, 4, 20, 12).getTime();
  const happening = (key: string, start: number, end: number, more: object = {}) => ({
    ref: `did:zu:ada~${key}`,
    host: "did:zu:ada",
    key,
    at: 0,
    body: { title: key, start, end, place: "中庭", about: "" },
    standing: "on" as const,
    why: undefined,
    joined: ["did:zu:b", "did:zu:c"],
    seen: ["did:zu:b"],
    hosts: ["did:zu:ada"],
    ...more,
  });
  const go = vi.fn();
  const openApp = vi.fn();
  const box = await draw({
    go,
    openApp,
    apps: [entry("events", "活动"), entry("archive", "档案馆"), entry("bulletin", "布告栏"), entry("garden", "花园")],
    looks: {
      ...LOOKS,
      "id-bulletin": { icon: "p-stoa", color: "blue", error: undefined, for: [], desk: true },
      "id-garden": { icon: "p-garden", color: "green", error: undefined, for: [], desk: true },
    },
    now: {
      ready: true,
      at,
      happenings: [
        happening("读书会", at - H, at + H),
        happening("工作坊", at + 18 * H, at + 20 * H, { approved: ["did:zu:b"], pending: ["did:zu:c"] }),
        happening("茶会", at + 19 * H, at + 21 * H),
      ],
      blocks: [
        { id: "x", title: "周二晚谈的文字稿", by: "did:zu:b", at: at - 2 * H, kind: "text", picture: undefined },
        { id: "y", title: "冬至合影", by: "did:zu:c", at: at - 3 * H, kind: "image", picture: { cid: "bafy", type: "image/jpeg" } },
      ],
      notices: [
        { id: "n", text: "厨房本周值日表", at: at - 2 * H },
        { id: "m", text: "周末停水", at: at - 30 * H },
      ],
    },
  });
  const live = box.querySelector<HTMLButtonElement>("#desk-now .nw-live");
  expect(live?.textContent).toContain("读书会");
  expect([...(live?.querySelectorAll(".nw-stat") ?? [])].map((s) => s.textContent)).toEqual(["2人报名", "1人到场", "60分钟后结束"]);
  expect(box.querySelector("#desk-now .nw-num")?.textContent).toContain("1待审批");
  expect(box.querySelectorAll("#desk-now .nw-num .nw-face")).toHaveLength(1);
  expect([...box.querySelectorAll("#desk-now .nw-next strong")].map((s) => s.textContent)).toEqual(["茶会"]);
  expect(box.querySelector("#desk-now .nw-next")?.textContent).toContain("明天");
  expect(box.querySelector<HTMLImageElement>("#desk-now .nw-shot .nw-bg")?.getAttribute("src")).toBe("blob:bafy");
  expect(box.querySelector("#desk-now .nw-board")?.textContent).toBe("厨房本周值日表布告栏 · 2 小时前");
  expect(box.querySelector("#desk-now .nw-mine")?.textContent).toContain("花园");
  expect(box.querySelector("#desk-now .nw-fresh")?.textContent).toContain("档案馆 · 2 小时前");
  expect(box.querySelector("#desk-now .nw-clock")?.textContent).toBe("12 月 4 日 周五 20:12");
  expect([...box.querySelectorAll("#desk-now .nw-main ~ .nw-icons .tile-name")].map((c) => c.textContent)).toEqual([
    "护照",
    "活动",
    "档案馆",
    "布告栏",
    "花园",
    "添加应用",
  ]);
  expect([...box.querySelectorAll("#desk-now .library .row-name")].map((c) => c.textContent)).toEqual(["布告栏", "档案馆", "花园", "活动"]);
  expect([...box.querySelectorAll("#desk-now .nw-dot")].map((d) => d.getAttribute("aria-current"))).toEqual(["page", null, null]);
  live?.click();
  box.querySelector<HTMLButtonElement>("#desk-now .nw-num")?.click();
  box.querySelector<HTMLButtonElement>("#desk-now .nw-mine")?.click();
  box.querySelector<HTMLButtonElement>("#desk-now .nw-board")?.click();
  expect(go.mock.calls).toEqual([["/events/did:zu:ada~读书会"], ["/events/did:zu:ada~工作坊/manage/guests/pending"], ["/garden/edit"]]);
  expect(openApp.mock.calls).toEqual([["id-bulletin"]]);
});

test("此刻 says there is nothing coming up once the calendar has been read and holds nothing", async () => {
  const box = await draw({ now: { ready: true, at: Date.UTC(2026, 11, 4), happenings: [], blocks: [], notices: [] } });
  expect(box.querySelector("#desk-now .nw-quiet")?.textContent).toBe("近期没有活动");
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  const unread = await draw();
  expect(unread.querySelector("#desk-now .nw-quiet")).toBeNull();
});

test("此刻 with nothing read yet, as on a device offline, still draws its pages: the apps, the library and the dots", async () => {
  const box = await draw({ apps: [entry("events", "活动"), entry("plaza", "广场")] });
  expect(box.querySelector("#desk-now .nw-main")?.children).toHaveLength(0);
  expect([...box.querySelectorAll("#desk-now .nw-icons .tile-name")].map((c) => c.textContent)).toEqual([
    "护照",
    "活动",
    "广场",
    "添加应用",
  ]);
  expect(box.querySelectorAll("#desk-now .nw-dot")).toHaveLength(3);
});

test("a pressed tile of 此刻 leans away under the finger and comes back when let go", async () => {
  const at = new Date(2026, 11, 4, 20, 12).getTime();
  const box = await draw({
    now: {
      ready: true,
      at,
      happenings: [],
      blocks: [{ id: "x", title: "文字稿", by: "", at: at - 60_000, kind: "text", picture: undefined }],
      notices: [],
    },
  });
  const tile = box.querySelector<HTMLButtonElement>("#desk-now .nw-fresh");
  if (!tile) throw new Error("no tile");
  const rect = vi.spyOn(tile, "getBoundingClientRect").mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width: 200, height: 100 }));
  await act(async () => tile.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientX: 190, clientY: 10 })));
  expect(tile.hasAttribute("data-pressed")).toBe(true);
  expect(Number.parseFloat(tile.style.getPropertyValue("--nw-rx"))).toBeGreaterThan(0);
  expect(Number.parseFloat(tile.style.getPropertyValue("--nw-ry"))).toBeGreaterThan(0);
  await act(async () => tile.dispatchEvent(new PointerEvent("pointerup", { bubbles: true })));
  expect(tile.hasAttribute("data-pressed")).toBe(false);
  expect(tile.style.getPropertyValue("--nw-rx")).toBe("");
  rect.mockRestore();
});

test("the board tile turns through the newest notices every five seconds, and holds while it is hovered", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  try {
    const at = new Date(2026, 11, 4, 20, 12).getTime();
    const box = await draw({
      apps: [entry("bulletin", "布告栏")],
      looks: { "id-bulletin": { icon: "p-stele", color: "blue", error: undefined, for: [], desk: true } },
      now: {
        ready: true,
        at,
        happenings: [],
        blocks: [],
        notices: [
          { id: "a", text: "厨房本周值日表", at: at - 60_000 },
          { id: "b", text: "周末停水", at: at - 120_000 },
        ],
      },
    });
    const said = (): string | null | undefined => box.querySelector("#desk-now .nw-board .nw-said")?.textContent;
    expect(said()).toBe("厨房本周值日表");
    await act(async () => vi.advanceTimersByTime(5000));
    expect(said()).toBe("周末停水");
    const board = box.querySelector<HTMLButtonElement>("#desk-now .nw-board");
    await act(async () => board?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    await act(async () => vi.advanceTimersByTime(15_000));
    expect(said()).toBe("周末停水");
    await act(async () => board?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    await act(async () => vi.advanceTimersByTime(5000));
    expect(said()).toBe("厨房本周值日表");
  } finally {
    vi.useRealTimers();
  }
});

test("a figure of 此刻 rolls to its new value when it changes", async () => {
  const at = new Date(2026, 11, 4, 20, 12).getTime();
  const live = (seen: string[]) => ({
    ref: "did:zu:ada~talk",
    host: "did:zu:ada",
    key: "talk",
    at: 0,
    body: { title: "talk", start: at - 3_600_000, end: at + 3_600_000, place: "中庭", about: "" },
    standing: "on" as const,
    why: undefined,
    joined: ["did:zu:b", "did:zu:c", "did:zu:d"],
    seen,
    hosts: ["did:zu:ada"],
  });
  const feed = cell<NowFeed>({ ready: true, at, happenings: [live(["did:zu:b"])], blocks: [], notices: [] });
  const box = await draw({ now: feed });
  const here = (): string | null | undefined => box.querySelectorAll("#desk-now .nw-live .nw-stat b")[1]?.textContent;
  expect(here()).toBe("1");
  await act(async () => feed.set({ ...feed.getSnapshot(), happenings: [live(["did:zu:b", "did:zu:c", "did:zu:d"])] }));
  await vi.waitFor(() => expect(here()).toBe("3"));
});

// @vitest-environment happy-dom

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
import type { ReviewHoldInput } from "@pol-market/events";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import type { CityHold, SpacesBoard } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { SpacesPage } = await import("../src/client/page.tsx");
const { spacesStore } = await import("../src/client/store.ts");

const lines = (html: string): string => `${html.replace(/></g, ">\n<")}\n`;

afterEach(() => document.body.replaceChildren());

interface Shape {
  readonly sub?: string;
  readonly canManage?: boolean;
  readonly loaded?: boolean;
  readonly empty?: boolean;
}

function makeBoard({ canManage = false, loaded = true, empty = false }: Shape): SpacesBoard {
  return {
    loaded,
    city: data.CITY,
    me: "did:zu:bob",
    canManage,
    now: data.NOW,
    zone: 0,
    todayFrom: data.FROM,
    todayTo: data.TO,
    spaces: empty ? [] : data.SPACES,
    holds: empty ? [] : data.HOLDS,
  };
}

async function screen(shape: Shape): Promise<string> {
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const store = spacesStore().create();
  const kit = standardKit({
    useCity: hookOf({ did: data.CITY.id, name: data.CITY.name, loaded: shape.loaded ?? true, resident: true, roles: [] }),
    useApps: hookOf([{ id: "sp", name: "spaces", title: "空间", publisher: "pol", enabled: true }]),
    useName: ((did: string) => data.NAMES[did] ?? `…${did.slice(-6)}`) as ReturnType<typeof standardKit>["useName"],
  });
  await act(async () =>
    root.render(
      <SpacesPage
        {...kit}
        sub={shape.sub ?? ""}
        useBoard={hookOf(makeBoard(shape))}
        useStore={hookOf(store)}
        actions={store.actions}
        saveSpace={async () => "sp-new"}
        removeSpace={async () => {}}
        book={async () => "h-new"}
        cancelHold={async () => {}}
        reviewHold={async () => ({ ok: true, data: undefined })}
        t={domain("spaces")}
      />,
    ),
  );
  const html = lines(box.innerHTML);
  act(() => root.unmount());
  return html;
}

const SCREENS: Readonly<Record<string, () => Promise<string>>> = {
  schedule: () => screen({ sub: "" }),
  list: () => screen({ sub: "list", canManage: true }),
  mine: () => screen({ sub: "mine" }),
  review: () => screen({ sub: "review", canManage: true }),
  empty: () => screen({ empty: true, canManage: true }),
  opening: () => screen({ loaded: false }),
};

const BANNED_JARGON = [
  "命中规则通道",
  "容量模式",
  "独占锁场",
  "独占时段",
  "池化",
  "签到与违约规则",
  "可提前排期",
  "所选时段已有占用",
  "已锁定",
  "批准锁场",
  "专项身份徽章",
  "签发权",
  "加密筛查备注",
  "空间详情与预订",
];

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`空间's screen ${name} matches snapshot`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    for (const bad of BANNED_JARGON) {
      expect(got).not.toContain(bad);
    }
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}

test("in a closed city the bookings stay and nothing writes: no booking, cancelling, reviewing or editing; one due after the closing day reads 未举行; reopened, the entries are back", async () => {
  const t = domain("spaces");
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: ["coordinator"] };
  const city = cell<CityNow>({ ...open, closed: data.FROM - 3_600_000 });
  const [, mine] = data.HOLDS;
  if (!mine) throw new Error("the fixture has the person's own booking");
  const before: CityHold = {
    ...mine,
    id: "did:zu:bob~old",
    start: data.FROM - 6 * 3_600_000,
    end: data.FROM - 5 * 3_600_000,
    title: "闭城前",
  };
  const board = makeBoard({ canManage: true });
  const useBoard = hookOf({ ...board, holds: [...board.holds, before] });
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf(city),
    useName: ((did: string) => data.NAMES[did] ?? did) as ReturnType<typeof standardKit>["useName"],
  });
  const store = spacesStore().create();
  const page = (at: string): ReactNode => (
    <SpacesPage
      {...kit}
      sub={at}
      useBoard={useBoard}
      useStore={hookOf(store)}
      actions={store.actions}
      saveSpace={async () => "sp-new"}
      removeSpace={async () => {}}
      book={async () => "h-new"}
      cancelHold={async () => {}}
      reviewHold={async () => ({ ok: true, data: undefined })}
      t={t}
    />
  );
  const draw = async (at: string): Promise<void> => {
    await act(async () => root.render(page(at)));
  };
  const buttons = (): string[] => [...box.querySelectorAll(".acts .btn")].map((b) => b.textContent ?? "");

  await draw("mine");
  expect(box.querySelectorAll(".sp-item").length).toBeGreaterThan(1);
  expect(buttons().filter((b) => b === t("取消") || b === t("预订时段"))).toEqual([]);
  const pills = [...box.querySelectorAll(".sp-item")].map((a) => [
    a.querySelector("h3")?.textContent,
    a.querySelector(".sp-pill")?.textContent,
  ]);
  expect(pills).toContainEqual(["闭城前", t("已排期")]);
  expect(pills.filter(([, p]) => p === t("城已关闭，未举行")).length).toBeGreaterThan(0);

  await draw("list");
  expect(box.querySelectorAll(".sp-item").length).toBe(data.SPACES.length);
  expect(box.querySelector(".sp-item .acts")).toBeNull();

  await draw("review");
  expect(box.querySelector(".sp-item h3")).not.toBeNull();
  expect(box.querySelector(".sp-item .acts")).toBeNull();

  await draw("");
  expect(box.querySelector(".sp-cell")).toBeNull();
  expect(buttons()).toEqual([]);
  const hold = box.querySelector<HTMLElement>(".sp-hold");
  expect(hold?.textContent).toContain(t("城已关闭，未举行"));
  await act(async () => hold?.click());
  const sheet = document.body.querySelector('[role="dialog"]');
  expect(sheet?.textContent).toContain(t("这座城已关闭，不能再更改预订。"));
  expect([...(sheet?.querySelectorAll("button") ?? [])].map((b) => b.textContent)).not.toContain(t("取消该时段"));

  act(() => city.set(open));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(t("取消该时段"));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).not.toContain(t("这座城已关闭，不能再更改预订。"));
  expect(box.querySelector(".sp-cell")).not.toBeNull();
  expect(buttons()).toContain(t("预订时段"));
  act(() => root.unmount());
});

test("review list expands screening details, supports rejection reason, detail sheet shows answers, and SpaceEditSheet / BookSheet support screenForm", async () => {
  const t = domain("spaces");
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: ["coordinator"] };
  const city = cell<CityNow>(open);
  const reviewed: ReviewHoldInput[] = [];
  const savedSpaces: Array<{ name: string; exhibition?: string | undefined; screenForm?: string | undefined }> = [];
  const booked: Array<{ space: string; title: string; answers?: Readonly<Record<string, unknown>> | undefined }> = [];

  const podHold: CityHold = {
    id: "did:zu:bob~pod1",
    key: "pod1",
    space: "sp-podcast",
    start: data.FROM + 15 * 3_600_000,
    end: data.FROM + 16 * 3_600_000,
    tz: "UTC",
    title: "播客录音申请",
    by: "did:zu:bob",
    at: data.NOW - 10_000,
    standing: "wait",
    why: "",
    reviewBy: "",
    reviewAt: 0,
    from: "podcast",
    ref: "",
    screen: true,
    eventHold: false,
    pending: false,
  };

  const base = makeBoard({ canManage: true });
  const board: SpacesBoard = {
    ...base,
    spaces: base.spaces.map((sp) => (sp.id === "sp-podcast" ? { ...sp, screenForm: "space-screen:podcast" } : sp)),
    holds: [podHold, ...base.holds],
    screenDefs: new Map(),
    screenEntries: new Map([
      [
        podHold.id,
        {
          id: "did:zu:bob~en1",
          by: "did:zu:bob",
          key: "en1",
          at: data.NOW - 10_000,
          form: "space-screen:podcast",
          target: podHold.id,
          scope: "space-screen",
          ref: podHold.id,
          answers: {
            topic: "城市声音档案",
            background: "主播阿泽与嘉宾林溪",
            outline: "https://example.org/ep13",
            equipment: "外接便携录机",
          },
          pending: false,
          status: "wait",
          note: "",
          reviewBy: "",
          reviewAt: 0,
          reviewRec: "",
        },
      ],
    ]),
  };

  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const kit = standardKit({
    useCity: hookOf(city),
    useName: ((did: string) => data.NAMES[did] ?? did) as ReturnType<typeof standardKit>["useName"],
  });
  const store = spacesStore().create();
  const renderAt = async (at: string): Promise<void> => {
    await act(async () =>
      root.render(
        <SpacesPage
          {...kit}
          sub={at}
          useBoard={hookOf(board)}
          useStore={hookOf(store)}
          actions={store.actions}
          saveSpace={async (input) => {
            savedSpaces.push({ name: input.name, exhibition: input.exhibition, screenForm: input.screenForm });
            return input.id ?? "sp-new";
          }}
          removeSpace={async () => {}}
          book={async (input) => {
            booked.push({ space: input.space, title: input.title, answers: input.answers });
            return "h-new";
          }}
          cancelHold={async () => {}}
          reviewHold={async (input) => {
            reviewed.push(input);
            return { ok: true, data: undefined };
          }}
          t={t}
        />,
      ),
    );
  };

  await renderAt("review");
  expect(box.textContent).toContain(t("来自播客"));
  expect(box.textContent).toContain("城市声音档案");
  expect(box.textContent).toContain("主播阿泽与嘉宾林溪");
  expect(box.querySelector('a[href="https://example.org/ep13"]')).not.toBeNull();
  const toggleBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === t("收起申请详情")) as HTMLButtonElement;
  expect(toggleBtn).toBeDefined();

  const rejectBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === t("婉拒")) as HTMLButtonElement;
  await act(async () => rejectBtn.click());
  const reasonInput = box.querySelector(`input[aria-label="${t("婉拒说明（选填）")}"]`) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(reasonInput, "请附录音大纲");
    reasonInput.dispatchEvent(new Event("input", { bubbles: true }));
    reasonInput.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const confirmReject = [...box.querySelectorAll("button")].find((b) => b.textContent === t("确认婉拒")) as HTMLButtonElement;
  await act(async () => confirmReject.click());
  expect(reviewed).toEqual([{ city: data.CITY.id, holdId: podHold.id, decision: "decline", reason: "请附录音大纲" }]);

  await renderAt("list");
  const addSpaceBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === t("添加空间")) as HTMLButtonElement;
  await act(async () => addSpaceBtn.click());
  const editDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  const selects = [...editDialog.querySelectorAll("select")];
  const screenSel = selects[selects.length - 1] as HTMLSelectElement;
  const textInputs = [...editDialog.querySelectorAll('input[type="text"]')] as HTMLInputElement[];
  const nameIn = textInputs[0] as HTMLInputElement;
  const exhibitionIn = textInputs[1] as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(nameIn, "二楼播客室");
    nameIn.dispatchEvent(new Event("input", { bubbles: true }));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(exhibitionIn, "声音文献展");
    exhibitionIn.dispatchEvent(new Event("input", { bubbles: true }));
    screenSel.value = "space-screen:podcast";
    screenSel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  const saveSpaceBtn = [...editDialog.querySelectorAll("button")].find((b) => b.textContent === t("保存")) as HTMLButtonElement;
  await act(async () => saveSpaceBtn.click());
  expect(savedSpaces).toEqual([{ name: "二楼播客室", exhibition: "声音文献展", screenForm: "space-screen:podcast" }]);

  await renderAt("");
  const holdBar = [...box.querySelectorAll<HTMLElement>(".sp-hold")].find((el) => el.textContent?.includes("播客录音申请"));
  expect(holdBar).toBeDefined();
  await act(async () => holdBar?.click());
  const detailDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  expect(detailDialog.textContent).toContain("城市声音档案");
  expect(detailDialog.querySelector('a[href="https://example.org/ep13"]')).not.toBeNull();
  const closeDetailBtn = detailDialog.querySelector('button[aria-label="关闭"]') as HTMLButtonElement | null;
  await act(async () => closeDetailBtn?.click());

  const bookBtn = [...box.querySelectorAll("button")].find((b) => b.textContent === t("预订时段")) as HTMLButtonElement;
  await act(async () => bookBtn.click());
  const bookDialog = document.body.querySelector('[role="dialog"]') as HTMLElement;
  const bookSpaceSel = bookDialog.querySelector("select") as HTMLSelectElement;
  await act(async () => {
    bookSpaceSel.value = "sp-podcast";
    bookSpaceSel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(bookDialog.querySelector(".ui-space-panel")).not.toBeNull();
  expect(bookDialog.querySelector('[data-field="topic"]')).not.toBeNull();
  expect(bookDialog.querySelector('[data-field="background"]')).not.toBeNull();

  act(() => root.unmount());
});

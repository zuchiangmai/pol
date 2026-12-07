// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DEFAULT_CONFIG, type Plaza, type PlazaEvent, type ShowcaseEvent } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const { EventShowcase } = await import("../src/client/promote.tsx");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const ID = `${HOST}~talk`;
const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;

let root: Root | undefined;
let box: HTMLElement;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

const base: PlazaEvent = {
  id: ID,
  title: "夜谈",
  start: NOW - 2 * HOUR,
  end: NOW - HOUR,
  tz: "",
  place: "大厅",
  state: "",
  seriesKey: "title:夜谈",
  href: `/events/${ID}`,
};

const shown = (over: Partial<ShowcaseEvent> = {}): ShowcaseEvent => ({
  ...base,
  photos: [{ id: "p", cid: "bafkreipic", mime: "image/webp", url: "", w: 1200, h: 800 }],
  realPhotos: 1,
  count: 1,
  people: 8,
  pinned: false,
  pinOrder: 0,
  explicit: "auto",
  shown: true,
  ...over,
});

const plazaOf = (over: Partial<Plaza> = {}): Plaza => ({
  loaded: true,
  city: { id: CITY, name: "ZuChiangMai", count: 3, eventsTotal: 1, worksTotal: 1 },
  config: DEFAULT_CONFIG,
  coming: [],
  events: [],
  residents: [],
  mine: false,
  hidden: [],
  ...over,
});

const slotOwner = { event: { city: CITY, event: ID }, sub: ID, phase: "after", role: "curator", from: `/events/${ID}` } as const;

interface Drawn {
  readonly shows: [string, boolean][];
  readonly pins: [string, boolean][];
  readonly toasts: [string, boolean][];
}

function draw(
  plaza: Plaza,
  owner: { surface?: "prepare" | "recap"; city?: string; closed?: boolean; write?: "throw" | "refuse" } = {},
): Drawn {
  const drawn: Drawn = { shows: [], pins: [], toasts: [] };
  const answer = async <T,>(
    data: T,
  ): Promise<
    | { readonly ok: true; readonly data: T }
    | {
        readonly ok: false;
        readonly error: { readonly code: "forbidden"; readonly retryable: false; readonly messageKey: string; readonly nextStep: string };
      }
  > => {
    if (owner.write === "throw") throw new Error("store down");
    if (owner.write === "refuse") {
      return { ok: false, error: { code: "forbidden", retryable: false, messageKey: "Not saved.", nextStep: "Retry." } };
    }
    return { ok: true, data };
  };
  const source = cell(plaza);
  const kit = standardKit({
    toast: (text, bad) => void drawn.toasts.push([text, bad === true]),
    useCity: hookOf({
      did: owner.city ?? CITY,
      name: "ZuChiangMai",
      loaded: true,
      resident: true,
      roles: [],
      ...(owner.closed ? { closed: NOW } : {}),
    }),
  });
  box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  act(() =>
    root?.render(
      <EventShowcase
        {...kit}
        {...slotOwner}
        surface={owner.surface ?? "prepare"}
        usePlaza={hookOf(source)}
        useNow={hookOf(cell(NOW))}
        show={async (id, on, hideSeries) => {
          drawn.shows.push([id, on]);
          return answer({ id, code: id, on, hideSeries: hideSeries === true });
        }}
        pin={async (id, on) => {
          drawn.pins.push([id, on]);
          return answer({ id, code: id, pinned: on });
        }}
        movePin={async (id, dir) => ({ ok: true, data: { id, code: id, direction: dir < 0 ? "up" : "down" } })}
        configure={async (patch) => ({ ok: true, data: { config: { ...DEFAULT_CONFIG, ...patch } } })}
        onEscape={() => () => undefined}
        t={domain("plaza")}
      />,
    ),
  );
  return drawn;
}

const row = (): HTMLElement | null => box.querySelector(".pz-promote");
const labels = (): string[] => [...box.querySelectorAll("button")].map((b) => b.textContent ?? "");
const press = async (text: string): Promise<void> => {
  const b = [...box.querySelectorAll("button")].find((x) => x.textContent === text);
  await act(async () => b?.click());
};

describe("城邦广场 in the 宣发与分享 sheet", () => {
  test("pinned: says so and why; a curator may take the pin off", async () => {
    const drawn = draw(plazaOf({ mine: true, events: [shown({ pinned: true, pinOrder: 1, explicit: "shown" })] }));
    expect(row()?.querySelector(".pz-tag")?.textContent).toBe("已置顶");
    expect(row()?.textContent).toContain("策展人置顶在广场头条");
    expect(labels()).toEqual(["取消置顶"]);
    await press("取消置顶");
    expect(drawn.pins).toEqual([[ID, false]]);
  });

  test("shown by a curator, by a rule, or picked on its own, each with its reason", () => {
    draw(plazaOf({ events: [shown({ explicit: "shown" })] }));
    expect(row()?.textContent).toContain("广场展示中");
    expect(row()?.textContent).toContain("策展人选中");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ events: [shown({ ruleId: "longevity" })] }));
    expect(row()?.textContent).toContain("自动挑选：符合「Longevity」");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ events: [shown()] }));
    expect(row()?.textContent).toContain("自动挑选：本场有现场照片或资料");
  });

  test("the host reads it and gets no actions; a curator gets the existing ones", async () => {
    draw(plazaOf({ events: [shown()] }));
    expect(labels()).toEqual([]);
    act(() => root?.unmount());
    root = undefined;
    const drawn = draw(plazaOf({ mine: true, events: [shown()] }));
    expect(labels()).toEqual(["置顶", "从广场隐藏"]);
    await press("从广场隐藏");
    expect(drawn.shows).toEqual([[ID, false]]);
  });

  test("hidden by itself or by its series, and a curator may bring it back", async () => {
    draw(plazaOf({ hidden: [{ id: ID, series: true }] }));
    expect(row()?.querySelector(".pz-tag")?.textContent).toBe("已隐藏");
    expect(row()?.textContent).toContain("策展人隐藏了这个系列");
    act(() => root?.unmount());
    root = undefined;
    const drawn = draw(plazaOf({ mine: true, events: [shown({ explicit: "hidden", shown: false })] }));
    expect(row()?.textContent).toContain("策展人从广场隐藏了这一场");
    await press("恢复展示");
    expect(drawn.shows).toEqual([[ID, true]]);
  });

  test("a curator's write that fails or is refused says so and gives the buttons back", async () => {
    const thrown = draw(plazaOf({ mine: true, events: [shown()] }), { write: "throw" });
    await press("置顶");
    expect(thrown.pins).toEqual([[ID, true]]);
    expect(thrown.toasts).toEqual([["没有保存，请再试一次", true]]);
    expect([...box.querySelectorAll("button")].every((b) => !b.disabled)).toBe(true);
    act(() => root?.unmount());
    root = undefined;
    const refused = draw(plazaOf({ mine: true, events: [shown()] }), { write: "refuse" });
    await press("从广场隐藏");
    expect(refused.shows).toEqual([[ID, false]]);
    expect(refused.toasts).toEqual([["没有保存，请再试一次", true]]);
    expect([...box.querySelectorAll("button")].every((b) => !b.disabled)).toBe(true);
  });

  test("with pictures but not picked, in manual mode, coming soon, or not there at all", () => {
    draw(plazaOf({ events: [shown({ shown: false })] }));
    expect(row()?.textContent).toContain("这次自动挑选没有选中");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ config: { ...DEFAULT_CONFIG, mode: "manual" }, events: [shown({ shown: false })] }));
    expect(row()?.textContent).toContain("广场为手动挑选，等策展人选中");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ coming: [{ ...base, start: NOW + 24 * HOUR, end: NOW + 26 * HOUR }] }));
    expect(row()?.querySelector(".pz-tag")?.textContent).toBe("近期日程");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf());
    expect(row()?.querySelector(".pz-tag")?.textContent).toBe("未展示");
    expect(row()?.textContent).toContain("公开且通过审核的活动会出现在广场的近期日程");
  });

  test("nothing outside the sheet, for another city, before the first reading, or in a closed city's actions", () => {
    draw(plazaOf({ events: [shown()] }), { surface: "recap" });
    expect(box.innerHTML).toBe("");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ events: [shown()] }), { city: "did:zu:else" });
    expect(box.innerHTML).toBe("");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ loaded: false, events: [shown()] }));
    expect(box.innerHTML).toBe("");
    act(() => root?.unmount());
    root = undefined;
    draw(plazaOf({ mine: true, events: [shown()] }), { closed: true });
    expect(row()).not.toBeNull();
    expect(labels()).toEqual([]);
  });
});

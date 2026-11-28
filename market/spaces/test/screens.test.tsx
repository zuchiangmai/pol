// @vitest-environment happy-dom
//
// HTML snapshot checks for `@pol-market/spaces` screens (`schedule`, `list`,
// `mine`, `review`, `empty`, `opening`).

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cell } from "@pol/app-kit";
import { domain } from "@pol/locale/words";
import type { CityNow } from "@pol/ui";
import { hookOf, standardKit } from "@pol/ui/testing";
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
        reviewHold={async () => {}}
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

for (const [name, draw] of Object.entries(SCREENS)) {
  test(`空间's screen ${name} matches snapshot`, async () => {
    const p = join(import.meta.dirname, "screens", `${name}.html`);
    const got = await draw();
    if (process.env.KEEP_SCREENS) writeFileSync(p, got);
    expect(got).toBe(readFileSync(p, "utf8"));
  });
}

test("in a closed city the bookings stay and nothing writes: no booking, cancelling, reviewing or editing; one due after the closing day reads 未举行; reopened, the entries are back", async () => {
  const t = domain("spaces");
  // Closed the day before the fixture's today: every hold today and later was not held.
  const open: CityNow = { did: data.CITY.id, name: data.CITY.name, loaded: true, resident: true, roles: ["coordinator"] };
  const city = cell<CityNow>({ ...open, closed: data.FROM - 3_600_000 });
  const [, mine] = data.HOLDS;
  if (!mine) throw new Error("the fixture has the person's own booking");
  // One the person had on the closing day itself: it shows as it was.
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
      reviewHold={async () => {}}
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

  // Opened again: the same page, not drawn anew, shows them again.
  act(() => city.set(open));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).toContain(t("取消该时段"));
  expect(document.body.querySelector('[role="dialog"]')?.textContent).not.toContain(t("这座城已关闭，不能再更改预订。"));
  expect(box.querySelector(".sp-cell")).not.toBeNull();
  expect(buttons()).toContain(t("预订时段"));
  act(() => root.unmount());
});

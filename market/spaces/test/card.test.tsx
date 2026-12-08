// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, test, vi } from "vitest";
import { activeRoomRows, openWindowsToday, SpacesCard, SpacesQuick, type SpacesQuickBookInput, venueCodeOf } from "../src/client/card.tsx";
import * as client from "../src/client/index.ts";
import { spacesCommands } from "../src/commands.ts";
import type { CityHold, CitySpace, SpacesBoard, SpacesModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const DAY = Date.UTC(2026, 11, 7);
const NOW = DAY + 13 * 3_600_000;

function makeSpace(id: string, name: string, place: string, over: Partial<CitySpace> = {}): CitySpace {
  return {
    id,
    name,
    place,
    kind: "room",
    cap: 12,
    hours: "09:00–22:00",
    rule: "direct",
    about: "4K Screen · Whiteboard",
    order: 0,
    by: "did:zu:ada",
    at: DAY,
    pending: false,
    ...over,
  };
}

function makeHold(id: string, space: string, startHour: number, endHour: number, standing: CityHold["standing"] = "ok"): CityHold {
  return {
    id,
    key: id,
    space,
    start: DAY + startHour * 3_600_000,
    end: DAY + endHour * 3_600_000,
    tz: "UTC",
    title: "Session",
    by: "did:zu:bob",
    at: DAY,
    standing,
    why: "",
    reviewBy: "",
    reviewAt: 0,
    from: "",
    ref: "",
    eventHold: false,
    pending: false,
  };
}

const SPACES: readonly CitySpace[] = [
  makeSpace("sp-teak", "2F Teak Workshop", "Commons 2F", { cap: 18, order: 0 }),
  makeSpace("sp-study", "Reading Study A", "Library 3F", { cap: 10, order: 1 }),
  makeSpace("sp-booth", "Podcast Booth", "Commons 1F", { cap: 4, order: 2, rule: "review" }),
  makeSpace("sp-lab", "Hardware Lab", "Longevity 1F", { cap: 16, order: 3 }),
  makeSpace("sp-extra", "Garden Pavilion", "Commons Yard", { cap: 24, order: 4, rule: "open" }),
];

const HOLDS: readonly CityHold[] = [
  makeHold("h1", "sp-teak", 14, 16, "ok"),
  makeHold("h2", "sp-teak", 16, 17, "wait"),
  makeHold("h3", "sp-study", 18, 20, "no"),
];

function boardOf(over: Partial<SpacesBoard> = {}): SpacesBoard {
  return {
    loaded: true,
    city: { id: "did:zu:city", name: "ZuChiangMai" },
    me: "did:zu:ada",
    canManage: false,
    now: NOW,
    zone: 0,
    todayFrom: DAY,
    todayTo: DAY + 86_400_000,
    spaces: SPACES,
    holds: HOLDS,
    ...over,
  };
}

let reactRoot: Root | undefined;
let cordisRoot: Context | undefined;

afterEach(async () => {
  if (reactRoot) act(() => reactRoot?.unmount());
  reactRoot = undefined;
  if (cordisRoot) await cordisRoot.fiber.dispose();
  cordisRoot = undefined;
  document.body.replaceChildren();
});

test("derives venue codes, filters out past and approved/pending holds, and caps bookable spaces to 4", () => {
  expect(venueCodeOf(SPACES[0] as CitySpace)).toBe("CMN");
  expect(venueCodeOf(SPACES[1] as CitySpace)).toBe("LIB");
  expect(venueCodeOf(SPACES[3] as CitySpace)).toBe("LNG");

  const board = boardOf();
  const teakSlots = openWindowsToday(board, "sp-teak").map((w) => w.label);
  expect(teakSlots).toEqual(["18:00–20:00", "20:00–22:00"]);

  const studySlots = openWindowsToday(board, "sp-study").map((w) => w.label);
  expect(studySlots).toEqual(["14:00–16:00", "16:00–18:00", "18:00–20:00", "20:00–22:00"]);

  const rows = activeRoomRows(board, 4);
  expect(rows.map((r) => r.space.id)).toEqual(["sp-teak", "sp-study", "sp-booth", "sp-lab"]);
});

test("renders SpacesCard header strip, venue codes, and next 1–2 open 2-hour windows, plus SpacesQuick instant booking", async () => {
  await applyLanguages(["en"]);
  const board = boardOf();
  const box = document.createElement("div");
  document.body.append(box);
  reactRoot = createRoot(box);
  act(() =>
    reactRoot?.render(
      <SpacesCard
        {...standardKit()}
        size="large"
        mark={{ icon: "p-tholos", ground: "p-tholos" }}
        name="Spaces & Rooms"
        useBoard={hookOf(board)}
        t={domain("spaces")}
      />,
    ),
  );

  expect(box.querySelector(".sp-w-arch-title")?.textContent).toBe("5 spaces");
  expect(box.querySelector(".sp-w-arch-codes")?.textContent).toContain("CMN");
  expect(box.querySelectorAll(".sp-w-row").length).toBe(4);
  const firstRowSlots = [...(box.querySelectorAll(".sp-w-row")[0]?.querySelectorAll(".sp-w-slot") ?? [])].map((el) => el.textContent);
  expect(firstRowSlots).toEqual(["18:00–20:00", "20:00–22:00"]);

  const booked: SpacesQuickBookInput[] = [];
  const visited: string[] = [];
  const quickBox = document.createElement("div");
  document.body.append(quickBox);
  act(() => reactRoot?.unmount());
  reactRoot = createRoot(quickBox);
  act(() =>
    reactRoot?.render(
      <SpacesQuick
        key="signed-in-teak"
        {...standardKit()}
        mark={{ icon: "p-tholos", ground: "p-tholos" }}
        name="Spaces & Rooms"
        close={() => {}}
        go={(href) => visited.push(href)}
        useBoard={hookOf(board)}
        book={async (input) => {
          booked.push(input);
          return "hold-1";
        }}
        t={domain("spaces")}
      />,
    ),
  );

  const purposeBtns = [...quickBox.querySelectorAll("button")];
  const recordingBtn = purposeBtns.find((b) => b.textContent === "Recording");
  await act(async () => recordingBtn?.click());

  const bookBtn = [...quickBox.querySelectorAll("button")].find((b) => b.textContent === "Book Slot");
  expect(bookBtn).toBeDefined();
  await act(async () => bookBtn?.click());

  expect(booked).toEqual([
    {
      space: "sp-teak",
      start: DAY + 18 * 3_600_000,
      end: DAY + 20 * 3_600_000,
      title: "Recording",
    },
  ]);

  act(() =>
    reactRoot?.render(
      <SpacesQuick
        key="guest-study"
        {...standardKit()}
        mark={{ icon: "p-tholos", ground: "p-tholos" }}
        name="Spaces & Rooms"
        item="sp-study|16:00–18:00"
        close={() => {}}
        go={(href) => visited.push(href)}
        useBoard={hookOf({ ...board, me: "" })}
        book={async () => "hold-2"}
        t={domain("spaces")}
      />,
    ),
  );
  expect(quickBox.querySelector(".sp-q-title")?.textContent).toBe("Reading Study A");
  const signInBtn = [...quickBox.querySelectorAll("button")].find((b) => b.textContent === "Sign In");
  await act(async () => signInBtn?.click());
  expect(visited).toEqual(["/spaces"]);
});

test("registers spaces/today in both desk.widget and desk.quick and tears down on dispose", async () => {
  await applyLanguages(["zh-Hans"]);
  cordisRoot = new Context();
  await cordisRoot.use(ViewService);
  await cordisRoot.use(renderer);
  await cordisRoot.use(locale);
  await framed(cordisRoot);
  await cordisRoot.use(client);

  const board = boardOf();
  const model: SpacesModel = {
    sources: { board: cell(board) },
    commands: spacesCommands({
      readBoard: async () => board,
      saveSpace: async () => "sp-teak",
      removeSpace: async () => {},
      book: async () => "h9",
      cancelHold: async () => {},
      reviewHold: async () => ({ ok: true, data: undefined }),
      uploadPhoto: async () => {
        throw new Error("Photo storage isn’t available on this device.");
      },
      venueQrToken: async () => "",
      checkInHold: async () => {},
      saveBadge: async () => "",
      grantBadge: async () => {},
      revokeBadge: async () => {},
    }),
    tile: cell({}),
  };

  cordisRoot.slots.register(
    {
      name: "main",
      key: "Desk",
      children: {
        "desk.widget": { kind: "list", scope: "root" },
        "desk.quick": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    ({ renderSlot }) => {
      void renderSlot;
      return null;
    },
  );

  const app = cordisRoot.use(guarded({ apply: (c: Context) => void c.provide("model.spaces", model) }, "spaces"));
  await app;

  await vi.waitFor(() => {
    const entries = cordisRoot?.slots.entriesOfSlot("desk.widget") ?? [];
    expect(entries.map((e) => e.options.id)).toEqual(["spaces/today"]);
  });

  const [widgetEntry] = cordisRoot.slots.entriesOfSlot("desk.widget");
  const label = typeof widgetEntry?.options.label === "function" ? widgetEntry.options.label() : widgetEntry?.options.label;
  const face = widgetEntry?.inject?.() as { widget?: { shape: string; shapes?: string[]; page?: string } };
  expect(label).toBe("空间与书房");
  expect(face.widget?.shape).toBe("large");
  expect(face.widget?.shapes).toEqual(["medium"]);
  expect(face.widget?.page).toBe("city");
  expect(cordisRoot.slots.entriesOfSlot("desk.quick").map((e) => e.options.id)).toEqual(["spaces/today"]);

  await app.dispose();
  await vi.waitFor(() => expect(cordisRoot?.slots.entriesOfSlot("desk.widget")).toEqual([]));
  expect(cordisRoot.slots.entriesOfSlot("desk.quick")).toEqual([]);
});

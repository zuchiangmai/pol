// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { applyLanguages } from "@pol/locale/words";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Deck } from "../src/client/lib/deck.ts";
import { idOf } from "../src/fold.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const { click, page, settle, unmount } = await import("./screens/draw.tsx");

beforeEach(async () => {
  await applyLanguages(["zh-Hans"]);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(data.NOW);
});

afterEach(async () => {
  await unmount();
  vi.useRealTimers();
  document.body.replaceChildren();
});

const deckOf = (count: number): Deck => ({
  kind: "pdf",
  count,
  ratio: () => 1.4,
  draw: () => {},
  text: async () => "",
  cover: async () => null,
  close: () => {},
});
const zoomSheet = (): HTMLElement | null => document.querySelector<HTMLElement>(".ui-sheet.ar-zoom");

test("a picture in the drawer opens full screen with its download, and closing it goes back to the drawer", async () => {
  const box = await page(`c/${data.EVENT}/b/${data.PHOTO}`);
  expect(box.querySelector(".ar-bview.zoomable img")).not.toBeNull();
  expect(box.querySelector(".ar-zoom-in")?.textContent).toBe("放大查看");
  expect(zoomSheet()).toBeNull();
  await act(async () => click(box, ".ar-zoom-in"));
  await settle();
  const sheet = zoomSheet();
  expect(sheet?.querySelector(".ui-sheet-title")?.textContent).toBe("合影");
  expect(sheet?.querySelector(".ar-zoom-body img")).not.toBeNull();
  expect(sheet?.querySelector(".ar-zoom-dl")?.getAttribute("download")).toBe("合影.jpg");
  await act(async () => click(document.body, ".ar-zoom .ui-sheet-close"));
  await settle();
  expect(zoomSheet()).toBeNull();
  expect(box.querySelector(".ar-bpage.k-image")).not.toBeNull();
});

test("a document shows its first page in the drawer with how many there are, and every page full screen", async () => {
  const box = await page(`c/${data.EVENT}/b/${data.DOC}`, {}, undefined, [], { openDeck: async () => deckOf(3) });
  await settle();
  expect(box.querySelectorAll(".ar-bview .ar-dslide")).toHaveLength(1);
  expect(box.querySelector(".ar-fpages")?.textContent).toBe("共 3 页");
  expect(box.querySelector(".ar-btns a[download]")?.getAttribute("download")).toBe("slides.pdf");
  await act(async () => click(box, ".ar-zoom-in"));
  await settle();
  expect(zoomSheet()?.querySelectorAll(".ar-zoom-body .ar-dslide")).toHaveLength(3);
  expect(zoomSheet()?.querySelector(".ar-zoom-dl")?.getAttribute("download")).toBe("slides.pdf");
});

test("text and links are read in place: nothing to zoom, and a copy of their words or address", async () => {
  const asked: unknown[][] = [];
  const link = await page(`c/${data.EVENT}/b/${data.LINK}`, {}, undefined, asked);
  expect(link.querySelector(".ar-zoom-in")).toBeNull();
  await act(async () => click(link, ".ar-btns > .btn:first-child"));
  await settle();
  expect(asked.at(-1)).toEqual(["copy", "https://example.org/opening-night"]);
  await unmount();
  const text = await page(`c/${data.EVENT}/b/${data.TEXT}`);
  expect(text.querySelector(".ar-zoom-in")).toBeNull();
  expect(text.querySelector(".ar-btns > .btn:first-child")?.textContent).toBe("复制文字");
});

test("offline, a picture just added shows, opens full screen and its link is copied, all from the device", async () => {
  const CITY = "did:zu:city";
  const HOST = "did:zu:host";
  const ADA = "did:zu:ada";
  const COORD = "did:zu:coord";
  const device = start(archive, { me: ADA, residents: [HOST, ADA, COORD], now: data.NOW });
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "e1",
    to: CITY,
    at: data.NOW - 100_000_000,
    body: { title: "开幕夜", start: data.NOW - 86_400_000, end: data.NOW + 86_400_000, place: "广场", about: "" },
  });
  device.seed(COORD, { type: "ev/review", key: `${HOST}~e1`, to: CITY, at: data.NOW - 99_000_000, body: { ok: true } });
  device.seed(HOST, {
    type: "ev/capability",
    key: `${HOST}~e1~archive`,
    to: CITY,
    at: data.NOW - 98_500_000,
    body: { event: `${HOST}~e1`, capability: "archive", enabled: true },
  });
  const api = device.model<ArchiveModel>("archive");
  device.online(true);
  await device.settle();
  device.online(false);
  const event = idOf(`${HOST}~e1`);
  const id = await api.addItem(event, {
    kind: "image",
    title: "现场",
    picture: { bytes: new Uint8Array([137, 80, 78, 71, 1, 2, 3]), type: "image/png", w: 4, h: 3 },
  });
  const world = api.sources.archive.getSnapshot();
  expect(world.blocks.get(id)?.pending).toBe(true);
  const asked: unknown[][] = [];
  const box = await page(`c/${event}/b/${id}`, {}, undefined, asked, {
    useArchive: hookOf(cell(world)),
    useFile: (cid: string) => (cid && device.files.has(cid) ? `blob:${cid}` : undefined),
  });
  expect(box.querySelector(".ar-bview img")?.getAttribute("src")).toMatch(/^blob:/);
  await act(async () => click(box, ".ar-zoom-in"));
  await settle();
  expect(zoomSheet()?.querySelector(".ar-zoom-body img")?.getAttribute("src")).toMatch(/^blob:/);
  await act(async () => click(document.body, ".ar-zoom .ui-sheet-close"));
  await settle();
  const copyLink = [...box.querySelectorAll<HTMLElement>(".ar-btns > .btn")].find((x) => x.textContent === "复制链接");
  await act(async () => copyLink?.click());
  await settle();
  expect(asked.at(-1)).toEqual(["copy", `https://city.test/archive/b/${id.slice(0, 10)}`]);
});

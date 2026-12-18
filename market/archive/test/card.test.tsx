// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { Names } from "../src/client/store.ts";
import type { Archive, Block } from "../src/model.ts";
import { archiveOf } from "./screens/archive.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"])));

const { ArchiveCard, kindWord, latestShared, sharedToday, shortTitle, topicOf, topicOptions, whoOf, WHOLE_CITY } = await import(
  "../src/client/card.tsx"
);

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const HOUR = 3_600_000;
const NOW = new Date(2026, 10, 18, 15, 0).getTime();
const NAMES: Names = { of: data.nameOf };
const MARK = { icon: "p-shelves", ground: "p-shelves" };
const t = domain("archive");

function world(): Archive {
  const w = archiveOf({ community: true });
  const moved: Readonly<Record<string, number>> = {
    [data.LOOSE]: NOW - HOUR,
    [data.MINUTES]: NOW - 14 * HOUR,
    [data.TEXT]: NOW - 16 * HOUR,
  };
  const blocks = new Map(
    [...w.blocks].map(([id, b]): [string, Block] => [id, { ...b, at: moved[id] ?? NOW - 40 * HOUR - (data.NOW - b.at) }]),
  );
  return { ...w, blocks };
}

beforeAll(async () => {
  await applyLanguages(["en"]);
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
});

function draw(w: Archive, choice?: string): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  const kit = standardKit({ useFile: (cid: string) => (cid ? `blob:${cid}` : undefined) });
  act(() =>
    root?.render(
      <ArchiveCard
        {...kit}
        size="medium"
        {...(choice !== undefined ? { choice } : {})}
        mark={MARK}
        name="Latest Shared"
        useArchive={hookOf(cell(w))}
        useNames={hookOf(cell(NAMES))}
        useNow={hookOf(cell(NOW))}
        t={t}
      />,
    ),
  );
  return box;
}

const texts = (box: ParentNode, selector: string): (string | null)[] => [...box.querySelectorAll(selector)].map((x) => x.textContent);

test("the strip picks the city's items open to everyone, the newest first: none hidden or private", () => {
  const w = archiveOf({});
  expect(latestShared(w).map((x) => x.b.id)).toEqual([
    data.LOOSE,
    data.MINUTES,
    data.TEXT,
    data.LINK,
    data.PHOTO,
    data.DOC,
    data.AUDIO,
    data.KEPT,
  ]);
  expect(latestShared(w, 2).map((x) => x.b.id)).toEqual([data.LOOSE, data.MINUTES]);
  expect(latestShared(w).map((x) => x.chan?.id)).toEqual([
    undefined,
    data.EVENT,
    data.EVENT,
    data.EVENT,
    data.EVENT,
    data.EVENT,
    data.EVENT,
    data.TOPIC,
  ]);
  expect(latestShared(archiveOf({ empty: true }))).toEqual([]);
});

test("today's count takes the items shared since this device's midnight", () => {
  expect(sharedToday(world(), NOW)).toBe(2);
  expect(sharedToday(world(), NOW + 24 * HOUR)).toBe(0);
});

test("an item says its kind in a word, a short title and only explicitly credited creators", () => {
  const w = archiveOf({});
  const at = (id: string): Block => w.blocks.get(id) as Block;
  const event = w.chans.get(data.EVENT);
  expect([data.LINK, data.TEXT, data.AUDIO, data.DOC, data.PHOTO].map((id) => kindWord(at(id), t))).toEqual([
    "Link",
    "Text",
    "Audio",
    "Files",
    "Photo",
  ]);
  expect(kindWord({ ...at(data.DOC), kind: "deck" }, t)).toBe("Replay");
  expect(kindWord({ ...at(data.TEXT), kind: "recap" }, t)).toBe("Recap");
  expect(kindWord({ ...at(data.TEXT), kind: "article" }, t)).toBe("Article");
  expect(shortTitle(at(data.AUDIO), event, t)).toBe("Full recording");
  expect(shortTitle(at(data.LINK), event, t)).toBe("开幕回顾");
  expect(shortTitle({ ...at(data.TEXT), title: "" }, event, t)).toBe("会议笔记 第一段讲身份。 第二段讲迁移。");
  expect(whoOf(at(data.LINK), w)).toBe("");
  expect(whoOf({ ...at(data.LINK), sharer: { who: "外来的人" } }, w)).toBe("");
  expect(whoOf({ ...at(data.LINK), creator: [{ name: "Studio" }, { name: "Writer" }] }, w)).toBe("Studio, Writer");
});

test("the widget draws its head with today's count and the way to the archive, photos as pictures and the rest as tinted boxes", () => {
  const box = draw(world());
  expect(box.querySelector(".dc-head-title")?.textContent).toBe("Latest Shared");
  expect(box.querySelector(".dc-head-name")?.getAttribute("href")).toBe("/archive");
  expect(box.querySelector(".dc-head-aside span")?.textContent).toBe("2 today");
  expect(box.querySelector(".arc-w-all")?.getAttribute("href")).toBe("/archive");
  const hrefs = [...box.querySelectorAll(".arc-w-item")].map((a) => a.getAttribute("href") ?? "");
  expect(hrefs).toHaveLength(8);
  expect(hrefs[0]).toMatch(/^\/archive\/b\//);
  expect(hrefs.slice(1, 7).every((h) => /^\/archive\/c\/[^/]+\/b\//.test(h))).toBe(true);
  expect([...box.querySelectorAll("img.arc-w-pic")].map((img) => img.getAttribute("src"))).toEqual(["blob:bafy-board", "blob:bafy-photo"]);
  expect(texts(box, ".arc-w-kind")).toEqual(["Recap", "Text", "Link", "Files", "Audio", "Link"]);
  expect(texts(box, ".arc-w-text")).toContain("Full recording");
  expect(texts(box, ".arc-w-meta").slice(0, 2)).toEqual(["小明", "小明 · 城邦夜谈：身份怎么带走"]);
});

test("编辑小组件 offers the whole city first, then each collection of the city with items open to everyone, with how many", () => {
  const say = (s: string, values?: Readonly<Record<string, number>>): string => s.replace("{n}", String(values?.n ?? ""));
  expect(topicOptions(archiveOf({}), say).map((one) => one.value)).toEqual([WHOLE_CITY]);
  expect(topicOptions(archiveOf({ community: true }), say)).toEqual([
    { value: WHOLE_CITY, label: "Whole City", note: "Everything shared in the city" },
    { value: data.TOPIC, label: "城史", note: "1 items" },
  ]);
  expect(topicOptions(archiveOf({ empty: true }), say).map((one) => one.value)).toEqual([WHOLE_CITY]);
  const w = archiveOf({ community: true });
  expect(topicOf(w, data.TOPIC)?.id).toBe(data.TOPIC);
  expect(topicOf(w, data.EVENT)).toBeUndefined();
  expect(topicOf(w, WHOLE_CITY)).toBeUndefined();
  expect(topicOf(w, "gone")).toBeUndefined();
  const topic = topicOf(w, data.TOPIC);
  expect(latestShared(w, 12, topic).map((x) => x.b.id)).toEqual([data.KEPT]);
});

test("set to a collection, the widget shows the newest in it under its title and leads to it; set to one gone, the whole city", () => {
  const box = draw(world(), data.TOPIC);
  expect(box.querySelector(".dc-head-title")?.textContent).toBe("城史");
  const to = box.querySelector(".dc-head-name")?.getAttribute("href");
  expect(to).toMatch(/^\/archive\/c\//);
  expect(box.querySelector(".arc-w-all")?.getAttribute("href")).toBe(to);
  expect(box.querySelectorAll(".arc-w-item")).toHaveLength(1);
  act(() => root?.unmount());
  root = undefined;
  document.body.replaceChildren();

  const gone = draw(world(), "gone");
  expect(gone.querySelector(".dc-head-title")?.textContent).toBe("Latest Shared");
  expect(gone.querySelectorAll(".arc-w-item")).toHaveLength(8);
});

test("with nothing shared the widget says so, and names no count for today", () => {
  const box = draw(archiveOf({ empty: true }));
  expect(box.querySelector(".arc-w-none")?.textContent).toBe("Nothing shared yet");
  expect(box.querySelector(".arc-w-item")).toBeNull();
  expect(box.querySelector(".dc-head-aside span")).toBeNull();
  expect(box.querySelector(".arc-w-all")).not.toBeNull();
});

test("the recording preview uses published languages and never guesses the transcript language from the first words", async () => {
  const { tracksOf } = await import("../src/client/card.tsx");
  const audio = world().blocks.get(data.AUDIO);
  if (!audio) throw new Error("Missing recording");
  const tape = {
    ...data.TAPE,
    tr: "",
    trText: [],
    segs: [{ t: 0, d: 1000, sp: "", text: "大家好 um well hello" }],
    langs: new Map([
      ["zh-Hans", new Map([[0, { text: "大家好。", of: "" }]])],
      ["en", new Map([[0, { text: "Welcome.", of: "" }]])],
    ]),
  };
  expect(tracksOf(audio, tape).map((track) => track.lines[0]?.text)).toEqual(["Welcome.", "大家好。"]);
  const partialEnTape = {
    ...tape,
    segs: [
      { t: 0, d: 1000, sp: "", text: "Posture shapes the spine." },
      { t: 2000, d: 1000, sp: "", text: "大家能听到吗？" },
    ],
    langs: new Map([
      ["en", new Map([[2000, { text: "Can you hear me?", of: "大家能听到吗？" }]])],
      [
        "zh-Hans",
        new Map([
          [0, { text: "体态塑造脊柱。", of: "Posture shapes the spine." }],
          [2000, { text: "大家能听到吗？", of: "大家能听到吗？" }],
        ]),
      ],
    ]),
  };
  expect(tracksOf(audio, partialEnTape).map((track) => track.code)).toEqual(["zh-Hans", "en"]);
  expect(tracksOf(audio, { ...tape, langs: new Map() })).toEqual([]);
});

test.each(["card", "quick"])("the recording %s loads text once per revision even with a metadata-only tape", async (surface) => {
  const { ArchiveRecordingsCard } = await import("../src/client/card.tsx");
  const { ArchiveRecordingsQuick } = await import("../src/client/quick.tsx");
  const w = world();
  const withTape = (revision: string, loaded = false): Archive => ({
    ...w,
    tapes: new Map([[data.TAPE.id, { ...data.TAPE, revision, segs: loaded ? data.TAPE.segs : [] }]]),
  });
  const state = cell(withTape("first"));
  const loadTapes = vi.fn(async () => undefined);
  const props = {
    ...standardKit({ useFile: () => undefined }),
    mark: MARK,
    name: "Recordings",
    useArchive: hookOf(state),
    useNames: hookOf(cell(NAMES)),
    useNow: hookOf(cell(NOW)),
    loadTapes,
    t,
  };
  const box = document.createElement("div");
  document.body.append(box);
  root = createRoot(box);
  await act(async () =>
    root?.render(
      surface === "card" ? (
        <ArchiveRecordingsCard {...props} size="medium" />
      ) : (
        <ArchiveRecordingsQuick {...props} close={vi.fn()} go={vi.fn()} />
      ),
    ),
  );
  expect(loadTapes).toHaveBeenCalledWith([data.TAPE.id]);
  await act(async () => state.set(withTape("first", true)));
  expect(loadTapes).toHaveBeenCalledTimes(1);
  await act(async () => state.set(withTape("translation", true)));
  expect(loadTapes).toHaveBeenCalledTimes(2);
  await act(async () => state.set(withTape("translation", true)));
  expect(loadTapes).toHaveBeenCalledTimes(2);
});

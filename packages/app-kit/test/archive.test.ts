import type { CityView } from "@pol/device";
import { expect, test } from "vitest";
import {
  type AppServices,
  archiveArticlesFromHeld,
  archiveDecksFromHeld,
  archiveFilesFromHeld,
  archiveFromHeld,
  readArchive,
} from "../src/index.ts";

const CITY = "did:zu:city";
const AUTHOR = "did:zu:author";
const COORDINATOR = "did:zu:coordinator";
const RESIDENT = "did:zu:resident";

const city: CityView = {
  did: CITY,
  label: "测试城",
  me: RESIDENT,
  resident: true,
  roles: [],
  residents: [AUTHOR, COORDINATOR, RESIDENT],
  holders: { coordinator: [COORDINATOR], curator: [], inviter: [] },
  loaded: true,
};

interface Row {
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly body: Record<string, unknown>;
}

function storeOf(rows: readonly Row[]): AppServices["store"] {
  const query = async (q: { type?: string }) =>
    rows
      .filter((row) => row.type === q.type)
      .map((row, i) => ({
        cid: { toString: () => `cid-${row.type}-${i}` },
        header: { type: row.type, by: row.by, key: row.key, at: 1000 + i, to: CITY },
        body: row.body,
        pending: false,
      }));
  return { query } as unknown as AppServices["store"];
}

const note = (key: string, more: Record<string, unknown> = {}): Row => ({
  type: "arc/item",
  by: AUTHOR,
  key,
  body: { kind: "note", title: key, ...more },
});
const mark = (by: string, item: string, to: string): Row => ({ type: "arc/mark", by, key: `${AUTHOR}~${item}`, body: { to } });

test("an item is read unless its author or a coordinator put it away", async () => {
  const read = await readArchive(
    storeOf([
      note("open"),
      note("hidden-by-author"),
      note("dropped-by-coordinator"),
      note("kept-to-author"),
      note("marked-by-a-resident"),
      note("opened-again"),
      note("private", { private: true }),
      mark(AUTHOR, "hidden-by-author", "hide"),
      mark(COORDINATOR, "dropped-by-coordinator", "drop"),
      mark(AUTHOR, "kept-to-author", "mine"),
      mark(RESIDENT, "marked-by-a-resident", "hide"),
      mark(AUTHOR, "opened-again", "open"),
    ]),
    city,
  );
  expect(read.map((item) => item.key).sort()).toEqual(["marked-by-a-resident", "open", "opened-again"]);
});

test("a coordinator cannot make another person's item theirs alone", async () => {
  const read = await readArchive(storeOf([note("a"), mark(COORDINATOR, "a", "mine")]), city);
  expect(read.map((item) => item.key)).toEqual(["a"]);
});

test("archive folds resolve sharer.by did:seat stand-ins once city.seatDids settles", async () => {
  const seatDid = "did:seat:visa-arc-1";
  const settledAuthor = "did:zu:settled-sharer";
  const settledCity: CityView = {
    ...city,
    residents: [...city.residents, settledAuthor],
    seatDids: { [seatDid]: settledAuthor },
  };
  const read = await readArchive(storeOf([note("shared-note", { sharer: { by: seatDid } })]), settledCity);
  expect(read[0]?.body.sharer?.by).toBe(settledAuthor);

  const held = [
    {
      cid: { toString: () => "cid-arc-item" },
      header: { type: "arc/item", by: AUTHOR, key: "i1", at: 1000, to: CITY },
      body: { kind: "note", title: "Seated Note", sharer: { by: seatDid } },
      pending: false,
    },
    {
      cid: { toString: () => "cid-arc-file" },
      header: { type: "arc/file", by: AUTHOR, key: "f1", at: 1001, to: CITY },
      body: { kind: "image", title: "Seated File", file: { cid: "bafy-f1", type: "image/png", size: 100 }, sharer: { by: seatDid } },
      pending: false,
    },
    {
      cid: { toString: () => "cid-arc-deck" },
      header: { type: "arc/deck", by: AUTHOR, key: "d1", at: 1002, to: CITY },
      body: {
        title: "Seated Deck",
        pages: 1,
        files: [{ cid: "bafy-d1", type: "image/png", size: 100 }],
        sharer: { by: seatDid },
      },
      pending: false,
    },
  ] as unknown as Parameters<typeof archiveFromHeld>[0];

  expect(archiveFromHeld(held, settledCity)[0]?.body.sharer?.by).toBe(settledAuthor);
  expect(archiveFilesFromHeld(held, settledCity)[0]?.body.sharer?.by).toBe(settledAuthor);
  expect(archiveDecksFromHeld(held, settledCity)[0]?.body.sharer?.by).toBe(settledAuthor);
});

test("archiveArticlesFromHeld drops orphan and deleted legacy deck: recaps while keeping standalone work: recaps independent", () => {
  const held = [
    {
      cid: { toString: () => "cid-deck-live" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-live", at: 1000, to: CITY },
      body: { title: "Live Deck", pages: 3, files: [{ cid: "bafy-live", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-deck-dropped" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-dropped", at: 1001, to: CITY },
      body: { title: "Dropped Deck", pages: 3, files: [{ cid: "bafy-drop", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-deck-hidden" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-hidden", at: 1002, to: CITY },
      body: { title: "Hidden Deck", pages: 3, files: [{ cid: "bafy-hide", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-deck-reopened-recap" },
      header: { type: "arc/deck", by: AUTHOR, key: "deck-hidden-recap-open", at: 1003, to: CITY },
      body: { title: "Hidden Deck With Open Recap", pages: 3, files: [{ cid: "bafy-hide-open", type: "application/pdf", size: 100 }] },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-live" },
      header: { type: "arc/article", by: RESIDENT, key: "art-live", at: 1010, to: CITY },
      body: { deck: `${AUTHOR}~deck-live`, lang: "en", file: "bafy-art-live", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-tombstoned" },
      header: { type: "arc/article", by: RESIDENT, key: "art-orphan", at: 1011, to: CITY },
      body: { deck: `${AUTHOR}~deck-tombstoned`, lang: "en", file: "bafy-art-orphan", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-dropped" },
      header: { type: "arc/article", by: RESIDENT, key: "art-dropped", at: 1012, to: CITY },
      body: { deck: `${AUTHOR}~deck-dropped`, lang: "en", file: "bafy-art-dropped", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-hidden" },
      header: { type: "arc/article", by: RESIDENT, key: "art-hidden", at: 1013, to: CITY },
      body: { deck: `${AUTHOR}~deck-hidden`, lang: "en", file: "bafy-art-hidden", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-hidden-open" },
      header: { type: "arc/article", by: RESIDENT, key: "art-hidden-open", at: 1014, to: CITY },
      body: { deck: `${AUTHOR}~deck-hidden-recap-open`, lang: "en", file: "bafy-art-hidden-open", size: 120 },
      pending: false,
    },
    {
      cid: { toString: () => "cid-art-work-indep" },
      header: { type: "arc/article", by: RESIDENT, key: "recap-standalone:en", at: 1015, to: CITY },
      body: {
        kind: "recap",
        work: "recap-standalone",
        deck: `${AUTHOR}~deck-dropped`,
        title: "Standalone Work Recap",
        lang: "en",
        file: "bafy-art-work",
        size: 200,
      },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-drop" },
      header: { type: "arc/mark", by: AUTHOR, key: `${AUTHOR}~deck-dropped`, at: 1020, to: CITY },
      body: { to: "drop" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-drop-old-open" },
      header: { type: "arc/mark", by: RESIDENT, key: `deck:${AUTHOR}~deck-dropped`, at: 1018, to: CITY },
      body: { to: "open" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-hide" },
      header: { type: "arc/mark", by: AUTHOR, key: `${AUTHOR}~deck-hidden`, at: 1021, to: CITY },
      body: { to: "hide" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-hide-2" },
      header: { type: "arc/mark", by: AUTHOR, key: `${AUTHOR}~deck-hidden-recap-open`, at: 1022, to: CITY },
      body: { to: "hide" },
      pending: false,
    },
    {
      cid: { toString: () => "cid-mark-open-recap" },
      header: { type: "arc/mark", by: AUTHOR, key: `deck:${AUTHOR}~deck-hidden-recap-open`, at: 1025, to: CITY },
      body: { to: "open" },
      pending: false,
    },
  ] as unknown as Parameters<typeof archiveArticlesFromHeld>[0];

  expect(
    archiveArticlesFromHeld(held, city)
      .map((a) => a.key)
      .sort(),
  ).toEqual(["art-hidden-open", "art-live", "recap-standalone:en"]);
});

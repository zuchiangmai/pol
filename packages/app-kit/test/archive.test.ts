import type { CityView } from "@pol/device";
import { expect, test } from "vitest";
import { type AppServices, archiveDecksFromHeld, archiveFilesFromHeld, archiveFromHeld, readArchive } from "../src/index.ts";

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

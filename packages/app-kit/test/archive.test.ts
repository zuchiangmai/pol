// The city's material as the pages of other apps read it (kinds/archive.ts
// readArchive): what 档案馆 put away, hid or keeps to its author is left out.

import type { CityView } from "@pol/device";
import { expect, test } from "vitest";
import { type AppServices, readArchive } from "../src/index.ts";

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

/** A store that answers a query by type from these rows. */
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

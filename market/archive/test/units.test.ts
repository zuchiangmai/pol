import { checkUnit, decodePathsSnapshot, encodePathsSnapshot } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { archiveUnit } from "../src/units.ts";
import { firstUploads, uploadedAt } from "../src/uploads.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";

const rec = (n: number, type: string, key: string, body: ValueMap, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by: ALICE,
      to,
      type,
      key,
      at: 1000 + n,
      prev: [],
      body: cid,
      pub: "",
      sig: new Uint8Array(),
    },
    body,
  };
};

test("archiveUnit is order-invariant and ignores unrelated records", () => {
  const unit = archiveUnit(CITY);
  const res = checkUnit(
    unit,
    [
      rec(1, "arc/channel", "c1", { title: "History", about: "", status: "open" }),
      rec(2, "arc/item", "i1", { kind: "note", title: "Note", text: "Hello" }),
      rec(3, "arc/connect", "k1", { chan: `${ALICE}~c1`, to: `${ALICE}~i1` }),
      rec(4, "arc/comment", "m1", { item: `${ALICE}~i1`, text: "Nice" }),
      rec(5, "ev/event", "e1", { title: "Opening", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(6, "tape/take", "t1", { event: `${ALICE}~e1`, title: "Opening", start: 2000 }),
      rec(9, "live/report", `${ALICE}~e1`, {
        event: `${ALICE}~e1`,
        title: "现场讨论",
        archivedAt: 3500,
        people: 12,
        says: 8,
        pack: { file: "bafkreipack", size: 128 },
      }),
      rec(10, "live/hide", `${ALICE}~q1`, {}),
      rec(11, "arc/auto", `${ALICE}~c1`, { events: [`${ALICE}~e1`], tags: ["longevity"] }),
      rec(12, "post/note", "n1", {
        text: "Sleep Week recap",
        segments: ["Sleep Week recap"],
        receipts: [{ platform: "x", id: "123", url: "https://x.com/alice/status/123", handle: "alice" }],
        event: `${ALICE}~e1`,
      }),
    ],
    [rec(7, "other/type", "x", { ok: true }), rec(8, "arc/channel", "c2", { title: "Other city" }, "did:zu:other")],
  );
  expect(res.channels).toHaveLength(1);
  expect(res.items).toHaveLength(1);
  expect(res.connects).toHaveLength(1);
  expect(res.comments).toHaveLength(1);
  expect(res.takes).toHaveLength(1);
  expect(res.reports).toHaveLength(1);
  expect(res.liveHides).toHaveLength(1);
  expect(res.autos).toHaveLength(1);
  expect(res.postNotes).toHaveLength(1);

  let state = unit.init();
  for (const r of [
    rec(1, "arc/channel", "c1", { title: "History", about: "", status: "open" }),
    rec(2, "arc/item", "i1", { kind: "note", title: "Note", text: "Hello" }),
    rec(5, "ev/event", "e1", { title: "Opening", start: 2000, end: 3000, place: "Hall", about: "" }),
    rec(6, "tape/take", "t1", { event: `${ALICE}~e1`, title: "Opening", start: 2000 }),
  ]) {
    state = unit.apply(state, r);
  }
  const encoded = encodePathsSnapshot(state);
  expect(encoded).toBeInstanceOf(Uint8Array);
  const decoded = decodePathsSnapshot(encoded as Uint8Array);
  expect(decoded).toBeDefined();
  const rehydrated = unit.view(decoded as typeof state);
  const direct = unit.view(state);
  expect(rehydrated.channels).toEqual(direct.channels);
  expect(rehydrated.items).toEqual(direct.items);
  expect(rehydrated.takes).toEqual(direct.takes);
});

test("first uploads survive out-of-order versions and stay isolated by city, author and record type", () => {
  const unit = firstUploads(CITY);
  const body = { kind: "note", title: "Note", text: "Hello" };
  const other = rec(1, "arc/item", "shared", body);
  const first = rec(4, "arc/item", "shared", body);
  const last = rec(7, "arc/item", "shared", { ...body, title: "Edited" });
  const records = [
    last,
    { ...other, header: { ...other.header, by: "did:zu:bob" } },
    rec(2, "arc/item", "shared", {}),
    rec(3, "arc/file", "shared", { kind: "file", title: "PDF", file: { cid: "bafkreislides", type: "application/pdf", size: 84 } }),
    first,
  ];
  const times = checkUnit(unit, records, [rec(0, "arc/item", "shared", body, "did:zu:other"), rec(5, "arc/edit", "shared", {})]);
  const [item] = checkUnit(archiveUnit(CITY), records).items.filter((i) => i.by === ALICE);
  if (!item) throw new Error("Missing item");
  expect(item.at).toBe(1007);
  expect(uploadedAt(times, "arc/item", item)).toBe(1004);
  expect(uploadedAt(times, "arc/item", { ...item, archived: true })).toBe(1007);
  expect(uploadedAt(undefined, "arc/item", item)).toBe(1007);
  const removed = { ...last, body: undefined, header: { ...last.header, body: null } };
  expect(checkUnit(archiveUnit(CITY), [first, removed]).items).toHaveLength(0);
});

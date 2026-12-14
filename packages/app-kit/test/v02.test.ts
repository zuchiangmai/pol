import type { CityView } from "@pol/device";
import { expect, test } from "vitest";
import {
  type AppServices,
  archiveFilesFromHeld,
  archiveFromHeld,
  Cards,
  Events,
  FileMaterials,
  isReading,
  Materials,
  readArchive,
  readCalendar,
  readEntry,
  readSite,
  readV02,
  standIn,
} from "../src/index.ts";

const CITY = "did:zu:city";
const A = "a".repeat(64);
const B = "b".repeat(64);
const X = "did:zu:x";
const STRANGER = "did:zu:stranger";
const NOW = Date.UTC(2026, 10, 18, 12, 0);

const city: CityView = {
  did: CITY,
  label: "测试城",
  me: X,
  resident: true,
  roles: [],
  residents: [X],
  holders: { coordinator: [], curator: [], inviter: [] },
  loaded: true,
};

interface Row {
  readonly type: string;
  readonly by: string;
  readonly key: string;
  readonly body: Record<string, unknown>;
  readonly at?: number;
}

function storeOf(rows: readonly Row[], asked: string[] = []): AppServices["store"] {
  const query = async (q: { type?: string; by?: string; to?: string; key?: string }) => {
    const type = q.type ?? "";
    asked.push(q.by === CITY ? `city:${type}` : type);
    return rows
      .map((row, i) => ({
        cid: { toString: () => `cid-${i}` },
        header: { type: row.type, by: row.by, key: row.key, at: row.at ?? 1000 + i, to: CITY },
        body: row.body,
      }))
      .filter(
        (r) =>
          (type.endsWith("/*") ? r.header.type.startsWith(type.slice(0, -1)) : r.header.type === type) &&
          (q.by === undefined || r.header.by === q.by) &&
          (q.to === undefined || r.header.to === q.to) &&
          (q.key === undefined || r.header.key === q.key),
      );
  };
  return { query } as unknown as AppServices["store"];
}

const entry = (
  type: string,
  key: string,
  author: string,
  body: Record<string, unknown>,
  more: { id: string; listed?: boolean; by?: string },
): Row => ({
  type,
  by: more.by ?? CITY,
  key: `as-${more.id}`,
  body: {
    ...body,
    v02: { id: more.id, at: 500, by: author, key, from: [more.id], ...(more.listed === undefined ? {} : { listed: more.listed }) },
  },
});
const event = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  start: NOW + 86_400_000,
  end: NOW + 90_000_000,
  place: "",
  about: "",
  ...extra,
});
const from = (did: string, id: string, by = CITY): Row => ({ type: "v02/link", by, key: id, body: { id, did } });
const oldEvent = entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: true });
const oldJoin = entry("ev/join", `${standIn(A)}~talk`, B, {}, { id: "j1" });

test("a reading is a record of the city's whose v02 names an author; the city's own records and anyone else's are none", () => {
  expect(isReading(oldEvent, CITY)).toBe(true);
  expect(isReading({ by: CITY, body: event("城自己的") }, CITY)).toBe(false);
  expect(isReading({ by: X, body: { ...event("作者重签"), v02: { id: "e1", at: 500 } } }, CITY)).toBe(false);
  expect(isReading({ ...oldEvent, by: STRANGER }, CITY)).toBe(false);
});

test("a reading of the types readings had before (v02-<class>/<kind>, v02/as) is not read, and one whose v02 does not read is dropped", async () => {
  const good = entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: true });
  const before = (type: string): Row => ({
    type,
    by: CITY,
    key: `as-${type}`,
    body: {
      type: "ev/event",
      key: "old",
      author: A,
      at: 500,
      body: { ...event("旧类型"), v02: { id: "e9", at: 500 } },
      from: ["e9"],
      listed: true,
    },
  });
  const noKey: Row = { ...good, key: "as-nokey", body: { ...event("没写原键"), v02: { id: "e2", at: 500, by: A, listed: true } } };
  const held = (row: Row) => ({
    cid: { toString: () => "cid" },
    header: { type: row.type, by: row.by, to: CITY, key: row.key, at: 1 },
    body: row.body,
  });
  expect(readEntry(held(good), CITY)).toMatchObject({ type: "ev/event", key: "talk", author: A, at: 500, id: "e1", listed: true });
  for (const row of [before("v02-ev/event"), before("v02/as"), noKey]) expect(readEntry(held(row), CITY)).toBeUndefined();

  const asked: string[] = [];
  const v02 = await readV02(storeOf([good, before("v02-ev/event"), before("v02/as"), noKey], asked), CITY, ["ev/*"]);
  expect(v02.of(Events).map((e) => e.key)).toEqual(["talk"]);
  expect(v02.dropped).toBe(1);
  expect(asked.filter((type) => type.includes("v02-") || type.includes("v02/as"))).toEqual([]);
});

test("a reader asks for the readings of the classes and kinds it names, and for no others", async () => {
  const rows = [
    entry("ev/event", "talk", A, event("旧活动"), { id: "e1", listed: true }),
    entry("ev/join", `${standIn(A)}~talk`, B, {}, { id: "j1" }),
    entry("arc/item", "notes", B, { kind: "note", title: "旧笔记" }, { id: "i1" }),
    entry("tape/text", "t1", B, { take: `${standIn(B)}~take`, n: 0, text: "文字稿" }, { id: "t1" }),
    entry("site/card", "card", A, { name: "老阿", bio: "", links: [] }, { id: "c1" }),
  ];
  const asks = async (run: (store: AppServices["store"]) => Promise<unknown>): Promise<string[]> => {
    const asked: string[] = [];
    await run(storeOf(rows, asked));
    return asked.filter((type) => type.startsWith("city:")).sort();
  };

  expect(await asks((store) => readCalendar(store, city))).toEqual(["city:ev/*", "city:v02/link"]);
  expect(await asks((store) => readSite(store, CITY, X))).toEqual(["city:site/card", "city:site/page", "city:v02/link"]);
  expect(await asks((store) => readArchive(store, city))).toEqual(["city:arc/item", "city:ev/event", "city:v02/link"]);
  expect(await asks((store) => readV02(store, CITY, ["ev/*", "ev/event", "tape/take", "tape/mark"]))).toEqual([
    "city:ev/*",
    "city:tape/mark",
    "city:tape/take",
    "city:v02/link",
  ]);

  const v02 = await readV02(storeOf(rows), CITY, ["ev/*"]);
  expect(v02.of(Events).map((e) => e.key)).toEqual(["talk"]);
  expect(() => v02.of(Materials)).toThrow("readV02 was not asked for the readings of arc/item");
  expect(() => v02.with(Cards, [])).toThrow("readV02 was not asked for the readings of site/card");
});

test("the real records are asked for only of the types followed, and only when the city keeps entries of them", async () => {
  const item = entry("arc/item", "notes", B, { kind: "note", title: "旧笔记" }, { id: "i1" });
  const asked: string[] = [];
  await readV02(storeOf([oldEvent, item], asked), CITY, ["ev/*", "arc/item", "tape/take"]);
  expect(asked.filter((type) => !type.startsWith("city:")).sort()).toEqual(["arc/item", "ev/event"]);
  const none: string[] = [];
  await readV02(storeOf([oldEvent, item], none), CITY, ["ev/*", "arc/item"], []);
  expect(none.filter((type) => !type.startsWith("city:"))).toEqual([]);
});

test("an archived event V0.2 listed is on the calendar, read-only, with V0.2's sign-ups; one it did not list is not", async () => {
  const unlisted = entry("ev/event", "draft", A, event("没上日历"), { id: "e2", listed: false });
  const cal = await readCalendar(storeOf([oldEvent, unlisted, oldJoin]), city);
  expect(cal.map((e) => [e.ref, e.standing, e.archived, e.joined])).toEqual([[`${standIn(A)}~talk`, "on", true, [standIn(B)]]]);
});

test("an entry not signed by the city is ignored, and one that does not read is dropped and counted", async () => {
  const forged = entry("ev/event", "fake", A, event("冒充"), { id: "e3", listed: true, by: STRANGER });
  const noList = entry("ev/event", "nolist", A, event("没写 listed"), { id: "e4" });
  const badBody = entry("ev/event", "bad", A, { title: "" }, { id: "e5", listed: true });
  const store = storeOf([oldEvent, forged, noList, badBody]);
  const cal = await readCalendar(store, city);
  expect(cal.map((e) => [e.host, e.key, e.standing, e.archived])).toEqual([
    [STRANGER, "as-e3", "pending", undefined],
    [standIn(A), "talk", "on", true],
  ]);
  const v02 = await readV02(store, CITY, ["ev/*"]);
  v02.of(Events);
  expect(v02.dropped).toBe(2);
});

test("once its author signs it again, the entry gives way, and V0.2's sign-ups and listing follow the new record", async () => {
  const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动，新签"), v02: { id: "e1", at: 500 } } };
  const realJoin: Row = { type: "ev/join", by: "did:zu:new", key: `${X}~talk`, body: {} };
  const cal = await readCalendar(storeOf([oldEvent, oldJoin, from(X, A), again, realJoin]), city);
  expect(cal.map((e) => [e.ref, e.standing, e.archived, e.joined])).toEqual([[`${X}~talk`, "on", undefined, [standIn(B), "did:zu:new"]]]);
});

test("a curator's ev/trash hides an archived V0.2 event and follows it if its author later upgrades", async () => {
  const CURATOR = "did:zu:curator";
  const curatedCity: CityView = { ...city, holders: { ...city.holders, curator: [CURATOR] } };
  const binned: Row = { type: "ev/trash", by: CURATOR, key: `${standIn(A)}~talk`, body: { on: true } };
  expect(await readCalendar(storeOf([oldEvent, binned]), curatedCity)).toEqual([]);
  const restored: Row = { type: "ev/trash", by: CURATOR, key: `${standIn(A)}~talk`, at: 2000, body: { on: false } };
  expect((await readCalendar(storeOf([oldEvent, binned, restored]), curatedCity)).map((e) => e.ref)).toEqual([`${standIn(A)}~talk`]);
  const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动，新签"), v02: { id: "e1", at: 500 } } };
  expect(await readCalendar(storeOf([oldEvent, binned, from(X, A), again]), curatedCity)).toEqual([]);
});

test("a record that claims the entry's V0.2 id but is not signed by its author's DID takes nothing's place", async () => {
  const claim: Row = { type: "ev/event", by: STRANGER, key: "talk", body: { ...event("冒领"), v02: { id: "e1", at: 500 } } };
  const cal = await readCalendar(storeOf([oldEvent, from(X, A), claim]), city);
  expect(cal.map((e) => [e.ref, e.standing])).toEqual([
    [`${STRANGER}~talk`, "pending"],
    [`${standIn(A)}~talk`, "on"],
  ]);
});

test("a stand-in who signed up and has since upgraded is counted as their DID", async () => {
  const cal = await readCalendar(storeOf([oldEvent, oldJoin, from("did:zu:b", B)]), city);
  expect(cal[0]?.joined).toEqual(["did:zu:b"]);
});

test("archived material shows with the real, its event followed to where that event is now", async () => {
  const item = entry("arc/item", "notes", B, { kind: "note", title: "旧笔记", event: `${standIn(A)}~talk` }, { id: "i1" });
  const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } };
  const read = await readArchive(storeOf([oldEvent, item, from(X, A), again]), city);
  expect(read.map((i) => [i.by, i.archived, i.body.event])).toEqual([[standIn(B), true, `${X}~talk`]]);
});

test("an archived card reads as its author's card", async () => {
  const card = entry("site/card", "card", A, { name: "老阿", bio: "", links: [] }, { id: "c1" });
  const v02 = await readV02(storeOf([card]), CITY, ["site/card"]);
  expect(v02.of(Cards).map((c) => [c.by, c.body.name])).toEqual([[standIn(A), "老阿"]]);
  expect(v02.links.old(X)).toBeUndefined();
});

test("any card of their own takes the place of the archived card, with or without v02 in it", async () => {
  const card = entry("site/card", "card", A, { name: "老阿", bio: "", links: [] }, { id: "c1" });
  const own: Row = { type: "site/card", by: X, key: "card", body: { name: "新阿", bio: "", links: [] } };
  const store = storeOf([card, from(X, A), own]);
  const v02 = await readV02(store, CITY, ["site/card"]);
  const real = await Cards.list(store, { to: CITY, key: "card" });
  expect(v02.with(Cards, real).map((c) => [c.by, c.body.name])).toEqual([[X, "新阿"]]);
});

test("only the city's word links an old identity to a DID: a link signed by anyone else changes nothing", async () => {
  const again: Row = { type: "ev/event", by: STRANGER, key: "talk", body: { ...event("冒领"), v02: { id: "e1", at: 500 } } };
  const cal = await readCalendar(storeOf([oldEvent, from(STRANGER, A, STRANGER), again]), city);
  expect(cal.filter((e) => e.archived).map((e) => e.ref)).toEqual([`${standIn(A)}~talk`]);
  const v02 = await readV02(storeOf([from(STRANGER, A, STRANGER)]), CITY, ["ev/*"]);
  expect(v02.links.did(standIn(A))).toBe(standIn(A));
  expect(v02.links.old(STRANGER)).toBeUndefined();
});

test("an event V0.2 took in from elsewhere gives way to the city's own record of the same source", async () => {
  const CURATOR = "did:zu:curator";
  const town: CityView = { ...city, holders: { coordinator: [], curator: [CURATOR], inviter: [] } };
  const src = { from: "Social Layer", id: "77", gid: "g1", url: "https://sola.day/event/detail/77" };
  const kept = entry("ev/event", "sl-77", A, event("收进来的", { src }), { id: "e7", listed: true });
  const own: Row = { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的，那边改过", { src }) };
  const other: Row = { type: "ev/event", by: CITY, key: "sola-78", body: event("另一场", { src: { ...src, id: "78" } }) };
  const grant = (on: boolean): Row => ({ type: "sola/auto", by: CURATOR, key: "g1", body: { on, key: CITY }, at: 2000 });
  const shown = async (rows: readonly Row[]) =>
    (await readCalendar(storeOf(rows), town))
      .map((e) => [e.key, e.standing, e.archived])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0])));

  expect(await shown([kept])).toEqual([["sl-77", "on", true]]);
  expect(await shown([kept, own, other, grant(true)])).toEqual([
    ["sola-77", "on", undefined],
    ["sola-78", "on", undefined],
  ]);
  expect(await shown([kept, own, grant(false)])).toEqual([["sola-77", "pending", undefined]]);
  const byHand = entry(
    "ev/event",
    "sl-78",
    A,
    event("手工收的", { src: { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" } }),
    {
      id: "e8",
      listed: true,
    },
  );
  expect(await shown([byHand, other, grant(true)])).toEqual([["sola-78", "on", undefined]]);
  const off: Row = { type: "ev/trash", by: CURATOR, key: `${CITY}~sola-77`, body: { on: true } };
  expect(await shown([kept, own, grant(true), off])).toEqual([]);
});

test("what pointed at an event V0.2 took in from elsewhere counts for the city's own record of it", async () => {
  const CURATOR = "did:zu:curator";
  const town: CityView = { ...city, holders: { coordinator: [], curator: [CURATOR], inviter: [] } };
  const src = { from: "Social Layer", id: "77", gid: "g1", url: "https://sola.day/event/detail/77" };
  const old = `${standIn(A)}~sl-77`;
  const now = `${CITY}~sola-77`;
  const kept = entry("ev/event", "sl-77", A, event("收进来的", { src }), { id: "e7", listed: true });
  const join = entry("ev/join", old, B, {}, { id: "j7" });
  const item = entry("arc/item", "notes", B, { kind: "note", title: "那一场的笔记", event: old }, { id: "i7" });
  const own: Row = { type: "ev/event", by: CITY, key: "sola-77", body: event("收进来的", { src }) };
  const grant: Row = { type: "sola/auto", by: CURATOR, key: "g1", body: { on: true, key: CITY }, at: 2000 };

  const before = await readV02(storeOf([kept, join, item]), CITY, ["ev/*", "arc/item"]);
  expect([before.here(old), before.was(now), before.was(old)]).toEqual([old, [], []]);

  const store = storeOf([kept, join, item, own, grant]);
  const v02 = await readV02(store, CITY, ["ev/*", "arc/item"]);
  expect(v02.here(old)).toBe(now);
  expect(v02.was(now)).toEqual([old, "e7"]);
  expect(v02.with(Events, await Events.list(store, { to: CITY })).map((e) => [e.by, e.key, e.archived])).toEqual([
    [CITY, "sola-77", undefined],
  ]);
  const cal = await readCalendar(store, town);
  expect(cal.map((e) => [e.ref, e.standing, e.joined])).toEqual([[now, "on", [standIn(B)]]]);
  expect((await readArchive(store, town)).map((i) => [i.archived, i.body.event])).toEqual([[true, now]]);
});

test("an event the city took over stands for its entry with no host, listed as V0.2 listed it, and keeps its place once the author signs it again", async () => {
  const old = `${standIn(A)}~talk`;
  const now = `${CITY}~v02-e1`;
  const own: Row = { type: "ev/event", by: CITY, key: "v02-e1", body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } };
  const item = entry("arc/item", "notes", B, { kind: "note", title: "那一场的笔记", event: old }, { id: "i1" });
  const store = storeOf([oldEvent, oldJoin, item, own]);
  const v02 = await readV02(store, CITY, ["ev/*", "arc/item"]);
  expect(v02.here(old)).toBe(now);
  expect(v02.was(now)).toEqual([old, "e1"]);
  expect(v02.listedBefore({ by: CITY, body: own.body })).toBe(true);
  const cal = await readCalendar(store, city);
  expect(cal.map((e) => [e.ref, e.standing, e.archived, e.hosts, e.joined])).toEqual([[now, "on", undefined, [], [standIn(B)]]]);
  expect((await readArchive(store, city)).map((i) => i.body.event)).toEqual([now]);

  const again: Row = { type: "ev/event", by: X, key: "talk", body: { ...event("作者重签"), v02: { id: "e1", at: 500 } } };
  const later = await readCalendar(storeOf([oldEvent, oldJoin, own, from(X, A), again]), city);
  expect(later.map((e) => [e.ref, e.standing, e.hosts])).toEqual([[now, "on", []]]);

  const unlisted = entry("ev/event", "draft", A, event("没上日历"), { id: "e2", listed: false });
  const ownUnlisted: Row = { type: "ev/event", by: CITY, key: "v02-e2", body: { ...event("没上日历"), v02: { id: "e2", at: 500 } } };
  expect((await readCalendar(storeOf([unlisted, ownUnlisted]), city)).map((e) => [e.ref, e.standing])).toEqual([
    [`${CITY}~v02-e2`, "pending"],
  ]);
});

test("whoever took the event in by hand in V0.2 and signed it again gives way to the city's record with it", async () => {
  const CURATOR = "did:zu:curator";
  const town: CityView = { ...city, holders: { coordinator: [], curator: [CURATOR], inviter: [] } };
  const src = { from: "Social Layer", id: "78", url: "https://sola.day/event/detail/78" };
  const old = `${standIn(A)}~sl-78`;
  const now = `${CITY}~sola-78`;
  const byHand = entry("ev/event", "sl-78", A, event("手工收的", { src }), { id: "e8", listed: true });
  const again: Row = { type: "ev/event", by: X, key: "sl-78", body: { ...event("手工收的"), src, v02: { id: "e8", at: 500 } } };
  const own: Row = { type: "ev/event", by: CITY, key: "sola-78", body: event("手工收的", { src: { ...src, gid: "g1" } }) };
  const grant: Row = { type: "sola/auto", by: CURATOR, key: "g1", body: { on: true, key: CITY }, at: 2000 };
  const refs = async (rows: readonly Row[]) => (await readCalendar(storeOf(rows), town)).map((e) => [e.ref, e.standing]);

  expect(await refs([byHand, from(X, A), again])).toEqual([[`${X}~sl-78`, "on"]]);
  const rows = [byHand, from(X, A), again, own, grant];
  expect(await refs(rows)).toEqual([[now, "on"]]);
  const v02 = await readV02(storeOf(rows), CITY, ["ev/*"]);
  expect([v02.here(old), v02.here(`${X}~sl-78`)]).toEqual([now, now]);
  expect([...v02.was(now)].sort()).toEqual([old, `${X}~sl-78`, "e8"].sort());
  const claim: Row = { type: "ev/event", by: STRANGER, key: "sl-78", body: { ...event("冒领"), src, v02: { id: "e8", at: 500 } } };
  expect((await refs([byHand, claim, own, grant])).sort((a, b) => String(a[0]).localeCompare(String(b[0])))).toEqual([
    [now, "on"],
    [`${STRANGER}~sl-78`, "pending"],
  ]);
});

test("when a material author upgrades before the event host, v02.with restores cut event refs and follows host upgrade later", async () => {
  const BOB = "did:zu:bob";
  const oldEvRef = `${standIn(A)}~talk`;
  const keptPic = entry(
    "arc/file",
    "v02-pic",
    B,
    {
      kind: "image",
      title: "photo_2026-11-11 17.24.08",
      file: { cid: "bafkreivitalik", type: "image/jpeg", size: 4096 },
      w: 1200,
      h: 761,
      event: oldEvRef,
    },
    { id: "pic-1" },
  );
  const keptPost = entry(
    "arc/item",
    "v02-post",
    B,
    {
      kind: "note",
      title: "Vitalik Buterin speaking at the launch",
      text: "Nimman Innovation Sandbox",
      event: oldEvRef,
    },
    { id: "post-1" },
  );
  const bobPic: Row = {
    type: "arc/file",
    by: BOB,
    key: "v02-pic",
    at: 2000,
    body: {
      kind: "image",
      title: "photo_2026-11-11 17.24.08",
      file: { cid: "bafkreivitalik", type: "image/jpeg", size: 4096 },
      w: 1200,
      h: 761,
      v02: { id: "pic-1", at: 500, cut: ["event"] },
    },
  };
  const bobPost: Row = {
    type: "arc/item",
    by: BOB,
    key: "v02-post",
    at: 2001,
    body: {
      kind: "note",
      title: "Vitalik Buterin speaking at the launch",
      text: "Nimman Innovation Sandbox",
      v02: { id: "post-1", at: 500, cut: ["event"] },
    },
  };

  const rowsBeforeHostUpgrade = [oldEvent, keptPic, keptPost, from(BOB, B), bobPic, bobPost];
  const store1 = storeOf(rowsBeforeHostUpgrade);
  expect((await readArchive(store1, city)).map((i) => [i.by, i.archived, i.body.event])).toEqual([[BOB, undefined, oldEvRef]]);
  const v02Before = await readV02(store1, CITY, ["ev/*", "arc/*"]);
  const realFiles = await FileMaterials.list(store1, { to: CITY });
  expect(v02Before.with(FileMaterials, realFiles).map((f) => [f.by, f.body.event])).toEqual([[BOB, oldEvRef]]);

  const hostAgain: Row = { type: "ev/event", by: X, key: "talk", at: 2500, body: { ...event("旧活动"), v02: { id: "e1", at: 500 } } };
  const allRows = [...rowsBeforeHostUpgrade, from(X, A), hostAgain];
  const store2 = storeOf(allRows);
  expect((await readArchive(store2, city)).map((i) => [i.by, i.body.event])).toEqual([[BOB, `${X}~talk`]]);
  const held = allRows.map((row, idx) => ({
    cid: { toString: () => `cid-${idx}` },
    header: {
      $type: "record" as const,
      v: 1 as const,
      type: row.type,
      by: row.by,
      to: CITY,
      key: row.key,
      at: row.at ?? 1000 + idx,
      prev: [],
      body: undefined,
      pub: "",
      sig: new Uint8Array(),
    },
    body: row.body,
  })) as unknown as Parameters<typeof archiveFilesFromHeld>[0];
  expect(archiveFilesFromHeld(held, city).map((f) => [f.by, f.body.event])).toEqual([[BOB, `${X}~talk`]]);
});

test("prefers complete V0.2 readings over cut readings regardless of arrival order or timestamps", () => {
  const id = "d".repeat(64);
  const key = `v02-${id}`;
  const fullText = `Opening\n${"text".repeat(5_500)}Ending`;
  const truncated = `${fullText.slice(0, 19_999)}…`;
  const toHeld = (row: Row, cid: string) =>
    ({
      cid: { toString: () => cid },
      header: {
        $type: "record" as const,
        v: 1 as const,
        type: row.type,
        by: row.by,
        to: CITY,
        key: row.key,
        at: row.at ?? 1000,
        prev: [],
        body: undefined,
        pub: "",
        sig: new Uint8Array(),
      },
      body: row.body,
    }) as unknown as Parameters<typeof archiveFromHeld>[0][number];

  const link = toHeld(from(X, A), "cid-link");
  const authorSigned = toHeld(
    {
      type: "arc/item",
      by: X,
      key,
      at: 300,
      body: { kind: "note", title: "Transcript · Group", text: truncated, v02: { id, at: 1, cut: ["body"] } },
    },
    "cid-author",
  );
  const legacyCut = toHeld(
    {
      type: "arc/item",
      by: CITY,
      key: "reading-legacy-cut",
      at: 250,
      body: {
        kind: "note",
        title: "Transcript · Group",
        text: truncated,
        v02: { id, by: A, at: 1, key, cut: ["body", "pic"] },
      },
    },
    "cid-legacy",
  );
  const upgradedFull = toHeld(
    {
      type: "arc/item",
      by: CITY,
      key: "reading-upgraded-full",
      at: 150,
      body: {
        kind: "transcript",
        title: "Transcript · Group",
        text: fullText,
        v02: { id, by: A, at: 1, key, cut: ["pic"] },
      },
    },
    "cid-upgraded",
  );

  const first = archiveFromHeld([link, legacyCut, upgradedFull, authorSigned], city);
  const second = archiveFromHeld([link, upgradedFull, legacyCut, authorSigned], city);
  expect(first[0]?.body.text).toBe(fullText);
  expect(second[0]?.body.text).toBe(fullText);

  const newerComplete = toHeld(
    {
      type: "arc/item",
      by: CITY,
      key: "reading-complete-2",
      at: 220,
      body: {
        kind: "transcript",
        title: "Transcript · Group",
        text: `${fullText} v2`,
        v02: { id, by: A, at: 1, key },
      },
    },
    "cid-complete-2",
  );
  const olderComplete = toHeld(
    {
      type: "arc/item",
      by: CITY,
      key: "reading-complete-1",
      at: 180,
      body: {
        kind: "transcript",
        title: "Transcript · Group",
        text: `${fullText} v1`,
        v02: { id, by: A, at: 1, key },
      },
    },
    "cid-complete-1",
  );
  const completeOrder1 = archiveFromHeld([link, olderComplete, newerComplete, authorSigned], city);
  const completeOrder2 = archiveFromHeld([link, newerComplete, olderComplete, authorSigned], city);
  expect(completeOrder1[0]?.body.text).toBe(`${fullText} v2`);
  expect(completeOrder2[0]?.body.text).toBe(`${fullText} v2`);
});

test("falls back to a valid duplicate V0.2 reading when a higher-priority reading fails schema validation", async () => {
  const invalidNewer: Row = {
    type: "arc/item",
    by: CITY,
    key: "reading-invalid",
    at: 200,
    body: { kind: "transcript", title: "", text: "Broken empty title", v02: { id: "i-dup", by: A, at: 1, key: "v02-i-dup" } },
  };
  const validOlder: Row = {
    type: "arc/item",
    by: CITY,
    key: "reading-valid",
    at: 100,
    body: { kind: "transcript", title: "Valid Title", text: "Recovered body", v02: { id: "i-dup", by: A, at: 1, key: "v02-i-dup" } },
  };
  const v02 = await readV02(storeOf([invalidNewer, validOlder]), CITY, ["arc/item"]);
  expect(v02.of(Materials).map((item) => [item.body.title, item.body.text])).toEqual([["Valid Title", "Recovered body"]]);
  expect(v02.dropped).toBe(1);
});

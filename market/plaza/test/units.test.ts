import { checkUnit } from "@pol/app-kit";
import { Cid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { CONFIG_KEY, SERIES_PREFIX, Shows } from "../src/records.ts";
import { CITY_CARD_KEY, CITY_CARD_TYPE, plazaUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";
const OLD_HOST = "a".repeat(64);
const OLD_AUTHOR = "b".repeat(64);

const rec = (n: number, type: string, key: string, body: ValueMap, by = ALICE, to = CITY) => {
  const cid = Cid.parse(`bafyrei${"a".repeat(50)}${String.fromCharCode(97 + n)}a`);
  return {
    cid,
    header: {
      $type: "record" as const,
      v: 1 as const,
      by,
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

test("plazaUnit is order-invariant across events, V0.2 arc/file continuations, cards, names, city card, and config/series shows", () => {
  const unit = plazaUnit(CITY, Shows);
  const res = checkUnit(
    unit,
    [
      rec(1, "plaza/show", `${ALICE}~ev1`, { on: true, pin: true, order: 1 }),
      rec(2, "plaza/show", CONFIG_KEY, { mode: "smart", media: "photos", dedup: true }),
      rec(3, "plaza/show", `${SERIES_PREFIX}title:language exchange`, { on: false }),
      rec(4, "ev/event", "ev1", { title: "Sandbox Launch", start: 2000, end: 3000, place: "Main Hall", about: "" }),
      rec(5, "arc/file", "p1", {
        kind: "image",
        title: "Opening",
        event: `${ALICE}~ev1`,
        file: { cid: "bafkreipic", type: "image/webp", size: 42 },
        w: 1200,
        h: 800,
      }),
      rec(
        6,
        "ev/event",
        "v02-ev",
        {
          title: "ETHChiangmai Opening",
          start: 1500,
          end: 2500,
          place: "Hall",
          about: "",
          src: { from: "sola", id: "777", gid: "4seas" },
          v02: { id: "old-ev-1", at: 1500, by: OLD_HOST, key: "ethcm", from: ["old-ev-1"], listed: true },
        },
        CITY,
      ),
      rec(
        7,
        "ev/event",
        "sola-777",
        {
          title: "ETHChiangmai Opening",
          start: 1500,
          end: 2500,
          place: "Hall",
          about: "",
          src: { from: "sola", id: "777", gid: "4seas" },
        },
        CITY,
      ),
      rec(
        8,
        "arc/file",
        "v02-pic",
        {
          kind: "image",
          title: "Stage Photo",
          event: `did:v02:${OLD_HOST}~ethcm`,
          file: { cid: "bafkreiv02stage", type: "image/webp", size: 128 },
          w: 1600,
          h: 1067,
          v02: { id: "old-pic-1", at: 1600, by: OLD_AUTHOR, key: "stage", from: ["old-pic-1"] },
        },
        CITY,
      ),
      rec(9, "site/card", "card", { name: "Andy", bio: "历史地理研究", links: [] }),
      rec(10, "garden/name", "andy", {}),
      rec(11, CITY_CARD_TYPE, CITY_CARD_KEY, { name: "Zuzalu ChiangMai" }, CITY),
      rec(12, "tape/take", "t1", {
        event: `${ALICE}~ev1`,
        title: "Vitalik Buterin",
        start: 2000,
        parts: [{ n: 0, file: "bafkreiaudio", size: 100, t0: 0, dur: 920_000, mime: "audio/webm", lv: "4488" }],
      }),
      rec(15, "arc/file", "p2", {
        kind: "image",
        title: "IMG_0001",
        file: { cid: "bafkreiconnpic", type: "image/jpeg", size: 64 },
        w: 1200,
        h: 800,
      }),
      rec(16, "arc/connect", "conn-1", { chan: `${ALICE}~ev1`, to: `${ALICE}~p2` }),
      rec(17, "arc/edit", `${ALICE}~p2`, { title: "Vitalik Stage Keynote" }),
      rec(18, "live/report", `${ALICE}~ev1`, {
        event: `${ALICE}~ev1`,
        title: "现场讨论",
        archivedAt: 2800,
        people: 18,
        says: 24,
        agree: "先推进每周共学",
        pack: { file: "bafkreipack", size: 120 },
      }),
    ],
    [rec(13, "other/type", "x", { ok: true }), rec(14, "plaza/show", "y", {}, ALICE, "did:zu:other-city")],
  );
  expect(res.shows).toHaveLength(3);
  expect(res.cards).toHaveLength(1);
  expect(res.names.get(ALICE)).toBe("andy");
  expect(res.cityName).toBe("Zuzalu ChiangMai");

  const view = {
    did: CITY,
    label: "ZuChiangMai",
    me: ALICE,
    resident: true,
    roles: ["coordinator" as const],
    residents: [ALICE],
    holders: { coordinator: [ALICE], curator: [], inviter: [] },
    terms: [],
    loaded: true,
  };
  const files = res.files(view);
  expect(files.map((f) => [f.body.file.cid, f.body.event, f.body.title])).toEqual([
    ["bafkreiv02stage", `${CITY}~sola-777`, "Stage Photo"],
    ["bafkreiconnpic", `${ALICE}~ev1`, "Vitalik Stage Keynote"],
    ["bafkreipic", `${ALICE}~ev1`, "Opening"],
  ]);
  expect(res.takes(view).map((t) => [t.body.title, t.body.event])).toEqual([["Vitalik Buterin", `${ALICE}~ev1`]]);
  expect(res.archive(view).map((it) => [it.body.title, it.body.event])).toEqual([["现场讨论", `${ALICE}~ev1`]]);
});

test("plazaUnit omits ev/* and arc/* reads when includeEvents/includeArchive are disabled", () => {
  const unit = plazaUnit(CITY, Shows, { includeEvents: false, includeArchive: false });
  const types = new Set(unit.reads.map((r) => r.type));
  expect(types.has("ev/*")).toBe(false);
  expect(types.has("arc/*")).toBe(false);
  expect(types.has("tape/*")).toBe(false);
  expect(types.has("live/report")).toBe(false);
  expect(types.has("plaza/show")).toBe(true);
  expect(types.has("site/*")).toBe(true);
  expect(types.has("garden/name")).toBe(true);

  const res = checkUnit(
    unit,
    [
      rec(1, "plaza/show", `${ALICE}~ev1`, { on: true, pin: true, order: 1 }),
      rec(2, "site/card", "card", { name: "Andy", bio: "Bio", links: [] }),
      rec(3, "garden/name", "andy", {}),
    ],
    [
      rec(4, "ev/event", "ev1", { title: "Ignored Event", start: 2000, end: 3000, place: "Hall", about: "" }),
      rec(5, "arc/item", "i1", { kind: "note", title: "Ignored Note", text: "Hello" }),
      rec(6, "tape/take", "t1", { event: `${ALICE}~ev1`, title: "Ignored Take", start: 2000, parts: [] }),
    ],
  );
  expect(res.shows).toHaveLength(1);
  expect(res.cards).toHaveLength(1);
  expect(res.names.get(ALICE)).toBe("andy");
});

test("the plaza projection keeps recording duration and speakers without duplicating audio parts", () => {
  const unit = plazaUnit(CITY, Shows);
  const part = { n: 0, file: "bafkreiaudio", size: 100, t0: 0, dur: 5000, mime: "audio/webm", lv: "4488" };
  const body = {
    event: `${ALICE}~event`,
    title: "Opening",
    start: 2000,
    end: 3010,
    speakers: [{ sp: "A", name: "Presenter" }],
    parts: [part, { ...part, n: 1, t0: 6000, dur: 2000 }, { ...part, n: 1, t0: 66000 }],
  };
  const record = rec(4, "tape/take", "clip", body);
  const folded = unit.apply(unit.init(), record);
  const value = [...folded.values()][0]?.value;
  expect(value?.body).toMatchObject({ title: body.title, event: body.event, start: 2000, end: 10000, speakers: body.speakers });
  expect(value?.body?.parts).toBeUndefined();
  expect(record.body.parts).toHaveLength(3);
  expect(record.body.end).toBe(3010);
});

import {
  checkUnit,
  claimCode,
  type HeldRecord,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatKey,
  seatLock,
} from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, INVITE_TYPE, recordCid, sha256, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import * as garden from "../src/index.ts";
import { gardenCreditsUnit, gardenEventsUnit, gardenMaterialsUnit, gardenSlice, gardenUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

function held(opts: { by?: string; to?: string; type: string; key: string; at: number; body?: ValueMap }): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by: opts.by ?? ADA,
    ...(opts.to !== undefined ? { to: opts.to } : {}),
    type: opts.type,
    key: opts.key,
    at: opts.at,
    prev: [],
    body: opts.body === undefined ? null : bodyCid(opts.body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body: opts.body };
}

test("gardenCreditsUnit replays public notes and corrections without cross-city attributions", () => {
  const by = "did:web:host.example";
  const writer = "did:web:writer.example";
  const device = start(garden, { city: CITY, me: by, residents: [by] });
  const note = { kind: "note", title: "Reader", creator: [{ did: writer }] };
  const first = held({ by, type: "arc/item", key: "one", to: CITY, at: 100, body: note });
  const changed = held({ by, type: "arc/item", key: "one", to: CITY, at: 200, body: { ...note, title: "Revision" } });
  const unrelated = held({ by, type: "arc/item", key: "two", to: "did:web:other.example", at: 150, body: note });
  const unit = gardenCreditsUnit(CITY);
  const view = device.ctx.city.now();
  const catalogue = checkUnit(unit, [first, changed], [unrelated]).resolve(view);
  expect(catalogue.profile(writer)).toMatchObject([{ name: "Revision", role: "creator" }]);
  expect(catalogue.profile(by)).toHaveLength(0);
  expect(checkUnit({ ...unit, view: (s) => unit.view(s).resolve(view).profile(writer) }, [first, changed], [unrelated])).toEqual(
    catalogue.profile(writer),
  );
  device.dispose();
});

test("gardenUnit folds cards, versions, and names order-invariantly and ignores unrelated records", () => {
  const unit = gardenUnit(CITY);
  const records: HeldRecord[] = [
    held({ to: CITY, type: "site/card", key: "card", at: 100, body: { name: "阿达", bio: "旧", links: [] } }),
    held({ to: CITY, type: "site/card", key: "card", at: 200, body: { name: "阿达", bio: "新", links: [] } }),
    held({ to: CITY, type: "site/page", key: "home", at: 150, body: { title: "首页", text: "一" } }),
    held({ to: CITY, type: "site/index", key: "site", at: 160, body: { root: "home", pages: ["home"], cids: [], style: {}, files: {} } }),
    held({ to: CITY, type: "garden/name", key: "oldname", at: 100, body: {} }),
    held({ to: CITY, type: "garden/name", key: "ada", at: 250, body: {} }),
    held({
      to: CITY,
      type: "site/curation",
      key: "c1",
      at: 260,
      body: { title: "阅读单", note: "精选", enabled: true, items: [] },
    }),
    held({ to: CITY, type: "garden/featured", key: "_config", at: 270, body: { handles: ["ada"] } }),
  ];
  const unrelated: HeldRecord[] = [
    held({ to: "did:zu:other", type: "site/card", key: "card", at: 300, body: { name: "他城", bio: "", links: [] } }),
    held({ to: CITY, type: "ev/event", key: "e1", at: 300, body: { title: "活动" } }),
  ];

  const slice = gardenSlice(checkUnit(unit, records, unrelated), CITY, () => false);
  expect(slice.people.get(ADA)?.card?.body.bio).toBe("新");
  expect(slice.people.get(ADA)?.indexes).toHaveLength(1);
  expect(slice.people.get(ADA)?.curations.get("c1")?.body.title).toBe("阅读单");
  expect(slice.featuredRecords).toHaveLength(1);
  expect(slice.names.get(ADA)).toBe("ada");
});

test("gardenEventsUnit and gardenMaterialsUnit fold order-invariantly", () => {
  const evUnit = gardenEventsUnit(CITY);
  const evRecords: HeldRecord[] = [
    held({
      to: CITY,
      type: "ev/event",
      key: "e1",
      at: 100,
      body: { title: "工作坊", start: 1000, end: 2000, place: "庭院", about: "交流" },
    }),
  ];
  const evUnrelated: HeldRecord[] = [
    held({ to: CITY, type: "site/card", key: "card", at: 200, body: { name: "阿达", bio: "", links: [] } }),
  ];
  expect(checkUnit(evUnit, evRecords, evUnrelated)).toHaveLength(1);

  const matUnit = gardenMaterialsUnit(CITY);
  const matRecords: HeldRecord[] = [held({ to: CITY, type: "arc/channel", key: "ch1", at: 100, body: { title: "声音专题" } })];
  const matUnrelated: HeldRecord[] = [held({ to: "did:zu:other", type: "arc/channel", key: "ch2", at: 200, body: { title: "他城" } })];
  const matSlice = checkUnit(matUnit, matRecords, matUnrelated);
  expect(typeof matSlice.resolve).toBe("function");
});

test("gardenUnit gives a reserved visa's garden to its stand-in, then to whoever claims it", () => {
  const unit = gardenUnit(CITY);
  const COORD = "did:zu:coord";
  const COORD2 = "did:zu:coord2";
  const ALICE = "did:zu:alice";
  const secret = new Uint8Array(32).fill(3);
  const visa = held({
    by: COORD,
    to: CITY,
    type: INVITE_TYPE,
    key: seatInviteKey("alice"),
    at: 100,
    body: { hash: sha256(secret), seat: seatLock(secret), until: 10_000 },
  });
  const seat = visa.cid.toString();
  const garden: HeldRecord[] = [
    visa,
    held({ by: COORD, to: CITY, type: "site/card", key: seatKey(seat, "card"), at: 110, body: { name: "Alice", bio: "", links: [] } }),
    held({
      by: COORD,
      to: CITY,
      type: "site/index",
      key: seatKey(seat, "site"),
      at: 120,
      body: { kind: "static", root: "index.html", pages: [], cids: [], style: {}, files: {} },
    }),
    held({ by: COORD, to: CITY, type: "site/card", key: "card", at: 130, body: { name: "Coord", bio: "", links: [] } }),
  ];
  const stranger = [
    held({ by: ADA, to: CITY, type: "site/card", key: seatKey(seat, "card"), at: 115, body: { name: "Not hers", bio: "", links: [] } }),
  ];

  const office = (did: string): boolean => did === COORD || did === COORD2;
  const read = (records: HeldRecord[]) => gardenSlice(checkUnit(unit, records, []), CITY, office);
  const open = read(garden);
  expect(open.people.get(seatDid(seat))?.card?.body.name).toBe("Alice");
  expect(open.people.get(seatDid(seat))?.indexes).toHaveLength(1);
  expect(open.names.get(seatDid(seat))).toBe("alice");
  expect(open.people.get(COORD)?.card?.body.name).toBe("Coord");
  expect(read([...garden, ...stranger]).people.get(seatDid(seat))?.card?.body.name).toBe("Alice");
  const renamed = held({
    by: COORD2,
    to: CITY,
    type: "site/card",
    key: seatKey(seat, "card"),
    at: 140,
    body: { name: "Alice B", bio: "", links: [] },
  });
  expect(read([...garden, renamed]).people.get(seatDid(seat))?.card?.body.name).toBe("Alice B");
  expect(
    gardenSlice(checkUnit(unit, [...garden, renamed], []), CITY, (did) => did === COORD).people.get(seatDid(seat))?.card?.body.name,
  ).toBe("Alice");

  const claimed = read([
    ...garden,
    held({ by: ALICE, to: CITY, type: SEAT_CLAIM_TYPE, key: seat, at: 200, body: { code: claimCode(secret) } }),
  ]);
  expect(claimed.people.has(seatDid(seat))).toBe(false);
  expect(claimed.people.get(ALICE)?.card?.body.name).toBe("Alice");
  expect(claimed.people.get(ALICE)?.indexes).toHaveLength(1);
  expect(claimed.names.get(ALICE)).toBe("alice");

  const BOB = "did:zu:bob";
  const assigned = read([...garden, held({ by: COORD2, to: CITY, type: SEAT_ASSIGN_TYPE, key: seat, at: 200, body: { did: BOB } })]);
  expect(assigned.people.has(seatDid(seat))).toBe(false);
  expect(assigned.people.get(BOB)?.card?.body.name).toBe("Alice");
  const strangerAssign = read([...garden, held({ by: ADA, to: CITY, type: SEAT_ASSIGN_TYPE, key: seat, at: 200, body: { did: BOB } })]);
  expect(strangerAssign.people.has(BOB)).toBe(false);
});

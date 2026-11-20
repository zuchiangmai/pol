// The workshop's records as folds: what an app's code says it needs, a
// publisher's withdrawal, and one publisher's apps with where each stands.

import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import {
  appId,
  DEFAULT_TYPE,
  forPerson,
  type HeldRecord,
  LISTING_TYPE,
  listingBody,
  ManifestError,
  manifestOf,
  marketOf,
  parseListing,
  publishedBy,
  recordAccess,
  TAKEDOWN_TYPE,
  WITHDRAWAL_TYPE,
  withdrawalBody,
} from "../src/index.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

/** A record as if read and checked; signatures play no part in these folds. */
function held(type: string, key: string, body: ValueMap, at: number, by = ME): HeldRecord {
  const header = { by, to: CITY, type, key, at, prev: [], body: bodyCid(body), sig: new Uint8Array(64) } as unknown as Header;
  return { cid: recordCid(header), header, body };
}

const listing = (name: string, version: string, at: number, notes = ""): HeldRecord =>
  held(
    LISTING_TYPE,
    name,
    listingBody({ name, title: name, summary: "", version, notes, code: "(require) => ({ apply() {} })", grants: {} }),
    at,
  );

const state = { residents: new Set([ME]), roles: new Map(), proposals: [] };

test("the manifest is read from the code: city services from inject, grants as exported", () => {
  expect(manifestOf(`(require) => ({ inject: ["views", "svc.llm", "svc.stt"], grants: { data: { read: ["a/b"] } }, apply() {} })`)).toEqual(
    {
      services: ["llm", "stt"],
      grants: { data: { read: ["a/b"] } },
      types: [],
    },
  );
  expect(manifestOf(`(require) => ({ inject: { required: ["svc.llm"], optional: ["svc.image"] }, apply() {} })`).services).toEqual([
    "llm",
    "image",
  ]);
  expect(manifestOf(`(require) => { const f = () => {}; f.inject = { "svc.llm": {} }; return f; }`).services).toEqual(["llm"]);
  expect(() => manifestOf("PK not a bundle")).toThrow(ManifestError);
  expect(() => manifestOf(`(require) => ({ name: "x" })`)).toThrow(ManifestError);
  expect(() => manifestOf(`(require) => ({ grants: [1], apply() {} })`)).toThrow(ManifestError);
});

test("a bundle built for an older pol, which asks for pol's door to the page by its old name, is refused saying so", () => {
  const old = `(require) => ({ inject: ["slots", "store"], apply(ctx) { ctx.slots.show("x", {}); } })`;
  expect(() => manifestOf(old)).toThrow(ManifestError);
  expect(() => manifestOf(old)).toThrow("the bundle was built for an older pol: it asks for slots, which pol calls views now");
  expect(() => manifestOf(`(require) => ({ inject: { required: ["store"], optional: ["slots"] }, apply() {} })`)).toThrow("older pol");
});

test("record access lists each type once, with how the app uses it", () => {
  expect(recordAccess({ data: { read: ["a/b", "c/d"], write: ["c/d"] }, keys: { types: ["e/f"] } })).toEqual([
    { type: "a/b", read: true, write: false, sign: false },
    { type: "c/d", read: true, write: true, sign: false },
    { type: "e/f", read: false, write: false, sign: true },
  ]);
});

test("a withdrawn app leaves the workshop; the latest word at its path counts, and only its publisher's", () => {
  const records = [listing("minutes", "1.0.0", 1), held(WITHDRAWAL_TYPE, "minutes", withdrawalBody(ME, "minutes", true), 2)];
  const market = marketOf(CITY, records, state);
  expect(market.listings).toEqual([]);
  expect(market.withdrawn).toEqual(new Set([appId(ME, "minutes")]));

  const back = [...records, held(WITHDRAWAL_TYPE, "minutes", withdrawalBody(ME, "minutes", false), 3)];
  expect(marketOf(CITY, back, state).listings.map((l) => l.name)).toEqual(["minutes"]);

  // Someone else cannot withdraw it: their record names an app of their own.
  const other = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
  const forged = held(WITHDRAWAL_TYPE, "minutes", withdrawalBody(ME, "minutes", true), 4, other);
  expect(marketOf(CITY, [listing("minutes", "1.0.0", 1), forged], state).listings).toHaveLength(1);
});

test("a publisher's apps carry every version, newest first, the first one's time, and where the app stands", () => {
  const history = [listing("minutes", "1.0.0", 10, "首个版本"), listing("minutes", "1.1.0", 20), listing("rooms", "0.1.0", 15)];
  const id = appId(ME, "minutes");
  const apps = publishedBy(ME, history, { takenDown: new Set(), withdrawn: new Set([id]) });
  expect(apps.map((a) => [a.name, a.latest.version, a.first, a.status])).toEqual([
    ["minutes", "1.1.0", 10, "withdrawn"],
    ["rooms", "0.1.0", 15, "published"],
  ]);
  expect(apps[0]?.versions.map((x) => [x.version, x.notes])).toEqual([
    ["1.1.0", ""],
    ["1.0.0", "首个版本"],
  ]);
  // A takedown outranks a withdrawal: it is the city's word.
  expect(publishedBy(ME, history, { takenDown: new Set([id]), withdrawn: new Set([id]) })[0]?.status).toBe("takenDown");
  expect(publishedBy("did:zu:aaaaaaaaaaaaaaaaaaaaaaaa", history, { takenDown: new Set(), withdrawn: new Set() })).toEqual([]);
});

test("on a default install or a takedown, the newest word of the city or a coordinator in office counts", () => {
  const COORD = "did:zu:cccccccccccccccccccccccc";
  const FORMER = "did:zu:ffffffffffffffffffffffff";
  const run = { ...state, roles: new Map([[COORD, new Set(["coordinator"])]]) } as unknown as Parameters<typeof marketOf>[2];
  const app = appId(ME, "minutes");
  const word = (type: string, ok: boolean, at: number, by: string) => held(type, app, { app, ok }, at, by);

  // The city set it as a default at the upgrade; a coordinator took that back later: it is not a default now.
  const off = marketOf(CITY, [word(DEFAULT_TYPE, true, 1, CITY), word(DEFAULT_TYPE, false, 2, COORD)], run);
  expect([off.defaults.has(app), off.notDefault.has(app)]).toEqual([false, true]);
  // Set again, later: a default again.
  const on = marketOf(
    CITY,
    [word(DEFAULT_TYPE, true, 1, CITY), word(DEFAULT_TYPE, false, 2, COORD), word(DEFAULT_TYPE, true, 3, CITY)],
    run,
  );
  expect([on.defaults.has(app), on.notDefault.has(app)]).toEqual([true, false]);
  // Nobody said anything: neither.
  const none = marketOf(CITY, [], run);
  expect([none.defaults.has(app), none.notDefault.has(app)]).toEqual([false, false]);
  // Someone no longer in office says nothing that counts.
  expect(marketOf(CITY, [word(DEFAULT_TYPE, true, 1, CITY), word(DEFAULT_TYPE, false, 2, FORMER)], run).defaults.has(app)).toBe(true);
  // A takedown by one, put back by another: up again.
  expect(marketOf(CITY, [word(TAKEDOWN_TYPE, true, 1, COORD), word(TAKEDOWN_TYPE, false, 2, CITY)], run).takenDown.has(app)).toBe(false);
});

test("whom an app is for and whether it has a tile ride on its listing; a listing that says neither is what it was before them", () => {
  const plain = listingBody({ name: "minutes", title: "纪要", summary: "", version: "1.0.0", code: "x", grants: {} });
  expect(Object.keys(plain)).not.toContain("for");
  expect(Object.keys(plain)).not.toContain("desk");
  expect(parseListing(held(LISTING_TYPE, "minutes", plain, 1))).toMatchObject({ for: [], desk: true });
  // Written once each, in the order the kinds are listed in, and read back as written.
  const office = listingBody({
    name: "minutes",
    title: "纪要",
    summary: "",
    version: "1.0.0",
    code: "x",
    grants: {},
    for: ["inviter", "coordinator", "inviter"],
    desk: false,
  });
  expect(office).toMatchObject({ for: ["coordinator", "inviter"], desk: false });
  expect(parseListing(held(LISTING_TYPE, "minutes", office, 1))).toMatchObject({ for: ["coordinator", "inviter"], desk: false });
  // A kind the device does not know is dropped; `desk` is false only when it says false.
  expect(parseListing(held(LISTING_TYPE, "minutes", { ...plain, for: ["mayor", "curator"], desk: "no" }, 1))).toMatchObject({
    for: ["curator"],
    desk: true,
  });
});

test("an app is for the kinds of person its listing names: anyone when it names none, nobody before the city is read", () => {
  const who = (resident: boolean, ...roles: string[]) => ({ resident, roles: new Set(roles) });
  expect(forPerson([], undefined)).toBe(true);
  expect(forPerson([], who(false))).toBe(true);
  expect(forPerson(["coordinator"], undefined)).toBe(false);
  expect(forPerson(["resident"], who(true))).toBe(true);
  expect(forPerson(["resident"], who(false))).toBe(false);
  expect(forPerson(["coordinator", "curator"], who(true, "curator"))).toBe(true);
  expect(forPerson(["coordinator", "curator"], who(true, "inviter"))).toBe(false);
  // An inviter counts while living in the city, as V0.2 drew 大使馆 for an inviter who was a member.
  expect(forPerson(["coordinator", "inviter"], who(true, "inviter"))).toBe(true);
  expect(forPerson(["coordinator", "inviter"], who(false, "inviter"))).toBe(false);
});

test("the manifest reads the types an app declares as its own, and refuses a declaration with no word", () => {
  const types = `[{ type: "note/text", word: "笔记", reach: "public", growth: "event" }]`;
  expect(manifestOf(`(require) => ({ types: ${types}, apply() {} })`).types).toEqual([
    { type: "note/text", word: "笔记", reach: "public", growth: "event" },
  ]);
  expect(() => manifestOf(`(require) => ({ types: [{ type: "note/text" }], apply() {} })`)).toThrow("a declared type needs");
});

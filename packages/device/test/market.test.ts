// The workshop's records as folds: what an app's code says it needs, a
// publisher's withdrawal, and one publisher's apps with where each stands.

import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import {
  appId,
  type HeldRecord,
  LISTING_TYPE,
  listingBody,
  ManifestError,
  manifestOf,
  marketOf,
  publishedBy,
  recordAccess,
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
  expect(manifestOf(`(require) => ({ inject: ["slots", "svc.llm", "svc.stt"], grants: { data: { read: ["a/b"] } }, apply() {} })`)).toEqual(
    {
      services: ["llm", "stt"],
      grants: { data: { read: ["a/b"] } },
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

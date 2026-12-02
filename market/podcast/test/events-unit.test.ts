import { calendarFromHeld, checkUnit, type HeldRecord, v02FromHeld } from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import { type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { podEventsUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const EVENT = `${HOST}~k1`;

const city: CityView = {
  did: CITY,
  me: HOST,
  label: "测试城",
  loaded: true,
  resident: true,
  residents: [HOST, GUEST],
  roles: [],
  holders: { coordinator: [], curator: [], inviter: [] },
};

const held = (by: string, type: string, key: string, at: number, body: ValueMap, to = CITY): HeldRecord => {
  const header: Header = { $type: "record", v: 1, by, to, type, key, at, prev: [], body: null, pub: "zpub", sig: new Uint8Array(64) };
  return { cid: recordCid(header), header, body };
};

const event = held(HOST, "ev/event", "k1", 100, { title: "读书会", start: 10_000, end: 20_000, place: "天台", about: "" });
const cap = (by: string, at: number, enabled: boolean): HeldRecord =>
  held(by, "ev/capability", `${EVENT}~podcast`, at, { event: EVENT, capability: "podcast", enabled });

test("podEventsUnit folds the city's event records in any order, and lists the event whatever a switch record says", () => {
  const unrelated = [
    held(GUEST, "pod/show", "podcast", 50, { title: "x", about: "" }),
    held(HOST, "ev/event", "k9", 1, { title: "x" }, "did:zu:other"),
  ];
  const off = checkUnit(podEventsUnit(CITY), [event, cap(HOST, 200, false)], unrelated);
  expect(calendarFromHeld(off, city, v02FromHeld(off, CITY)).map((h) => h.ref)).toEqual([EVENT]);
});

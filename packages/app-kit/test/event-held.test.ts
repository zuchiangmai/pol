import type { CityView } from "@pol/contract/city";
import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { eventCapabilitiesOf, eventHeldUnit } from "../src/index.ts";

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
const cap = (by: string, at: number, capability: string, enabled: boolean): HeldRecord =>
  held(by, "ev/capability", `${EVENT}~${capability}`, at, { event: EVENT, capability, enabled });

describe("eventHeldUnit", () => {
  test("folds the city's event records in any order and ignores the rest", () => {
    const records = [event, cap(HOST, 200, "echo", true), cap(HOST, 300, "post", true)];
    const unrelated = [
      held(GUEST, "post/note", "n1", 50, { segments: ["hi"] }),
      held(HOST, "ev/event", "k9", 1, { title: "x" }, "did:zu:other"),
    ];
    const view = checkUnit(eventHeldUnit(CITY, "test.events"), records, unrelated);
    expect(view.map((r) => r.cid)).toEqual(records.map((r) => r.cid).sort());
  });

  test("its view reads each event's capabilities as 活动 folds them: a host's switch counts, a guest's does not", () => {
    const view = checkUnit(eventHeldUnit(CITY, "test.events"), [event, cap(HOST, 200, "echo", true), cap(GUEST, 300, "post", true)]);
    const caps = eventCapabilitiesOf(view, city).get(EVENT);
    expect(caps?.echo.enabled).toBe(true);
    expect(caps?.post.enabled).toBe(false);
    expect(caps?.podcast.enabled).toBe(false);
    expect(eventCapabilitiesOf([], city).size).toBe(0);
  });
});

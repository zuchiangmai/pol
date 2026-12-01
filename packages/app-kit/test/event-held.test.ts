import type { CityView } from "@pol/contract/city";
import { checkUnit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test, vi } from "vitest";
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

  test("its view keeps the CIDs' text order, the same for any arrival order, without encoding a CID again", () => {
    const records = Array.from({ length: 60 }, (_, i) => cap(HOST, 1000 + i, `app${i}`, i % 2 === 0));
    const expected = records.map((r) => r.cid.toString()).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const unit = eventHeldUnit(CITY, "test.events");
    const fold = (list: readonly HeldRecord[]) => list.reduce((state, r) => unit.apply(state, r), unit.init());
    const forward = fold(records);
    const backward = fold([...records].reverse());
    const encode = vi.spyOn(Object.getPrototypeOf(records[0]?.cid), "toString");
    try {
      const a = unit.view(forward);
      const b = unit.view(backward);
      expect(encode).not.toHaveBeenCalled();
      expect(a).toEqual(b);
      expect(a.map((r) => r.cid.toString())).toEqual(expected);
    } finally {
      encode.mockRestore();
    }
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

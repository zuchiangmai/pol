import type { CityView } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import { type Header, recordCid, type ValueMap } from "@pol/zu";
import { describe, expect, test } from "vitest";
import { CAPABILITIES_OFF, capabilitiesFromHeld, capabilityKey } from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const EVENT = `${HOST}~k1`;

const city: CityView = {
  did: CITY,
  me: HOST,
  label: "测试城",
  loaded: true,
  resident: true,
  residents: [HOST, COHOST, GUEST],
  roles: [],
  holders: { coordinator: [], curator: [], inviter: [] },
};

const held = (by: string, type: string, key: string, at: number, body: ValueMap, pending = false): HeldRecord => {
  const header: Header = { $type: "record", v: 1, by, to: CITY, type, key, at, prev: [], body: null, pub: "zpub", sig: new Uint8Array(64) };
  return { cid: recordCid(header), header, body, ...(pending ? { pending: true as const } : {}) };
};

const event = (key = "k1", extra: ValueMap = {}): HeldRecord =>
  held(HOST, "ev/event", key, 100, { title: "读书会", start: 10_000, end: 20_000, place: "天台", about: "", ...extra });
const cap = (by: string, at: number, capability: string, enabled: boolean, pending = false, ev = EVENT): HeldRecord =>
  held(by, "ev/capability", `${ev}~${capability}`, at, { event: ev, capability, enabled }, pending);
const hosts = (at: number, list: readonly string[]): HeldRecord => held(HOST, "ev/hosts", EVENT, at, { hosts: [...list] });

const capsOf = (records: readonly HeldRecord[]) => capabilitiesFromHeld(records, city).get(EVENT);

describe("capabilitiesFromHeld", () => {
  test("an event with nothing switched is all off, and an unknown event has no entry", () => {
    const got = capabilitiesFromHeld([event()], city);
    expect(got.get(EVENT)).toEqual(CAPABILITIES_OFF);
    expect(got.get(`${HOST}~nope`)).toBeUndefined();
    expect(capabilitiesFromHeld([], city).size).toBe(0);
  });

  test("the creator's record switches live on; a guest's is ignored; an unknown id or an old plugin switch is ignored", () => {
    expect(capsOf([event(), cap(HOST, 200, "live", true)])?.live).toMatchObject({ enabled: true, source: "record", by: HOST });
    expect(capsOf([event(), cap(GUEST, 200, "live", true)])?.live.enabled).toBe(false);
    expect(capsOf([event(), cap(HOST, 200, "teleport", true)])).toEqual(CAPABILITIES_OFF);
    expect(capsOf([event(), cap(HOST, 200, "archive", true)])).toEqual(CAPABILITIES_OFF);
  });

  test("a co-host counts while on the list, and not once removed", () => {
    const on = [event(), hosts(150, [HOST, COHOST]), cap(COHOST, 200, "live", true)];
    expect(capsOf(on)?.live.enabled).toBe(true);
    expect(capsOf([...on, hosts(300, [HOST])])?.live.enabled).toBe(false);
  });

  test("the event's own live switch and the room's history prove live; an explicit off wins over both; an archive file proves nothing", () => {
    expect(capsOf([event("k1", { live: true })])?.live).toMatchObject({ enabled: true, source: "proven" });
    const said = held(GUEST, "live/say", "s1", 300, { event: EVENT, text: "hi" });
    expect(capsOf([event(), said])?.live.enabled).toBe(true);
    const filed = held(GUEST, "arc/item", "i1", 300, { event: EVENT });
    expect(capsOf([event(), filed])).toEqual(CAPABILITIES_OFF);
    expect(capsOf([event("k1", { live: true }), said, cap(HOST, 400, "live", false)])?.live).toMatchObject({
      enabled: false,
      source: "record",
    });
  });

  test("a guest's report proves nothing; a host's does", () => {
    const report = (by: string) => held(by, "live/report", `${EVENT}~r`, 300, { event: EVENT });
    expect(capsOf([event(), report(GUEST)])?.live.enabled).toBe(false);
    expect(capsOf([event(), report(HOST)])?.live.enabled).toBe(true);
  });

  test("a switch still on this device is pending", () => {
    expect(capsOf([event(), cap(HOST, 200, "live", true, true)])?.live).toMatchObject({ enabled: true, pending: true });
  });

  test("the newest record decides, whatever order the records come in", () => {
    const records = [event(), cap(HOST, 200, "live", true), cap(HOST, 300, "live", false), cap(HOST, 250, "archive", true)];
    const want = capsOf(records);
    expect(want?.live.enabled).toBe(false);
    expect(capsOf([...records].reverse())).toEqual(want);
    expect(capsOf([records[2], records[0], records[3], records[1]].filter((r) => r !== undefined))).toEqual(want);
  });

  test("a record keyed for another event or naming another event does not count", () => {
    const wrongKey = held(HOST, "ev/capability", `${HOST}~k2~live`, 200, { event: EVENT, capability: "live", enabled: true });
    expect(capsOf([event(), wrongKey])?.live.enabled).toBe(false);
    expect(capabilityKey(EVENT, "live")).toBe(`${EVENT}~live`);
  });

  test("thousands of events fold quickly", () => {
    const records: HeldRecord[] = [];
    for (let i = 0; i < 3000; i++) {
      const ev = `${HOST}~e${i}`;
      records.push(
        event(`e${i}`),
        cap(HOST, 200 + i, "live", i % 2 === 0, false, ev),
        ...(i % 2 === 0 ? [] : [held(GUEST, "live/say", `s${i}`, 300, { event: ev, text: "x" })]),
      );
    }
    const t0 = performance.now();
    const got = capabilitiesFromHeld(records, city);
    expect(performance.now() - t0).toBeLessThan(1500);
    expect(got.size).toBe(3000);
    expect(got.get(`${HOST}~e2`)?.live.enabled).toBe(true);
    expect(got.get(`${HOST}~e3`)?.live).toMatchObject({ enabled: false, source: "record" });
  });
});

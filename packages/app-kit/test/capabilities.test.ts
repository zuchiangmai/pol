import type { CityView } from "@pol/contract/city";
import { isKey } from "@pol/zu";
import fc from "fast-check";
import { describe, expect, expectTypeOf, test } from "vitest";
import {
  CAPABILITIES_OFF,
  CAPABILITY_IDS,
  type CapabilityId,
  type CapabilityProof,
  capabilitiesOf,
  capabilityKey,
  type EventBody,
  EventCapabilities,
  type EventCapabilityBody,
  EventCapabilityTable,
  type EventSpaceStatus,
  eventSpaceStatus,
  foldSpaces,
  type HostsBody,
  hostsOf,
  type Item,
  isCapabilityId,
  PROOF_TYPES,
  proofOf,
  type SpaceHoldBody,
  type SpaceItemBody,
  type SpaceReviewBody,
  type SyncState,
} from "../src/index.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coord";
const EVENT = `${HOST}~k1`;

const item = <T>(by: string, key: string, at: number, body: T, extra: Partial<Item<T>> = {}): Item<T> => ({
  cid: `cid-${by}-${key}-${at}`,
  by,
  key,
  at,
  to: CITY,
  body,
  pending: false,
  ...extra,
});

const eventItem = item<EventBody>(HOST, "k1", 100, { title: "读书会", start: 10_000, end: 20_000, place: "天台", about: "" });
const cohostList = (at: number, hosts: readonly string[]) => item<HostsBody>(HOST, EVENT, at, { hosts: [...hosts] });
const cap = (by: string, at: number, capability: string, enabled: boolean, event = EVENT): Item<EventCapabilityBody> =>
  item(by, `${event}~${capability}`, at, { event, capability, enabled });

const reviewers = new Set([CURATOR, COORD]);
const offices = { holders: { coordinator: [COORD], curator: [CURATOR], inviter: [] } };
const fold = (
  records: readonly Item<EventCapabilityBody>[],
  more: { proofs?: readonly CapabilityProof[]; live?: boolean; hosts?: readonly Item<HostsBody>[] } = {},
) =>
  capabilitiesOf({
    event: EVENT,
    creator: HOST,
    turns: hostsOf(eventItem, more.hosts ?? [], reviewers),
    city: offices,
    records,
    proofs: more.proofs ?? [],
    ...(more.live === undefined ? {} : { live: more.live }),
  });

describe("the per-event capability record", () => {
  test("the ids, the guard and the record kind are frozen", () => {
    expect(CAPABILITY_IDS).toEqual(["live"]);
    expectTypeOf<CapabilityId>().toEqualTypeOf<"live">();
    expect(isCapabilityId("live")).toBe(true);
    for (const id of ["", "LIVE", "calendar", "live ", "toString", "__proto__", "poap", "archive", "sola", "post"])
      expect(isCapabilityId(id)).toBe(false);
    expect(EventCapabilities.type).toBe("ev/capability");
    expect(EventCapabilityTable.type).toBe("ev/capability");
    expect(EventCapabilityTable.reach).toBe("public");
  });

  test("the key is one path per event and capability, and a valid Zu key", () => {
    expect(capabilityKey(EVENT, "live")).toBe(`${EVENT}~live`);
    expect(isKey(capabilityKey("did:zu:abcdefghijklmnopqrstuvwx~2026-11-k1", "live"))).toBe(true);
    // @ts-expect-error only a known capability id makes a key
    capabilityKey(EVENT, "poap");
  });

  test("the body schema bounds its strings and needs every field", () => {
    expect(EventCapabilities.fits({ event: EVENT, capability: "live", enabled: true })).toBe(true);
    expect(EventCapabilities.fits({ event: EVENT, capability: "unknown-later", enabled: false })).toBe(true);
    expect(EventCapabilities.fits({ event: "x".repeat(600), capability: "x".repeat(40), enabled: true })).toBe(true);
    expect(EventCapabilities.fits({ event: "x".repeat(601), capability: "live", enabled: true })).toBe(false);
    expect(EventCapabilities.fits({ event: EVENT, capability: "x".repeat(41), enabled: true })).toBe(false);
    expect(EventCapabilities.fits({ event: EVENT, capability: "live" })).toBe(false);
    expect(EventCapabilities.fits({ event: EVENT, capability: "live", enabled: null })).toBe(false);
    expect(EventCapabilities.fits({ event: EVENT, capability: "live", enabled: "true" })).toBe(false);
    expect(EventCapabilities.fits(null)).toBe(false);
  });
});

describe("folding capabilities", () => {
  test("with nothing written live is off by default", () => {
    const got = fold([]);
    expect(Object.keys(got)).toEqual(["live"]);
    expect(got.live).toEqual({ enabled: false, source: "default" });
    expect(got).toEqual(CAPABILITIES_OFF);
  });

  test("the newest record by the host or a current co-host wins", () => {
    const hosts = [cohostList(150, [HOST, COHOST])];
    const got = fold([cap(HOST, 200, "live", true), cap(COHOST, 300, "live", false)], { hosts });
    expect(got.live).toEqual({ enabled: false, source: "record", by: COHOST, at: 300, pending: false });
  });

  test("records by anyone else are dropped: a guest, a curator, a co-host before appointment or after removal", () => {
    const hosts = [cohostList(150, [HOST, COHOST]), cohostList(500, [HOST])];
    for (const r of [
      cap(GUEST, 900, "live", true),
      cap(CURATOR, 900, "live", true),
      cap(COHOST, 100, "live", true),
      cap(COHOST, 600, "live", true),
    ])
      expect(fold([r], { hosts }).live.enabled).toBe(false);
  });

  test("the creator's records count even once a reviewer rewrote the host list without them", () => {
    const hosts = [item<HostsBody>(CURATOR, EVENT, 150, { hosts: [COHOST] })];
    expect(fold([cap(HOST, 200, "live", true)], { hosts }).live.enabled).toBe(true);
  });

  test("switches of apps that are no longer per event, another event's records and a key that does not match its body are ignored", () => {
    const stray = { ...cap(HOST, 300, "live", true), key: `${EVENT}~poap` };
    const got = fold([cap(HOST, 200, "poap", true), cap(HOST, 200, "sola", true), cap(HOST, 200, "live", true, `${HOST}~other`), stray]);
    expect(got).toEqual(CAPABILITIES_OFF);
  });

  test("ties on time go to the larger CID, whatever the order", () => {
    const a = { ...cap(HOST, 200, "live", true), cid: "bafy-a" };
    const b = { ...cap(HOST, 200, "live", false), cid: "bafy-b" };
    expect(fold([a, b]).live.enabled).toBe(false);
    expect(fold([b, a]).live.enabled).toBe(false);
  });

  test("a record written on this device and not yet kept shows as pending", () => {
    expect(fold([cap(HOST, 200, "live", true, EVENT)].map((r) => ({ ...r, pending: true }))).live).toMatchObject({
      enabled: true,
      pending: true,
    });
  });

  test("order-invariant and idempotent over any arrival order and duplicates", () => {
    const hosts = [cohostList(150, [HOST, COHOST])];
    const pool = [
      cap(HOST, 200, "live", true),
      cap(COHOST, 300, "live", false),
      cap(HOST, 300, "live", true),
      cap(GUEST, 999, "live", true),
      cap(HOST, 220, "poap", true),
    ];
    const want = fold(pool, { hosts });
    fc.assert(
      fc.property(
        fc.shuffledSubarray(pool, { minLength: pool.length, maxLength: pool.length }),
        fc.array(fc.constantFrom(...pool)),
        (order, dups) => {
          expect(fold([...order, ...dups], { hosts })).toEqual(want);
        },
      ),
    );
  });
});

describe("old events without capability records (D4)", () => {
  const proof = (by: string, at = 50, anyone = false): CapabilityProof => ({ event: EVENT, capability: "live", by, at, anyone });

  test("the event's own live switch or a host's trace proves live", () => {
    expect(fold([], { live: true }).live).toEqual({ enabled: true, source: "proven" });
    expect(fold([], { proofs: [proof(HOST)] }).live).toEqual({ enabled: true, source: "proven" });
  });

  test("a proof by someone who may not set it up proves nothing, unless anyone may leave that trace", () => {
    expect(fold([], { proofs: [proof(GUEST)] }).live.enabled).toBe(false);
    expect(fold([], { proofs: [proof(GUEST, 50, true)] }).live).toEqual({ enabled: true, source: "proven" });
  });

  test("an explicit off always wins over proven history", () => {
    expect(fold([cap(HOST, 200, "live", false)], { proofs: [proof(HOST)], live: true }).live).toMatchObject({
      enabled: false,
      source: "record",
    });
  });

  test("an invalid off record does not hide proven history", () => {
    expect(fold([cap(GUEST, 200, "live", false)], { proofs: [proof(HOST)] }).live.enabled).toBe(true);
  });

  test("proofs are read from the live room's records only", () => {
    expect([...PROOF_TYPES].sort()).toEqual(["live/report", "live/say"]);
    expect(proofOf("live/say", { event: EVENT, text: "hi" })).toEqual({ event: EVENT, capability: "live", anyone: true });
    expect(proofOf("live/report", { event: EVENT, title: "x" })).toEqual({ event: EVENT, capability: "live", anyone: false });
    for (const type of ["poap/drop", "sola/pick", "sola/sent", "arc/file", "arc/item", "ev/event"])
      expect(proofOf(type, { event: EVENT, send: true, state: "sent" })).toBeUndefined();
    expect(proofOf("live/say", { event: "" })).toBeUndefined();
    expect(proofOf("live/say", { event: "x".repeat(601) })).toBeUndefined();
    expect(proofOf("live/say", { event: 3 })).toBeUndefined();
    expect(proofOf("live/say", null)).toBeUndefined();
  });

  test("folding thousands of records and proofs stays fast", () => {
    const records = Array.from({ length: 20_000 }, (_, i) =>
      cap(i % 2 === 0 ? HOST : GUEST, i, i % 4 === 0 ? "poap" : "live", i % 3 === 0),
    );
    const proofs = Array.from({ length: 20_000 }, (_, i) => proof(i % 2 === 0 ? HOST : GUEST, i, i % 5 === 0));
    const t0 = performance.now();
    fold(records, { proofs });
    expect(performance.now() - t0).toBeLessThan(500);
  });
});

describe("an event's space status", () => {
  const city: CityView = {
    did: CITY,
    me: HOST,
    label: "测试城",
    loaded: true,
    resident: true,
    residents: [HOST, COORD],
    roles: [],
    holders: { coordinator: [COORD], curator: [CURATOR], inviter: [] },
  };
  const room = item<SpaceItemBody>(COORD, "room1", 10, { name: "会议室", rule: "review" });
  const hall = item<SpaceItemBody>(COORD, "hall", 10, { name: "大厅", rule: "direct" });
  const hold = (by: string, key: string, at: number, ref = EVENT, space = "room1"): Item<SpaceHoldBody> =>
    item(by, key, at, { space, start: 10_000, end: 20_000, title: "读书会", ref });
  const review = (by: string, holdId: string, at: number, ok: boolean, why?: string): Item<SpaceReviewBody> =>
    item(by, holdId, at, { ok, ...(why === undefined ? {} : { why }) });
  const happening = (space = "room1", standing: "on" | "pending" = "on") => ({
    ref: EVENT,
    host: HOST,
    key: "k1",
    at: 100,
    body: { ...eventItem.body, space },
    standing,
    why: undefined,
    joined: [],
    seen: [],
  });
  const status = (input: { holds?: Item<SpaceHoldBody>[]; reviews?: Item<SpaceReviewBody>[]; events?: ReturnType<typeof happening>[] }) =>
    eventSpaceStatus(
      foldSpaces(city, { items: [room, hall], holds: input.holds ?? [], reviews: input.reviews ?? [], events: input.events ?? [] }),
      EVENT,
    );

  test("the type is frozen", () => {
    expectTypeOf<EventSpaceStatus>().toEqualTypeOf<
      Readonly<{
        spaceId: string;
        spaceName: string;
        rule: "direct" | "review" | "open";
        holdId: string;
        standing: "ok" | "wait" | "no";
        why?: string;
        lost?: true;
        sync: SyncState;
      }>
    >();
    expectTypeOf<SyncState>().toEqualTypeOf<"local" | "pending" | "synced" | "failed">();
  });

  test("an event that uses no managed space has none", () => {
    expect(status({})).toBeUndefined();
    expect(eventSpaceStatus({ spaces: [], holds: [] }, EVENT)).toBeUndefined();
  });

  test("without an explicit hold it falls back to the hold the event itself makes", () => {
    expect(status({ events: [happening("room1", "pending")] })).toEqual({
      spaceId: "room1",
      spaceName: "会议室",
      rule: "review",
      holdId: `ev:${EVENT}`,
      standing: "wait",
      sync: "synced",
    });
  });

  test("an explicit hold for the event comes before the derived one", () => {
    const got = status({ holds: [hold(HOST, "h1", 200)], events: [happening("room1")] });
    expect(got).toMatchObject({ holdId: `${HOST}~h1`, standing: "wait", rule: "review" });
  });

  test("the newest review by a space officer decides, with its reason; a guest's review is ignored", () => {
    const id = `${HOST}~h1`;
    const got = status({
      holds: [hold(HOST, "h1", 200)],
      reviews: [review(COORD, id, 300, true), review(COORD, id, 400, false, "维修中"), review(GUEST, id, 900, true)],
      events: [happening("room1")],
    });
    expect(got).toMatchObject({ standing: "no", why: "维修中" });
    const derived = status({ events: [happening("room1", "pending")], reviews: [review(COORD, `ev:${EVENT}`, 300, true)] });
    expect(derived).toMatchObject({ holdId: `ev:${EVENT}`, standing: "ok" });
    expect(derived).not.toHaveProperty("why");
  });

  test("of two explicit holds for the event's slot the newest one counts, whatever the order; one in another space does not", () => {
    const a = hold(HOST, "h1", 200);
    const b = hold(HOST, "h2", 300);
    const events = [happening("room1")];
    expect(status({ holds: [a, b], events })).toMatchObject({ holdId: `${HOST}~h2`, spaceId: "room1", standing: "wait", rule: "review" });
    expect(status({ holds: [b, a], events })).toMatchObject({ holdId: `${HOST}~h2` });
    const elsewhere = hold(HOST, "h3", 400, EVENT, "hall");
    expect(status({ holds: [a, elsewhere], events })).toMatchObject({ holdId: `${HOST}~h1`, spaceId: "room1" });
  });

  test("a hold or review not yet kept by the host is pending", () => {
    expect(status({ holds: [{ ...hold(HOST, "h1", 200), pending: true }], events: [happening("room1")] })?.sync).toBe("pending");
  });

  test("another event's hold is not this event's", () => {
    expect(status({ holds: [hold(HOST, "h1", 200, `${HOST}~other`)] })).toBeUndefined();
  });
});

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
const fold = (
  records: readonly Item<EventCapabilityBody>[],
  more: { proofs?: readonly CapabilityProof[]; live?: boolean; hosts?: readonly Item<HostsBody>[] } = {},
) =>
  capabilitiesOf({
    event: EVENT,
    creator: HOST,
    turns: hostsOf(eventItem, more.hosts ?? [], reviewers),
    reviewers,
    records,
    proofs: more.proofs ?? [],
    ...(more.live === undefined ? {} : { live: more.live }),
  });

describe("the per-event capability record", () => {
  test("the ids, the guard and the record kind are frozen", () => {
    expect(CAPABILITY_IDS).toEqual(["live", "poap", "archive", "zutalk", "sola", "echo", "post", "podcast"]);
    expectTypeOf<CapabilityId>().toEqualTypeOf<"live" | "poap" | "archive" | "zutalk" | "sola" | "echo" | "post" | "podcast">();
    for (const id of CAPABILITY_IDS) expect(isCapabilityId(id)).toBe(true);
    for (const id of ["", "LIVE", "calendar", "live ", "toString", "__proto__"]) expect(isCapabilityId(id)).toBe(false);
    expect(EventCapabilities.type).toBe("ev/capability");
    expect(EventCapabilityTable.type).toBe("ev/capability");
    expect(EventCapabilityTable.reach).toBe("public");
  });

  test("the key is one path per event and capability, and a valid Zu key", () => {
    expect(capabilityKey(EVENT, "poap")).toBe(`${EVENT}~poap`);
    expect(capabilityKey(EVENT, "poap")).not.toBe(capabilityKey(EVENT, "live"));
    for (const id of CAPABILITY_IDS) expect(isKey(capabilityKey("did:zu:abcdefghijklmnopqrstuvwx~2026-11-k1", id))).toBe(true);
    // @ts-expect-error only a known capability id makes a key
    capabilityKey(EVENT, "calendar");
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
  test("with nothing written every capability is off by default", () => {
    const got = fold([]);
    expect(Object.keys(got).sort()).toEqual([...CAPABILITY_IDS].sort());
    for (const id of CAPABILITY_IDS) expect(got[id]).toEqual({ enabled: false, source: "default" });
    expect(got).toEqual(CAPABILITIES_OFF);
  });

  test("the newest record by the host or a current co-host wins, per capability", () => {
    const hosts = [cohostList(150, [HOST, COHOST])];
    const got = fold([cap(HOST, 200, "poap", true), cap(COHOST, 300, "poap", false), cap(HOST, 250, "live", true)], { hosts });
    expect(got.poap).toEqual({ enabled: false, source: "record", by: COHOST, at: 300, pending: false });
    expect(got.live).toMatchObject({ enabled: true, source: "record", by: HOST });
    expect(got.archive).toEqual({ enabled: false, source: "default" });
  });

  test("records by anyone else are dropped: a guest, a curator, a co-host before appointment or after removal", () => {
    const hosts = [cohostList(150, [HOST, COHOST]), cohostList(500, [HOST])];
    const got = fold(
      [
        cap(GUEST, 900, "poap", true),
        cap(CURATOR, 900, "live", true),
        cap(COHOST, 100, "archive", true),
        cap(COHOST, 300, "echo", true),
        cap(COHOST, 600, "post", true),
      ],
      { hosts },
    );
    for (const id of CAPABILITY_IDS) expect(got[id].enabled, id).toBe(false);
  });

  test("the creator's records count even once a reviewer rewrote the host list without them", () => {
    const hosts = [item<HostsBody>(CURATOR, EVENT, 150, { hosts: [COHOST] })];
    expect(fold([cap(HOST, 200, "poap", true)], { hosts }).poap.enabled).toBe(true);
  });

  test("unknown ids, another event's records and a key that does not match its body are ignored", () => {
    const stray = { ...cap(HOST, 300, "poap", true), key: `${EVENT}~live` };
    const got = fold([cap(HOST, 200, "calendar", true), cap(HOST, 200, "poap", true, `${HOST}~other`), stray]);
    expect(got).toEqual(CAPABILITIES_OFF);
  });

  test("ties on time go to the larger CID, whatever the order", () => {
    const a = { ...cap(HOST, 200, "poap", true), cid: "bafy-a" };
    const b = { ...cap(HOST, 200, "poap", false), cid: "bafy-b", key: `${EVENT}~poap` };
    expect(fold([a, b]).poap.enabled).toBe(false);
    expect(fold([b, a]).poap.enabled).toBe(false);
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
      cap(HOST, 200, "poap", true),
      cap(COHOST, 300, "poap", false),
      cap(HOST, 300, "poap", true),
      cap(GUEST, 999, "poap", true),
      cap(COHOST, 210, "live", true),
      cap(HOST, 220, "zzz", true),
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
  const proof = (capability: CapabilityId, by: string, at = 50, anyone = false): CapabilityProof => ({
    event: EVENT,
    capability,
    by,
    at,
    anyone,
  });

  test("proven history turns a capability on; the rest stay off", () => {
    const got = fold([], { proofs: [proof("poap", HOST), proof("sola", CURATOR)], live: true });
    expect(got.poap).toEqual({ enabled: true, source: "proven" });
    expect(got.sola).toEqual({ enabled: true, source: "proven" });
    expect(got.live).toEqual({ enabled: true, source: "proven" });
    for (const id of ["archive", "zutalk", "echo", "post", "podcast"] as const)
      expect(got[id]).toEqual({ enabled: false, source: "default" });
  });

  test("a proof by someone who may not set it up proves nothing, unless anyone may leave that trace", () => {
    const got = fold([], { proofs: [proof("poap", GUEST), proof("sola", GUEST), proof("live", GUEST, 50, true)] });
    expect(got.poap.enabled).toBe(false);
    expect(got.sola.enabled).toBe(false);
    expect(got.live).toEqual({ enabled: true, source: "proven" });
  });

  test("an event already listed on Social Layer proves it only by a reviewer's word that it was sent", () => {
    const sent = (by: string): CapabilityProof => ({ ...proof("sola", by), reviewersOnly: true });
    expect(fold([], { proofs: [sent(CURATOR)] }).sola).toEqual({ enabled: true, source: "proven" });
    expect(fold([], { proofs: [sent(COORD)] }).sola).toEqual({ enabled: true, source: "proven" });
    expect(fold([], { proofs: [sent(HOST)] }).sola.enabled).toBe(false);
    expect(fold([], { proofs: [sent(GUEST)] }).sola.enabled).toBe(false);
    expect(fold([cap(HOST, 200, "sola", false)], { proofs: [sent(CURATOR)] }).sola).toMatchObject({ enabled: false, source: "record" });
  });

  test("an explicit off always wins over proven history; an explicit on wins over nothing", () => {
    const got = fold([cap(HOST, 200, "poap", false), cap(HOST, 200, "echo", true)], { proofs: [proof("poap", HOST)], live: true });
    expect(got.poap).toMatchObject({ enabled: false, source: "record" });
    expect(got.echo).toMatchObject({ enabled: true, source: "record" });
    expect(got.live).toEqual({ enabled: true, source: "proven" });
  });

  test("an invalid off record does not hide proven history", () => {
    expect(fold([cap(GUEST, 200, "poap", false)], { proofs: [proof("poap", HOST)] }).poap.enabled).toBe(true);
  });

  test("proofs are read from the records that show a capability was used", () => {
    expect([...PROOF_TYPES].sort()).toEqual(["arc/file", "arc/item", "live/report", "live/say", "poap/drop", "sola/pick", "sola/sent"]);
    expect(proofOf("poap/drop", "d1", { title: "章", event: EVENT })).toEqual({ event: EVENT, capability: "poap", anyone: false });
    expect(proofOf("poap/drop", "d1", { title: "章" })).toBeUndefined();
    expect(proofOf("live/say", "s1", { event: EVENT, text: "hi" })).toEqual({ event: EVENT, capability: "live", anyone: true });
    expect(proofOf("live/report", EVENT, { event: EVENT, title: "x" })).toEqual({ event: EVENT, capability: "live", anyone: false });
    expect(proofOf("sola/pick", EVENT, { send: true })).toEqual({ event: EVENT, capability: "sola", anyone: false });
    expect(proofOf("sola/pick", EVENT, { send: false })).toBeUndefined();
    for (const state of ["sent", "pending"])
      expect(proofOf("sola/sent", EVENT, { state, id: "5" })).toEqual({
        event: EVENT,
        capability: "sola",
        anyone: false,
        reviewersOnly: true,
      });
    for (const state of ["queued", "unlisted", "cancelled", "failed", undefined])
      expect(proofOf("sola/sent", EVENT, { state, id: "5" })).toBeUndefined();
    expect(proofOf("arc/file", "f1", { event: EVENT })).toEqual({ event: EVENT, capability: "archive", anyone: true });
    expect(proofOf("arc/item", "i1", { event: EVENT })).toEqual({ event: EVENT, capability: "archive", anyone: true });
    expect(proofOf("arc/item", "i1", { event: "" })).toBeUndefined();
    expect(proofOf("arc/item", "i1", { event: "x".repeat(601) })).toBeUndefined();
    expect(proofOf("arc/item", "i1", { event: 3 })).toBeUndefined();
    expect(proofOf("ev/event", "k1", { event: EVENT })).toBeUndefined();
    expect(proofOf("poap/drop", "d1", null)).toBeUndefined();
  });

  test("folding thousands of records and proofs stays fast", () => {
    const records = Array.from({ length: 20_000 }, (_, i) =>
      cap(i % 2 === 0 ? HOST : GUEST, i, CAPABILITY_IDS[i % 8] ?? "live", i % 3 === 0),
    );
    const proofs = Array.from({ length: 20_000 }, (_, i) =>
      proof(CAPABILITY_IDS[i % 8] ?? "live", i % 2 === 0 ? HOST : GUEST, i, i % 5 === 0),
    );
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

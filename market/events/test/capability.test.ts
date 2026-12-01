import { CAPABILITY_IDS } from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { Ev, EventKey, EventsModel, SetCapabilityInput } from "../src/model.ts";
import { eventPhase, eventRole, publicEventOf, slotOwnerOf, spaceStatusOf } from "../src/select.ts";
import { modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const OTHER = "did:zu:other";
const CREW = "did:zu:crew";
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coord";
const STRANGER = "did:zu:stranger";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ID = `${HOST}~k1`;
const KEY: EventKey = { city: CITY, event: ID };
const body = (extra: object = {}) => ({
  title: "读书会",
  start: NOW + 48 * HOUR,
  end: NOW + 50 * HOUR,
  place: "天台",
  about: "",
  ...extra,
});

async function setup(options: { offline?: boolean; extra?: object } = {}): Promise<{ device: TestDevice; api: EventsModel }> {
  const device = start(events, {
    me: HOST,
    residents: [HOST, COHOST, GUEST, OTHER, CREW, CURATOR, COORD],
    now: NOW,
    ...(options.offline ? { offline: true } : {}),
  });
  device.office("curator", [CURATOR]);
  device.office("coordinator", [COORD]);
  device.seed(HOST, { type: "ev/event", key: "k1", to: CITY, at: NOW - 60_000, body: body({ crew: [CREW], ...options.extra }) });
  device.seed(HOST, { type: "ev/hosts", key: ID, to: CITY, at: NOW - 50_000, body: { hosts: [HOST, COHOST] } });
  const api = await modelOn(device);
  return { device, api };
}

const set = (api: EventsModel, capability: SetCapabilityInput["capability"], enabled: boolean, key: EventKey = KEY) =>
  api.setCapability({ key, capability, enabled });

describe("setCapability", () => {
  test("a host turns capabilities on and off, each on its own path, and the fold follows", async () => {
    const { device, api } = await setup();
    for (const id of CAPABILITY_IDS) expect(one(api, ID).capabilities[id]).toEqual({ enabled: false, source: "default" });
    expect(await set(api, "poap", true)).toEqual({ ok: true, data: undefined });
    expect(await set(api, "live", true)).toEqual({ ok: true, data: undefined });
    expect(device.records("ev/capability").map((r) => [r.header.by, r.header.key, r.body])).toEqual([
      [HOST, `${ID}~poap`, { event: ID, capability: "poap", enabled: true }],
      [HOST, `${ID}~live`, { event: ID, capability: "live", enabled: true }],
    ]);
    expect(one(api, ID).capabilities.poap).toMatchObject({ enabled: true, source: "record", by: HOST });
    expect("checkin" in one(api, ID).capabilities).toBe(false);
    expect(one(api, ID).checkin).toBe("off");
    expect(await set(api, "poap", false)).toEqual({ ok: true, data: undefined });
    expect(device.records("ev/capability")).toHaveLength(2);
    expect(one(api, ID).capabilities.poap.enabled).toBe(false);
    expect(one(api, ID).capabilities.live.enabled).toBe(true);
  });

  test("a current co-host may set capabilities", async () => {
    const { device, api } = await setup();
    device.as(COHOST);
    expect(await set(api, "archive", true)).toEqual({ ok: true, data: undefined });
    expect(one(api, ID).capabilities.archive).toMatchObject({ enabled: true, by: COHOST });
  });

  test.each([
    ["an attendee", GUEST],
    ["crew", CREW],
    ["a curator", CURATOR],
    ["a coordinator", COORD],
    ["a non-resident", STRANGER],
    ["nobody signed in", ""],
  ])("%s is refused and nothing is written", async (_, who) => {
    const { device, api } = await setup();
    if (who === GUEST) await api.join(one(api, ID));
    device.as(who);
    const got = await set(api, "poap", true);
    expect(got).toEqual({ ok: false, error: { code: "forbidden", retryable: false, messageKey: "仅发起人可执行此操作" } });
    expect(device.records("ev/capability")).toEqual([]);
    expect(device.askedForIdentity).toBe(0);
  });

  test("a co-host who was removed is refused", async () => {
    const { device, api } = await setup();
    await api.setHosts(one(api, ID), [HOST]);
    device.as(COHOST);
    expect(await set(api, "poap", true)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  test("unknown ids, wrong kinds of value, unknown events and another city's key are refused at the boundary", async () => {
    const { device, api } = await setup();
    const raw = api.setCapability as (input: object) => ReturnType<EventsModel["setCapability"]>;
    expect(await raw({ key: KEY, capability: "calendar", enabled: true })).toEqual({
      ok: false,
      error: { code: "invalid", field: "capability", retryable: false, messageKey: "这个能力不在本场可选范围内" },
    });
    expect(await raw({ key: KEY, capability: "__proto__", enabled: true })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "capability" },
    });
    expect(await raw({ key: KEY, capability: "poap", enabled: "yes" })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "enabled" },
    });
    expect(await raw({ key: KEY, capability: "poap", enabled: null })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "enabled" },
    });
    expect(await raw({ key: KEY, capability: "poap" })).toMatchObject({ ok: false, error: { code: "invalid", field: "enabled" } });
    expect(await raw({ key: { city: CITY }, capability: "poap", enabled: true })).toMatchObject({
      ok: false,
      error: { code: "invalid", field: "key" },
    });
    expect(await set(api, "poap", true, { city: CITY, event: `${HOST}~nope` })).toEqual({
      ok: false,
      error: { code: "not_found", retryable: false, messageKey: "未找到活动" },
    });
    expect(await set(api, "poap", true, { city: "did:zu:else", event: ID })).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(await set(api, "poap", true, { city: CITY, event: "x".repeat(10_000) })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(device.records("ev/capability")).toEqual([]);
  });

  test("offline the switch lands on this device as pending, then syncs once without a second record", async () => {
    const { device, api } = await setup({ offline: true });
    expect(await set(api, "live", true)).toEqual({ ok: true, data: undefined });
    expect(one(api, ID).capabilities.live).toMatchObject({ enabled: true, pending: true });
    device.online(true);
    await device.settle();
    expect(one(api, ID).capabilities.live).toMatchObject({ enabled: true, pending: false });
    expect(device.records("ev/capability")).toHaveLength(1);
  });
});

describe("old events (D4) and history after closing (D5)", () => {
  test("history proves poap, live and sola; the rest stay off", async () => {
    const { device, api } = await setup();
    device.seed(HOST, { type: "poap/drop", key: "d1", to: CITY, at: NOW - 10_000, body: { title: "章", event: ID } });
    device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 9_000, body: { event: ID, text: "hi" } });
    device.seed(COORD, { type: "sola/pick", key: ID, to: CITY, at: NOW - 8_000, body: { send: true } });
    device.seed(GUEST, { type: "poap/drop", key: "fake", to: CITY, at: NOW - 7_000, body: { title: "假", event: `${HOST}~k2` } });
    await device.settle();
    const caps = one(api, ID).capabilities;
    expect(caps.poap).toEqual({ enabled: true, source: "proven" });
    expect(caps.live).toEqual({ enabled: true, source: "proven" });
    expect(caps.sola).toEqual({ enabled: true, source: "proven" });
    for (const id of ["archive", "zutalk", "echo", "post", "podcast"] as const) expect(caps[id].enabled).toBe(false);
  });

  test("an explicit off wins over history, and the history stays", async () => {
    const { device, api } = await setup();
    device.seed(HOST, { type: "poap/drop", key: "d1", to: CITY, at: NOW - 10_000, body: { title: "章", event: ID } });
    device.seed(GUEST, { type: "poap/claim", key: "d1", to: CITY, at: NOW - 9_000, body: {} });
    await device.settle();
    expect(one(api, ID).capabilities.poap.source).toBe("proven");
    await set(api, "poap", false);
    expect(one(api, ID).capabilities.poap).toMatchObject({ enabled: false, source: "record" });
    expect(device.records("poap/drop")).toHaveLength(1);
    expect(device.records("poap/claim")).toHaveLength(1);
  });

  test("an unrelated record keeps the event, and its capabilities, the same object", async () => {
    const { device, api } = await setup();
    await set(api, "poap", true);
    const before = one(api, ID);
    device.seed(OTHER, { type: "ev/event", key: "k9", to: CITY, at: NOW - 1000, body: body({ title: "别的" }) });
    device.seed(GUEST, { type: "live/say", key: "s9", to: CITY, at: NOW - 1000, body: { event: `${OTHER}~k9`, text: "hi" } });
    await device.settle();
    expect(snapOf(api).world.has(`${OTHER}~k9`)).toBe(true);
    expect(one(api, ID)).toBe(before);
  });
});

describe("selectors for the pages", () => {
  const owner = (e: Ev) => slotOwnerOf(e, "public", "attendee", eventPhase(e, NOW), "/events");

  test("an owner names the event and its id", async () => {
    const { api } = await setup();
    expect(owner(one(api, ID))).toEqual({ event: KEY, sub: ID, phase: "before", surface: "public", role: "attendee", from: "/events" });
  });

  test("phases follow the clock and the host's state", async () => {
    const { api } = await setup();
    const e = one(api, ID);
    expect(eventPhase(e, NOW)).toBe("before");
    expect(eventPhase(e, e.start - HOUR)).toBe("day");
    expect(eventPhase(e, e.start + HOUR)).toBe("day");
    expect(eventPhase(e, (e.end ?? 0) + HOUR)).toBe("after");
    expect(eventPhase({ ...e, state: "live" }, NOW)).toBe("day");
    expect(eventPhase({ ...e, state: "ended" }, NOW)).toBe("after");
    expect(eventPhase({ ...e, state: "cancelled" }, e.start)).toBe("cancelled");
    expect(eventPhase({ ...e, tz: "Not/AZone" }, NOW)).toBe("before");
  });

  test("roles: host, co-host, crew, curator, coordinator, attendee, visitor", async () => {
    const { device, api } = await setup();
    const e = one(api, ID);
    const city = snapOf(api).city;
    expect(eventRole(e, HOST, city)).toBe("host");
    expect(eventRole(e, COHOST, city)).toBe("steward");
    expect(eventRole(e, CREW, city)).toBe("crew");
    device.as(CURATOR);
    await device.settle();
    expect(eventRole(e, CURATOR, snapOf(api).city)).toBe("curator");
    device.as(COORD);
    await device.settle();
    expect(eventRole(e, COORD, snapOf(api).city)).toBe("space-admin");
    device.as(GUEST);
    await device.settle();
    expect(eventRole(e, GUEST, snapOf(api).city)).toBe("attendee");
    expect(eventRole(e, "", snapOf(api).city)).toBe("visitor");
    expect(
      eventRole(e, STRANGER, {
        ...(snapOf(api).city ?? { id: CITY, name: "", loaded: true, members: new Set(), reviewer: false }),
        member: false,
      }),
    ).toBe("visitor");
  });

  test("the public view carries only what the person may see", async () => {
    const { device, api } = await setup({ extra: { approve: true, checkin: "self", checkinCode: "venue-secret-123", plan: 20 } });
    device.as(OTHER);
    await api.join(one(api, ID));
    device.as(GUEST);
    await api.join(one(api, ID));
    device.as(HOST);
    await api.decide({ key: KEY, whos: [OTHER], decision: "decline", reason: "名额已满-私密理由" });
    await api.decide({ key: KEY, whos: [GUEST], decision: "decline", reason: "请补充资料" });
    await api.review(one(api, ID), true).catch(() => undefined);
    device.as(GUEST);
    await device.settle();
    const view = publicEventOf(snapOf(api), KEY, NOW);
    expect(view).toBeDefined();
    const text = JSON.stringify(view, (_, v) => (v instanceof Map || v instanceof Set ? [...v] : v));
    for (const secret of [OTHER, CREW, "venue-secret-123", "名额已满-私密理由"]) expect(text).not.toContain(secret);
    expect(view?.role).toBe("attendee");
    expect(view?.mySignup).toBe("rejected");
    expect(view?.myDecline).toBe("请补充资料");
    expect(view?.access).toEqual({
      canView: true,
      canEdit: false,
      canManageGuests: false,
      canReview: false,
      canCheckIn: false,
      canUpload: false,
    });
    expect(view?.event).toMatchObject({ key: KEY, title: "读书会", hosts: [HOST, COHOST], plan: 20, checkin: "self" });

    device.as("");
    await device.settle();
    const visitor = publicEventOf(snapOf(api), KEY, NOW);
    expect(visitor?.role).toBe("visitor");
    expect(visitor).not.toHaveProperty("mySignup");
    expect(JSON.stringify(visitor)).not.toContain(GUEST);

    device.as(HOST);
    await device.settle();
    expect(publicEventOf(snapOf(api), KEY, NOW)?.access).toMatchObject({
      canEdit: true,
      canManageGuests: true,
      canCheckIn: true,
      canUpload: true,
    });
    expect(publicEventOf(snapOf(api), { city: "did:zu:else", event: ID }, NOW)).toBeUndefined();
    expect(publicEventOf(snapOf(api), { city: CITY, event: "nope" }, NOW)).toBeUndefined();
  });

  test("the public view lists enabled capabilities only", async () => {
    const { api } = await setup({ extra: { live: true } });
    await set(api, "poap", true);
    await set(api, "archive", false);
    expect(publicEventOf(snapOf(api), KEY, NOW)?.capabilities).toEqual(["live", "poap"]);
  });

  test("the space status of an event, by its ref", async () => {
    const { device, api } = await setup({ extra: { space: "room1" } });
    device.seed(COORD, { type: "space/item", key: "room1", to: CITY, at: NOW - 100_000, body: { name: "会议室", rule: "review" } });
    await device.settle();
    expect(spaceStatusOf(snapOf(api), ID)).toMatchObject({ spaceId: "room1", spaceName: "会议室", holdId: `ev:${ID}` });
    expect(spaceStatusOf(snapOf(api), `${HOST}~nope`)).toBeUndefined();
  });
});

describe("what a failed write reports", () => {
  test("a sign-in or permission refusal under the switch is forbidden and not retried; raw text never becomes the key", async () => {
    const { device, api } = await setup();
    const store = device.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw Object.assign(new Error("401 from host: token expired"), { word: "auth" });
    };
    const out = await set(api, "poap", true);
    store.write = write;
    expect(out).toEqual({ ok: false, error: { code: "forbidden", retryable: false, messageKey: "要先登录。" } });
  });

  test("an unknown failure is said in one sentence and may be tried again", async () => {
    const { device, api } = await setup();
    const store = device.ctx.store;
    const write = store.write;
    store.write = async () => {
      throw new Error("SQLITE_BUSY: database is locked");
    };
    const out = await api.saveRules({ key: KEY, patch: { approve: true } });
    store.write = write;
    expect(out).toEqual({ ok: false, error: { code: "unavailable", retryable: true, messageKey: "这里出了问题。" } });
  });

  test("a switch handed nothing, or not an object, is refused as invalid instead of throwing", async () => {
    const { device, api } = await setup();
    const raw = api.setCapability as (input: unknown) => ReturnType<EventsModel["setCapability"]>;
    for (const input of [null, undefined, "poap", 7]) {
      expect(await raw(input)).toMatchObject({ ok: false, error: { code: "invalid", field: "key", retryable: false } });
    }
    expect(device.records("ev/capability")).toEqual([]);
  });
});

import { start, type TestDevice } from "@pol/app-kit/testing";
import { describe, expect, expectTypeOf, test, vi } from "vitest";
import * as events from "../src/index.ts";
import { DRAFT_MAX, type EventKey, type SaveRulesInput } from "../src/model.ts";
import { publicEventOf } from "../src/select.ts";
import type { EventsDriver } from "./cmd-driver.ts";
import { modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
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

async function setup(options: { offline?: boolean; extra?: object } = {}): Promise<{ device: TestDevice; api: EventsDriver }> {
  const device = start(events, {
    me: HOST,
    residents: [HOST, COHOST, GUEST, CREW, CURATOR, COORD],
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

const rules = (api: EventsDriver, patch: SaveRulesInput["patch"], key: EventKey = KEY) => api.saveRules({ key, patch });
const OK = { ok: true, data: undefined };
const eventWrites = (device: TestDevice): number => device.records("ev/event").length + device.records("ev/edit").length;

describe("saveRules: the contract at compile time", () => {
  test("only the four rule fields; plan alone may be null", () => {
    expectTypeOf<SaveRulesInput["patch"]>().toEqualTypeOf<
      Readonly<{ approve?: boolean; plan?: number | null; checkin?: "off" | "self" | "host"; live?: boolean }>
    >();
    // @ts-expect-error the title is content: the edit page changes it, never a rule
    const title: SaveRulesInput = { key: KEY, patch: { title: "x" } };
    // @ts-expect-error approve cannot be cleared, only set
    const cleared: SaveRulesInput = { key: KEY, patch: { approve: null } };
    // @ts-expect-error no such check-in mode
    const door: SaveRulesInput = { key: KEY, patch: { checkin: "door" } };
    const plan: SaveRulesInput = { key: KEY, patch: { plan: null } };
    expect([title, cleared, door, plan]).toHaveLength(4);
  });
});

describe("saveRules", () => {
  test("a host sets each rule; what is left out stays, and null clears the plan", async () => {
    const { api } = await setup();
    expect(await rules(api, { approve: true, plan: 30 })).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ approve: true, plan: 30, checkin: "off" });
    expect(await rules(api, { checkin: "host" })).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ approve: true, plan: 30, checkin: "host", title: "读书会", place: "天台" });
    expect(await rules(api, { plan: null })).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ approve: true, plan: null, checkin: "host" });
    expect(await rules(api, { approve: false, checkin: "off" })).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ approve: false, plan: null, checkin: "off" });
  });

  test("an empty patch, or one that changes nothing, writes nothing", async () => {
    const { device, api } = await setup({ extra: { plan: 12 } });
    const before = eventWrites(device);
    expect(await rules(api, {})).toEqual(OK);
    expect(await rules(api, { plan: 12, approve: false, checkin: "off", live: false })).toEqual(OK);
    expect(eventWrites(device)).toBe(before);
    expect(device.records("ev/capability")).toEqual([]);
  });

  test("the switches are independent: live alone turns on neither check-in nor any other capability", async () => {
    const { api } = await setup();
    expect(await rules(api, { live: true })).toEqual(OK);
    const e = one(api, ID);
    expect(e.live).toBe(true);
    expect(e.checkin).toBe("off");
    expect(e.capabilities).toEqual({ live: expect.objectContaining({ enabled: true, source: "record" }) });
    expect(await rules(api, { checkin: "self" })).toEqual(OK);
    expect(one(api, ID).capabilities.live.enabled).toBe(true);
    expect(one(api, ID).checkinCode).not.toBe("");
  });

  test("the live rule and the live capability stay in step, whichever way it is switched", async () => {
    const { device, api } = await setup();
    expect(await rules(api, { live: true })).toEqual(OK);
    expect(device.records("ev/capability").map((r) => r.body)).toEqual([{ event: ID, capability: "live", enabled: true }]);
    expect(await api.setCapability({ key: KEY, capability: "live", enabled: false })).toEqual(OK);
    expect(one(api, ID).live).toBeUndefined();
    expect(one(api, ID).capabilities.live.enabled).toBe(false);
    expect(await api.setCapability({ key: KEY, capability: "live", enabled: true })).toEqual(OK);
    expect(one(api, ID).live).toBe(true);
    expect(await rules(api, { live: false })).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ capabilities: { live: { enabled: false, source: "record" } } });
    expect(one(api, ID).live).toBeUndefined();
    expect(device.records("ev/capability")).toHaveLength(1);
  });

  test("an event whose body has live on but no capability record gets the record once its live rule is saved again", async () => {
    const { device, api } = await setup({ extra: { live: true } });
    expect(one(api, ID).capabilities.live).toMatchObject({ enabled: true, source: "proven" });
    expect(await rules(api, { live: true })).toEqual(OK);
    expect(device.records("ev/capability").map((r) => r.body)).toEqual([{ event: ID, capability: "live", enabled: true }]);
    expect(one(api, ID).capabilities.live.source).toBe("record");
  });

  test("live has one authority, the capability record: switching it writes only that record, and the event's live follows it", async () => {
    const { device, api } = await setup();
    const before = eventWrites(device);
    expect(await rules(api, { live: true })).toEqual(OK);
    expect(await api.setCapability({ key: KEY, capability: "live", enabled: false })).toEqual(OK);
    expect(await api.setCapability({ key: KEY, capability: "live", enabled: true })).toEqual(OK);
    expect(eventWrites(device)).toBe(before);
    expect(device.records("ev/event").map((r) => r.body)).not.toContainEqual(expect.objectContaining({ live: true }));
    expect(one(api, ID)).toMatchObject({ live: true, capabilities: { live: { enabled: true, source: "record" } } });
  });

  test.each([
    ["saving the live rule", (api: EventsDriver) => rules(api, { live: true })],
    ["switching the live capability", (api: EventsDriver) => api.setCapability({ key: KEY, capability: "live", enabled: true })],
  ])("when the live write fails while %s, the event is not live anywhere, and trying again makes it live", async (_, turn) => {
    const { device, api } = await setup();
    const write = device.ctx.store.write.bind(device.ctx.store);
    const fail = vi.spyOn(device.ctx.store, "write").mockImplementation(async (input) => {
      if (input.type === "ev/capability") throw new Error("write failed");
      return write(input);
    });
    expect(await turn(api)).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } });
    expect(one(api, ID).live).toBeUndefined();
    expect(one(api, ID).capabilities.live.enabled).toBe(false);
    fail.mockRestore();
    device.tick(1000);
    expect(await turn(api)).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ live: true, capabilities: { live: { enabled: true } } });
  });

  test("a body that says live, from before the record, gives way to an explicit off", async () => {
    const { api } = await setup({ extra: { live: true } });
    expect(one(api, ID).live).toBe(true);
    expect(await api.setCapability({ key: KEY, capability: "live", enabled: false })).toEqual(OK);
    expect(one(api, ID).live).toBeUndefined();
  });

  test("a co-host saves rules through their own edit record", async () => {
    const { device, api } = await setup();
    device.as(COHOST);
    expect(await rules(api, { approve: true, plan: 8 })).toEqual(OK);
    expect(device.records("ev/edit").filter((r) => r.header.by === COHOST)).toHaveLength(1);
    expect(one(api, ID)).toMatchObject({ approve: true, plan: 8 });
  });

  test("a coordinator, though not a host, saves rules through their own edit record", async () => {
    const { device, api } = await setup();
    device.as(COORD);
    expect(await rules(api, { approve: true, plan: 8 })).toEqual(OK);
    expect(device.records("ev/edit").filter((r) => r.header.by === COORD)).toHaveLength(1);
    expect(one(api, ID)).toMatchObject({ approve: true, plan: 8, hosts: [HOST, COHOST] });
  });

  test.each([
    ["an attendee", GUEST],
    ["crew", CREW],
    ["a curator", CURATOR],
    ["a non-resident", STRANGER],
    ["nobody signed in", ""],
  ])("%s is refused and nothing is written", async (_, who) => {
    const { device, api } = await setup();
    if (who === GUEST) await api.join(one(api, ID));
    const before = eventWrites(device);
    device.as(who);
    expect(await rules(api, { approve: true })).toMatchObject({
      ok: false,
      error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." },
    });
    expect(await rules(api, { live: true })).toMatchObject({ ok: false, error: { code: "forbidden" } });
    expect(eventWrites(device)).toBe(before);
    expect(device.records("ev/capability")).toEqual([]);
    expect(device.askedForIdentity).toBe(0);
  });

  test("a co-host who was removed is refused", async () => {
    const { api, device } = await setup();
    await api.setHosts(one(api, ID), [HOST]);
    device.as(COHOST);
    expect(await rules(api, { approve: true })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  });

  test("the boundary: only rule fields, each of its own kind; unknown events and other cities' keys are not found", async () => {
    const { device, api } = await setup();
    const raw = api.saveRules as (input: unknown) => ReturnType<EventsDriver["saveRules"]>;
    const invalid = (field: string) => ({ ok: false, error: expect.objectContaining({ code: "invalid", field, retryable: false }) });
    expect(await raw({ key: KEY, patch: { title: "改名" } })).toEqual(invalid("title"));
    expect(await raw({ key: KEY, patch: { approve: true, hosts: [GUEST] } })).toEqual(invalid("hosts"));
    expect(await raw({ key: KEY, patch: { __proto__: { approve: true }, checkinCode: "x" } })).toEqual(invalid("checkinCode"));
    expect(await raw({ key: KEY, patch: { approve: null } })).toEqual(invalid("approve"));
    expect(await raw({ key: KEY, patch: { approve: "yes" } })).toEqual(invalid("approve"));
    for (const plan of [0, -1, 1.5, 1_000_000, Number.NaN, Number.POSITIVE_INFINITY, "20"])
      expect(await raw({ key: KEY, patch: { plan } })).toEqual(invalid("plan"));
    expect(await raw({ key: KEY, patch: { plan: 999_999 } })).toEqual(OK);
    expect(await raw({ key: KEY, patch: { plan: 1 } })).toEqual(OK);
    for (const checkin of ["door", "", null, true]) expect(await raw({ key: KEY, patch: { checkin } })).toEqual(invalid("checkin"));
    expect(await raw({ key: KEY, patch: { live: 1 } })).toEqual(invalid("live"));
    expect(await raw({ key: KEY, patch: null })).toEqual(invalid("patch"));
    expect(await raw({ key: KEY, patch: [true] })).toEqual(invalid("patch"));
    expect(await raw({ key: KEY })).toEqual(invalid("patch"));
    expect(await raw({ key: { city: CITY }, patch: {} })).toEqual(invalid("key"));
    expect(await raw(null)).toEqual(invalid("key"));
    expect(await rules(api, { approve: true }, { city: CITY, event: `${HOST}~nope` })).toMatchObject({
      ok: false,
      error: { code: "not_found", retryable: false, messageKey: "Event not found" },
    });
    expect(await rules(api, { approve: true }, { city: "did:zu:else", event: ID })).toMatchObject({
      ok: false,
      error: { code: "not_found" },
    });
    expect(one(api, ID)).toMatchObject({ approve: false, plan: 1 });
    expect(device.records("ev/capability")).toEqual([]);
  });

  test("offline the rules land on this device as pending, then sync once", async () => {
    const { device, api } = await setup({ offline: true });
    expect(await rules(api, { approve: true, plan: null, live: true })).toEqual(OK);
    expect(one(api, ID)).toMatchObject({ approve: true, live: true, capabilities: { live: { enabled: true, pending: true } } });
    device.online(true);
    await device.settle();
    expect(one(api, ID).capabilities.live).toMatchObject({ enabled: true, pending: false });
    expect(device.records("ev/capability")).toHaveLength(1);
    expect(one(api, ID).approve).toBe(true);
  });

  test("an unrelated rule change keeps the other events the same objects", async () => {
    const { device, api } = await setup();
    device.seed(GUEST, { type: "ev/event", key: "k2", to: CITY, at: NOW - 30_000, body: body({ title: "夜跑" }) });
    device.online(true);
    await device.settle();
    const other = one(api, `${GUEST}~k2`);
    expect(await rules(api, { approve: true })).toEqual(OK);
    expect(one(api, `${GUEST}~k2`)).toBe(other);
  });
});

describe("creating with capabilities, and closing one (D5)", () => {
  test("offline: the event and its chosen capabilities land as pending; back online, one event and one record each", async () => {
    const device = start(events, { me: HOST, residents: [HOST, GUEST], now: NOW, offline: true });
    const api = await modelOn(device);
    const { id } = await api.create({ title: "茶会", place: "天台", start: NOW + 24 * HOUR, end: NOW + 26 * HOUR }, ["live"]);
    expect(one(api, id)).toMatchObject({ pending: true, live: true, checkin: "off" });
    expect(one(api, id).capabilities.live).toMatchObject({ enabled: true, pending: true });
    device.online(true);
    await device.settle();
    expect(device.records("ev/event")).toHaveLength(1);
    expect(device.records("ev/capability")).toHaveLength(1);
    expect(snapOf(api).world.size).toBe(1);
    expect(one(api, id)).toMatchObject({ pending: false, capabilities: { live: { enabled: true, pending: false } } });
  });

  test("a copy is made with its chosen capabilities in the same action", async () => {
    const { device, api } = await setup({ offline: true });
    const { id } = await api.copy(one(api, ID), { title: "读书会", start: NOW + 72 * HOUR, end: NOW + 74 * HOUR }, ["live"]);
    expect(one(api, id).capabilities.live).toMatchObject({ enabled: true, pending: true });
    device.online(true);
    await device.settle();
    expect(device.records("ev/capability").map((r) => r.body)).toEqual([{ event: id, capability: "live", enabled: true }]);
  });

  test("a capability write that fails leaves one event and says what is unfinished; finishing it on that id makes no second event", async () => {
    const device = start(events, { me: HOST, residents: [HOST, COHOST], now: NOW });
    const api = await modelOn(device);
    const write = device.ctx.store.write.bind(device.ctx.store);
    const fail = vi.spyOn(device.ctx.store, "write").mockImplementation(async (input) => {
      if (input.type === "ev/capability" && input.key.endsWith("~live")) throw new Error("write failed");
      return write(input);
    });
    const fields = { title: "半途", place: "天台", start: NOW + 24 * HOUR };
    const made = await api.create(fields, ["live"]);
    expect(made.unfinished).toEqual(["live"]);
    expect([...snapOf(api).world.values()].filter((e) => e.title === "半途")).toHaveLength(1);
    fail.mockRestore();
    device.tick(1000);
    expect(await api.setCapability({ key: { city: CITY, event: made.id }, capability: "live", enabled: true })).toEqual(OK);
    await device.settle();
    expect([...snapOf(api).world.values()].filter((e) => e.title === "半途")).toHaveLength(1);
    expect(one(api, made.id).capabilities.live.enabled).toBe(true);
  });

  test("a host list that fails to write is unfinished too, and the event stays one", async () => {
    const device = start(events, { me: HOST, residents: [HOST, COHOST], now: NOW });
    const api = await modelOn(device);
    const write = device.ctx.store.write.bind(device.ctx.store);
    vi.spyOn(device.ctx.store, "write").mockImplementation(async (input) => {
      if (input.type === "ev/hosts") throw new Error("write failed");
      return write(input);
    });
    const made = await api.copy(one(api, (await api.create({ title: "原场", start: NOW + HOUR })).id), {
      title: "再办",
      start: NOW + 48 * HOUR,
      hosts: [HOST, COHOST],
    });
    expect(made.unfinished).toEqual(["hosts"]);
    expect([...snapOf(api).world.values()].filter((e) => e.title === "再办")).toHaveLength(1);
  });

  test("a capability that is not one refuses the whole create: no event, no switch", async () => {
    const device = start(events, { me: HOST, residents: [HOST], now: NOW });
    const api = await modelOn(device);
    const create = api.create as (fields: object, capabilities: readonly string[]) => ReturnType<EventsDriver["create"]>;
    await expect(create({ title: "茶会", place: "天台", start: NOW + 24 * HOUR }, ["live", "poap"])).rejects.toMatchObject({
      code: "invalid",
      field: "capabilities",
    });
    expect(device.records("ev/event")).toEqual([]);
    expect(device.records("ev/capability")).toEqual([]);
    expect(snapOf(api).world.size).toBe(0);
  });

  test("every capability off: the event publishes with none of them on", async () => {
    const device = start(events, { me: HOST, residents: [HOST], now: NOW });
    const api = await modelOn(device);
    const { id } = await api.create({ title: "茶会", place: "天台", start: NOW + 24 * HOUR, end: NOW + 26 * HOUR });
    const view = publicEventOf(snapOf(api), { city: CITY, event: id }, NOW);
    expect(view?.capabilities).toEqual([]);
    expect(one(api, id).checkin).toBe("off");
    expect(device.records("ev/capability")).toEqual([]);
  });

  test("closing a capability stops it on the page, while what it left stays as it was", async () => {
    const { device, api } = await setup();
    device.seed(GUEST, { type: "live/say", key: "s1", to: CITY, at: NOW - 10_000, body: { event: ID, text: "hi" } });
    device.online(true);
    await device.settle();
    expect(publicEventOf(snapOf(api), KEY, NOW)?.capabilities).toEqual(["live"]);
    expect(await api.setCapability({ key: KEY, capability: "live", enabled: false })).toEqual(OK);
    expect(publicEventOf(snapOf(api), KEY, NOW)?.capabilities).toEqual([]);
    expect(device.records("live/say")).toHaveLength(1);
    expect(one(api, ID).capabilities.live).toMatchObject({ enabled: false, source: "record" });
  });
});

describe("drafts kept on this device for the trip to the workshop", () => {
  test("kept by key, read back, and let go with an empty text; never sent anywhere", async () => {
    const device = start(events, { me: HOST, residents: [HOST], now: NOW, offline: true });
    const api = await modelOn(device);
    expect(await api.draft("new")).toBe("");
    await api.keepDraft("new", '{"title":"读书会"}');
    await api.keepDraft("copy:x", "other");
    expect(await api.draft("new")).toBe('{"title":"读书会"}');
    expect(await api.draft("copy:x")).toBe("other");
    await api.keepDraft("new", "");
    expect(await api.draft("new")).toBe("");
    expect(await api.draft("copy:x")).toBe("other");
    device.online(true);
    await device.settle();
    expect(device.records().filter((r) => r.header.type.startsWith("events/"))).toEqual([]);
  });

  test("a draft too long, or under a key that is not one, is refused", async () => {
    const device = start(events, { me: HOST, residents: [HOST], now: NOW });
    const api = await modelOn(device);
    await expect(api.keepDraft("new", "x".repeat(DRAFT_MAX + 1))).rejects.toThrow();
    await expect(api.keepDraft("", "x")).rejects.toThrow();
    await expect(api.keepDraft("a".repeat(201), "x")).rejects.toThrow();
    expect(await api.draft("new")).toBe("");
    await api.keepDraft("new", "x".repeat(DRAFT_MAX));
    expect((await api.draft("new")).length).toBe(DRAFT_MAX);
  });
});

describe("proxy creation and imported Social Layer host attribution", () => {
  test("a reviewer creating an event for a plain display-name host is not forced onto ev/hosts", async () => {
    const device = start(events, { me: HOST, residents: [HOST], roles: ["curator"], now: NOW, offline: true });
    const api = await modelOn(device);
    const { id } = await api.create({
      title: "外部嘉宾分享",
      place: "4Seas",
      start: NOW + 24 * HOUR,
      hosts: ["清迈独立乐手"],
    });
    expect(one(api, id).hosts).toEqual(["清迈独立乐手"]);
  });

  test("imported events attribute hosts via sola/account rather than the importer", async () => {
    const device = start(events, { me: HOST, residents: [HOST, COHOST], roles: ["curator"], now: NOW });
    device.seed(HOST, {
      type: "ev/event",
      key: "sola-55",
      to: CITY,
      at: NOW - 60_000,
      body: {
        title: "外部活动",
        start: NOW + 24 * HOUR,
        end: NOW + 26 * HOUR,
        place: "4Seas",
        about: "",
        src: { from: "Social Layer", id: "55", group: "4Seas", host: "4Seas" },
        srcHosts: [{ id: "u55", name: "4Seas", image: "", url: "https://app.sola.day/profile/u55", own: true }],
      },
    });
    device.seed(HOST, {
      type: "sola/account",
      key: "u55",
      to: CITY,
      at: NOW - 30_000,
      body: { from: "Social Layer", who: COHOST, on: true },
    });
    const api = await modelOn(device);
    const ev = one(api, `${HOST}~sola-55`);
    expect(ev.hosts).toEqual([COHOST]);
    expect(ev.srcHosts[0]?.who).toBe(COHOST);
  });
});

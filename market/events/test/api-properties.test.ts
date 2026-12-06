import { start, type TestDevice } from "@pol/app-kit/testing";
import fc from "fast-check";
import { afterEach, describe, expect, test, vi } from "vitest";
import { bodyFor } from "../src/api.ts";
import * as events from "../src/index.ts";
import type { BatchGuestsOutcome, EventKey, EvFields } from "../src/model.ts";
import type { EventsDriver } from "./cmd-driver.ts";
import { modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const WAITS = "did:zu:waits";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ID = `${HOST}~k1`;
const KEY: EventKey = { city: CITY, event: ID };

afterEach(() => {
  vi.restoreAllMocks();
});

async function setup(): Promise<{ device: TestDevice; api: EventsDriver }> {
  const device = start(events, { me: HOST, residents: [HOST, COHOST, WAITS], now: NOW });
  device.seed(HOST, {
    type: "ev/event",
    key: "k1",
    to: CITY,
    at: NOW - HOUR,
    body: { title: "读书会", start: NOW + 48 * HOUR, end: NOW + 50 * HOUR, place: "天台", about: "", approve: true },
  });
  device.seed(WAITS, { type: "ev/join", key: ID, to: CITY, at: NOW - HOUR / 2, body: {} });
  const api = await modelOn(device);
  return { device, api };
}

const fieldsArb: fc.Arbitrary<EvFields> = fc.record(
  {
    title: fc.string({ minLength: 1, maxLength: 20 }).filter((text) => text.trim() !== ""),
    about: fc.string({ maxLength: 20 }),
    place: fc.string({ maxLength: 20 }),
    start: fc.integer({ min: NOW, max: NOW + 100 * HOUR }),
    allDay: fc.boolean(),
    approve: fc.boolean(),
    plan: fc.option(fc.integer({ min: 1, max: 99 }), { nil: null }),
    tags: fc.array(fc.string({ maxLength: 6 }), { maxLength: 3 }),
  },
  { requiredKeys: ["title"] },
);

describe("live has one authority, the capability record", () => {
  test("the body written for any form is the same whether the form says live on, off or nothing (fix 3ecc10e9e)", () => {
    fc.assert(
      fc.property(fieldsArb, fc.option(fieldsArb, { nil: undefined }), fc.boolean(), (fields, earlier, live) => {
        const base = earlier === undefined ? undefined : bodyFor(earlier, undefined, NOW - HOUR);
        expect(bodyFor({ ...fields, live }, base, NOW)).toEqual(bodyFor(fields, base, NOW));
      }),
      { numRuns: 200 },
    );
  });

  test("after any run of switches, by the rule or by the capability, an event's live is what its capability record says (fix 3ecc10e9e)", async () => {
    const stepArb = fc.record({ by: fc.constantFrom("rule", "capability"), on: fc.boolean() });
    await fc.assert(
      fc.asyncProperty(fc.array(stepArb, { minLength: 1, maxLength: 5 }), async (steps) => {
        const { device, api } = await setup();
        for (const { by, on } of steps) {
          device.tick(1000);
          const out =
            by === "rule"
              ? await api.saveRules({ key: KEY, patch: { live: on } })
              : await api.setCapability({ key: KEY, capability: "live", enabled: on });
          expect(out.ok).toBe(true);
          const e = one(api, ID);
          expect([e.live === true, e.capabilities.live.enabled]).toEqual([on, on]);
        }
        expect(device.records("ev/event").filter((r) => Object.hasOwn(r.body ?? {}, "live"))).toEqual([]);
      }),
      { numRuns: 25 },
    );
  });
});

const codes = (out: BatchGuestsOutcome): string[] =>
  out.items.map((x) => (x.status === "ok" ? "ok" : `${x.error.code}:${x.error.field ?? ""}`));

describe("a batch about guests", () => {
  test("a batch naming anyone with something that is not a string fails everyone as invalid, never turning it into a name (fix f04e52530)", async () => {
    const { device, api } = await setup();
    const decide = api.decide as (input: object) => Promise<BatchGuestsOutcome>;
    const givenArb = fc.oneof(
      fc.anything().filter((value) => typeof value !== "string"),
      fc.stringMatching(/^did:zu:[a-z]{9}$/),
      fc.integer({ min: 0, max: 9 }).map(String),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(givenArb, { maxLength: 8 }), async (whos) => {
        const out = await decide({ key: KEY, whos, decision: "approve" });
        if (whos.every((who) => typeof who === "string")) {
          const distinct = [...new Set(whos)];
          expect(out.items.map((x) => x.who)).toEqual(distinct);
          expect(out.items.map((x) => (x.status === "ok" ? "ok" : x.error.code))).toEqual(distinct.map(() => "not_found"));
        } else {
          expect(out.items.map((x) => x.who)).toEqual(whos.map((who) => (typeof who === "string" ? who : "")));
          expect(codes(out)).toEqual(whos.map(() => "invalid:whos"));
        }
      }),
      { numRuns: 150 },
    );
    expect(device.records("ev/ok")).toEqual([]);
  });

  test("approving with any reason at all is refused for everyone by field, and nothing is written (fix ad2f5c3d1)", async () => {
    const { device, api } = await setup();
    const decide = api.decide as (input: object) => Promise<BatchGuestsOutcome>;
    const reasonArb = fc.anything().filter((value) => value !== undefined);
    const whosArb = fc.uniqueArray(fc.stringMatching(/^did:zu:[a-z]{9}$/), { maxLength: 4 }).map((whos) => [WAITS, ...whos]);
    await fc.assert(
      fc.asyncProperty(whosArb, reasonArb, async (whos, reason) => {
        const out = await decide({ key: KEY, whos, decision: "approve", reason });
        expect(out.items.map((x) => x.who)).toEqual(whos);
        expect(codes(out)).toEqual(whos.map(() => "invalid:reason"));
        expect(out.items.every((x) => x.status === "failed" && !x.error.retryable)).toBe(true);
      }),
      { numRuns: 100 },
    );
    expect(device.records("ev/ok")).toEqual([]);
    expect(one(api, ID).people.get(WAITS)?.status).toBe("pending");
  });
});

describe("a create answers with what it wrote", () => {
  test("whichever later writes fail, it never throws, makes one event and names exactly what was left unwritten (fix 0d417c726)", async () => {
    const caseArb = fc.record({
      title: fc.stringMatching(/^[a-z]{4,12}$/),
      live: fc.boolean(),
      cohost: fc.boolean(),
      failLive: fc.boolean(),
      failHosts: fc.boolean(),
    });
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ title, live, cohost, failLive, failHosts }) => {
        const device = start(events, { me: HOST, residents: [HOST, COHOST], now: NOW });
        const api = await modelOn(device);
        const write = device.ctx.store.write.bind(device.ctx.store);
        const spy = vi.spyOn(device.ctx.store, "write").mockImplementation(async (input) => {
          if (failLive && input.type === "ev/capability") throw new Error("write failed");
          if (failHosts && input.type === "ev/hosts") throw new Error("write failed");
          return write(input);
        });
        const made = await api.create(
          { title, start: NOW + 24 * HOUR, ...(cohost ? { hosts: [HOST, COHOST] } : {}) },
          live ? ["live"] : [],
        );
        spy.mockRestore();
        expect(made.unfinished).toEqual([...(cohost && failHosts ? ["hosts"] : []), ...(live && failLive ? ["live"] : [])]);
        expect([...snapOf(api).world.values()].filter((e) => e.title === title).map((e) => e.id)).toEqual([made.id]);
        const e = one(api, made.id);
        expect(e.capabilities.live.enabled).toBe(live && !failLive);
        expect(e.hosts).toEqual(cohost && !failHosts ? [HOST, COHOST] : [HOST]);
      }),
      { numRuns: 40 },
    );
  });
});

describe("a taken space slot", () => {
  test("is refused by its time alone: nothing the refusal carries names the other booking (fix 5e241e5e4)", async () => {
    const caseArb = fc.record({
      booked: fc.stringMatching(/^Zq[a-z]{6,12}$/),
      from: fc.integer({ min: 0, max: 5 }),
      span: fc.integer({ min: 1, max: 4 }),
      shift: fc.integer({ min: -1, max: 1 }),
    });
    await fc.assert(
      fc.asyncProperty(caseArb, async ({ booked, from, span, shift }) => {
        const device = start(events, { me: HOST, residents: [HOST], now: NOW, offline: true, hangHost: true });
        device.office("coordinator", [HOST]);
        const held = NOW + 24 * HOUR + from * HOUR;
        device.seed(HOST, {
          type: "space/item",
          key: "room",
          to: CITY,
          at: NOW - HOUR,
          body: { name: "Room", kind: "room", rule: "direct" },
        });
        device.seed(HOST, {
          type: "space/hold",
          key: "hold",
          to: CITY,
          at: NOW - HOUR / 2,
          body: { space: "room", start: held, end: held + span * HOUR, tz: "UTC", title: booked },
        });
        const api = await modelOn(device);
        const begin = held + (shift * HOUR) / 2;
        const caught: unknown = await api.create({ title: "Mine", place: "Room", start: begin, end: begin + span * HOUR, tz: "UTC" }).then(
          () => undefined,
          (err: unknown) => err,
        );
        if (!(caught instanceof Error)) throw new Error("the overlapping event was written");
        const carried = JSON.stringify([caught.message, { ...caught }]);
        expect(carried).toContain("conflict");
        expect(carried).not.toContain(booked);
      }),
      { numRuns: 30 },
    );
  });
});

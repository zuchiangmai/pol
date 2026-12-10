import {
  bodyCid,
  claimCode,
  type Header,
  INVITE_TYPE,
  ROLE_TYPE,
  recordCid,
  SEAT_CLAIM_TYPE,
  SEAT_STEP_TYPES,
  seatDid,
  seatInviteKey,
  seatLock,
  sha256,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { expect, test } from "vitest";
import { CityService, REFRESH_WAIT_MS } from "../src/city.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const FOLD_QUERIES = 2 + SEAT_STEP_TYPES.length;
const SYNC_CALLS_PER_ALIGN = 2;

function device(sync: { now(q: object): Promise<void> }, freshMs = 5_000): { ctx: Context; city: CityService; queried: () => number } {
  const ctx = new Context();
  let queries = 0;
  ctx.provide("store");
  ctx.provide("sync");
  ctx.set("store", {
    query: async () => {
      queries += 1;
      return [];
    },
  });
  ctx.set("sync", sync);
  const city = new CityService(ctx, { city: CITY, label: "城", freshMs });
  return { ctx, city, queried: () => queries };
}

test("a governance record that arrives is folded at once, before any refresh: the city is loaded", async () => {
  const { ctx, city } = device({ now: () => new Promise<void>(() => {}) });
  expect(city.now().loaded).toBe(false);
  ctx.emit("store/batch", [{ type: "city/role", to: CITY }] as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(city.now().loaded).toBe(true);
  const other = device({ now: async () => {} });
  other.ctx.emit("store/batch", [{ type: "city/role", to: "did:zu:other" }] as never);
  other.ctx.emit("store/batch", [{ type: "ev/event", to: CITY }] as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(other.city.now().loaded).toBe(false);
});

test("the governance records that arrive together are folded once, not once for each", async () => {
  const { ctx, city, queried } = device({ now: () => new Promise<void>(() => {}) });
  ctx.emit("store/batch", [
    { type: "city/role", to: CITY },
    { type: "city/role", to: CITY },
    { type: "ev/event", to: CITY },
    { type: "city/role", to: CITY },
  ] as never);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(city.now().loaded).toBe(true);
  expect(queried()).toBe(FOLD_QUERIES);
});

test("warm device refresh returns local state immediately while syncing in the background; force waits up to REFRESH_WAIT_MS", async () => {
  let syncs = 0;
  const { ctx, city } = device({
    now: () => {
      syncs += 1;
      return new Promise<void>(() => {});
    },
  });
  ctx.emit("store/batch", [{ type: "city/role", to: CITY }] as never);
  await city.settled();

  const localStarted = Date.now();
  const localView = await city.refresh();
  expect(localView.loaded).toBe(true);
  expect(Date.now() - localStarted).toBeLessThan(500);
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN);

  const forcedStarted = Date.now();
  const [a, b] = await Promise.all([city.refresh({ force: true }), city.refresh({ force: true })]);
  const took = Date.now() - forcedStarted;
  expect(a.loaded && b.loaded).toBe(true);
  expect(took).toBeGreaterThanOrEqual(REFRESH_WAIT_MS - 50);
  expect(took).toBeLessThan(REFRESH_WAIT_MS + 1500);
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN);
});

test("with a warm local fold and a host that answers, non-forced refresh returns locally first and folds again after sync; force waits for host", async () => {
  let done = false;
  const { ctx, city, queried } = device({
    now: async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
      done = true;
    },
  });
  ctx.emit("store/batch", [{ type: "city/role", to: CITY }] as never);
  await city.settled();
  const before = queried();
  const local = await city.refresh();
  expect(local.loaded).toBe(true);
  expect(done).toBe(false);
  expect(queried() - before).toBe(FOLD_QUERIES);
  await new Promise((resolve) => setTimeout(resolve, 45));
  expect(done).toBe(true);
  expect(queried() - before).toBe(FOLD_QUERIES * 2);

  let forcedDone = false;
  const second = device({
    now: async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      forcedDone = true;
    },
  });
  const forced = await second.city.refresh({ force: true });
  expect(forcedDone).toBe(true);
  expect(forced.loaded).toBe(true);
});

test("when store exposes localQuery with held governance records, CityService folds locally on startup without waiting for refresh or network", async () => {
  const ctx = new Context();
  let localCalls = 0;
  let queryCalls = 0;
  const body = { who: "did:zu:ada", kind: "resident", ok: true };
  const roleHeader: Header = {
    $type: "record",
    v: 1,
    by: CITY,
    to: CITY,
    type: ROLE_TYPE,
    key: "r0",
    at: 1_000,
    prev: [],
    body: bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  const roleRecord = { cid: recordCid(roleHeader), header: roleHeader, body };
  ctx.provide("store");
  ctx.set("store", {
    query: async () => {
      queryCalls += 1;
      return new Promise(() => {});
    },
    localQuery: async (q: { type?: string }) => {
      localCalls += 1;
      return q.type === ROLE_TYPE ? [roleRecord] : [];
    },
  });
  const city = new CityService(ctx, { city: CITY, label: "城", freshMs: 5_000 });
  const view = await city.settled();
  expect(view.loaded).toBe(true);
  expect(localCalls).toBeGreaterThanOrEqual(2);
  expect(queryCalls).toBe(0);
});

test("a burst of refreshes asks the host once; it is asked again when forced, when a governance record has come, and after freshMs", async () => {
  let syncs = 0;
  const { ctx, city } = device(
    {
      now: async () => {
        syncs += 1;
      },
    },
    400,
  );
  for (let i = 0; i < 20; i++) await city.refresh();
  await Promise.all(Array.from({ length: 20 }, () => city.refresh()));
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN);

  expect((await city.refresh({ force: true })).loaded).toBe(true);
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 2);
  await city.refresh();
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 2);

  const role = { type: "city/role", to: CITY, key: "a" };
  ctx.emit("store/batch", [role] as never);
  await city.refresh();
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 3);
  ctx.emit("store/batch", [role] as never);
  await city.refresh();
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 3);
  ctx.emit("store/batch", [
    { type: "ev/event", to: CITY, key: "b" },
    { type: "city/role", to: "did:zu:other", key: "c" },
  ] as never);
  await city.refresh();
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 3);

  await new Promise((resolve) => setTimeout(resolve, 450));
  await city.refresh();
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 4);
});

test("with freshMs 0 every refresh asks the host, and with a host that cannot be asked the device still answers", async () => {
  let syncs = 0;
  const { city } = device(
    {
      now: async () => {
        syncs += 1;
        throw new Error("the host cannot be reached");
      },
    },
    0,
  );
  for (let i = 0; i < 3; i++) expect((await city.refresh({ force: true })).loaded).toBe(true);
  expect(syncs).toBe(SYNC_CALLS_PER_ALIGN * 3);
});

test("settled answers once what arrived is folded, and asks the host nothing; each fold says the city changed", async () => {
  let asked = 0;
  const { ctx, city } = device({
    now: async () => {
      asked += 1;
    },
  });
  let changed = 0;
  ctx.on("city/changed", () => {
    changed += 1;
  });
  ctx.emit("store/batch", [{ type: "city/role", to: CITY }] as never);
  const view = await city.settled();
  expect(view.loaded).toBe(true);
  expect(asked).toBe(0);
  expect(changed).toBe(1);
  await city.refresh({ force: true });
  expect(asked).toBe(SYNC_CALLS_PER_ALIGN);
  expect(changed).toBe(2);
});

test("CityService exposes openSeats and seatDids on CityView and refolds when seat/* records arrive", async () => {
  const ctx = new Context();
  const BOB = "did:zu:bob";
  const secret = new Uint8Array(16).fill(3);
  const mk = (by: string, type: string, key: string, at: number, body: ValueMap) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to: CITY,
      type,
      key,
      at,
      prev: [],
      body: bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const invite = mk(CITY, INVITE_TYPE, seatInviteKey("bob"), 100, {
    hash: sha256(secret),
    seat: seatLock(secret),
    until: 10_000,
  });
  const standIn = seatDid(invite.cid.toString());
  const grant = mk(CITY, ROLE_TYPE, "r0", 150, { who: standIn, kind: "curator", ok: true });
  const held = [invite, grant];
  ctx.provide("store");
  ctx.provide("keys");
  ctx.set("keys", { did: () => BOB });
  ctx.set("store", {
    localQuery: async (q: { type?: string }) => held.filter((r) => r.header.type === q.type),
    query: async (q: { type?: string }) => held.filter((r) => r.header.type === q.type),
  });
  const svc = new CityService(ctx, { city: CITY, label: "城", freshMs: 5_000 });
  const openView = await svc.settled();
  expect(openView.openSeats).toEqual({ [standIn]: "bob" });
  expect(openView.seatDids).toBeUndefined();
  expect(openView.residents).toContain(standIn);
  expect(openView.holders.curator).toEqual([standIn]);
  expect(openView.resident).toBe(false);

  const claim = mk(BOB, SEAT_CLAIM_TYPE, invite.cid.toString(), 200, { code: claimCode(secret) });
  held.push(claim);
  ctx.emit("store/batch", [claim.header]);
  const settledView = await svc.settled();
  expect(settledView.openSeats).toBeUndefined();
  expect(settledView.seatDids).toEqual({ [standIn]: BOB });
  expect(settledView.residents).toEqual([BOB]);
  expect(settledView.holders.curator).toEqual([BOB]);
  expect(settledView.resident).toBe(true);
  expect(settledView.roles).toEqual(["curator"]);
});

import {
  type CityView,
  checkUnit,
  claimCode,
  type HeldRecord,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  unwrapOutcome,
} from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { bodyCid, type Header, INVITE_TYPE, recordCid, sha256, type ValueMap } from "@pol/zu";
import { expect, test, vi } from "vitest";
import * as zutalk from "../src/index.ts";
import {
  buildAccountRows,
  DEFAULT_RESIDENT_MONTHLY_MICROS,
  effectiveLeftMicros,
  estimateHours,
  hoursToGrantCents,
  microsToHours,
  type ZutalkModel,
} from "../src/model.ts";
import { Grants } from "../src/records.ts";
import { zutalkEvents, zutalkEventsUnit, zutalkUnit } from "../src/units.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);
const DAY = 86_400_000;

function held(by: string, type: string, key: string, at: number, body?: ValueMap): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    by,
    to: "did:zu:city",
    type,
    key,
    at,
    prev: [],
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

test("microsToHours and effectiveLeftMicros convert 20h monthly base and grants across 1-lane and 3-lane modes", () => {
  expect(microsToHours(DEFAULT_RESIDENT_MONTHLY_MICROS, 1)).toBe(20);
  expect(microsToHours(DEFAULT_RESIDENT_MONTHLY_MICROS, 3)).toBeCloseTo(20 / 3, 5);
  expect(estimateHours(1800, 1)).toBe(100);
  expect(estimateHours(1800, 3)).toBe(33);
  expect(hoursToGrantCents(10)).toBe(180);
  expect(hoursToGrantCents(20)).toBe(360);
  expect(hoursToGrantCents(50)).toBe(900);
  expect(hoursToGrantCents(100)).toBe(1800);
  expect(
    effectiveLeftMicros({
      me: "did:zu:bob",
      resident: true,
      mine: { cents: 360, count: 1, until: NOW + DAY },
      liveQuota: null,
    }),
  ).toBe(7_200_000);
  expect(
    effectiveLeftMicros({
      me: "did:zu:guest",
      resident: false,
      mine: { cents: 0, count: 0, until: 0 },
      liveQuota: null,
    }),
  ).toBe(0);
});

test("zutalkEventsUnit is order-invariant: hosts come out the same whatever order the records arrive in", () => {
  const city = "did:zu:city";
  const host = "did:zu:ada";
  const cohost = "did:zu:bob";
  const cityView: CityView = {
    did: city,
    label: "City",
    me: host,
    resident: true,
    roles: [],
    residents: [host, cohost, "did:zu:eve"],
    holders: { coordinator: [], curator: [], inviter: [] },
    loaded: true,
  };
  const event = (key: string) => ({ title: key, start: NOW + DAY, end: NOW + DAY + 3_600_000, place: "Hall", about: "" });
  const slice = checkUnit(
    zutalkEventsUnit(city),
    [
      held(host, "ev/event", "e1", NOW - 60_000, event("e1")),
      held(host, "ev/hosts", `${host}~e1`, NOW - 50_000, { event: `${host}~e1`, hosts: [host, cohost] }),
      held(host, "ev/event", "e2", NOW - 30_000, event("e2")),
    ],
    [held(host, "notice/post", "n1", NOW, { text: "unrelated" })],
  );
  expect(slice.all.map((h) => h.header.type).sort()).toEqual(["ev/event", "ev/event", "ev/hosts"]);
  const got = zutalkEvents(slice, cityView);
  expect(got.get(`${host}~e1`)).toEqual({ hosts: [host, cohost] });
  expect(got.get(`${host}~e2`)).toEqual({ hosts: [host] });
});

test("zutalkUnit is order-invariant, resolves replacements and removals, and ignores malformed or unrelated records", () => {
  const city = "did:zu:city";
  const mk = (by: string, type: string, key: string, at: number, body?: ValueMap) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to: city,
      type,
      key,
      at,
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const unit = zutalkUnit(city, Grants);
  const view = checkUnit(
    unit,
    [
      mk("did:zu:ada", "talk/grant", "g1", NOW - 30_000, { to: "did:zu:bob", cents: 500, until: NOW + DAY }),
      mk("did:zu:ada", "talk/grant", "g1", NOW - 20_000, { to: "did:zu:bob", cents: 1000, until: NOW + 2 * DAY }),
      mk("did:zu:ada", "talk/grant", "g2", NOW - 15_000, { to: "did:zu:carol", cents: 250, until: NOW + DAY }),
      mk("did:zu:ada", "talk/grant", "g2", NOW - 5_000, undefined),
      mk("did:zu:ada", "talk/grant", "bad-cents", NOW - 4_000, { to: "did:zu:bob", cents: 0, until: NOW + DAY }),
      mk("did:zu:ada", "talk/grant", "bad-did", NOW - 3_000, { to: "not-a-did", cents: 500, until: NOW + DAY }),
    ],
    [mk("did:zu:ada", "notice/post", "n1", NOW, { text: "unrelated" })],
  );
  expect(view.map((i) => [i.key, i.body.to, i.body.cents])).toEqual([["g1", "did:zu:bob", 1000]]);
});

test("desk reads coordinator grants, filters out non-coordinators, computes viewer quota, and preserves unchanged references", async () => {
  const device = start(zutalk, {
    me: "did:zu:bob",
    roles: [],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  device.office("coordinator", ["did:zu:ada"]);
  device.seed("did:zu:ada", {
    type: "talk/grant",
    key: "g-active",
    to: "did:zu:city",
    at: NOW - 40_000,
    body: { to: "did:zu:bob", cents: 1000, until: NOW + 30 * DAY },
  });
  device.seed("did:zu:ada", {
    type: "talk/grant",
    key: "g-expired",
    to: "did:zu:city",
    at: NOW - 80_000,
    body: { to: "did:zu:bob", cents: 500, until: NOW - 1_000 },
  });
  device.seed("did:zu:mallory", {
    type: "talk/grant",
    key: "g-forged",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { to: "did:zu:bob", cents: 9900, until: NOW + 30 * DAY },
  });

  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();
  const refresh = vi.spyOn(device.ctx.city, "refresh");

  const snap = model.sources.desk.getSnapshot();
  expect(snap.city).toEqual({ id: "did:zu:city", name: "本城" });
  expect(snap.me).toBe("did:zu:bob");
  expect(snap.resident).toBe(true);
  expect(snap.can).toBe(false);
  expect(snap.activeCents).toBe(1000);
  expect(snap.activeRecipients).toBe(1);
  expect(snap.mine).toEqual({ cents: 1000, count: 1, until: NOW + 30 * DAY });
  expect(snap.grants.map((g) => [g.id, g.cents, g.active, g.toResident])).toEqual([
    ["did:zu:ada~g-active", 1000, true, true],
    ["did:zu:ada~g-expired", 500, false, true],
  ]);

  device.online(true);
  await device.settle();
  expect(model.sources.desk.getSnapshot()).toBe(snap);
  expect(refresh).not.toHaveBeenCalled();
});

test("desk syncs personal quota and coordinator overview from svc.zutalk without blocking offline readiness", async () => {
  let liveLeft = 2_700_000;
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    services: {
      zutalk: async (call) => {
        if (call === "quota") {
          return {
            isResident: true,
            microsPerSecond: 50,
            asyncMicrosPerSecond: 28,
            left: liveLeft,
            monthlyLimit: 3_600_000,
            monthlyUsed: 3_600_000 - liveLeft,
            monthlyLeft: liveLeft,
            monthResetsAt: Date.UTC(2026, 11, 1),
            grantTotal: 5_000_000,
            grantUsed: 1_000_000,
            grantLeft: 4_000_000,
            grants: [
              {
                id: "bafy-grant-1",
                by: "did:zu:ada",
                key: "g1",
                at: NOW,
                micros: 5_000_000,
                usedMicros: 1_000_000,
                leftMicros: 4_000_000,
                until: NOW + 30 * DAY,
              },
            ],
            sonioxUsed: 3,
            sonioxLimit: 40,
            aiUsed: 5,
            aiLimit: 60,
            resetsAt: Date.UTC(2026, 10, 19),
            sttReady: true,
            aiReady: true,
          };
        }
        if (call === "overview") {
          return {
            sttReady: true,
            aiReady: false,
            microsPerSecond: 50,
            asyncMicrosPerSecond: 28,
            residentMonthlyMicros: 3_600_000,
            monthResetsAt: Date.UTC(2026, 11, 1),
            monthLiveSeconds: 7200,
            monthLiveMicros: 360_000,
            monthAsyncSeconds: 600,
            monthAsyncMicros: 16_800,
            monthAiCalls: 12,
            monthActiveUsers: 4,
            openLanes: 3,
            maxOpenLanes: 24,
            recipientUsage: [
              {
                did: "did:zu:bob",
                grantTotalMicros: 10_000_000,
                grantUsedMicros: 2_500_000,
                grantLeftMicros: 7_500_000,
                monthlyUsedMicros: 3_600_000,
                liveSeconds: 5_400,
                liveMicros: 270_000,
                asyncSeconds: 600,
                asyncMicros: 16_800,
                aiCalls: 9,
                openLanes: 3,
                lastUsedAt: NOW,
              },
            ],
          };
        }
        return {};
      },
    },
  });

  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();
  await vi.waitFor(() => expect(model.sources.desk.getSnapshot().overview).not.toBeNull());

  const snap = model.sources.desk.getSnapshot();
  expect(snap.served).toBe(true);
  expect(snap.liveQuota?.leftMicros).toBe(2_700_000);
  expect(snap.liveQuota?.monthlyUsedMicros).toBe(900_000);
  expect(snap.overview?.monthActiveUsers).toBe(4);
  expect(snap.overview?.aiReady).toBe(false);
  expect(snap.overview?.recipientUsage["did:zu:bob"]?.grantLeftMicros).toBe(7_500_000);
  expect(snap.overview?.recipientUsage["did:zu:bob"]?.liveSeconds).toBe(5_400);
  expect(snap.overview?.recipientUsage["did:zu:bob"]?.asyncSeconds).toBe(600);
  expect(snap.overview?.recipientUsage["did:zu:bob"]?.aiCalls).toBe(9);

  const accounts = buildAccountRows({
    residents: snap.residents,
    coordinators: snap.coordinators ?? [],
    grants: snap.grants,
    overview: snap.overview,
  });
  expect(accounts.map((a) => [a.did, a.openLanes, a.liveSeconds, a.asyncSeconds, a.aiCalls])).toEqual([
    ["did:zu:bob", 3, 5_400, 600, 9],
    ["did:zu:ada", 0, 0, 0, 0],
  ]);

  liveLeft = 1_800_000;
  await unwrapOutcome(model.commands.refresh.run({}));
  expect(model.sources.desk.getSnapshot().liveQuota?.leftMicros).toBe(1_800_000);

  device.as("did:zu:bob", [], true);
  await device.settle();
  await vi.waitFor(() => expect(model.sources.desk.getSnapshot().overview).toBeNull());
  expect(model.sources.desk.getSnapshot().can).toBe(false);
});

test("coordinators allocate and revoke their own grants; residents and other coordinators are refused in source words", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
  });
  device.office("coordinator", ["did:zu:carol"]);
  device.seed("did:zu:carol", {
    type: "talk/grant",
    key: "other-coord",
    to: "did:zu:city",
    at: NOW - 20_000,
    body: { to: "did:zu:bob", cents: 500, until: NOW + 10 * DAY },
  });

  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();

  expect((await model.commands.grant.run({ to: "not-a-did", cents: 500, days: 30 })).ok).toBe(false);
  expect((await model.commands.grant.run({ to: "did:zu:bob", cents: 50, days: 30 })).ok).toBe(false);
  expect((await model.commands.grant.run({ to: "did:zu:bob", cents: 500, days: 0 })).ok).toBe(false);
  expect((await model.commands.grant.run({ to: "  did:zu:bob  ", cents: 1500, days: 30 })).ok).toBe(true);

  const written = device.records("talk/grant").filter((r) => r.header.by === "did:zu:ada");
  expect(written.map((r) => r.body)).toEqual([{ to: "did:zu:bob", cents: 1500, until: NOW + 30 * DAY }]);

  const mine = model.sources.desk.getSnapshot().grants.find((g) => g.by === "did:zu:ada");
  const carols = model.sources.desk.getSnapshot().grants.find((g) => g.by === "did:zu:carol");
  if (!mine || !carols) throw new Error("expected both grants");
  expect(mine.mineToRevoke).toBe(true);
  expect(carols.mineToRevoke).toBe(false);

  await expect(unwrapOutcome(model.commands.revoke.run({ id: carols.id }))).rejects.toThrow(
    "Only the coordinator who issued this grant can withdraw it",
  );
  expect((await model.commands.revoke.run({ id: "did:zu:nobody~missing" })).ok).toBe(false);
  expect((await unwrapOutcome(model.commands.revoke.run({ id: mine.id }))).removed).toBe(true);
  expect(device.records("talk/grant").filter((r) => r.header.by === "did:zu:ada")).toHaveLength(0);

  const resident = start(zutalk, { me: "did:zu:bob", now: NOW });
  const residentModel = resident.model<ZutalkModel>("zutalk");
  await resident.settle();
  await expect(unwrapOutcome(residentModel.commands.grant.run({ to: "did:zu:bob", cents: 500, days: 30 }))).rejects.toThrow(
    "Only coordinators can allocate caption quota",
  );
});

test("offline and dead-host writes stay pending locally without hanging, clear pending when online, and dispose cleanly", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();

  expect(model.sources.desk.getSnapshot().me).toBe("did:zu:ada");
  expect((await model.commands.grant.run({ to: "did:zu:bob", cents: 2500, days: 90 })).ok).toBe(true);
  expect(model.sources.desk.getSnapshot().grants.map((g) => [g.cents, g.pending])).toEqual([[2500, true]]);

  device.dispose();
  expect(device.activeUnits()).toBe(0);
  expect(device.allShown()).toHaveLength(0);

  const syncDevice = start(zutalk, { me: "did:zu:ada", roles: ["coordinator"], now: NOW, offline: true });
  const syncModel = syncDevice.model<ZutalkModel>("zutalk");
  await syncDevice.settle();
  expect((await syncModel.commands.grant.run({ to: "did:zu:bob", cents: 1000, days: 30 })).ok).toBe(true);
  expect(syncModel.sources.desk.getSnapshot().grants[0]?.pending).toBe(true);

  syncDevice.online(true);
  await syncDevice.settle();
  expect(syncModel.sources.desk.getSnapshot().grants[0]?.pending).toBe(false);
});

test("the desk knows each event's hosts, as 活动 folds them, offline too", async () => {
  const device = start(zutalk, {
    me: "did:zu:bob",
    roles: [],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
  });
  const event = { title: "开幕夜", start: NOW + DAY, end: NOW + DAY + 7_200_000, place: "广场", about: "" };
  device.seed("did:zu:ada", { type: "ev/event", key: "e1", to: "did:zu:city", at: NOW - 100_000, body: event });
  device.seed("did:zu:ada", {
    type: "ev/hosts",
    key: "did:zu:ada~e1",
    to: "did:zu:city",
    at: NOW - 90_000,
    body: { hosts: ["did:zu:ada", "did:zu:bob"] },
  });
  const model = device.model<ZutalkModel>("zutalk");
  const desk = () => model.sources.desk.getSnapshot();
  await device.settle();
  expect(desk().events.get("did:zu:ada~e1")).toEqual({ hosts: ["did:zu:ada", "did:zu:bob"] });
});

test("zutalk.commands supports status, grants, accounts, grant by hours/cents, and revoke by short code", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();

  const status = await model.commands.status.run({});
  expect(status.ok).toBe(true);
  if (!status.ok) throw new Error("expected zutalk.status ok");
  expect(status.data).toMatchObject({ me: "did:zu:ada", can: true, resident: true });

  const granted = await model.commands.grant.run({ to: "did:zu:bob", hours: 20, days: 30 });
  expect(granted.ok).toBe(true);
  if (!granted.ok) throw new Error("expected zutalk.grant ok");
  expect(granted.data.cents).toBe(360);
  expect(granted.data.to).toBe("did:zu:bob");

  const listed = await model.commands.grants.run({ activeOnly: true });
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("expected zutalk.grants ok");
  expect(listed.data.grants).toHaveLength(1);
  expect(listed.data.grants[0]?.code).toBe(granted.data.code);

  const accts = await model.commands.accounts.run({ filter: "granted" });
  expect(accts.ok).toBe(true);
  if (!accts.ok) throw new Error("expected zutalk.accounts ok");
  expect(accts.data.accounts.map((a) => a.did)).toEqual(["did:zu:bob"]);

  const revoked = await model.commands.revoke.run({ id: granted.data.code });
  expect(revoked.ok).toBe(true);
  if (!revoked.ok) throw new Error("expected zutalk.revoke ok");
  expect(revoked.data.removed).toBe(true);

  const missing = await model.commands.revoke.run({ id: "missing-code" });
  expect(missing.ok).toBe(false);
  if (missing.ok) throw new Error("expected zutalk.revoke not_found");
  expect(missing.error.code).toBe("not_found");
  expect(missing.error.nextStep).toBeTruthy();

  device.dispose();
});

test("cold-start zutalk.revoke settles local projections before removing a seeded grant", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  device.seed("did:zu:ada", {
    type: "talk/grant",
    key: "g-cold",
    to: "did:zu:city",
    at: NOW - 10_000,
    body: { to: "did:zu:bob", cents: 500, until: NOW + 10 * DAY },
  });
  const model = device.model<ZutalkModel>("zutalk");
  expect(model.sources.desk.getSnapshot().loaded).toBe(false);

  const revoked = await model.commands.revoke.run({ id: "did:zu:ada~g-cold" });
  expect(revoked.ok).toBe(true);
  if (!revoked.ok) throw new Error("expected cold-start zutalk.revoke ok");
  expect(revoked.data.removed).toBe(true);
  expect(device.records("talk/grant")).toHaveLength(0);
  device.dispose();
});

test("zutalk.grants and zutalk.accounts paginate cleanly with limit and cursor", async () => {
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada", "did:zu:bob", "did:zu:carol"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<ZutalkModel>("zutalk");
  await device.settle();
  await model.commands.grant.run({ to: "did:zu:bob", cents: 500, days: 30 });
  await model.commands.grant.run({ to: "did:zu:carol", cents: 600, days: 30 });
  await model.commands.grant.run({ to: "did:zu:ada", cents: 700, days: 30 });

  const g1 = await model.commands.grants.run({ limit: 2 });
  expect(g1.ok).toBe(true);
  if (g1.ok) {
    expect(g1.data.grants).toHaveLength(2);
    expect(g1.data.nextCursor).toBeTruthy();
    const g2 = await model.commands.grants.run({ limit: 2, cursor: g1.data.nextCursor ?? "" });
    expect(g2.ok).toBe(true);
    if (g2.ok) {
      expect(g2.data.grants).toHaveLength(1);
      expect(g2.data.nextCursor).toBeUndefined();
    }
  }

  const a1 = await model.commands.accounts.run({ filter: "all", limit: 2 });
  expect(a1.ok).toBe(true);
  if (a1.ok) {
    expect(a1.data.accounts).toHaveLength(2);
    expect(a1.data.nextCursor).toBeTruthy();
    const a2 = await model.commands.accounts.run({ filter: "all", limit: 2, cursor: a1.data.nextCursor ?? "" });
    expect(a2.ok).toBe(true);
    if (a2.ok) {
      expect(a2.data.accounts).toHaveLength(1);
      expect(a2.data.nextCursor).toBeUndefined();
    }
  }
  device.dispose();
});

test("talk/grant issued to open did:seat transfers to claimer in desk mine, grants, and activeRecipients on seat/claim", async () => {
  const secret = new Uint8Array(32).fill(8);
  const bob = "did:zu:bob";
  const device = start(zutalk, {
    me: "did:zu:ada",
    roles: ["coordinator"],
    residents: ["did:zu:ada"],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<ZutalkModel>("zutalk");
  device.office("coordinator", ["did:zu:ada"]);
  device.seed("did:zu:ada", {
    type: INVITE_TYPE,
    key: seatInviteKey("bob"),
    to: "did:zu:city",
    at: NOW,
    body: { hash: sha256(secret), seat: seatLock(secret), until: NOW + 30 * DAY },
  });
  const invCid = String(device.records(INVITE_TYPE)[0]?.cid);
  const standIn = seatDid(invCid);
  await device.settle();

  expect(model.sources.desk.getSnapshot().residents).toContain(standIn);
  const granted = await model.commands.grant.run({ to: standIn, cents: 900, days: 30 });
  expect(granted.ok).toBe(true);
  await device.settle();

  const beforeClaim = model.sources.desk.getSnapshot();
  expect(beforeClaim.activeRecipients).toBe(1);
  expect(beforeClaim.grants[0]).toMatchObject({ to: standIn, toResident: true, cents: 900, active: true });

  device.seed(bob, {
    type: SEAT_CLAIM_TYPE,
    key: invCid,
    to: "did:zu:city",
    at: NOW + 1_000,
    body: { code: claimCode(secret) },
  });
  device.as(bob);
  await device.settle();

  const afterClaim = model.sources.desk.getSnapshot();
  expect(afterClaim.activeRecipients).toBe(1);
  expect(afterClaim.grants[0]).toMatchObject({ to: bob, toResident: true, cents: 900, active: true });
  expect(afterClaim.mine).toMatchObject({ cents: 900, count: 1 });
  device.dispose();
});

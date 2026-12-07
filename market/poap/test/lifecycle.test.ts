import { unwrapOutcome } from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { eventBadgeOf } from "../src/client/event.ts";
import * as poap from "../src/index.ts";
import type { PoapDrop, PoapModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const STRANGER = "did:zu:stranger";
const COORD = "did:zu:coord";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const EVENT = `${HOST}~ev1`;
const DROP = `${HOST}~d1`;
const CODE = "Lantern-42";

function seedEvent(device: TestDevice, extra: Record<string, unknown> = {}): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "Night Talk", start: NOW, end: NOW + 7_200_000, place: "Hall", about: "", tz: "Asia/Bangkok", ...extra },
  });
  device.seed(HOST, { type: "ev/hosts", key: EVENT, to: CITY, at: NOW - 50_000, body: { hosts: [HOST, COHOST] } });
}

function seedDrop(device: TestDevice, mode: "checkin" | "secret" | "manual", extra: Record<string, unknown> = {}): void {
  device.seed(HOST, {
    type: "poap/drop",
    key: "d1",
    to: CITY,
    at: NOW - 30_000,
    body: {
      title: "Night Talk POAP",
      event: EVENT,
      frame: "stamp",
      mode,
      ...(mode === "secret" ? { secret: CODE } : {}),
      active: true,
      ...extra,
    },
  });
}

function check(device: TestDevice, who: string, at: number, undo = false): void {
  device.seed(HOST, {
    type: "ev/seen",
    key: `ev1~${who}`,
    to: CITY,
    at,
    body: undo ? { who, event: EVENT, undo: true } : { who, event: EVENT, how: "manual" },
  });
}

function capability(device: TestDevice, by: string, enabled: boolean, at: number): void {
  device.seed(by, { type: "ev/capability", key: `${EVENT}~poap`, to: CITY, at, body: { event: EVENT, capability: "poap", enabled } });
}

function drop(device: TestDevice): PoapDrop {
  const found = device
    .model<PoapModel>("poap")
    .sources.poap.getSnapshot()
    .drops.find((d) => d.id === DROP);
  if (!found) throw new Error("no drop");
  return found;
}

test("an event's keepsake is not switched per event: a capability record saying off stops no claim or grant", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "checkin");
  check(device, GUEST, NOW + 1_000);
  capability(device, HOST, false, NOW + 2_000);
  await device.settle();
  expect(drop(device).eligible).toBe(true);
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP }))).resolves.toMatchObject({ claimed: true });
  await device.settle();
  expect(eventBadgeOf(model.sources.poap.getSnapshot(), EVENT)).toMatchObject({ dropId: DROP, claimed: true });

  device.as(HOST);
  await device.settle();
  await unwrapOutcome(model.commands.grant.run({ id: DROP, who: "did:zu:other" }));
  expect(device.records("poap/grant")).toHaveLength(1);
});

test("undoing a check-in does not take away a badge claimed by check-in", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "checkin");
  check(device, GUEST, NOW + 1_000);
  await device.settle();
  await unwrapOutcome(model.commands.claim.run({ id: DROP }));
  await device.settle();

  check(device, GUEST, NOW + 9_000, true);
  await device.settle();
  expect(drop(device).owned).toBe(true);
  expect(drop(device).ownedVia).toBe("checkin");
});

test("a check-in claim by someone a host never checked in counts for nothing, and the action refuses it", async () => {
  const device = start(poap, { me: STRANGER, residents: [HOST, GUEST, STRANGER], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "checkin");
  device.seed(STRANGER, { type: "ev/seen", key: `ev1~${STRANGER}`, to: CITY, at: NOW, body: { who: STRANGER, event: EVENT, undo: true } });
  device.seed(GUEST, { type: "poap/claim", key: DROP, to: CITY, at: NOW + 1_000, body: {} });
  await device.settle();
  expect(drop(device).holders).toEqual([]);
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP }))).rejects.toThrow("Check in to the event before claiming.");
  expect(device.records("poap/claim").filter((r) => r.header.by === STRANGER)).toHaveLength(0);
});

test("a wrong code is refused in the action and a forged claim with it is not counted", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "secret");
  await device.settle();
  for (const wrong of ["", "   ", "lantern-41", `${CODE}x`, "\u0000", "x".repeat(200)]) {
    await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: wrong }))).rejects.toThrow("Incorrect claim secret.");
  }
  expect(device.records("poap/claim")).toHaveLength(0);
  device.seed(STRANGER, { type: "poap/claim", key: DROP, to: CITY, at: NOW + 1, body: { code: "guess" } });
  await device.settle();
  expect(drop(device).holders).toEqual([]);

  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: ` ${CODE.toUpperCase()} ` }))).resolves.toMatchObject({
    claimed: true,
  });
  await device.settle();
  expect(drop(device).owned).toBe(true);
});

test("claiming twice writes one claim and the second call is a no-op", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "secret");
  await device.settle();
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: CODE }))).resolves.toMatchObject({ claimed: true });
  await device.settle();
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: CODE }))).resolves.toMatchObject({ claimed: false });
  await device.settle();
  expect(device.records("poap/claim")).toHaveLength(1);
  expect(drop(device).holders).toHaveLength(1);
});

test("a claim made offline is pending, then syncs once when the device is back", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "secret");
  await device.settle();
  device.online(false);
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: CODE }))).resolves.toMatchObject({ claimed: true });
  await device.settle();
  expect(drop(device).owned).toBe(true);
  expect(drop(device).holders[0]?.pending).toBe(true);
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: CODE }))).resolves.toMatchObject({ claimed: false });

  device.online(true);
  await device.settle();
  expect(drop(device).holders[0]?.pending).toBe(false);
  expect(device.records("poap/claim")).toHaveLength(1);
});

test("an offline device still reads the badges already held", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW, offline: true });
  seedEvent(device);
  seedDrop(device, "manual");
  device.seed(HOST, { type: "poap/grant", key: `${DROP}~${GUEST}`, to: CITY, at: NOW + 1, body: { drop: DROP, who: GUEST, ok: true } });
  await device.settle();
  expect(drop(device).owned).toBe(true);
  expect(drop(device).ownedVia).toBe("grant");
});

test("only a host of the event or a coordinator can revoke, and a revoke sticks against a later claim", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST, STRANGER], now: NOW });
  const model = device.model<PoapModel>("poap");
  seedEvent(device);
  seedDrop(device, "secret");
  await device.settle();
  await unwrapOutcome(model.commands.claim.run({ id: DROP, secret: CODE }));
  await device.settle();

  await expect(unwrapOutcome(model.commands.revoke.run({ id: DROP, who: GUEST }))).rejects.toThrow(
    "Only the issuer or a coordinator can revoke this POAP.",
  );
  device.seed(STRANGER, {
    type: "poap/grant",
    key: `${DROP}~${GUEST}`,
    to: CITY,
    at: NOW + 5_000,
    body: { drop: DROP, who: GUEST, ok: false },
  });
  await device.settle();
  expect(drop(device).owned).toBe(true);

  device.as(COHOST);
  await device.settle();
  await expect(unwrapOutcome(model.commands.revoke.run({ id: DROP, who: GUEST }))).resolves.toMatchObject({ revoked: true });
  await device.settle();
  expect(drop(device).holders).toEqual([]);

  device.as(GUEST);
  device.tick(60_000);
  await device.settle();
  expect(drop(device).revoked).toBe(true);
  expect(drop(device).eligible).toBe(false);
  await expect(unwrapOutcome(model.commands.claim.run({ id: DROP, secret: CODE }))).rejects.toThrow("The host has revoked this keepsake");
  device.seed(GUEST, { type: "poap/claim", key: DROP, to: CITY, at: NOW + 900_000, body: { code: CODE } });
  await device.settle();
  expect(drop(device).owned).toBe(false);

  device.as(HOST);
  await device.settle();
  await unwrapOutcome(model.commands.grant.run({ id: DROP, who: GUEST }));
  await device.settle();
  expect(drop(device).holders.map((h) => h.who)).toEqual([GUEST]);
});

test("the claim code reaches the snapshot only for those who manage the drop", async () => {
  const cases: readonly [string, string, boolean][] = [
    ["creator", HOST, true],
    ["co-host", COHOST, true],
    ["coordinator", COORD, true],
    ["checked-in attendee", GUEST, false],
    ["stranger", STRANGER, false],
    ["nobody", "", false],
  ];
  for (const [label, me, sees] of cases) {
    const device = start(poap, { me, residents: [HOST, GUEST, STRANGER], now: NOW });
    if (me === COORD) device.as(COORD, ["coordinator"]);
    seedEvent(device);
    seedDrop(device, "secret");
    check(device, GUEST, NOW + 1);
    await device.settle();
    const text = JSON.stringify(device.model<PoapModel>("poap").sources.poap.getSnapshot());
    expect(text.includes(CODE), label).toBe(sees);
    expect(drop(device).secret, label).toBe(sees ? CODE : "");
  }
});

test("only those who manage a drop see who holds it: anyone else reads their own badge and how many were given; a coordinator keeps the code", async () => {
  const OTHER = "did:zu:other";
  const device = start(poap, { me: GUEST, residents: [HOST, COHOST, GUEST, OTHER, STRANGER, COORD], now: NOW });
  device.office("coordinator", [COORD]);
  seedEvent(device);
  seedDrop(device, "secret");
  device.seed(GUEST, { type: "poap/claim", key: DROP, to: CITY, at: NOW + 1_000, body: { code: CODE } });
  device.seed(OTHER, { type: "poap/claim", key: DROP, to: CITY, at: NOW + 2_000, body: { code: CODE } });
  await device.settle();
  const snap = () => device.model<PoapModel>("poap").sources.poap.getSnapshot();

  expect(drop(device)).toMatchObject({ canManage: false, secret: "", count: 2, owned: true });
  expect(drop(device).holders.map((h) => h.who)).toEqual([GUEST]);
  expect(snap().marks.size).toBe(0);

  device.as(STRANGER);
  await device.settle();
  expect(drop(device)).toMatchObject({ canManage: false, secret: "", count: 2, owned: false, holders: [] });
  expect(snap().marks.size).toBe(0);

  for (const who of [HOST, COHOST, COORD]) {
    device.as(who);
    await device.settle();
    expect(drop(device)).toMatchObject({ canManage: true, secret: CODE, count: 2 });
    expect(drop(device).holders.map((h) => h.who)).toEqual([OTHER, GUEST]);
    expect(snap().marks.get(`${EVENT}\u0000${GUEST}`)).toBe("held");
    expect(snap().marks.has(`${EVENT}\u0000${STRANGER}`)).toBe(false);
  }

  device.as(HOST);
  device.online(false);
  await unwrapOutcome(device.model<PoapModel>("poap").commands.grant.run({ id: DROP, who: STRANGER }));
  await device.settle();
  expect(snap().marks.get(`${EVENT}\u0000${STRANGER}`)).toBe("pending");
  expect(drop(device).count).toBe(3);
});

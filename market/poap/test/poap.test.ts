import { claimCode, SEAT_CLAIM_TYPE, seatDid, seatInviteKey, seatLock, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import * as poap from "../src/index.ts";
import type { PoapModel } from "../src/model.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const STRANGER = "did:zu:stranger";
const NOW = Date.UTC(2026, 10, 18, 12, 0);

test("supports event check-in claims from both ev/seen and ev/checkin, plus offline pending writes", async () => {
  const device = start(poap, { me: GUEST, residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  const eventRef = `${HOST}~ev1`;

  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 60_000,
    body: {
      title: "Builder Demo",
      start: NOW,
      end: NOW + 7_200_000,
      place: "Main Hall",
      about: "Demo session",
      tz: "Asia/Bangkok",
      checkin: "self",
      checkinCode: "demo123",
    },
  });
  device.seed(HOST, {
    type: "poap/drop",
    key: "d1",
    to: CITY,
    at: NOW - 30_000,
    body: {
      title: "Demo POAP",
      event: eventRef,
      frame: "stamp",
      mode: "checkin",
      active: true,
    },
  });
  await device.settle();

  let snap = model.sources.poap.getSnapshot();
  expect(snap.loaded).toBe(true);
  expect(snap.drops).toHaveLength(1);
  expect(snap.drops[0]?.eligible).toBe(false);
  await expect(unwrapOutcome(model.commands.claim.run({ id: `${HOST}~d1` }))).rejects.toThrow("Check in to the event before claiming.");

  device.seed(GUEST, {
    type: "ev/checkin",
    key: eventRef,
    to: CITY,
    at: NOW + 1_000,
    body: { code: "demo123" },
  });
  await device.settle();

  snap = model.sources.poap.getSnapshot();
  expect(snap.drops[0]?.eligible).toBe(true);

  device.online(false);
  await expect(unwrapOutcome(model.commands.claim.run({ id: `${HOST}~d1` }))).resolves.toMatchObject({ claimed: true });
  await device.settle();

  snap = model.sources.poap.getSnapshot();
  expect(snap.drops[0]?.owned).toBe(true);
  expect(snap.drops[0]?.ownedVia).toBe("checkin");
  expect(snap.drops[0]?.holders[0]?.pending).toBe(true);

  device.online(true);
  await device.settle();
  expect(model.sources.poap.getSnapshot().drops[0]?.holders[0]?.pending).toBe(false);
});

test("supports standalone city drops with secret QR claiming, manual airdrop, revoke, and authority filtering", async () => {
  const device = start(poap, { me: HOST, roles: ["coordinator"], residents: [HOST, GUEST], now: NOW });
  const model = device.model<PoapModel>("poap");
  await device.settle();

  const dropId = (
    await unwrapOutcome(
      model.commands.issue.run({
        title: "Chiang Mai Founding Seal",
        about: "For everyone who attended the launch.",
        frame: "date",
        mode: "secret",
        secret: "ZUZALU26",
        active: true,
      }),
    )
  ).id;
  await device.settle();

  device.seed(STRANGER, {
    type: "poap/drop",
    key: "fake",
    to: CITY,
    at: NOW + 1_000,
    body: { title: "Unauthorized Drop", frame: "stamp", mode: "secret", secret: "NOPE", active: true },
  });
  device.seed(GUEST, {
    type: "poap/claim",
    key: dropId,
    to: CITY,
    at: NOW + 2_000,
    body: { code: "zuzalu26" },
  });
  device.seed(STRANGER, {
    type: "poap/grant",
    key: `${dropId}~${STRANGER}`,
    to: CITY,
    at: NOW + 3_000,
    body: { drop: dropId, who: STRANGER, ok: true },
  });
  await device.settle();

  let snap = model.sources.poap.getSnapshot();
  expect(snap.drops.map((d) => d.id)).toEqual([dropId]);
  expect(snap.drops[0]?.holders.map((h) => h.who)).toEqual([GUEST]);

  await expect(unwrapOutcome(model.commands.grant.run({ id: dropId, who: STRANGER, note: "Manual test" }))).resolves.toMatchObject({
    granted: true,
  });
  await device.settle();
  snap = model.sources.poap.getSnapshot();
  expect(snap.drops[0]?.holders.map((h) => h.who)).toContain(STRANGER);

  await expect(unwrapOutcome(model.commands.revoke.run({ id: dropId, who: STRANGER }))).resolves.toMatchObject({ revoked: true });
  await device.settle();
  snap = model.sources.poap.getSnapshot();
  expect(snap.drops[0]?.holders.map((h) => h.who)).toEqual([GUEST]);
});

test("uploads artwork as blob file reference and reports clear refusal when svc.art is absent", async () => {
  const device = start(poap, { me: HOST, roles: ["coordinator"], residents: [HOST], now: NOW });
  const model = device.model<PoapModel>("poap");
  await device.settle();

  const img = await unwrapOutcome(model.commands.uploadImage.run({ bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png" }));
  expect(img.cid).not.toBe("");
  expect(img.type).toBe("image/png");

  const dropId = (
    await unwrapOutcome(
      model.commands.issue.run({
        title: "Art Badge",
        frame: "badge",
        imageCid: img.cid,
        imageType: img.type,
        imageSize: img.size,
        mode: "manual",
        active: true,
      }),
    )
  ).id;
  await device.settle();

  const drop = model.sources.poap.getSnapshot().drops.find((d) => d.id === dropId);
  expect(drop?.image?.cid).toBe(img.cid);
  await expect(unwrapOutcome(model.commands.drawArt.run({ prompt: "lighthouse" }))).rejects.toThrow(
    "Artwork drawing is not enabled in this city.",
  );
  expect(model.sources.poap.getSnapshot().artAvailable).toBe(false);

  const artFile = await device.ctx.files.put(new Uint8Array([137, 80, 78, 71]), "image/png");
  device.serve("art", async (call) => {
    if (call === "start") return { job: "art-job-1" };
    if (call === "get") return { done: true, pictures: [{ ref: artFile.ref.ref, mime: "image/png", size: artFile.size }] };
    return {};
  });
  await device.settle();
  expect(model.sources.poap.getSnapshot().artAvailable).toBe(true);
  const drawn = await unwrapOutcome(model.commands.drawArt.run({ prompt: "lighthouse" }));
  expect(drawn.images).toHaveLength(1);
  expect(drawn.images[0]?.cid).toBe(artFile.cid);
});

test("commands support event-code listing, short-code issue/show/update/claim/grant/revoke, @handle resolution, and offline reads", async () => {
  const device = start(poap, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST, STRANGER],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<PoapModel>("poap");
  device.seed(HOST, {
    type: "ev/event",
    key: "ev1",
    to: CITY,
    at: NOW - 60_000,
    body: { title: "Builder Demo", start: NOW, end: NOW + 7_200_000, place: "Main Hall", about: "", tz: "Asia/Bangkok" },
  });
  await device.settle();

  const evRes = await model.commands.events.run({});
  expect(evRes.ok).toBe(true);
  if (!evRes.ok) throw new Error("expected events ok");
  expect(evRes.data.total).toBe(1);
  const evCode = evRes.data.events[0]?.code ?? "";
  expect(evCode).not.toBe("");

  const imgRes = await model.commands.uploadImage.run({ bytes: new Uint8Array([137, 80, 78, 71]), type: "image/png" });
  expect(imgRes.ok).toBe(true);
  if (!imgRes.ok) throw new Error("expected upload ok");

  const issued = await model.commands.issue.run({
    title: "Demo Seal",
    event: evCode,
    frame: "stamp",
    mode: "secret",
    secret: "CNX26",
    imageCid: imgRes.data.cid,
    imageType: imgRes.data.type,
    imageSize: imgRes.data.size,
  });
  expect(issued.ok).toBe(true);
  if (!issued.ok) throw new Error("expected issue ok");
  const dropCode = issued.data.code;
  expect(issued.data.event).toBe(`${HOST}~ev1`);
  await device.settle();

  const shown = await model.commands.show.run({ id: dropCode });
  expect(shown.ok).toBe(true);
  if (shown.ok) {
    expect(shown.data.drop.title).toBe("Demo Seal");
    expect(shown.data.drop.secret).toBe("CNX26");
    expect(shown.data.drop.eventCode).toBe(evCode);
  }

  const listedEv = await model.commands.events.run({});
  expect(listedEv.ok).toBe(true);
  if (listedEv.ok) {
    expect(listedEv.data.events[0]?.drops).toHaveLength(1);
    expect(listedEv.data.events[0]?.drops[0]?.code).toBe(dropCode);
  }

  const updated = await model.commands.update.run({ id: dropCode, title: "Demo Seal V2", active: true });
  expect(updated.ok).toBe(true);
  await device.settle();

  const granted = await model.commands.grant.run({ id: dropCode, who: "u-guest", note: "Speaker" });
  expect(granted.ok).toBe(true);
  if (granted.ok) expect(granted.data.who).toBe(GUEST);
  await device.settle();

  const revoked = await model.commands.revoke.run({ id: dropCode, who: "u-guest" });
  expect(revoked.ok).toBe(true);
  await device.settle();

  device.as(STRANGER);
  await device.settle();
  const publicList = await model.commands.list.run({});
  expect(publicList.ok).toBe(true);
  if (publicList.ok) {
    expect(publicList.data.drops[0]?.secret).toBeUndefined();
    expect(publicList.data.drops[0]?.title).toBe("Demo Seal V2");
  }

  const claimed = await model.commands.claim.run({ id: dropCode, secret: "cnx26" });
  expect(claimed.ok).toBe(true);
  if (claimed.ok) expect(claimed.data).toMatchObject({ claimed: true, alreadyOwned: false, mode: "secret" });
  await device.settle();

  const claimedAgain = await model.commands.claim.run({ id: dropCode, secret: "cnx26" });
  expect(claimedAgain.ok).toBe(true);
  if (claimedAgain.ok) expect(claimedAgain.data).toMatchObject({ claimed: false, alreadyOwned: true });

  device.as(HOST, ["coordinator"]);
  await device.settle();
  const removed = await model.commands.remove.run({ id: dropCode });
  expect(removed.ok).toBe(true);
  if (removed.ok) expect(removed.data.removed).toBe(true);
});

test("poap.list and poap.events support deterministic limit and cursor pagination", async () => {
  const device = start(poap, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST, GUEST],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<PoapModel>("poap");
  for (const key of ["ev1", "ev2", "ev3"]) {
    device.seed(HOST, {
      type: "ev/event",
      key,
      to: CITY,
      at: NOW - 60_000,
      body: { title: `Event ${key}`, start: NOW, end: NOW + 3_600_000, place: "Hall", about: "", tz: "UTC" },
    });
  }
  await device.settle();
  for (const title of ["Badge A", "Badge B", "Badge C"]) {
    device.tick(1000);
    const out = await model.commands.issue.run({ title, mode: "manual" });
    expect(out.ok).toBe(true);
  }
  await device.settle();

  const d1 = await model.commands.list.run({ limit: 2 });
  expect(d1.ok).toBe(true);
  if (d1.ok) {
    expect(d1.data.total).toBe(3);
    expect(d1.data.drops).toHaveLength(2);
    expect(d1.data.nextCursor).toBeTruthy();
    const d2 = await model.commands.list.run({ limit: 2, cursor: d1.data.nextCursor ?? "" });
    expect(d2.ok).toBe(true);
    if (d2.ok) {
      expect(d2.data.drops).toHaveLength(1);
      expect(d2.data.nextCursor).toBeUndefined();
      expect(new Set([...d1.data.drops, ...d2.data.drops].map((d) => d.id)).size).toBe(3);
    }
  }

  const e1 = await model.commands.events.run({ limit: 2 });
  expect(e1.ok).toBe(true);
  if (e1.ok) {
    expect(e1.data.total).toBe(3);
    expect(e1.data.events).toHaveLength(2);
    expect(e1.data.nextCursor).toBeTruthy();
    const e2 = await model.commands.events.run({ limit: 2, cursor: e1.data.nextCursor ?? "" });
    expect(e2.ok).toBe(true);
    if (e2.ok) {
      expect(e2.data.events).toHaveLength(1);
      expect(e2.data.nextCursor).toBeUndefined();
    }
  }
  device.dispose();
});

test("airdropped POAP on open did:seat transfers to claimer on seat/claim and later revoke overrides it", async () => {
  const secret = new Uint8Array(32).fill(7);
  const device = start(poap, {
    me: HOST,
    roles: ["coordinator"],
    residents: [HOST],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  const model = device.model<PoapModel>("poap");
  device.seed(HOST, {
    type: INVITE_TYPE,
    key: seatInviteKey("guest"),
    to: CITY,
    at: NOW,
    body: { hash: sha256(secret), seat: seatLock(secret), until: NOW + 86_400_000 },
  });
  const invCid = String(device.records(INVITE_TYPE)[0]?.cid);
  const standIn = seatDid(invCid);
  await device.settle();

  expect(model.sources.poap.getSnapshot().city?.residents).toContain(standIn);
  const dropId = (await unwrapOutcome(model.commands.issue.run({ title: "Reserved Seat Seal", mode: "manual", active: true }))).id;
  await unwrapOutcome(model.commands.grant.run({ id: dropId, who: standIn, note: "Pre-arrival" }));
  await device.settle();

  expect(model.sources.poap.getSnapshot().drops[0]?.holders.map((h) => h.who)).toEqual([standIn]);

  device.seed(GUEST, {
    type: SEAT_CLAIM_TYPE,
    key: invCid,
    to: CITY,
    at: NOW + 1_000,
    body: { code: claimCode(secret) },
  });
  await device.settle();

  const claimedSnap = model.sources.poap.getSnapshot();
  expect(claimedSnap.drops[0]?.holders.map((h) => h.who)).toEqual([GUEST]);

  device.as(GUEST);
  await device.settle();
  const guestDrop = model.sources.poap.getSnapshot().drops[0];
  expect(guestDrop?.owned).toBe(true);
  expect(guestDrop?.ownedVia).toBe("grant");

  device.as(HOST, ["coordinator"]);
  device.tick(2_000);
  await unwrapOutcome(model.commands.revoke.run({ id: dropId, who: GUEST }));
  await device.settle();
  expect(model.sources.poap.getSnapshot().drops[0]?.holders).toEqual([]);
  device.dispose();
});

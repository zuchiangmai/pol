import {
  claimCode,
  GARDEN_REVOKE_TYPE,
  LINK_TYPE,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_WITHDRAW_TYPE,
  seatDid,
  seatInviteKey,
  seatKey,
  seatLock,
  unwrapOutcome,
} from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import { fromHex, INVITE_TYPE, ROLE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import * as who from "../src/index.ts";
import type { WhoBoard, WhoModel } from "../src/model.ts";

const CITY = "did:zu:city";
const [ADA, BOB, CY] = ["did:zu:ada", "did:zu:bob", "did:zu:cy"] as const;
const DAY = 86_400_000;

async function modelOf(device: TestDevice): Promise<WhoModel & { board(): WhoBoard }> {
  const model = device.model<WhoModel>("who");
  await device.settle();
  return { ...model, board: () => model.sources.board.getSnapshot() };
}

test("a coordinator issues a reserved visa: it heads the list as open, its link is kept here, and a name is reserved once", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const api = await modelOf(device);
  const until = device.ctx.clock.now() + 30 * DAY;

  await expect(unwrapOutcome(api.commands.issue.run({ name: "Not A Name!", until }))).rejects.toThrow(
    "A name is 2 to 32 lowercase letters, numbers or hyphens.",
  );
  await expect(unwrapOutcome(api.commands.issue.run({ name: "lin", until: device.ctx.clock.now() - 1 }))).rejects.toThrow(
    "Choose how long the visa is valid.",
  );
  const opened = await unwrapOutcome(api.commands.issue.run({ name: " Lin ", until }));
  const [made] = device.records(INVITE_TYPE);
  expect(made?.header).toMatchObject({ by: ADA, to: CITY, key: seatInviteKey("lin") });
  expect(made?.body).toMatchObject({ until });
  expect(await unwrapOutcome(api.commands.link.run({ seat: opened.cid }))).toMatchObject({ code: opened.code, created: false });
  await expect(unwrapOutcome(api.commands.issue.run({ name: "lin", until }))).rejects.toThrow("This name is already reserved.");

  await device.settle();
  expect(api.board()).toMatchObject({ loaded: true, can: true, me: ADA });
  expect(api.board().seats).toEqual([
    { cid: opened.cid, name: "lin", by: ADA, at: device.ctx.clock.now(), until, state: "open", pending: false },
  ]);
  expect(api.board().residents.map((r) => r.did)).toEqual([ADA, BOB]);
  expect(api.board().residents[0]?.roles).toEqual(["coordinator"]);
});

test("someone who is not a coordinator cannot issue, assign or withdraw a reserved visa", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const opened = await unwrapOutcome((await modelOf(device)).commands.issue.run({ name: "lin", until: device.ctx.clock.now() + DAY }));
  device.as(BOB, ["inviter"]);
  const bob = await modelOf(device);
  expect(bob.board().can).toBe(false);
  const refused = "Only coordinators can manage reserved visas.";
  await expect(unwrapOutcome(bob.commands.issue.run({ name: "dora", until: device.ctx.clock.now() + DAY }))).rejects.toThrow(refused);
  await expect(unwrapOutcome(bob.commands.assign.run({ seat: opened.cid, person: CY }))).rejects.toThrow(refused);
  await expect(unwrapOutcome(bob.commands.withdraw.run({ seat: opened.cid }))).rejects.toThrow(refused);
  expect(device.records(SEAT_ASSIGN_TYPE)).toEqual([]);
  expect(device.records(SEAT_WITHDRAW_TYPE)).toEqual([]);
});

test("a coordinator assigns an open visa to someone registered: the row says so, and a visa bound once is not assigned again", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const api = await modelOf(device);
  const opened = await unwrapOutcome(api.commands.issue.run({ name: "lin", until: device.ctx.clock.now() + DAY }));
  await expect(unwrapOutcome(api.commands.assign.run({ seat: opened.cid, person: seatDid(opened.cid) }))).rejects.toThrow(
    "This is not someone's identity.",
  );
  await expect(unwrapOutcome(api.commands.assign.run({ seat: opened.cid, person: "lin" }))).rejects.toThrow(
    "This is not someone's identity.",
  );
  device.tick(1000);
  await unwrapOutcome(api.commands.assign.run({ seat: opened.cid, person: BOB }));
  const [assigned] = device.records(SEAT_ASSIGN_TYPE);
  expect(assigned?.header).toMatchObject({ by: ADA, to: CITY, key: opened.cid });
  expect(assigned?.body).toEqual({ did: BOB });
  await device.settle();
  expect(api.board().seats[0]).toMatchObject({ state: "claimed", claim: { by: BOB, assigned: ADA } });
  await expect(unwrapOutcome(api.commands.assign.run({ seat: opened.cid, person: CY }))).rejects.toThrow(
    "This reserved visa is no longer open.",
  );
});

test("a self-claim shows as claimed, not assigned", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const api = await modelOf(device);
  const opened = await unwrapOutcome(api.commands.issue.run({ name: "lin", until: device.ctx.clock.now() + DAY }));
  device.tick(1000);
  device.seed(CY, {
    type: SEAT_CLAIM_TYPE,
    key: opened.cid,
    to: CITY,
    body: { code: claimCode(fromHex(opened.code.split(".")[1] ?? "")) },
  });
  await device.settle();
  const seat = api.board().seats[0];
  expect(seat).toMatchObject({ state: "claimed", claim: { by: CY } });
  expect(seat?.claim?.assigned).toBeUndefined();
});

test("withdrawing a visa signs it off, removes the page the withdrawer kept for it, and its invitation when they issued it", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const api = await modelOf(device);
  const opened = await unwrapOutcome(api.commands.issue.run({ name: "lin", until: device.ctx.clock.now() + DAY }));
  device.seed(ADA, { type: "site/card", key: seatKey(opened.cid, "card"), to: CITY, body: { name: "Lin", bio: "", links: [] } });
  device.seed(ADA, { type: "site/card", key: "card", to: CITY, body: { name: "Ada", bio: "", links: [] } });
  device.tick(1000);
  await unwrapOutcome(api.commands.withdraw.run({ seat: opened.cid }));
  expect(device.records(SEAT_WITHDRAW_TYPE).map((r) => r.header)).toMatchObject([{ by: ADA, to: CITY, key: opened.cid }]);
  expect(device.records("site/card").map((r) => r.header.key)).toEqual(["card"]);
  expect(device.records(INVITE_TYPE)).toEqual([]);
  await expect(unwrapOutcome(api.commands.link.run({ seat: opened.cid }))).rejects.toThrow("This reserved visa is no longer open.");
  await device.settle();
  expect(api.board().seats).toEqual([]);
});

test("a second coordinator withdraws another's visa: the visa ends though its invitation stays with its issuer", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  device.office("coordinator", [BOB]);
  const opened = await unwrapOutcome((await modelOf(device)).commands.issue.run({ name: "lin", until: device.ctx.clock.now() + DAY }));
  device.as(BOB, ["coordinator"]);
  device.office("coordinator", [ADA]);
  const bob = await modelOf(device);
  device.tick(1000);
  await unwrapOutcome(bob.commands.withdraw.run({ seat: opened.cid }));
  expect(device.records(INVITE_TYPE)).toHaveLength(1);
  await device.settle();
  expect(bob.board().seats).toEqual([]);
});

test("the link of a visa 大使馆 issued before who is read from where 大使馆 kept it", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA] });
  const secret = new Uint8Array(32).fill(9);
  device.seed(ADA, {
    type: INVITE_TYPE,
    key: seatInviteKey("old"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until: device.ctx.clock.now() + DAY },
  });
  const cid = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";
  await device.ctx.data.write("embassy/invite", seatInviteKey("old"), { cid, secret: "09".repeat(32) });
  const api = await modelOf(device);
  expect(await unwrapOutcome(api.commands.link.run({ seat: cid }))).toMatchObject({ code: `${cid}.${"09".repeat(32)}`, created: false });
  await expect(unwrapOutcome(api.commands.link.run({ seat: "bafyunknown" }))).rejects.toThrow("This reserved visa is no longer open.");
});

test("residents carry the day the city first admitted them, and V0.2 people with a handle are listed apart", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  device.seed(BOB, { type: ROLE_TYPE, key: "j", to: CITY, body: { who: BOB, kind: "resident", ok: true } });
  device.tick(5000);
  const admittedAt = device.ctx.clock.now();
  device.seed(CITY, { type: ROLE_TYPE, key: "a", to: CITY, body: { who: BOB, kind: "resident", ok: true } });
  const old = `did:v02:${"ab".repeat(32)}`;
  device.seed(old, { type: "garden/name", key: "elder", to: CITY, body: {} });
  const api = await modelOf(device);
  expect(api.board().residents.find((r) => r.did === BOB)?.since).toBe(admittedAt);
  expect(api.board().old).toEqual([{ did: old, handle: "elder" }]);
});

test("non-resident guests with gardens or grants appear offline, and revoking removes their garden and handle", async () => {
  const GUEST = "did:zu:guest1";
  const SVC_GUEST = "did:zu:guest2";
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  device.seed(GUEST, { type: "garden/name", key: "lye", to: CITY, body: {} });
  device.seed(GUEST, { type: "site/card", key: "card", to: CITY, body: { name: "Dr. Kim Lye", bio: "", links: [] } });
  device.seed(GUEST, { type: "site/index", key: "site", to: CITY, body: { kind: "garden", root: "home" } });
  device.seed(ADA, {
    type: "pol/grant",
    key: "g1",
    to: CITY,
    body: { to: SVC_GUEST, service: "ai", meter: "tokens", amount: 1000, until: device.ctx.clock.now() + DAY },
  });

  const api = await modelOf(device);
  expect(api.board().guests).toMatchObject([
    { did: GUEST, handle: "lye", garden: true, services: ["garden", "storage"] },
    { did: SVC_GUEST, handle: "", garden: false, services: ["ai"] },
  ]);

  await expect(unwrapOutcome(api.commands.revokeGarden.run({ person: BOB }))).rejects.toThrow(
    "Residents cannot be revoked here; remove them from the city in Embassy.",
  );
  device.tick(1000);
  await unwrapOutcome(api.commands.revokeGarden.run({ person: GUEST, reason: "duplicate" }));
  expect(device.records(GARDEN_REVOKE_TYPE).map((r) => ({ key: r.header.key, body: r.body }))).toEqual([
    { key: GUEST, body: { reason: "duplicate" } },
  ]);
  await device.settle();
  expect(api.board().guests.find((g) => g.did === GUEST)).toBeUndefined();
});

test("any coordinator can generate and reuse an invite link for another coordinator's open reserved visa", async () => {
  const LAUR = "did:zu:lauran";
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, LAUR, BOB] });
  const originalSecret = new Uint8Array(32).fill(5);
  const until = device.ctx.clock.now() + DAY;
  device.seed(LAUR, {
    type: INVITE_TYPE,
    key: seatInviteKey("dr-lye"),
    to: CITY,
    body: { hash: sha256(originalSecret), seat: seatLock(originalSecret), until },
  });
  const api = await modelOf(device);
  const seat = api.board().seats.find((s) => s.name === "dr-lye");
  expect(seat).toBeDefined();
  const seatCid = seat?.cid ?? "";

  const created = await unwrapOutcome(api.commands.link.run({ seat: seatCid }));
  expect(created.created).toBe(true);
  const code = created.code;
  const [linkCid, hex] = code.split(".");
  expect(linkCid).not.toBe(seatCid);
  expect(hex).toMatch(/^[0-9a-f]{32}$/);
  expect(await unwrapOutcome(api.commands.link.run({ seat: seatCid }))).toMatchObject({ code, created: false });
  expect(api.board().seats).toHaveLength(1);

  device.tick(1000);
  device.seed(BOB, {
    type: SEAT_CLAIM_TYPE,
    key: seatCid,
    to: CITY,
    body: { code: claimCode(fromHex(hex ?? "")) },
  });
  await device.settle();
  expect(api.board().seats.find((s) => s.cid === seatCid)?.claim).toMatchObject({ by: BOB });
});

test("who.commands supports list, search, show by @handle/short code, issue, link, assign, withdraw, and revokeGarden", async () => {
  const GUEST = "did:zu:guest-cli";
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  device.seed(ADA, { type: "garden/name", key: "ada", to: CITY, body: {} });
  device.seed(BOB, { type: "garden/name", key: "bob", to: CITY, body: {} });
  device.seed(BOB, { type: "site/card", key: "card", to: CITY, body: { name: "Bob Builder", bio: "", links: [] } });
  device.seed(GUEST, { type: "garden/name", key: "guest1", to: CITY, body: {} });
  const api = await modelOf(device);

  const issued = await api.commands.issue.run({ name: "claire", days: 30 });
  expect(issued.ok).toBe(true);
  if (!issued.ok) throw new Error("expected issue ok");
  expect(issued.data.name).toBe("claire");

  const listed = await api.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) throw new Error("expected list ok");
  expect(listed.data.residents.map((r) => r.slug)).toEqual(["@ada", "@bob"]);
  expect(listed.data.seats[0]?.name).toBe("claire");

  const searched = await api.commands.search.run({ query: "builder" });
  expect(searched.ok).toBe(true);
  if (!searched.ok) throw new Error("expected search ok");
  expect(searched.data.matches.map((m) => m.did)).toEqual([BOB]);

  const shown = await api.commands.show.run({ target: "@bob" });
  expect(shown.ok).toBe(true);
  if (!shown.ok) throw new Error("expected show ok");
  expect(shown.data).toMatchObject({ kind: "resident", did: BOB, name: "Bob Builder" });

  const shownSeat = await api.commands.show.run({ target: issued.data.shortCode });
  expect(shownSeat.ok).toBe(true);
  if (!shownSeat.ok) throw new Error("expected seat show ok");
  expect(shownSeat.data.kind).toBe("seat");

  const linked = await api.commands.link.run({ seat: issued.data.shortCode });
  expect(linked.ok).toBe(true);
  if (!linked.ok) throw new Error("expected link ok");
  expect(linked.data.code).toBe(issued.data.code);
  expect(linked.data.created).toBe(false);

  const assigned = await api.commands.assign.run({ seat: issued.data.shortCode, person: "@bob" });
  expect(assigned.ok).toBe(true);
  if (!assigned.ok) throw new Error("expected assign ok");
  expect(assigned.data.did).toBe(BOB);

  const issued2 = await api.commands.issue.run({ name: "dora" });
  expect(issued2.ok).toBe(true);
  if (!issued2.ok) throw new Error("expected second issue ok");
  const withdrawn = await api.commands.withdraw.run({ seat: "@dora" });
  expect(withdrawn.ok).toBe(true);

  const revoked = await api.commands.revokeGarden.run({ person: "@guest1", reason: "spam" });
  expect(revoked.ok).toBe(true);
  if (!revoked.ok) throw new Error("expected revoke ok");
  expect(revoked.data).toEqual({ revoked: true, did: GUEST, reason: "spam" });
});

test("who.list and who.search support cursor pagination and omit nextCursor on final page", async () => {
  const CHARLIE = "did:zu:charlie";
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB, CHARLIE] });
  device.seed(ADA, { type: "garden/name", key: "ada", to: CITY, body: {} });
  device.seed(BOB, { type: "garden/name", key: "bob", to: CITY, body: {} });
  device.seed(CHARLIE, { type: "garden/name", key: "charlie", to: CITY, body: {} });
  const api = await modelOf(device);

  const l1 = await api.commands.list.run({ limit: 2 });
  expect(l1.ok).toBe(true);
  if (l1.ok) {
    expect(l1.data.residents).toHaveLength(2);
    expect(l1.data.nextCursor).toBe("2");
    const l2 = await api.commands.list.run({ limit: 2, cursor: l1.data.nextCursor ?? "" });
    expect(l2.ok).toBe(true);
    if (l2.ok) {
      expect(l2.data.residents).toHaveLength(1);
      expect(l2.data.nextCursor).toBeUndefined();
    }
  }

  const s1 = await api.commands.search.run({ query: "did:zu:", limit: 2 });
  expect(s1.ok).toBe(true);
  if (s1.ok) {
    expect(s1.data.count).toBe(3);
    expect(s1.data.matches).toHaveLength(2);
    expect(s1.data.nextCursor).toBeTruthy();
    const s2 = await api.commands.search.run({ query: "did:zu:", limit: 2, cursor: s1.data.nextCursor ?? "" });
    expect(s2.ok).toBe(true);
    if (s2.ok) {
      expect(s2.data.matches).toHaveLength(1);
      expect(s2.data.nextCursor).toBeUndefined();
    }
  }
});

test("an open reserved visa appointed as curator appears only in board.seats with roles, then moves to board.residents on claim", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const api = await modelOf(device);
  const until = device.ctx.clock.now() + DAY;
  const opened = await unwrapOutcome(api.commands.issue.run({ name: "lin", until }));
  const standIn = seatDid(opened.cid);

  device.office("curator", [standIn]);
  await device.settle();

  expect(api.board().residents.map((r) => r.did)).toEqual([ADA, BOB]);
  expect(api.board().seats).toEqual([
    { cid: opened.cid, name: "lin", by: ADA, at: device.ctx.clock.now(), until, state: "open", roles: ["curator"], pending: false },
  ]);

  const listed = await api.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.residents.map((r) => r.did)).toEqual([ADA, BOB]);
    expect(listed.data.seats[0]?.roles).toEqual(["curator"]);
  }

  device.tick(1000);
  device.seed(CY, {
    type: SEAT_CLAIM_TYPE,
    key: opened.cid,
    to: CITY,
    body: { code: claimCode(fromHex(opened.code.split(".")[1] ?? "")) },
  });
  await device.settle();

  expect(api.board().seats[0]).toMatchObject({ cid: opened.cid, state: "claimed", claim: { by: CY } });
  expect(api.board().seats[0]?.roles).toBeUndefined();
  expect(api.board().residents.find((r) => r.did === CY)).toMatchObject({ did: CY, roles: ["curator"], handle: "lin" });
});

test("coordinators can revoke an unclaimed V0.2 stand-in to remove it from who.old and issue a V0.3 reserved visa, but cannot revoke a claimed V0.2 identity", async () => {
  const device = start(who, { me: ADA, roles: ["coordinator"], residents: [ADA, BOB] });
  const oldHex = "cd".repeat(32);
  const old = `did:v02:${oldHex}`;
  const claimedHex = "ef".repeat(32);
  const claimed = `did:v02:${claimedHex}`;
  device.seed(old, { type: "garden/name", key: "ivanmorgunov", to: CITY, body: {} });
  device.seed(claimed, { type: "garden/name", key: "claimeduser", to: CITY, body: {} });
  device.seed(CITY, { type: LINK_TYPE, key: claimedHex, to: CITY, body: { id: claimedHex, did: BOB } });

  const api = await modelOf(device);
  expect(api.board().old).toEqual([{ did: old, handle: "ivanmorgunov" }]);

  await expect(unwrapOutcome(api.commands.revokeGarden.run({ person: claimed }))).rejects.toThrow(
    "This person has already claimed their identity.",
  );

  device.tick(1000);
  const res = await unwrapOutcome(api.commands.revokeGarden.run({ person: "@ivanmorgunov", reason: "replace with V0.3 reserved visa" }));
  expect(res).toEqual({ revoked: true, did: old, reason: "replace with V0.3 reserved visa" });
  await device.settle();
  expect(api.board().old).toEqual([]);

  const issued = await unwrapOutcome(api.commands.issue.run({ name: "ivanmorgunov", until: device.ctx.clock.now() + DAY }));
  expect(issued.name).toBe("ivanmorgunov");
  await device.settle();
  expect(api.board().seats).toMatchObject([{ cid: issued.cid, name: "ivanmorgunov", state: "open" }]);
});

import { seatDid, seatInviteKey, seatLock } from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { CARD_LIMITS } from "@pol/contract/city";
import { AI_QUERYABLE_PLUGINS } from "@pol/svc-kit/catalog";
import { INVITE_TYPE, sha256 } from "@pol/zu";
import { expect, test } from "vitest";
import * as embassy from "../src/index.ts";
import type { EmbassyModel } from "../src/model.ts";
import { CITY, chained } from "./chain.ts";

const [ADA, BOB, CY, GUEST] = [
  "did:zu:ada1111111111111111111111",
  "did:zu:bob2222222222222222222222",
  "did:zu:cy33333333333333333333333",
  "did:zu:gst4444444444444444444444",
] as const;

test("offline status reads a city logo up to the card limit without truncating it", async () => {
  const device = start(embassy, { me: ADA, offline: true });
  chained(device).resident(ADA, "coordinator");
  const prefix = "data:image/png;base64,";
  const logo = prefix + "A".repeat(CARD_LIMITS.logo - prefix.length);
  device.seed(CITY, { type: "pol/city", key: "card", to: CITY, body: { name: "Polis", logo } });
  const model = device.model<EmbassyModel>("embassy");
  const status = await model.commands.status.run({});
  if (!status.ok) throw new Error(status.error.messageKey);
  expect(status.data.city?.logo).toBe(logo);
  device.dispose();
});

test("cold-start CLI commands succeed immediately on a freshly seeded offline device without any UI subscriber", async () => {
  const device = start(embassy, { me: ADA, offline: true, hangHost: true });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  device.seed(BOB, { type: "garden/name", key: "bob", to: CITY, body: {} });
  const model = device.model<EmbassyModel>("embassy");

  const status = await model.commands.status.run({});
  expect(status.ok).toBe(true);
  if (status.ok) {
    expect(status.data.coordinator).toBe(true);
    expect(status.data.city?.residents).toBe(2);
  }

  const person = await model.commands.person.run({ who: "@bob" });
  expect(person.ok).toBe(true);
  if (person.ok) {
    expect(person.data.did).toBe(BOB);
    expect(person.data.handle).toBe("bob");
    expect(person.data.resident).toBe(true);
  }

  const people = await model.commands.people.run({});
  expect(people.ok).toBe(true);
  if (people.ok) {
    expect(people.data.total).toBe(2);
    expect(people.data.csv).toContain("did,handle,role");
    expect(people.data.csv).toContain(BOB);
  }

  const updated = await model.commands.setSite.run({ name: "ZuChiangMai", tagline: "Pop-up city" });
  expect(updated.ok).toBe(true);
  if (updated.ok) {
    expect(updated.data.fields).toEqual(["name", "tagline"]);
  }

  const invited = await model.commands.invite.run({});
  expect(invited.ok).toBe(true);
  if (invited.ok) {
    expect(invited.data.code).toContain(".");
  }

  expect(checkCommandSchemas("embassy", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("embassy", model.commands)).toEqual([]);
  device.dispose();
});

test("cold-start write command admits a pending applicant by @handle or short code without calling list first", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  device.seed(CY, { type: "garden/name", key: "cy", to: CITY, body: {} });
  const model = device.model<EmbassyModel>("embassy");

  const admitted = await model.commands.admit.run({ who: "@cy" });
  expect(admitted).toEqual({ ok: true, data: { admitted: true, who: CY } });

  const appointed = await model.commands.appoint.run({ who: "@cy", kind: "inviter", on: true });
  expect(appointed).toEqual({ ok: true, data: { updated: true, who: CY, kind: "inviter", on: true } });

  const opened = await model.commands.invite.run({});
  expect(opened.ok).toBe(true);
  const listed = await model.commands.invites.run({ liveOnly: true });
  expect(listed.ok).toBe(true);
  const shortCode = listed.ok ? listed.data.items[0]?.code : undefined;
  expect(shortCode).toBeTruthy();

  const codeRes = await model.commands.inviteCode.run({ id: shortCode as string });
  expect(codeRes.ok).toBe(true);
  if (codeRes.ok && opened.ok) {
    expect(codeRes.data.code).toBe(opened.data.code);
  }

  const revoked = await model.commands.revokeInvite.run({ id: shortCode as string });
  expect(revoked.ok).toBe(true);
  device.dispose();
});

test("errors return structured ActionOutcome with nextStep and handle-addressed visitor garden revocation works", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  device.seed(GUEST, { type: "garden/name", key: "guest-one", to: CITY, body: {} });
  device.seed(GUEST, { type: "site/card", key: "card", to: CITY, body: { name: "Guest" } });
  const model = device.model<EmbassyModel>("embassy");

  const missing = await model.commands.person.run({ who: "@nobody" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }

  const emptySite = await model.commands.setSite.run({});
  expect(emptySite.ok).toBe(false);
  if (!emptySite.ok) {
    expect(emptySite.error.code).toBe("invalid");
    expect(emptySite.error.nextStep).toBeTruthy();
  }

  const rev = await model.commands.revokeGarden.run({ who: "@guest-one", reason: "spam" });
  expect(rev).toEqual({ ok: true, data: { who: GUEST, revoked: true } });
  device.dispose();
});

test("fail classifies invalid inputs, unoffered services, offline writes, and forbidden calls accurately with non-retryable client errors", async () => {
  const device = start(embassy, { me: ADA, offline: true });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.role(CY, { who: CY, kind: "resident", ok: true });
  device.seed(BOB, { type: "garden/name", key: "bob", to: CITY, body: {} });
  device.seed(CY, { type: "garden/name", key: "cy", to: CITY, body: {} });
  const model = device.model<EmbassyModel>("embassy");

  const emptyName = await model.commands.setSite.run({ name: "" });
  expect(emptyName.ok).toBe(false);
  if (!emptyName.ok) {
    expect(emptyName.error.code).toBe("invalid");
    expect(emptyName.error.retryable).toBe(false);
  }

  const badLogo = await model.commands.setSite.run({ logo: "javascript:1" });
  expect(badLogo.ok).toBe(false);
  if (!badLogo.ok) {
    expect(badLogo.error.code).toBe("invalid");
    expect(badLogo.error.retryable).toBe(false);
  }

  const revokeResident = await model.commands.revokeGarden.run({ who: "@bob" });
  expect(revokeResident.ok).toBe(false);
  if (!revokeResident.ok) {
    expect(revokeResident.error.code).toBe("invalid");
    expect(revokeResident.error.retryable).toBe(false);
  }

  const noSwitch = await model.commands.setService.run({ id: "ai", on: true });
  expect(noSwitch.ok).toBe(false);
  if (!noSwitch.ok) {
    expect(noSwitch.error.code).toBe("unavailable");
    expect(noSwitch.error.retryable).toBe(false);
  }

  const noKey = await model.commands.setKey.run({ kind: "deepseek", value: "sk-test" });
  expect(noKey.ok).toBe(false);
  if (!noKey.ok) {
    expect(noKey.error.code).toBe("unavailable");
    expect(noKey.error.retryable).toBe(false);
  }

  const noConfig = await model.commands.setRoutes.run({ aiMain: { provider: "deepseek", model: "deepseek-chat" } });
  expect(noConfig.ok).toBe(false);
  if (!noConfig.ok) {
    expect(noConfig.error.code).toBe("unavailable");
    expect(noConfig.error.retryable).toBe(false);
  }

  const offlineAdmit = await model.commands.admit.run({ who: "@cy" });
  expect(offlineAdmit.ok).toBe(false);
  if (!offlineAdmit.ok) {
    expect(offlineAdmit.error.code).toBe("offline");
    expect(offlineAdmit.error.retryable).toBe(true);
  }

  device.as(BOB);
  const deniedSite = await model.commands.setSite.run({ name: "Unauthorized" });
  expect(deniedSite.ok).toBe(false);
  if (!deniedSite.ok) {
    expect(deniedSite.error.code).toBe("forbidden");
    expect(deniedSite.error.retryable).toBe(false);
  }

  const deniedInvite = await model.commands.invite.run({});
  expect(deniedInvite.ok).toBe(false);
  if (!deniedInvite.ok) {
    expect(deniedInvite.error.code).toBe("forbidden");
    expect(deniedInvite.error.retryable).toBe(false);
  }

  const deniedAdmit = await model.commands.admit.run({ who: "@cy" });
  expect(deniedAdmit.ok).toBe(false);
  if (!deniedAdmit.ok) {
    expect(deniedAdmit.error.code).toBe("forbidden");
    expect(deniedAdmit.error.retryable).toBe(false);
  }
  device.dispose();
});

test("admit rejects unknown DIDs with not_found and existing residents with conflict, writing zero role records", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  device.seed(BOB, { type: "garden/name", key: "bob", to: CITY, body: {} });
  const model = device.model<EmbassyModel>("embassy");

  const rolesBefore = device.records("city/role").length;

  const unknownDid = await model.commands.admit.run({ who: "did:zu:unknown9999999999999999999" });
  expect(unknownDid.ok).toBe(false);
  if (!unknownDid.ok) {
    expect(unknownDid.error.code).toBe("not_found");
    expect(unknownDid.error.retryable).toBe(false);
  }

  const unknownHandle = await model.commands.admit.run({ who: "@nobody" });
  expect(unknownHandle.ok).toBe(false);
  if (!unknownHandle.ok) {
    expect(unknownHandle.error.code).toBe("not_found");
    expect(unknownHandle.error.retryable).toBe(false);
  }

  const alreadyResident = await model.commands.admit.run({ who: "@bob" });
  expect(alreadyResident.ok).toBe(false);
  if (!alreadyResident.ok) {
    expect(alreadyResident.error.code).toBe("conflict");
    expect(alreadyResident.error.retryable).toBe(false);
  }

  expect(device.records("city/role").length).toBe(rolesBefore);
  device.dispose();
});

test("embassy read commands paginate deterministically via limit and cursor", async () => {
  const device = start(embassy, { me: ADA, offline: true, hangHost: true });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB);
  chain.resident(CY);
  device.seed(BOB, { type: "garden/name", key: "bob", to: CITY, body: {} });
  device.seed(CY, { type: "garden/name", key: "cy", to: CITY, body: {} });
  chain.role(GUEST, { who: GUEST, kind: "resident", ok: true, note: "Let me in" });
  chain.role("did:zu:gst5555555555555555555555", {
    who: "did:zu:gst5555555555555555555555",
    kind: "resident",
    ok: true,
    note: "Me too",
  });
  const model = device.model<EmbassyModel>("embassy");

  for (const spec of Object.values(model.commands)) {
    expect(spec.ret).toBeDefined();
  }

  await model.commands.invite.run({});
  device.tick(1_000);
  await model.commands.invite.run({});
  device.tick(1_000);
  await model.commands.invite.run({});

  const ppl1 = await model.commands.people.run({ limit: 2 });
  expect(ppl1.ok).toBe(true);
  if (!ppl1.ok) return;
  expect(ppl1.data.residents).toHaveLength(2);
  expect(ppl1.data.nextCursor).toBeTruthy();
  const ppl2 = await model.commands.people.run({ limit: 2, cursor: ppl1.data.nextCursor ?? "" });
  expect(ppl2.ok).toBe(true);
  if (!ppl2.ok) return;
  expect(ppl2.data.residents).toHaveLength(1);
  expect(ppl2.data.nextCursor).toBeUndefined();

  const pend1 = await model.commands.pending.run({ limit: 1 });
  expect(pend1.ok).toBe(true);
  if (!pend1.ok) return;
  expect(pend1.data.items).toHaveLength(1);
  expect(pend1.data.nextCursor).toBeTruthy();
  const pend2 = await model.commands.pending.run({ limit: 1, cursor: pend1.data.nextCursor ?? "" });
  expect(pend2.ok).toBe(true);
  if (!pend2.ok) return;
  expect(pend2.data.items).toHaveLength(1);
  expect(pend2.data.nextCursor).toBeUndefined();

  const inv1 = await model.commands.invites.run({ limit: 2 });
  expect(inv1.ok).toBe(true);
  if (!inv1.ok) return;
  expect(inv1.data.items).toHaveLength(2);
  expect(inv1.data.nextCursor).toBeTruthy();
  const inv2 = await model.commands.invites.run({ limit: 2, cursor: inv1.data.nextCursor ?? "" });
  expect(inv2.ok).toBe(true);
  if (!inv2.ok) return;
  expect(inv2.data.items).toHaveLength(1);
  expect(inv2.data.nextCursor).toBeUndefined();

  const log1 = await model.commands.log.run({ limit: 2 });
  expect(log1.ok).toBe(true);
  if (!log1.ok) return;
  expect(log1.data.items).toHaveLength(2);
  expect(log1.data.nextCursor).toBeTruthy();
  const log2 = await model.commands.log.run({ limit: 100, cursor: log1.data.nextCursor ?? "" });
  expect(log2.ok).toBe(true);
  if (!log2.ok) return;
  expect(log2.data.items.length).toBeGreaterThanOrEqual(1);
  expect(log2.data.nextCursor).toBeUndefined();

  device.dispose();
});

test("embassy.appoint and embassy.vote resolve @reserved-handle and did:seat:<cid> for open reserved visas", async () => {
  const device = start(embassy, { me: ADA });
  const chain = chained(device);
  chain.resident(ADA, "coordinator");
  chain.resident(BOB, "coordinator");
  const secret = new Uint8Array(32).fill(21);
  const until = device.ctx.clock.now() + 86_400_000;
  device.seed(ADA, {
    type: INVITE_TYPE,
    key: seatInviteKey("reserved-alice"),
    to: CITY,
    body: { hash: sha256(secret), seat: seatLock(secret), until },
  });
  const aliceCid = device.records(INVITE_TYPE)[0]?.cid.toString() ?? "";
  const standIn = seatDid(aliceCid);
  const model = device.model<EmbassyModel>("embassy");

  const appointed = await model.commands.appoint.run({ who: "@reserved-alice", kind: "curator", on: true });
  expect(appointed).toEqual({ ok: true, data: { updated: true, who: standIn, kind: "curator", on: true } });

  const dismissed = await model.commands.appoint.run({ who: standIn, kind: "curator", on: false });
  expect(dismissed).toEqual({ ok: true, data: { updated: true, who: standIn, kind: "curator", on: false } });

  const voted = await model.commands.vote.run({ who: "@reserved-alice", on: true });
  expect(voted).toEqual({ ok: true, data: { recorded: true, who: standIn, on: true } });

  const motions = await model.commands.motions.run({});
  expect(motions.ok).toBe(true);
  if (motions.ok) {
    expect(motions.data.items[0]).toMatchObject({ kind: "coord", who: standIn, handle: "reserved-alice", need: 2 });
  }
  device.dispose();
});

test("embassy.setRoutes schema accepts all 18 queryable plugins in profile policies", async () => {
  const device = start(embassy, { me: ADA, offline: true });
  chained(device).resident(ADA, "coordinator");
  const model = device.model<EmbassyModel>("embassy");
  const accepted = await model.commands.setRoutes.run({
    profiles: {
      assistant: { plugins: [...AI_QUERYABLE_PLUGINS] },
      operations: { plugins: [...AI_QUERYABLE_PLUGINS] },
    },
  });
  expect(accepted.ok).toBe(false);
  if (!accepted.ok) expect(accepted.error.code).not.toBe("invalid");

  const unknownPlugin = await model.commands.setRoutes.run({
    profiles: { assistant: { plugins: ["unknown-app"] as never } },
  });
  expect(unknownPlugin.ok).toBe(false);
  if (!unknownPlugin.ok) expect(unknownPlugin.error.code).toBe("invalid");

  const tooMany = await model.commands.setRoutes.run({
    profiles: { assistant: { plugins: Array.from({ length: 25 }, () => "events" as const) } },
  });
  expect(tooMany.ok).toBe(false);
  if (!tooMany.ok) expect(tooMany.error.code).toBe("invalid");
  device.dispose();
});

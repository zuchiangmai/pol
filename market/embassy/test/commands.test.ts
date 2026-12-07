import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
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

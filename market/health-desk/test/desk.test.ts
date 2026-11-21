// 健康服务台's object layer (desk.ts): the staff member's own desk account signs each request to the health
// backend (a JWS, protocol 0.1) and the code they show an admin. Notes and the codes read
// lately stay on this device. Local only, as the other health tests.

import { ed25519 } from "@noble/curves/ed25519.js";
import { signerOf } from "@pol/app-kit/health-account";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as desk from "../src/index.ts";
import type { HealthDeskModel } from "../src/model.ts";

const STAFF = "did:zu:staffaaaaaaaaaaaaaaaaaaa";
const UID = "c".repeat(64);
const QR = `SBH1:${UID.toUpperCase()}:${"A".repeat(52)}`;
const part = (jws: string, i: number) => JSON.parse(Buffer.from(jws.split(".")[i] as string, "base64url").toString());

function deskOn(o: { offline?: boolean; me?: string } = {}) {
  const device = start(desk, { me: o.me ?? STAFF, offline: o.offline ?? false });
  return { device, model: device.model<HealthDeskModel>("health-desk") };
}

test("the desk makes its own account the first time, and every request is a JWS of that account; nothing is written to the city", async () => {
  const { device, model } = deskOn();
  await device.settle();
  const id = model.sources.account.getSnapshot();
  expect(id).toMatch(/^[0-9a-f]{64}$/);
  const { jws } = await model.sign("health-desk", { aud: "api.example", op: "board" });
  expect(signerOf(jws)).toBe(id);
  expect(part(jws, 0)).toMatchObject({ alg: "EdDSA", typ: "health-desk" });
  expect(part(jws, 1)).toMatchObject({ op: "board", aud: "api.example" });
  expect(part(jws, 1).jti).toMatch(/^[A-Za-z0-9_-]{22}$/);
  const [h, p, s] = jws.split(".") as [string, string, string];
  const pub = Buffer.from(part(jws, 0).jwk.x, "base64url");
  expect(ed25519.verify(Buffer.from(s, "base64url"), new TextEncoder().encode(`${h}.${p}`), pub)).toBe(true);
  // Two requests never share a jti.
  expect(part((await model.sign("health-desk", { aud: "a", op: "board" })).jws, 1).jti).not.toBe(part(jws, 1).jti);
  // The pass is the same account; other typs are refused.
  expect(signerOf((await model.sign("health-pass", { aud: "api.example" })).jws)).toBe(id);
  await expect(model.sign("health-key", { aud: "a" })).rejects.toThrow("the desk does not sign health-key");
  expect(device.records()).toHaveLength(0);
  // One account, kept on this device only.
  expect([...device.kept.keys()].filter((k) => k.startsWith("desk/account"))).toHaveLength(1);
});

test("with no identity and no network the desk still has its account, signs, and keeps its notes", async () => {
  const { device, model } = deskOn({ offline: true });
  await device.settle();
  expect(model.sources.account.getSnapshot()).toMatch(/^[0-9a-f]{64}$/);
  expect((await model.sign("health-desk", { aud: "a", op: "board" })).jws.split(".")).toHaveLength(3);
  await model.setNote(UID, " 王女士 ");
  await model.addRecent(QR);
  expect(model.sources.notes.getSnapshot()[UID]).toBe("王女士");
  expect(model.sources.recent.getSnapshot().map((x) => x.uid)).toEqual([UID]);
  expect(device.records()).toHaveLength(0);
});

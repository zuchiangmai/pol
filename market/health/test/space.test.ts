// What 健康 hands to V0.2's view: the person, the health space's secret and
// scratch, requests to the health backend signed as the person, and the check
// of a staff member's signature in a result. Nothing here writes a record.

import { start } from "@pol/app-kit/testing";
import { secretKeySigner, signRecord } from "@pol/zu";
import { expect, test } from "vitest";
import * as health from "../src/index.ts";
import type { HealthModel } from "../src/model.ts";

const ME = "did:zu:test-person";
const DESK = "did:zu:test-desk";
const OTHER = "did:zu:someone-else";

const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

function open(options: Parameters<typeof start>[1] = {}) {
  const device = start(health, { me: ME, ...options });
  const shown = device.shown();
  if (shown?.view !== "health") throw new Error("health showed no view");
  return { device, api: shown.api as HealthModel };
}

test("the view is shown the person and the city", async () => {
  const { api } = open();
  await settle();
  expect(api.sources.me.getSnapshot()).toBe(ME);
  expect(api.sources.city.getSnapshot()).toEqual({ id: "did:zu:city", name: "本城" });
});

test("the secret is 32 random bytes made once, kept in the health space and in no record", async () => {
  const { device, api } = open();
  const [a, b] = await Promise.all([api.secret(), api.secret()]);
  expect(a).toHaveLength(32);
  expect([...a]).toEqual([...b]);
  expect([...(await api.secret())]).toEqual([...a]);
  // What the view is given is a copy: changing it changes nothing kept.
  a.fill(0);
  expect([...(await api.secret())]).toEqual([...b]);
  expect([...device.kept.keys()]).toEqual(["health/secret\u0000box"]);
  expect(device.records()).toHaveLength(0);
});

test("the scratch keeps V0.2's values as JSON text, on this device only", async () => {
  const { device, api } = open();
  expect(await api.scratch.get("cursor:pk")).toBeUndefined();
  await api.scratch.set("cursor:pk", "12");
  await api.scratch.set("opened", "1");
  expect(await api.scratch.get("cursor:pk")).toBe("12");
  expect(device.kept.get("health/scratch\u0000opened")).toEqual({ json: "1" });
  await api.scratch.set("cursor:pk", undefined);
  expect(await api.scratch.get("cursor:pk")).toBeUndefined();
  expect(device.records()).toHaveLength(0);
});

test("health asks pol to sign nothing: the api has no signing, and the app is granted no keys", async () => {
  const { api } = open();
  expect("detach" in api).toBe(false);
  expect("openResult" in api).toBe(false);
  const { grants, inject } = await import("../src/index.ts");
  expect(grants.keys).toBeUndefined();
  expect(inject).not.toContain("keys");
});

test("with no network the view still gets its secret and its scratch", async () => {
  const { api } = open({ offline: true });
  api.load();
  await settle();
  expect(await api.secret()).toHaveLength(32);
  await api.scratch.set("opened", "1");
  expect(await api.scratch.get("opened")).toBe("1");
});

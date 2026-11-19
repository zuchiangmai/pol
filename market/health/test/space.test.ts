// What 健康 hands to V0.2's view: the person, the health space's secret and
// scratch, and the results the desk sends. Nothing here signs a record, and
// no value in these tests is anyone's: the sealed results are invented text.

import { start } from "@pol/app-kit/testing";
import type { HealthApi } from "@pol/app-kit/views/health";
import { expect, test } from "vitest";
import * as health from "../src/index.ts";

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
  return { device, api: shown.api as HealthApi };
}

test("the view is shown the person and the city", async () => {
  const { api } = open();
  await settle();
  expect(api.me).toBe(ME);
  expect(api.city()).toEqual({ id: "did:zu:city", name: "本城" });
  expect(api.results()).toEqual([]);
  expect(await api.former()).toBeUndefined();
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

test("results are the health/result records written to the person, oldest first; taking one is noted here only", async () => {
  const { device, api } = open();
  device.seed(DESK, { type: "health/result", key: "0190-b", to: ME, body: { ct: "sealed-two" } });
  device.tick(1000);
  device.seed(DESK, { type: "health/result", key: "0190-c", to: ME, body: { ct: "sealed-three" } });
  // Not to the person, and not a result's shape: not shown.
  device.seed(DESK, { type: "health/result", key: "0190-d", to: OTHER, body: { ct: "sealed-other" } });
  device.seed(DESK, { type: "health/result", key: "0190-e", to: ME, body: { ct: "" } });
  api.load();
  await settle();
  expect(api.results().map((r) => [r.id, r.by, r.ct, r.received])).toEqual([
    ["0190-b", DESK, "sealed-two", false],
    ["0190-c", DESK, "sealed-three", false],
  ]);

  let heard = 0;
  const stop = api.watch(() => heard++);
  await api.took("0190-b");
  expect(api.results().map((r) => r.received)).toEqual([true, false]);
  expect(heard).toBeGreaterThan(0);
  stop();
  expect(device.kept.has("health/received\u00000190-b")).toBe(true);
  // Health signs nothing: the only records are the desk's.
  expect(device.records().every((r) => r.header.by === DESK)).toBe(true);
});

test("a detached statement is not signed", async () => {
  const { api } = open();
  await expect(api.detach("health/self", { device: "d1" })).rejects.toThrow("pol signs records only");
});

test("with no network the view still gets its secret, its scratch and the results already here", async () => {
  const { device, api } = open({ offline: true });
  device.seed(DESK, { type: "health/result", key: "0190-f", to: ME, body: { ct: "sealed-offline" } });
  api.load();
  await settle();
  expect(await api.secret()).toHaveLength(32);
  await api.scratch.set("opened", "1");
  expect(api.results().map((r) => r.id)).toEqual(["0190-f"]);
  await api.took("0190-f");
  expect(api.results()[0]?.received).toBe(true);
});

test("who the person was under V0.2 is the identity their own v02/from names; none, several or someone else's: not known", async () => {
  const V02 = "a".repeat(64);
  const link = (id: string) => ({ type: "v02/from", key: id, to: "did:zu:city", body: { id, statement: new Uint8Array([1, 2, 3]) } });
  const { device, api } = open();
  expect(await api.former()).toBeUndefined();
  // Another person's link says nothing about this person.
  device.seed(OTHER, link("b".repeat(64)));
  expect(await api.former()).toBeUndefined();
  device.seed(ME, link(V02));
  expect(await api.former()).toBe(V02);
  // Two V0.2 identities linked: the view's own rule picks, from what is on this device.
  device.seed(ME, link("c".repeat(64)));
  expect(await api.former()).toBeUndefined();
  // Health signs nothing for it.
  expect(device.records().filter((r) => r.header.by === ME && r.header.type !== "v02/from")).toHaveLength(0);
});

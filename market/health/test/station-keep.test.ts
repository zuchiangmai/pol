// @vitest-environment happy-dom

import { expect, test, vi } from "vitest";
import { quietBackend, setupHealthTestEnv, standInApi, wired } from "./health-harness.tsx";
import { loopback } from "./loopback.ts";

setupHealthTestEnv();

function standInWorker() {
  return loopback().w;
}

const rig = async () => {
  const { api, kept } = standInApi();
  const entry = { session: "019ad3a0-0000-7000-8000-0000000000a1", feed: "F".repeat(43), cursor: 0, gen: 0, last: 1, older: [] };
  for (const kind of ["bike", "dynamo"]) kept.set(`p:device:${kind}`, JSON.stringify({ gen: 0, devices: { "lab-01": entry } }));
  vi.stubGlobal("Worker", standInWorker);
  const deps = await wired({ go: () => {}, toast: () => {} }, api, quietBackend());
  await deps.db.open();
  return deps;
};

test("a changed birth month keeps a running bike or hand-held test, whose result is still to come", async () => {
  const deps = await rig();
  await deps.profile.set({ birth: "1986-05" });
  await deps.profile.set({ birth: "1987-05" });
  expect(await deps.bike.saved("lab-01")).not.toBeNull();
  expect(await deps.dynamo.saved("lab-01")).not.toBeNull();
});

test("replacing the identity lets go of every device's test", async () => {
  const deps = await rig();
  await deps.forgetAccount();
  expect(await deps.bike.saved("lab-01")).toBeNull();
  expect(await deps.dynamo.saved("lab-01")).toBeNull();
});

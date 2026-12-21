import { description } from "@pol/contract/svc/agent";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { retOf, valueProblem } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { AgentStore } from "../src/store.ts";
import { ToolRegistry } from "../src/tools.ts";

const city = "did:zu:city";
const owner = "did:zu:owner";
const other = "did:zu:other";
const ctx = { asker: owner, to: city };
const reader = { id: "reader", name: "Reader", icon: "seal:aegean", prompt: "Read the workshop notes.", removed: false, updatedAt: 5 };
const roster = { bots: [{ ...reader, preferredApps: ["archive"] }], main: "reader", groups: { reader: "Class" } };
const state = JSON.stringify(roster);
const empty = { revision: "", state: "", conflict: false };

async function setup() {
  const store = await AgentStore.open(":memory:");
  const config = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const chat = vi.fn(async (): Promise<never> => {
    throw new Error("A roster must not call a model");
  });
  const { provider, runner } = agentProvider({
    config,
    city,
    store,
    meter,
    tools: new ToolRegistry(),
    keys: new KeyState("unused"),
    completer: { provider: "Mock", model: "test", chat },
    getSandbox: () => undefined,
    is: (asker) => asker === owner || asker === other,
  });
  onTestFinished(async () => {
    runner.dispose();
    await store.close();
  });
  return { provider, store, chat };
}

test("the roster belongs to one direct coordinator in one city and rejects stale writes", async () => {
  const { provider, store, chat } = await setup();
  expect(await provider.call("roster-read", {}, ctx)).toEqual(empty);
  const saved = await provider.call("roster-save", { base: "", state }, ctx);
  expect(saved).toMatchObject({ conflict: false, revision: expect.stringMatching(/^[a-f0-9]{32}$/) });
  expect(valueProblem(retOf(description, "roster-save"), saved)).toBeUndefined();
  expect(JSON.parse(String(saved.state))).toEqual(roster);
  expect(await provider.call("roster-read", {}, ctx)).toEqual(saved);
  expect(await provider.call("roster-read", {}, { ...ctx, asker: other })).toEqual(empty);
  expect(store.rosters.read({ city: "did:zu:elsewhere", owner })).toEqual(empty);
  expect(await provider.call("roster-save", { base: "", state: JSON.stringify({ ...roster, main: "pol" }) }, ctx)).toEqual({
    ...saved,
    conflict: true,
  });
  expect(await provider.call("roster-save", { base: String(saved.revision), state }, ctx)).toEqual(saved);
  for (const via of [{ holder: "guest" }, { cap: "pass" }, { asker: city }, { asker: "stranger" }, { to: other }]) {
    await expect(provider.call("roster-read", {}, { ...ctx, ...via })).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("roster-save", { base: "", state }, { ...ctx, ...via })).rejects.toMatchObject({ word: "deny" });
  }
  expect(chat).not.toHaveBeenCalled();
});

test("the host rejects private drafts, device grants, credentials and duplicate or malformed identities", async () => {
  const { provider } = await setup();
  for (const value of [
    { ...roster, draft: "This belongs on the device." },
    { ...roster, bots: [{ ...reader, plugins: ["post"] }] },
    { ...roster, bots: [{ ...reader, preferredApps: ["archive", "archive"] }] },
    { ...roster, bots: [{ ...reader, preferredApps: ["sk-1234567890"] }] },
    { ...roster, bots: [{ ...reader, preferredApps: ["post", "Password: do-not-copy"] }] },
    { ...roster, bots: [{ ...reader, prompt: "Password: do-not-copy" }] },
    { ...roster, bots: [{ ...reader, id: "a/b" }] },
    { ...roster, bots: [reader, reader] },
    { ...roster, groups: { reader: "a".repeat(49) } },
  ]) {
    await expect(provider.call("roster-save", { base: "", state: JSON.stringify(value) }, ctx)).rejects.toMatchObject({ word: "bad" });
  }
  expect(await provider.call("roster-read", {}, ctx)).toEqual(empty);
});

test("the city's managed agents share roster revisions, never a coordinator's roster or permissions", async () => {
  const { provider, store, chat } = await setup();
  const service = store.rosters.forCity(city);
  const scope = { city, owner: city };
  const saved = await provider.call("roster-save", { base: "", state }, ctx);
  const managed = { id: reader.id, name: "Public reader", duty: "Verify slides.", status: "active", revision: 1 };
  service.initialize([managed]);
  const first = store.rosters.read(scope);
  expect(first.revision).toBeTruthy();
  expect(service.get(reader.id)).toEqual(managed);
  expect(store.rosters.forCity("elsewhere").get(reader.id)).toBeUndefined();
  expect(() => store.rosters.save(scope, first.revision, state)).toThrow();
  expect(() => service.setStatus(reader.id, 2, "paused")).toThrow();
  expect(store.rosters.read(scope)).toEqual(first);
  service.setStatus(reader.id, 1, "revoked");
  expect(store.rosters.read(scope).revision).not.toBe(first.revision);
  expect(() => service.setStatus(reader.id, 2, "active")).toThrow();
  expect(service.get(reader.id)).toEqual({ ...managed, revision: 2, status: "revoked" });
  expect(await provider.call("roster-read", {}, ctx)).toEqual(saved);
  expect(chat).not.toHaveBeenCalled();
});

test("a failed status transition rolls back the roster and invalidates an observed revision", async () => {
  const { store } = await setup();
  const managed = store.rosters.forCity(city);
  managed.add({ id: "proof", name: "Proof", duty: "Find public sources." });
  const otherView = store.rosters.forCity(city);
  const before = otherView.get("proof");
  expect(before?.status).toBe("active");
  expect(() =>
    managed.setStatus("proof", 1, "paused", () => {
      expect(otherView.get("proof")?.status).toBe("paused");
      throw new Error("Unable to stop the current job");
    }),
  ).toThrow("Unable to stop");
  expect(otherView.get("proof")).toEqual(before);
});

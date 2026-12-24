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

test("updating a city agent checks revision, rejects revoked or invalid patches, and increments revision", async () => {
  const { provider, store } = await setup();
  const saved = await provider.call("roster-save", { base: "", state }, ctx);
  const managed = store.rosters.forCity(city);
  managed.add({ id: "scribe", name: "Scribe", duty: "Take meeting notes." });
  const updated = managed.update("scribe", 1, { name: "City Scribe", duty: "Publish structured public notes." });
  expect(updated).toEqual({
    id: "scribe",
    name: "City Scribe",
    duty: "Publish structured public notes.",
    status: "active",
    revision: 2,
  });
  expect(managed.get("scribe")).toEqual(updated);
  expect(() => managed.update("scribe", 1, { name: "Stale", duty: "Stale duty." })).toThrow();
  expect(() => managed.update("missing", 1, { name: "Missing", duty: "Duty." })).toThrow();
  expect(() => managed.update("scribe", 2, { name: "", duty: "Duty." })).toThrow();
  expect(() => managed.update("scribe", 2, { name: "City Scribe", duty: "" })).toThrow();
  managed.setStatus("scribe", 2, "paused");
  const pausedUpdate = managed.update("scribe", 3, { name: "Paused Scribe", duty: "Updated while paused." });
  expect(pausedUpdate).toEqual({
    id: "scribe",
    name: "Paused Scribe",
    duty: "Updated while paused.",
    status: "paused",
    revision: 4,
  });
  managed.setStatus("scribe", 4, "revoked");
  expect(() => managed.update("scribe", 5, { name: "Revoked", duty: "Cannot edit." })).toThrow();
  expect(await provider.call("roster-read", {}, ctx)).toEqual(saved);
});

test("skill changes check personal ownership, city eligibility and the current revision", async () => {
  const { provider, store, chat } = await setup();
  const personal = { bot: reader.id };
  const cityTarget = { ...personal, cityBot: true };
  const roster = store.rosters.forCity(city);
  roster.add({ id: reader.id, name: reader.name, duty: "Check references." });
  await provider.call("roster-save", { base: "", state }, ctx);
  const create = { action: "save", slug: "", revision: "", name: "Verify", summary: "Check references", steps: ["Read the cited line."] };
  const saved = await provider.call("skill-change", { ...personal, ...create }, ctx);
  expect(valueProblem(retOf(description, "skill-change"), saved)).toBeUndefined();
  expect(saved).toMatchObject({ skills: [{ slug: "verify", learned: false, canRestore: false }] });
  expect(await provider.call("memory-list", personal, ctx)).toEqual({ memories: [] });
  expect(await provider.call("memory-list", { ...personal, notesOnly: true }, ctx)).toEqual({ memories: [] });
  expect(await provider.call("bot-home", personal, ctx)).toMatchObject({ memoryCount: 0 });
  await provider.call("memory-save", { ...personal, id: "skill:verify", text: "Separate memory note" }, ctx);
  expect(await provider.call("skill-list", personal, ctx)).toEqual(saved);
  expect(await provider.call("memory-delete", { ...personal, id: "skill:verify" }, ctx)).toEqual({ deleted: true });
  expect(await provider.call("skill-list", personal, ctx)).toEqual(saved);
  expect(await provider.call("skill-list", cityTarget, ctx)).toEqual({ skills: [] });
  const publicSave = await provider.call("skill-change", { ...cityTarget, ...create, steps: ["Read public materials."] }, ctx);
  expect(await provider.call("skill-list", personal, ctx)).toEqual(saved);
  const skill = store.listBotSkillFiles(city, city, reader.id)[0];
  expect(skill?.content).toContain("Read public materials.");
  expect(skill?.content).not.toContain(create.steps[0]);
  expect(await provider.call("skill-list", cityTarget, { ...ctx, asker: other })).toEqual(publicSave);
  for (const via of [{ holder: "guest" }, { cap: "pass" }, { to: other }, { asker: "visitor" }, { asker: city }]) {
    await expect(provider.call("skill-list", cityTarget, { ...ctx, ...via })).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("skill-change", { ...personal, ...create }, { ...ctx, ...via })).rejects.toMatchObject({ word: "deny" });
  }
  const revoked = { ...reader, removed: true };
  const current = store.rosters.read({ city, owner });
  await provider.call("roster-save", { base: current.revision, state: JSON.stringify({ bots: [revoked], main: "", groups: {} }) }, ctx);
  await expect(provider.call("skill-list", personal, ctx)).rejects.toMatchObject({ word: "deny" });
  roster.setStatus(reader.id, 1, "revoked");
  await expect(provider.call("skill-list", cityTarget, ctx)).rejects.toMatchObject({ word: "deny" });
  await expect(provider.call("skill-change", { ...cityTarget, ...create }, ctx)).rejects.toMatchObject({ word: "deny" });
  expect(chat).not.toHaveBeenCalled();
});

test("an active city assistant has only its own general notes and only direct coordinators may maintain them", async () => {
  const { provider, store, chat } = await setup();
  const bot = reader.id;
  const cityTarget = { bot, cityBot: true };
  const roster = store.rosters.forCity(city);
  roster.add({ id: bot, name: "Reader", duty: "Review public sources." });
  const privateNote = await provider.call("memory-save", { bot, text: "Private source." }, ctx);
  const saved = await provider.call("memory-save", { ...cityTarget, text: "Terms: first.", topic: "Vocabulary" }, ctx);
  const savedNote = saved.memory as { id: string; updatedAt: number };
  const id = savedNote.id;
  expect(valueProblem(retOf(description, "memory-save"), saved)).toBeUndefined();
  expect(await provider.call("memory-list", cityTarget, { ...ctx, asker: other })).toEqual({ memories: [savedNote] });
  expect(await provider.call("memory-list", { bot }, ctx)).toEqual({ memories: [privateNote.memory] });
  for (const params of [{ text: "x".repeat(241) }, { text: "note", topic: "x".repeat(65) }]) {
    await expect(provider.call("memory-save", { ...cityTarget, ...params }, ctx)).rejects.toMatchObject({ word: "bad" });
  }
  const old = { ...cityTarget, id, expectedUpdatedAt: savedNote.updatedAt };
  const edit = await provider.call("memory-save", { ...old, text: "Terms: second.", kind: "general" }, ctx);
  const latest = edit.memory as { updatedAt: number };
  expect(latest.updatedAt).toBeGreaterThan(savedNote.updatedAt);
  for (const stale of [old, { ...cityTarget, id }]) {
    await expect(provider.call("memory-save", { ...stale, text: "Stale edit." }, ctx)).rejects.toMatchObject({ word: "conflict" });
    await expect(provider.call("memory-delete", stale, ctx)).rejects.toMatchObject({ word: "conflict" });
  }
  expect(edit.memory).toMatchObject({ id, topic: "Vocabulary", text: "Terms: second.", kind: "general" });
  await provider.call("memory-save", { ...cityTarget, topic: "Vocabulary", text: "Terms: third." }, ctx);
  await provider.call(
    "skill-change",
    { ...cityTarget, action: "save", slug: "", revision: "", name: "Look up terms", summary: "Lookup", steps: ["Read the glossary."] },
    ctx,
  );
  const before = await provider.call("memory-list", cityTarget, ctx);
  expect(before.memories).toHaveLength(2);
  for (const via of [
    { holder: "guest", cap: "pass" },
    { holder: "guest" },
    { cap: "pass" },
    { asker: "visitor" },
    { asker: city },
    { to: other },
  ]) {
    const caller = { ...ctx, ...via };
    await expect(provider.call("memory-list", cityTarget, caller)).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("memory-save", { ...cityTarget, text: "Injected." }, caller)).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("memory-delete", { ...cityTarget, id }, caller)).rejects.toMatchObject({ word: "deny" });
  }
  for (const target of [
    { ...cityTarget, owner },
    { ...cityTarget, owner: city },
    { ...cityTarget, bot: "missing" },
  ]) {
    await expect(provider.call("memory-list", target, ctx)).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("memory-save", { ...target, text: "Injected." }, ctx)).rejects.toMatchObject({ word: "deny" });
    await expect(provider.call("memory-delete", { ...target, id }, ctx)).rejects.toMatchObject({ word: "deny" });
  }
  for (const kind of ["article", "project", "profile"])
    await expect(provider.call("memory-save", { ...cityTarget, kind, text: "Injected." }, ctx)).rejects.toThrow();
  for (const invalid of ["skill:look-up-terms", "missing", ""]) {
    await expect(provider.call("memory-save", { ...cityTarget, id: invalid, text: "Injected." }, ctx)).rejects.toThrow();
    await expect(provider.call("memory-delete", { ...cityTarget, id: invalid }, ctx)).rejects.toThrow();
  }
  expect(await provider.call("memory-list", cityTarget, ctx)).toEqual(before);
  expect(await provider.call("skill-list", cityTarget, ctx)).toMatchObject({ skills: [{ slug: "look-up-terms" }] });
  expect(await provider.call("memory-delete", { ...cityTarget, id, expectedUpdatedAt: latest.updatedAt }, ctx)).toEqual({ deleted: true });
  expect((await provider.call("memory-list", cityTarget, ctx)).memories).toHaveLength(1);
  roster.setStatus(bot, 1, "paused");
  await expect(provider.call("memory-list", cityTarget, ctx)).rejects.toMatchObject({ word: "deny" });
  await expect(provider.call("memory-save", { ...cityTarget, text: "Injected." }, ctx)).rejects.toMatchObject({ word: "deny" });
  await expect(provider.call("memory-delete", { ...cityTarget, id }, ctx)).rejects.toMatchObject({ word: "deny" });
  expect(await provider.call("memory-list", { bot }, ctx)).toEqual({ memories: [privateNote.memory] });
  expect(chat).not.toHaveBeenCalled();
});

test("adding a city note cannot evict a different entry when storage is full", async () => {
  const { provider, store } = await setup();
  const bot = reader.id;
  store.rosters.forCity(city).add({ id: bot, name: "Reader", duty: "Review public sources." });
  const target = { bot, cityBot: true };
  for (let n = 0; n < 64; n++) store.saveMemory({ city, owner: city, bot, text: `Note ${n}.`, now: n });
  const before = await provider.call("memory-list", target, ctx);
  await expect(provider.call("memory-save", { ...target, text: "Over capacity." }, ctx)).rejects.toThrow();
  expect(await provider.call("memory-list", target, ctx)).toEqual(before);
});

test("migrateBuiltIns converges legacy materials, pairing, and assigning-editor entries to replay, recap, and feed idempotently while preserving custom agents, city MEMORY.md docs, and bot skills", async () => {
  const { store } = await setup();
  const managed = store.rosters.forCity(city);
  managed.initialize([
    { id: "custom-auditor", name: "Auditor", duty: "Audit transcripts.", status: "paused", revision: 2 },
    { id: "assigning-editor", name: "Assigning editor", duty: "Legacy duty.", status: "paused", revision: 5 },
    { id: "pairing", name: "Slides", duty: "Legacy pairing.", status: "revoked", revision: 4 },
    { id: "materials", name: "Materials", duty: "Legacy materials.", status: "paused", revision: 7 },
  ]);
  store.saveMemory({ city, owner: city, bot: "materials", topic: "Terms", text: "Keep speaker names exact.", now: 10 });
  store.saveMemory({ city, owner: city, bot: "pairing", topic: "Terms", text: "Keep speaker names exact.", now: 11 });
  store.saveMemory({ city, owner: city, bot: "pairing", topic: "Slides", text: "Check title slides first.", now: 12 });
  store.saveMemory({ city, owner: city, bot: "assigning-editor", topic: "Style", text: "Keep bilingual headings aligned.", now: 13 });
  store.saveBotSkill({
    city,
    owner: city,
    bot: "materials",
    slug: "check-captions",
    origin: "owner",
    skill: { name: "Check Captions", summary: "Verify caption timestamps.", steps: ["Read first line."] },
    now: 14,
  });
  store.saveBotSkill({
    city,
    owner: city,
    bot: "materials",
    slug: "check-captions",
    origin: "owner",
    skill: { name: "Check Captions", summary: "Verify caption timestamps.", steps: ["Read first and last line."] },
    now: 15,
  });
  store.saveBotSkill({
    city,
    owner: city,
    bot: "pairing",
    slug: "deck-order",
    origin: "agent",
    skill: { name: "Deck Order", summary: "Compare slide numbering.", steps: ["Match slide titles."] },
    now: 16,
  });
  store.saveBotSkill({
    city,
    owner: city,
    bot: "assigning-editor",
    slug: "recap-headings",
    origin: "owner",
    skill: { name: "Recap Headings", summary: "Keep section headings concise.", steps: ["Use concrete nouns."] },
    now: 17,
  });

  const defaults = {
    replay: { name: "Replay", duty: "Replay duty." },
    recap: { name: "Recap", duty: "Recap duty." },
    feed: { name: "Feed", duty: "Feed duty." },
  };
  managed.migrateBuiltIns(defaults);

  expect(managed.list()).toEqual([
    { id: "replay", name: "Replay", duty: "Replay duty.", status: "paused", revision: 7 },
    { id: "recap", name: "Recap", duty: "Recap duty.", status: "paused", revision: 5 },
    { id: "feed", name: "Feed", duty: "Feed duty.", status: "active", revision: 1 },
    { id: "custom-auditor", name: "Auditor", duty: "Audit transcripts.", status: "paused", revision: 2 },
  ]);
  expect(
    store
      .listMemories(city, city, "replay")
      .map((row) => [row.topic, row.text])
      .sort(),
  ).toEqual([
    ["Slides", "Check title slides first."],
    ["Terms", "Keep speaker names exact."],
  ]);
  expect(store.getMemoryMarkdown(city, city, "replay")).toContain("Keep speaker names exact.");
  expect(store.getMemoryMarkdown(city, city, "replay")).toContain("Check title slides first.");
  expect(store.listMemories(city, city, "recap").map((row) => [row.topic, row.text])).toEqual([
    ["Style", "Keep bilingual headings aligned."],
  ]);
  expect(store.getMemoryMarkdown(city, city, "recap")).toContain("Keep bilingual headings aligned.");
  expect(store.listBotSkillFiles(city, city, "replay").map((f) => [f.slug, f.origin, Boolean(f.previous)])).toEqual([
    ["check-captions", "owner", true],
    ["deck-order", "agent", false],
  ]);
  expect(store.listBotSkillFiles(city, city, "recap").map((f) => f.slug)).toEqual(["recap-headings"]);
  for (const legacy of ["materials", "pairing", "assigning-editor"]) {
    expect(store.listMemories(city, city, legacy)).toEqual([]);
    expect(store.getMemoryDoc(city, city, legacy).empty).toBe(true);
    expect(store.listBotSkillFiles(city, city, legacy)).toEqual([]);
  }

  const revBeforeRepeat = store.rosters.read({ city, owner: city }).revision;
  managed.migrateBuiltIns(defaults);
  expect(store.rosters.read({ city, owner: city }).revision).toBe(revBeforeRepeat);
});

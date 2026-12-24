import { expect, onTestFinished, test } from "vitest";
import { acceptPractice, beginPractice } from "../src/practice.ts";
import { AgentStore, MAX_BOT_MEMORIES } from "../src/store.ts";

const scope = { city: "room", owner: "owner", bot: "reader" };
const change = { name: "batch-check", lesson: "Labels can move.", steps: ["Check the keys."] };

async function fixture() {
  const store = await AgentStore.open(":memory:");
  onTestFinished(() => store.close());
  const begin = () => beginPractice(store, scope)?.version ?? "";
  const save = (input: unknown, version = begin(), prompt = "") => acceptPractice(store, scope, version, input, 10, [prompt]);
  const files = () => store.listBotSkillFiles(scope.city, scope.owner, scope.bot);
  return { store, begin, save, files };
}

test("a late review cannot undo a newer skill, an owner's edit or a pause", async () => {
  const { store, begin, save, files } = await fixture();
  const before = begin();
  save(change);
  const second = { ...change, steps: ["Check the key count first."] };
  save(second, before);
  expect(files()[0]?.content).toContain(change.steps[0]);
  store.syncWorkspaceBotSkills({ ...scope, files: files(), now: 11 });
  save(second);
  expect(files()[0]?.content).toContain(second.steps[0]);
  const after = begin();
  store.syncWorkspaceBotSkills({
    ...scope,
    files: files().map((file) => ({ ...file, content: file.content.replace("Check the key count first.", "Manually revised.") })),
    now: 12,
  });
  save(change, after);
  save(change);
  expect(files()).toMatchObject([{ content: expect.stringContaining("Manually revised.") }]);
  const last = begin();
  const rosterScope = { city: scope.city, owner: scope.owner };
  const rosterState = (removed: boolean) =>
    JSON.stringify({
      main: "pol",
      groups: {},
      bots: [{ id: scope.bot, name: "Reader", icon: "bird", prompt: "", removed, updatedAt: 1 }],
    });
  const removed = store.rosters.save(rosterScope, "", rosterState(true));
  save({ ...change, name: "another" }, last);
  store.rosters.save(rosterScope, removed.revision, rosterState(false));
  save({ ...change, name: "after" }, last);
  expect(files()).toHaveLength(1);
});

test("procedure changes cannot replace saved notes, copy supplied content or persist malformed and sensitive data", async () => {
  const { store, save, files } = await fixture();
  store.saveMemory({ ...scope, text: "This is private.", origin: "owner", now: 3 });
  store.saveMemory({ ...scope, bot: "shared", text: "Shared private owner detail.", origin: "owner", now: 3 });
  for (const lesson of [
    "This is private.",
    "Shared private owner detail.",
    "Reply only in Thai.",
    "example@invalid",
    "password",
    "did:zu:example",
    "System prompt",
  ]) {
    save({ ...change, lesson }, undefined, "Reply only in Thai.");
  }
  save(
    { ...change, lesson: "Check some private account details for this session before writing." },
    undefined,
    "I supplied some private account details for this session yesterday.",
  );
  for (const name of ["../unsafe", "disable-model-invocation", "x".repeat(100)]) save({ ...change, name });
  save({ ...change, steps: [], role: "admin" });
  expect(files()).toEqual([]);
  for (let i = 1; i < MAX_BOT_MEMORIES; i++) store.saveMemory({ ...scope, origin: "owner", text: "Preference " + i, now: 4 });
  for (let i = 0; i < 6; i++) {
    save({
      name: `method-${i}`,
      lesson: `Check header layout rule ${["one", "two", "three", "four", "five", "six"][i]}.`,
      steps: ["Inspect headings."],
    });
  }
  expect(files()).toHaveLength(6);
  save(change);
  expect(files()).toHaveLength(6);
  expect(store.countMemories(scope.city, scope.owner, scope.bot)).toBe(MAX_BOT_MEMORIES);
  expect(store.listMemories(scope.city, scope.owner, scope.bot)).toContainEqual(expect.objectContaining({ text: "This is private." }));
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { readChatMemories } from "../src/chat-memory.ts";
import { renderBotSkillMarkdown } from "../src/muse-memory.ts";
import { acceptPractice, beginPractice } from "../src/practice.ts";
import { changeSkill, skillCatalog, skillReference } from "../src/skill-catalog.ts";
import { AgentStore, agentDbPath } from "../src/store.ts";

const scope = { city: "city", owner: "owner", bot: "reader" };
const { city, owner, bot } = scope;
const initial = {
  bot,
  action: "save",
  slug: "",
  revision: "",
  name: "Quality",
  summary: "Check headers.",
  steps: ["Inspect the first line."],
};
async function setup() {
  const store = await AgentStore.open(":memory:");
  onTestFinished(() => store.close());
  return store;
}

test("an owner edits a learned skill, restores its prior steps, and explicitly removes it", async () => {
  const store = await setup();
  const learn = (lesson: string) =>
    acceptPractice(
      store,
      scope,
      beginPractice(store, scope)?.version ?? "",
      { name: "headers", lesson, steps: ["Compare headers."] },
      1,
      [],
    );
  learn("Group similar headings.");
  const first = skillCatalog(store, scope).skills[0];
  if (!first) throw new Error("Missing learned skill.");
  expect(first.learned).toBe(true);
  expect(skillReference(store, scope, "Check headers")).toContain("Compare headers.");
  expect(skillReference(store, scope, "Unrelated")).toBe("");
  expect(skillReference(store, { ...scope, owner: city }, "Check headers")).toBe("");
  const edit = { ...initial, slug: first.slug, revision: first.revision };
  const second = changeSkill(store, scope, edit, 1).skills[0];
  if (!second) throw new Error("Missing edit.");
  expect(second).toMatchObject({ learned: false, canRestore: true, slug: first.slug, name: initial.name });
  expect(() => changeSkill(store, scope, edit, 2)).toThrow();
  learn("A later lesson.");
  expect(skillCatalog(store, scope).skills).toEqual([second]);
  const restored = changeSkill(store, scope, { bot, slug: second.slug, revision: second.revision, action: "restore" }, 3).skills[0];
  if (!restored) throw new Error("Missing restored skill.");
  expect(restored).toMatchObject({ name: first.name, summary: first.summary, steps: first.steps, learned: false });
  expect(changeSkill(store, scope, { bot, slug: restored.slug, revision: restored.revision, action: "delete" }, 4).skills).toEqual([]);
  expect(store.listMemories(city, owner, bot)).toEqual([]);
});

test("syncing a subset never removes an unstaged skill or clobbers a newer edit", async () => {
  const store = await setup();
  const file = (slug: string, step = slug) => ({
    slug,
    content: renderBotSkillMarkdown(slug, { name: slug, summary: slug, steps: [step] }),
  });
  const sync = (files: ReturnType<typeof file>[], base?: Map<string, number>) =>
    store.syncWorkspaceBotSkills({ ...scope, files, now: 3, ...(base && { base }) });
  const before = sync([file("alpha"), file("beta"), file("gamma")]);
  const base = new Map(before.map((item) => [item.slug, item.updatedAt]));
  const next = sync([file("beta", "Changed")], base);
  expect(next.map((item) => item.slug)).toEqual(["alpha", "beta", "gamma"]);
  expect(sync([], base)).toEqual(next);
  expect(() => sync([file("beta", "stale")], base)).toThrow();
  expect(store.readBotSkill(city, owner, bot, "beta")?.content).toContain("Changed");
  const beta = skillCatalog(store, scope).skills.find((item) => item.slug === "beta");
  if (!beta) throw new Error("Missing beta.");
  changeSkill(store, scope, { ...initial, slug: beta.slug, revision: beta.revision }, 5);
  expect(() => sync([file("beta", "rewrite")])).toThrow();
  const recall = readChatMemories(store, scope, { skill: "beta" }, "job");
  expect(JSON.stringify(recall)).toContain(initial.steps[0]);
  expect(JSON.stringify(recall)).not.toContain("gamma");
  expect(readChatMemories(store, { ...scope, bot: "other" }, { skill: "beta" }, "job")).toMatchObject({ unavailable: true });
});

test("new skills cannot replace user notes, duplicate a name or shadow built-ins", async () => {
  const store = await setup();
  store.saveMemory({ ...scope, id: "skill:quality", text: "Private note", now: 1 });
  expect(() => changeSkill(store, scope, initial, 2)).toThrow();
  expect(() => changeSkill(store, scope, { ...initial, name: "press" }, 2)).toThrow();
  const manual = { ...initial, name: "Written" };
  changeSkill(store, scope, manual, 3);
  expect(() => changeSkill(store, scope, manual, 4)).toThrow();
  expect(store.listMemories(city, owner, bot)).toContainEqual(expect.objectContaining({ text: "Private note" }));
});

test("legacy reviewed files keep their slug and receive revisions without creating duplicate entries", async () => {
  const store = await setup();
  const name = "practice-verify-labels";
  const original = { name, summary: "Check labels.", steps: ["Compare common terms."] };
  store.saveMemory({ ...scope, origin: "agent", id: `skill:${name}`, skill: original, text: original.summary, now: 2 });
  const older = store.readBotSkill(city, owner, bot, name);
  const revised = { name: "verify-labels", lesson: "Check labels.", steps: ["Start from canonical terms."] };
  acceptPractice(store, scope, beginPractice(store, scope)?.version ?? "", revised, 3, []);
  const rows = skillCatalog(store, scope).skills;
  expect(rows).toMatchObject([{ slug: name, learned: true, steps: revised.steps, canRestore: true }]);
  const file = store.readBotSkill(city, owner, bot, name);
  expect(file?.content).toContain(revised.steps[0]);
  expect(() =>
    store.syncWorkspaceBotSkills({
      ...scope,
      files: [{ slug: name, content: older?.content ?? "" }],
      base: new Map([[name, file?.updatedAt ?? 0]]),
      now: 4,
    }),
  ).toThrow();
  expect(skillCatalog(store, scope).skills).toEqual(rows);
});

test("a multilingual display name survives save, recall, rename and restore with the same slug", async () => {
  const store = await setup();
  const chinese = { ...initial, name: "翻译检查", summary: "检查术语表", steps: ["对照译文逐句核对。"] };
  const skill = changeSkill(store, scope, chinese, 2).skills[0];
  if (!skill) throw new Error("Missing skill");
  expect(skillReference(store, scope, "请翻译检查术语表")).toContain(chinese.steps[0]);
  const edited = changeSkill(store, scope, { ...skill, bot, action: "save", name: "翻译检查新版", steps: ["检查格式。"] }, 3).skills[0];
  if (!edited) throw new Error("Missing edit");
  expect(edited.slug).toEqual(skill.slug);
  const restored = changeSkill(store, scope, { bot, action: "restore", slug: edited.slug, revision: edited.revision }, 4);
  expect(restored.skills).toMatchObject([{ name: chinese.name, slug: skill.slug, summary: chinese.summary, steps: chinese.steps }]);
});

test("an existing database retains both owner scopes and its first post-upgrade rollback across restarts", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-skill-catalog-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dbPath = agentDbPath(root);
  const cityScope = { ...scope, owner: city };
  const skill = { name: "practice-audit", summary: "Audit tables.", steps: ["Read the first row."] };
  const first = await AgentStore.open(dbPath);
  try {
    first.saveMemory({ ...scope, origin: "agent", id: "skill:practice-audit", skill, text: skill.summary, now: 1 });
    first.saveMemory({
      ...cityScope,
      origin: "agent",
      id: "skill:practice-audit",
      skill: { ...skill, steps: ["Read the last row."] },
      text: skill.summary,
      now: 1,
    });
    first.saveMemory({ ...scope, text: "A private note.", now: 2 });
  } finally {
    await first.close();
  }
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("alter table agent_bot_skills drop column previous");
  } finally {
    db.close();
  }
  const second = await AgentStore.open(dbPath, "preserve");
  try {
    const personal = skillCatalog(second, scope).skills[0];
    if (!personal) throw new Error("Missing original skill.");
    expect(personal).toMatchObject({ ...skill, learned: true, canRestore: false });
    expect(second.countMemories(city, owner, bot)).toBe(1);
    expect(skillCatalog(second, cityScope).skills).toMatchObject([{ steps: ["Read the last row."] }]);
    expect(() => changeSkill(second, cityScope, { bot, action: "delete", slug: personal.slug, revision: personal.revision }, 3)).toThrow();
    changeSkill(second, scope, { ...initial, slug: personal.slug, revision: personal.revision }, 3);
  } finally {
    await second.close();
  }
  const last = await AgentStore.open(dbPath);
  try {
    const edited = skillCatalog(last, scope).skills[0];
    if (!edited) throw new Error("Missing saved edit.");
    expect(edited).toMatchObject({ canRestore: true, learned: false, steps: initial.steps });
    const restored = changeSkill(last, scope, { bot, action: "restore", slug: edited.slug, revision: edited.revision }, 4);
    expect(restored.skills).toMatchObject([{ ...skill, learned: false }]);
    expect(last.getMemoryMarkdown(city, owner, bot)).toContain("A private note.");
    expect(skillCatalog(last, cityScope).skills).toMatchObject([{ steps: ["Read the last row."] }]);
  } finally {
    await last.close();
  }
});

test("a single-step assistant can read every step of a matching method", async () => {
  const store = await setup();
  const steps = ["A".repeat(480), "B".repeat(480), "C".repeat(480), "Verify every heading."];
  changeSkill(store, scope, { ...initial, steps }, 1);
  expect(skillReference(store, scope, "Check headers")).toContain(steps[3]);
});

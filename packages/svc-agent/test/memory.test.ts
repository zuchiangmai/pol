import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { botSkill, skillCard } from "../src/bot-skills.ts";
import { EMPTY_MEMORY_MARKDOWN, parseMemoryMarkdown, renderMemoryMarkdown } from "../src/muse-memory.ts";
import { AgentStore, agentDbPath, MAX_BOT_MEMORIES, MAX_BOT_MEMORY_BYTES } from "../src/store.ts";

const scope = { city: "city", owner: "owner", bot: "editor" };
const skill = botSkill({
  name: "Garden report",
  summary: "Compare two reports",
  steps: ["Read both reports", "List verified differences"],
});

test("parseMemoryMarkdown and renderMemoryMarkdown round-trip free-form Markdown, continuations, and legacy bullets", () => {
  expect(renderMemoryMarkdown([])).toBe(EMPTY_MEMORY_MARKDOWN);
  expect(parseMemoryMarkdown("# MEMORY.md\n", { bot: "editor", now: 10 })).toEqual([]);
  expect(parseMemoryMarkdown("# Bot Memory\n\n(No saved memories yet.)\n", { bot: "editor", now: 10 })).toEqual([]);

  const freeform = [
    "# MEMORY.md",
    "",
    "Default note before headings.",
    "",
    "## Style",
    "- Keep replies short and direct.",
    "* Preserve speaker quotes",
    "  across wrapped lines.",
    "- Keep replies short and direct.",
    "",
    "### Citations",
    "1. Include verified Archive refs.",
  ].join("\n");

  const firstPass = parseMemoryMarkdown(freeform, { ...scope, now: 100 });
  expect(firstPass.map(({ topic, text }) => ({ topic, text }))).toEqual([
    { topic: "General", text: "Default note before headings." },
    { topic: "Style", text: "Keep replies short and direct." },
    { topic: "Style", text: "Preserve speaker quotes\nacross wrapped lines." },
    { topic: "Citations", text: "Include verified Archive refs." },
  ]);
  for (const row of firstPass) {
    expect(row.id).toMatch(/^mem_[a-f0-9]{12}$/);
    expect(row.updatedAt).toBe(100);
  }

  const rendered = renderMemoryMarkdown(firstPass);
  expect(rendered).toBe(
    [
      "# MEMORY.md",
      "",
      "## General",
      "- Default note before headings.",
      "",
      "## Style",
      "- Keep replies short and direct.",
      "- Preserve speaker quotes",
      "  across wrapped lines.",
      "",
      "## Citations",
      "- Include verified Archive refs.",
      "",
    ].join("\n"),
  );
  expect(rendered).not.toContain("[mem_");

  const secondPass = parseMemoryMarkdown(rendered, { ...scope, now: 500, previous: firstPass });
  expect(secondPass).toEqual(firstPass);

  const legacy = "# Bot Memory\n\n- [mem_legacy01] (Weekly Report): Lead with decisions.\n";
  const fromLegacy = parseMemoryMarkdown(legacy, { ...scope, now: 200 });
  expect(fromLegacy).toEqual([
    {
      id: "mem_legacy01",
      city: "city",
      owner: "owner",
      bot: "editor",
      topic: "Weekly Report",
      text: "Lead with decisions.",
      tainted: false,
      updatedAt: 200,
    },
  ]);
});

test("a correction must identify the preference, a second fact can be explicitly distinct", () => {
  const store = new AgentStore(":memory:");
  const read = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    store.setMemoryMarkdown({
      ...scope,
      markdown: ["# MEMORY.md", "", "## 稿件语言", "- 双稿默认用繁体中文", "- 摘要另附英文版"].join("\n"),
      now: 1,
    });
    expect(read()).toHaveLength(2);
    const englishId = read().find((row) => row.text === "摘要另附英文版")?.id;

    store.setMemoryMarkdown({
      ...scope,
      markdown: ["# MEMORY.md", "", "## 稿件语言", "- 双稿默认用简体中文", "- 摘要另附英文版"].join("\n"),
      now: 2,
    });
    const updated = read();
    expect(updated).toHaveLength(2);
    expect(updated.map((row) => row.text).sort()).toEqual(["双稿默认用简体中文", "摘要另附英文版"]);
    expect(updated.find((row) => row.text === "摘要另附英文版")?.id).toBe(englishId);
    expect(updated.find((row) => row.text === "摘要另附英文版")?.updatedAt).toBe(1);

    const chineseRow = updated.find((row) => row.text === "双稿默认用简体中文");
    if (!chineseRow) throw new Error("Missing updated preference");
    const viaRpc = store.saveMemory({
      ...scope,
      id: chineseRow.id,
      topic: "稿件语言",
      text: "双稿默认用简体中文，标题保留原名",
      now: 3,
    });
    expect(viaRpc.id).toBe(chineseRow.id);
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).toContain("- 双稿默认用简体中文，标题保留原名");
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).toContain("- 摘要另附英文版");

    expect(store.deleteMemory(scope.city, scope.owner, scope.bot, viaRpc.id)).toBe(true);
    expect(read().map((row) => row.text)).toEqual(["摘要另附英文版"]);
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).not.toContain("双稿默认");
  } finally {
    store.close();
  }
});

test("lazy migration converts legacy agent_memories rows into MEMORY.md and agent_bot_skills losslessly", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-muse-mem-mig-"));
  const dbPath = agentDbPath(dir);
  const rawDb = new DatabaseSync(dbPath);
  const card = skillCard(skill);
  rawDb.exec(`
    create table agent_memories (
      city text not null,
      owner_did text not null,
      bot_id text not null,
      id text not null,
      topic text not null,
      text text not null,
      skill_json text,
      tainted integer not null default 0,
      updated_at integer not null,
      primary key (city, owner_did, bot_id, id)
    ) strict;
  `);
  rawDb
    .prepare("insert into agent_memories values (?, ?, ?, ?, ?, ?, ?, 0, ?)")
    .run(scope.city, scope.owner, scope.bot, "mem_tone", "Style", "Tone: concise", null, 10);
  rawDb
    .prepare("insert into agent_memories values (?, ?, ?, ?, ?, ?, ?, 0, ?)")
    .run(scope.city, scope.owner, scope.bot, "mem_duty", "Duties", "Check venue overlaps", null, 20);
  rawDb
    .prepare("insert into agent_memories values (?, ?, ?, ?, ?, ?, ?, 0, ?)")
    .run(scope.city, scope.owner, scope.bot, "mem_skill", card.topic, card.text, JSON.stringify(skill), 30);
  rawDb.close();

  const store = new AgentStore(dbPath);
  try {
    const doc = store.getMemoryMarkdown(scope.city, scope.owner, scope.bot);
    expect(doc).toContain("## Style\n- Tone: concise");
    expect(doc).toContain("## Duties\n- Check venue overlaps");
    expect(doc).not.toContain("Garden report");

    const skillFiles = store.listBotSkillFiles(scope.city, scope.owner, scope.bot);
    expect(skillFiles).toHaveLength(1);
    expect(skillFiles[0]?.slug).toBe("garden-report");
    expect(skillFiles[0]?.content).toContain("name: garden-report\n");
    expect(skillFiles[0]?.content).toContain("1. Read both reports");

    const all = store.listMemories(scope.city, scope.owner, scope.bot);
    expect(all.map((m) => m.id)).toEqual(["mem_skill", "mem_duty", "mem_tone"]);
    expect(all[0]?.skill).toEqual(skill);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saveMemory upserts named fields, syncWorkspaceBotSkills syncs SKILL.md files, and size/count bounds hold", () => {
  const store = new AgentStore(":memory:");
  const read = () => store.listMemories(scope.city, scope.owner, scope.bot);
  try {
    const original = store.saveMemory({ ...scope, topic: "Style", text: "Tone: concise", now: 1 });
    const edited = store.saveMemory({ ...scope, topic: "Style", text: "Tone: conversational", now: 2 });
    expect(edited.id).toBe(original.id);
    expect(store.getMemoryMarkdown(scope.city, scope.owner, scope.bot)).toBe("# MEMORY.md\n\n## Style\n- Tone: conversational\n");

    store.syncWorkspaceBotSkills({
      ...scope,
      files: [
        {
          slug: "sleep-coach",
          content: "---\nname: sleep-coach\ndescription: Sleep regularity checklist\n---\n\n1. Check bedtime window first.\n",
        },
      ],
      now: 3,
    });
    expect(store.listBotSkillFiles(scope.city, scope.owner, scope.bot)).toHaveLength(1);
    expect(read().find((m) => m.id === "skill:sleep-coach")?.skill?.name).toBe("sleep-coach");

    expect(() =>
      store.setMemoryMarkdown({
        ...scope,
        markdown: `# MEMORY.md\n\n## Big\n- ${"x".repeat(MAX_BOT_MEMORY_BYTES)}\n`,
        now: 4,
      }),
    ).toThrow();

    const tooMany = Array.from({ length: MAX_BOT_MEMORIES + 1 }, (_, i) => `- Item ${i}`).join("\n");
    expect(() =>
      store.setMemoryMarkdown({
        ...scope,
        markdown: `# MEMORY.md\n\n## Many\n${tooMany}\n`,
        now: 5,
      }),
    ).toThrow();

    for (let i = 0; i < MAX_BOT_MEMORIES; i++) {
      store.saveMemory({ ...scope, topic: `Topic ${i}`, text: `Fact ${i}`, now: 10 + i });
    }
    expect(read()).toHaveLength(MAX_BOT_MEMORIES);
    expect(read().find((row) => row.id === "skill:sleep-coach")).toBeDefined();
    expect(() => store.saveMemory({ ...scope, text: "x".repeat(MAX_BOT_MEMORY_BYTES), now: 200 })).toThrow();
  } finally {
    store.close();
  }
});

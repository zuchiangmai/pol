import { createHash } from "node:crypto";
import { asArray, asObject } from "@pol/svc-kit";
import { formatBotMemoryMarkdown } from "./roles.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";
import type { AgentMemoryRow } from "./store.ts";

export interface BotSkill {
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
}

export const archiveReading: BotSkill = {
  name: "archive-reading",
  summary: "Find public Archive sources and read selected passages with verified versions and citations.",
  steps: [
    "For event materials, use event_materials when available. Keep the event URL and time range. To find talks without articles set missingOnly=true. Follow nextCursor and report missing or unreadable sources.",
    "Use mcp__pol__archive_index or pol archive index --json --limit 8. Keep the full ref and version. Pass nextCursor as --cursor without changing filters. Check sync before reporting a shortfall.",
    "Use pol archive readRange --json with --ref, --version, --offset and --limit for selected passages. Continue at nextOffset. Re-index on conflict. Cite only verified records.",
  ],
};

const MAX_STEP_CHARS = 512;

export function skillSaveParameters(templates: readonly BotSkill[] = []) {
  return {
    type: "object",
    additionalProperties: false,
    ...(templates.length ? {} : { required: ["name", "summary", "steps"] }),
    properties: {
      ...(templates.length
        ? {
            template: {
              type: "string",
              enum: templates.map((skill) => skill.name),
              description: "Send this field alone to request an editable copy of a shared skill. The owner reviews all steps.",
            },
          }
        : {}),
      name: { type: "string", description: "Short, clear skill name.", maxLength: 80 },
      summary: { type: "string", description: "One-line summary of what this skill produces.", maxLength: 240 },
      steps: {
        type: "array",
        items: { type: "string", maxLength: MAX_STEP_CHARS },
        minItems: 1,
        maxItems: 8,
        description: "Ordered workflow steps.",
      },
      id: { type: "string", description: "Existing skill memory identifier for a revision." },
    },
  };
}

function line(value: unknown, limit: number): string {
  return typeof value === "string"
    ? value
        .replace(/[\s\p{Cc}]+/gu, " ")
        .trim()
        .slice(0, limit)
    : "";
}

export function botSkill(input: Record<string, unknown>): BotSkill {
  const name = line(input.name, 80);
  const summary = line(input.summary, 240);
  const steps = (asArray(input.steps) ?? [])
    .map((step) => line(step, MAX_STEP_CHARS))
    .filter(Boolean)
    .slice(0, 8);
  if (!name) throw new Error("skill_save requires a non-empty name");
  if (!summary) throw new Error("skill_save requires a non-empty summary");
  if (!steps.length) throw new Error("skill_save requires at least one step");
  return { name, summary, steps };
}

export function skillProposal(input: Record<string, unknown>, templates: readonly BotSkill[]): BotSkill & { readonly id?: string } {
  if (input.template !== undefined) {
    const skill = templates.find((entry) => entry.name === input.template);
    if (!skill) throw new Error("This shared skill is unavailable for this bot and task.");
    if (Object.keys(input).length !== 1) throw new Error("Supply only template to copy a shared skill.");
    return skill;
  }
  const skill = botSkill(input);
  const id = typeof input.id === "string" ? input.id.trim() : "";
  return id ? { ...skill, id } : skill;
}

export function skillCard(skill: BotSkill): { topic: string; text: string } {
  return { topic: `Skill: ${skill.name}`, text: `${skill.summary} | ${skill.steps.map((s, i) => `${i + 1}. ${s}`).join(" · ")}` };
}

export function readBotSkill(row: Record<string, unknown>): BotSkill | undefined {
  if (typeof row.skill_json !== "string") return;
  try {
    const skill = botSkill(asObject(JSON.parse(row.skill_json)) ?? {});
    const card = skillCard(skill);
    if (row.topic === card.topic && row.text === card.text) return skill;
  } catch {
    return;
  }
}

export const BOT_SKILL_DIR = ".pol/bot-skills";
export const CLEAR_BOT_SKILLS = `test ! -L ./.pol && rm -rf -- ./${BOT_SKILL_DIR}`;

export function botSkillFiles(memories: readonly AgentMemoryRow[]): SandboxStagedFile[] {
  const files: SandboxStagedFile[] = [];
  for (const { city, owner, bot, id, skill } of memories) {
    if (!skill) continue;
    const digest = createHash("sha256")
      .update(JSON.stringify([city, owner, bot, id, skill]))
      .digest("hex")
      .slice(0, 16);
    const name = `bot-${digest}`;
    const document = [
      "---",
      `name: ${name}`,
      `description: ${JSON.stringify(`${skill.name} — ${skill.summary}`)}`,
      "---",
      "",
      `# ${skill.name}`,
      "",
      ...skill.steps.map((step, i) => `${i + 1}. ${step}`),
      "",
    ].join("\n");
    files.push({ path: `${BOT_SKILL_DIR}/${name}/SKILL.md`, bytes: Buffer.from(document, "utf8") });
  }
  return files;
}

export function buildBotMemoryFiles(
  memories: readonly AgentMemoryRow[],
  shared: readonly BotSkill[] = [],
): { readonly files: readonly SandboxStagedFile[]; readonly hasBotSkills: boolean } {
  const skills = botSkillFiles(memories);
  for (const { name, summary, steps } of shared) {
    const body = [
      "---",
      `name: ${name}`,
      `description: ${JSON.stringify(summary)}`,
      "---",
      "",
      ...steps.map((step, i) => `${i + 1}. ${step}`),
      "",
    ].join("\n");
    skills.push({ path: `${BOT_SKILL_DIR}/${name}/SKILL.md`, bytes: Buffer.from(body, "utf8") });
  }
  const files: SandboxStagedFile[] = [
    { path: ".pol/MEMORY.md", bytes: Buffer.from(formatBotMemoryMarkdown(memories), "utf8"), clearDirs: [BOT_SKILL_DIR] },
    ...skills,
  ];
  return { files, hasBotSkills: skills.length > 0 };
}

export async function stageBotMemory(
  sandbox: SandboxBackend,
  sessionId: string,
  memories: readonly AgentMemoryRow[],
  timeoutMs: number,
  signal: AbortSignal,
  allowNet?: boolean,
  shared: readonly BotSkill[] = [],
): Promise<boolean> {
  const { files, hasBotSkills } = buildBotMemoryFiles(memories, shared);
  if (sandbox.supportsClearDirs && sandbox.stageFiles) {
    await sandbox.stageFiles(sessionId, files, timeoutMs, signal, allowNet);
    return hasBotSkills;
  }
  const request = { language: "sh", sessionId, cwd: "/workspace", timeoutMs, signal, ...(allowNet === false ? { allowNet } : {}) } as const;
  const reset = await sandbox.exec({ ...request, code: CLEAR_BOT_SKILLS });
  if (reset.exitCode !== 0) throw new Error("Could not clear the bot's previous skills.");
  if (sandbox.stageFiles) {
    await sandbox.stageFiles(sessionId, files, timeoutMs, signal, allowNet);
  } else {
    for (const file of files) {
      const data = Buffer.from(file.bytes).toString("base64");
      const code = `mkdir -p "$(dirname '${file.path}')" && printf %s '${data}' | base64 -d > '${file.path}'`;
      const result = await sandbox.exec({ ...request, code });
      if (result.exitCode !== 0) throw new Error("Could not stage bot memory.");
    }
  }
  return hasBotSkills;
}

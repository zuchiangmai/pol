import { createHash } from "node:crypto";
import { asArray, asObject } from "@pol/svc-kit";
import { editorialSkills } from "./editorial-skills.ts";
import { formatBotMemoryMarkdown } from "./roles.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";
import type { AgentMemoryRow } from "./store.ts";

export interface BotSkill {
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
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
    .map((step) => line(step, 240))
    .filter(Boolean)
    .slice(0, 8);
  if (!name) throw new Error("skill_save requires a non-empty name");
  if (!summary) throw new Error("skill_save requires a non-empty summary");
  if (!steps.length) throw new Error("skill_save requires at least one step");
  return { name, summary, steps };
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

export async function stageBotMemory(
  sandbox: SandboxBackend,
  sessionId: string,
  memories: readonly AgentMemoryRow[],
  timeoutMs: number,
  signal: AbortSignal,
  allowNet?: boolean,
  includeEditorial = false,
): Promise<boolean> {
  const request = { language: "sh", sessionId, cwd: "/workspace", timeoutMs, signal, ...(allowNet === false ? { allowNet } : {}) } as const;
  const reset = await sandbox.exec({ ...request, code: CLEAR_BOT_SKILLS });
  if (reset.exitCode !== 0) throw new Error("Could not clear the bot's previous skills.");
  const skills = botSkillFiles(memories);
  if (includeEditorial) {
    for (const { name, summary, steps } of editorialSkills) {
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
  }
  const files = [{ path: ".pol/MEMORY.md", bytes: Buffer.from(formatBotMemoryMarkdown(memories), "utf8") }, ...skills];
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
  return skills.length > 0;
}

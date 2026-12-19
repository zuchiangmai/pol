import { asArray, asObject } from "@pol/svc-kit";
import {
  EMPTY_SHARED_MEMORY_MARKDOWN,
  isValidSkillSlug,
  normalizeMemoryMarkdown,
  normalizeSkillSlug,
  renderBotSkillMarkdown,
} from "./muse-memory.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";

export interface BotSkill {
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
}

export const archiveReading: BotSkill = {
  name: "archive-reading",
  summary: "Find public Archive sources and read selected passages with verified versions and citations.",
  steps: [
    "Discover events with events.list, then archive.materials using the selected event ID. Ask about ambiguous matches, check sync, and use only returned href values. For explicit private Post drafting, use event_materials with that Archive event href and draft {brief,language,subtitleLanguages}. Only report submission; Post confirms receipt on the device.",
    "Use mcp__pol__archive_index or pol archive index --json --limit 8. Keep the full ref and version. Pass nextCursor as --cursor without changing filters. Check sync before reporting a shortfall.",
    "Use pol archive readRange --json with --ref, --version, --offset and --limit for selected passages (audio items auto-read --part transcript; Replays (arc/deck) and Recaps/Articles (arc/article) auto-read --part article or --part transcript). Continue at nextOffset. Re-index on conflict. Cite only verified records.",
  ],
};

const MAX_STEP_CHARS = 512;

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
  if (!name) throw new Error("Bot skill requires a non-empty name");
  if (!summary) throw new Error("Bot skill requires a non-empty summary");
  if (!steps.length) throw new Error("Bot skill requires at least one step");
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
export const SHARED_MEMORY_VM_PATH = "shared/.pol/SHARED_MEMORY.md";
export const CLEAR_BOT_SKILLS = `test ! -L ./.pol && rm -rf -- ./${BOT_SKILL_DIR}`;

function scopeSkillPath(relPath: string, teamBotDir?: string): string {
  return teamBotDir ? `${teamBotDir}/${relPath}` : relPath;
}

export function buildBotMemoryFiles(
  memoryMarkdown: string,
  shared: readonly BotSkill[] = [],
  customSkills: readonly { readonly slug: string; readonly content: string }[] = [],
  teamBotDir?: string,
  sharedMemoryMarkdown?: string,
): { readonly files: readonly SandboxStagedFile[]; readonly hasBotSkills: boolean } {
  const skillBySlug = new Map<string, Uint8Array>();
  for (const skill of shared) {
    const slug = normalizeSkillSlug(skill.name);
    skillBySlug.set(slug, Buffer.from(renderBotSkillMarkdown(slug, skill), "utf8"));
  }
  for (const item of customSkills) {
    if (!isValidSkillSlug(item.slug)) continue;
    skillBySlug.set(item.slug, Buffer.from(item.content, "utf8"));
  }
  const skillRoot = scopeSkillPath(BOT_SKILL_DIR, teamBotDir);
  const skills: SandboxStagedFile[] = [...skillBySlug.entries()].map(([slug, bytes]) => ({
    path: `${skillRoot}/${slug}/SKILL.md`,
    bytes,
  }));
  const memBytes = Buffer.from(normalizeMemoryMarkdown(memoryMarkdown), "utf8");
  const sharedFile: SandboxStagedFile[] =
    teamBotDir && sharedMemoryMarkdown !== undefined
      ? [
          {
            path: SHARED_MEMORY_VM_PATH,
            bytes: Buffer.from(normalizeMemoryMarkdown(sharedMemoryMarkdown, EMPTY_SHARED_MEMORY_MARKDOWN), "utf8"),
          },
        ]
      : [];
  const files: SandboxStagedFile[] = [
    { path: scopeSkillPath("MEMORY.md", teamBotDir), bytes: memBytes },
    { path: scopeSkillPath(".pol/MEMORY.md", teamBotDir), bytes: memBytes, clearDirs: [skillRoot] },
    ...sharedFile,
    ...skills,
  ];
  return { files, hasBotSkills: skills.length > 0 };
}

export async function stageBotMemory(
  sandbox: SandboxBackend,
  sessionId: string,
  memoryMarkdown: string,
  timeoutMs: number,
  signal: AbortSignal,
  allowNet?: boolean,
  shared: readonly BotSkill[] = [],
  customSkills: readonly { readonly slug: string; readonly content: string }[] = [],
  teamBotDir?: string,
  sharedMemoryMarkdown?: string,
): Promise<boolean> {
  const { files, hasBotSkills } = buildBotMemoryFiles(memoryMarkdown, shared, customSkills, teamBotDir, sharedMemoryMarkdown);
  if (sandbox.supportsClearDirs && sandbox.stageFiles) {
    await sandbox.stageFiles(sessionId, files, timeoutMs, signal, allowNet);
    return hasBotSkills;
  }
  const clearSh = teamBotDir ? `test ! -L './${teamBotDir}/.pol' && rm -rf -- './${teamBotDir}/${BOT_SKILL_DIR}'` : CLEAR_BOT_SKILLS;
  const request = { language: "sh", sessionId, cwd: "/workspace", timeoutMs, signal, ...(allowNet === false ? { allowNet } : {}) } as const;
  const reset = await sandbox.exec({ ...request, code: clearSh });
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

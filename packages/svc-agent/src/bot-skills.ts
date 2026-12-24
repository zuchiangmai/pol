import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { asArray, asObject } from "@pol/svc-kit";
import { isDid } from "@pol/zu";
import {
  isEmptyMemoryMarkdown,
  isValidSkillSlug,
  isValidSkillVersion,
  normalizeMemoryMarkdown,
  normalizeSkillSlug,
  type ParsedBotSkillMarkdown,
  parseBotSkillMarkdown,
  renderBotSkillMarkdown,
} from "./muse-memory.ts";
import type { SandboxBackend, SandboxStagedFile } from "./sandbox.ts";

export interface BotSkill {
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly version?: string;
  readonly contributor?: string;
}

function resolveBuiltinSkillsDir(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  while (true) {
    const candidate = join(dir, "deploy", "agent-vm", "skills");
    if (existsSync(join(candidate, "event-recap", "SKILL.md"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const packaged = "/opt/pol-agent/skills";
  if (existsSync(join(packaged, "event-recap", "SKILL.md"))) return packaged;
  throw new Error("Built-in agent skills directory not found.");
}

function loadBuiltinSkillFiles(): ReadonlyMap<string, ParsedBotSkillMarkdown> {
  const root = resolveBuiltinSkillsDir();
  const entries = readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
  const out = new Map<string, ParsedBotSkillMarkdown>();
  for (const slug of entries) {
    const skillPath = join(root, slug, "SKILL.md");
    if (!existsSync(skillPath)) continue;
    out.set(slug, parseBotSkillMarkdown(readFileSync(skillPath, "utf8"), slug));
  }
  return out;
}

const builtinSkillFiles: ReadonlyMap<string, ParsedBotSkillMarkdown> = loadBuiltinSkillFiles();
export const builtinSkillSlugs: ReadonlySet<string> = new Set(builtinSkillFiles.keys());

export function builtinSkill(slug: string): BotSkill {
  const found = builtinSkillFiles.get(slug);
  if (!found) throw new Error(`Missing built-in skill "${slug}".`);
  return found.skill;
}

export const archiveReading: BotSkill = builtinSkill("archive-reading");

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
  const version = typeof input.version === "string" ? input.version.trim() : undefined;
  if (version !== undefined && version !== "" && !isValidSkillVersion(version)) {
    throw new Error("Bot skill version must be valid semver");
  }
  const contributor = typeof input.contributor === "string" ? input.contributor.trim() : undefined;
  if (contributor !== undefined && contributor !== "" && !isDid(contributor)) {
    throw new Error("Bot skill contributor must be a valid DID");
  }
  return {
    name,
    summary,
    steps,
    ...(version ? { version } : {}),
    ...(contributor ? { contributor } : {}),
  };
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
  const hasSharedMemory = sharedMemoryMarkdown !== undefined && !isEmptyMemoryMarkdown(sharedMemoryMarkdown);
  const botSharedMirrorPath = scopeSkillPath(".pol/SHARED_MEMORY.md", teamBotDir);
  const clearDirs = hasSharedMemory ? [skillRoot] : [skillRoot, "shared/MEMORY.md", botSharedMirrorPath];
  const sharedFiles: SandboxStagedFile[] = hasSharedMemory
    ? (() => {
        const sharedBytes = Buffer.from(normalizeMemoryMarkdown(sharedMemoryMarkdown), "utf8");
        return [
          { path: "shared/MEMORY.md", bytes: sharedBytes },
          { path: botSharedMirrorPath, bytes: sharedBytes },
        ];
      })()
    : [];
  const files: SandboxStagedFile[] = [
    { path: scopeSkillPath("MEMORY.md", teamBotDir), bytes: memBytes },
    { path: scopeSkillPath(".pol/MEMORY.md", teamBotDir), bytes: memBytes, clearDirs },
    ...sharedFiles,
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
  const hasSharedMemory = sharedMemoryMarkdown !== undefined && !isEmptyMemoryMarkdown(sharedMemoryMarkdown);
  const clearShared = hasSharedMemory
    ? ""
    : teamBotDir
      ? ` && rm -f -- './shared/MEMORY.md' './${teamBotDir}/.pol/SHARED_MEMORY.md'`
      : " && rm -f -- './shared/MEMORY.md' './.pol/SHARED_MEMORY.md'";
  const clearSh =
    (teamBotDir ? `test ! -L './${teamBotDir}/.pol' && rm -rf -- './${teamBotDir}/${BOT_SKILL_DIR}'` : CLEAR_BOT_SKILLS) + clearShared;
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

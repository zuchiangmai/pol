import { createHash } from "node:crypto";
import { isDid } from "@pol/zu";
import { endDate } from "rakazo-memory";
import type { BotSkill } from "./bot-skills.ts";
import type { AgentMemoryRow } from "./store.ts";

export const MAX_BOT_MEMORIES = 64;
export const EMPTY_MEMORY_MARKDOWN = "# MEMORY.md\n";
export const MAX_SKILL_SLUG_LENGTH = 64;

const SKILL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const SKILL_VERSION_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MAX_SKILL_STEP_CHARS = 512;

export function isValidSkillVersion(version: string): boolean {
  return version.length > 0 && version.length <= 64 && SKILL_VERSION_RE.test(version);
}

function cleanLine(value: string, limit: number): string {
  return value
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, limit);
}

export function deterministicMemoryId(topic: string, text: string): string {
  const digest = createHash("sha256").update(`${topic}\0${text}`, "utf8").digest("hex").slice(0, 12);
  return `mem_${digest}`;
}

export function normalizeMemoryMarkdown(markdown: string, empty = EMPTY_MEMORY_MARKDOWN): string {
  const lf = markdown.replace(/\r\n?/g, "\n");
  if (!lf.trim()) return empty;
  return lf.endsWith("\n") ? lf : `${lf}\n`;
}

export interface ParseMemoryMarkdownOptions {
  readonly city?: string;
  readonly owner?: string;
  readonly bot: string;
  readonly now: number;
  readonly previous?: readonly AgentMemoryRow[];
}

export function parseMemoryMarkdown(markdown: string, opts: ParseMemoryMarkdownOptions): AgentMemoryRow[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let topic = "General";
  const rawEntries: Array<{ readonly topic: string; readonly text: string; readonly legacyId?: string }> = [];

  let i = 0;
  while (i < lines.length) {
    const rawLine = lines[i] ?? "";
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed === "(No saved memories yet.)" || /^---+$/.test(trimmed)) {
      i += 1;
      continue;
    }
    if (/^#\s+(?:(?:SHARED_)?MEMORY(?:\.md)?|(?:Bot|Shared) Memory)\s*$/i.test(trimmed)) {
      i += 1;
      continue;
    }
    const heading = /^(#{1,3})\s+(.+?)\s*$/.exec(trimmed);
    if (heading) {
      topic = (heading[2] ?? "").trim() || "General";
      i += 1;
      continue;
    }
    const isIndented = /^(?: {2,}|\t+)/.test(rawLine);
    if (!isIndented) {
      const legacy = /^[-*]\s+\[([^\]\r\n]+)\]\s+\(([^)\r\n]+)\):\s*(.+)$/.exec(trimmed);
      if (legacy) {
        const legacyId = (legacy[1] ?? "").trim();
        const legacyTopic = (legacy[2] ?? "").trim() || topic;
        const parts = [(legacy[3] ?? "").trim()];
        i += 1;
        while (i < lines.length) {
          const cont = lines[i] ?? "";
          if (/^(?: {2}|\t)/.test(cont)) {
            parts.push(cont.replace(/^(?: {2}|\t)/, "").trimEnd());
            i += 1;
          } else {
            break;
          }
        }
        const text = parts.join("\n").trim();
        if (text) {
          rawEntries.push({
            topic: legacyTopic,
            text,
            ...(legacyId ? { legacyId } : {}),
          });
        }
        continue;
      }

      const bullet = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(trimmed);
      if (bullet) {
        const parts = [(bullet[1] ?? "").trim()];
        i += 1;
        while (i < lines.length) {
          const cont = lines[i] ?? "";
          if (/^(?: {2}|\t)/.test(cont)) {
            parts.push(cont.replace(/^(?: {2}|\t)/, "").trimEnd());
            i += 1;
          } else {
            break;
          }
        }
        const text = parts.join("\n").trim();
        if (text && text !== "(No saved memories yet.)") {
          rawEntries.push({ topic, text });
        }
        continue;
      }
    }

    const para: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? "";
      const curTrim = cur.trim();
      if (
        !curTrim ||
        curTrim === "(No saved memories yet.)" ||
        /^---+$/.test(curTrim) ||
        /^#{1,3}\s+/.test(curTrim) ||
        (!/^(?: {2,}|\t+)/.test(cur) && /^(?:[-*]|\d+\.)\s+/.test(curTrim))
      ) {
        break;
      }
      para.push(curTrim);
      i += 1;
    }
    const text = para.join("\n").trim();
    if (text) {
      rawEntries.push({ topic, text });
    }
  }

  const previous = opts.previous ?? [];
  const city = opts.city ?? previous[0]?.city ?? "";
  const owner = opts.owner ?? previous[0]?.owner ?? "";
  const bot = opts.bot.trim();
  const now = Math.trunc(opts.now);
  const seenPairs = new Set<string>();
  const usedIds = new Set<string>();
  const out: AgentMemoryRow[] = [];

  for (const entry of rawEntries) {
    const pairKey = `${entry.topic}\0${entry.text}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    const exactPrev = previous.find((p) => !usedIds.has(p.id) && p.topic === entry.topic && p.text === entry.text);
    const idPrev = !exactPrev && entry.legacyId ? previous.find((p) => !usedIds.has(p.id) && p.id === entry.legacyId) : undefined;

    let id: string;
    let updatedAt: number;
    if (exactPrev) {
      id = exactPrev.id;
      updatedAt = exactPrev.updatedAt;
    } else if (idPrev) {
      id = idPrev.id;
      updatedAt = idPrev.topic === entry.topic && idPrev.text === entry.text ? idPrev.updatedAt : now;
    } else if (entry.legacyId && !usedIds.has(entry.legacyId)) {
      id = entry.legacyId;
      updatedAt = now;
    } else {
      const baseId = deterministicMemoryId(entry.topic, entry.text);
      id = !usedIds.has(baseId) ? baseId : `${baseId}_${out.length}`;
      updatedAt = now;
    }

    usedIds.add(id);
    const endsOn = endDate(entry.text);
    out.push({
      id,
      city,
      owner,
      bot,
      topic: entry.topic,
      text: entry.text,
      ...(endsOn ? { endsOn } : {}),
      ...(exactPrev?.origin ? { origin: exactPrev.origin } : {}),
      ...(exactPrev?.kind ? { kind: exactPrev.kind } : {}),
      ...(exactPrev?.confirmedIn ? { confirmedIn: exactPrev.confirmedIn } : {}),
      updatedAt,
    });
  }

  return out;
}

export function isEmptyMemoryMarkdown(markdown: string): boolean {
  return parseMemoryMarkdown(markdown, { bot: "", now: 0 }).length === 0;
}

export function renderMemoryMarkdown(
  entries: readonly { readonly topic: string; readonly text: string }[],
  heading = "# MEMORY.md",
  empty = EMPTY_MEMORY_MARKDOWN,
): string {
  const groups = new Map<string, string[]>();
  const seenPairs = new Set<string>();

  for (const entry of entries) {
    const text = entry.text.replace(/\r\n?/g, "\n").trim();
    if (!text) continue;
    const topic = entry.topic.replace(/[\r\n]+/g, " ").trim() || "General";
    const pairKey = `${topic}\0${text}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);
    let list = groups.get(topic);
    if (!list) {
      list = [];
      groups.set(topic, list);
    }
    list.push(text);
  }

  if (groups.size === 0) return empty;

  const sections: string[] = [heading];
  for (const [topic, items] of groups) {
    const bullets = items.map((item) =>
      item
        .split("\n")
        .map((line, idx) => (idx === 0 ? `- ${line}` : `  ${line}`))
        .join("\n"),
    );
    sections.push(`## ${topic}\n${bullets.join("\n")}`);
  }
  return `${sections.join("\n\n")}\n`;
}

export function isValidSkillSlug(slug: string): boolean {
  return slug.length > 0 && slug.length <= MAX_SKILL_SLUG_LENGTH && SKILL_SLUG_RE.test(slug);
}

export function normalizeSkillSlug(raw: string, fallbackSeed = raw): string {
  const head = (raw.split(/\r?\n---\r?\n/)[0] ?? raw).replace(/disable[-_\s]*model[-_\s]*invocation(?:\s*:\s*\S+)?/gi, "");
  const ascii = head
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const sliced = ascii.slice(0, MAX_SKILL_SLUG_LENGTH).replace(/-+$/g, "");
  if (sliced && isValidSkillSlug(sliced)) return sliced;
  const digest = createHash("sha256")
    .update(fallbackSeed || "skill", "utf8")
    .digest("hex")
    .slice(0, 12);
  return `skill-${digest}`;
}

export function allocateSkillSlug(rawName: string, seed: string, usedSlugs: ReadonlySet<string>): string {
  const base = normalizeSkillSlug(rawName, seed);
  if (!usedSlugs.has(base)) return base;
  const suffix = createHash("sha256").update(`${rawName}\0${seed}`, "utf8").digest("hex").slice(0, 6);
  const prefixMax = MAX_SKILL_SLUG_LENGTH - suffix.length - 1;
  const prefix = base.slice(0, prefixMax).replace(/-+$/g, "") || "skill";
  const candidate = `${prefix}-${suffix}`;
  if (!usedSlugs.has(candidate)) return candidate;
  let counter = 2;
  while (usedSlugs.has(`${prefix}-${counter}`)) counter += 1;
  return `${prefix}-${counter}`;
}

function parseYamlScalar(rawValue: string): string {
  const trimmed = rawValue.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (typeof parsed === "string") return parsed;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function extractStepsFromBody(body: string, fallback: string): readonly string[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const listSteps: string[] = [];
  const paraSteps: string[] = [];

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || /^#{1,6}\s+/.test(trimmed) || /^```/.test(trimmed)) continue;
    const bullet = /^(?:[-*]|\d+\.)\s+(.*)$/.exec(trimmed);
    if (bullet) {
      const step = cleanLine(bullet[1] ?? "", MAX_SKILL_STEP_CHARS);
      if (step) listSteps.push(step);
    } else {
      const step = cleanLine(trimmed, MAX_SKILL_STEP_CHARS);
      if (step) paraSteps.push(step);
    }
  }

  const chosen = listSteps.length > 0 ? listSteps : paraSteps;
  return chosen.length > 0 ? chosen.slice(0, 8) : [fallback];
}

export function extractStepsFromSkillMarkdown(rawMarkdown: string, fallback: string): readonly string[] {
  const normalized = rawMarkdown.replace(/\r\n?/g, "\n");
  const match = /^---[ \t]*\n[\s\S]*?\n---[ \t]*(?:\n([\s\S]*))?$/.exec(normalized);
  const rawBody = (match ? (match[1] ?? "") : normalized).trim();
  return extractStepsFromBody(rawBody, fallback);
}

export interface ParsedBotSkillMarkdown {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly version?: string;
  readonly contributor?: string;
  readonly body: string;
  readonly content: string;
  readonly skill: BotSkill;
}

export function parseBotSkillMarkdown(rawMarkdown: string, expectedSlug?: string): ParsedBotSkillMarkdown {
  const normalized = rawMarkdown.replace(/\r\n?/g, "\n");
  if (expectedSlug !== undefined) {
    const cleanExpected = expectedSlug.trim();
    if (!isValidSkillSlug(cleanExpected)) {
      throw new Error(`Invalid skill slug "${expectedSlug}": use lowercase letters, digits, and single hyphens (max 64 chars).`);
    }
  }

  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n([\s\S]*))?$/.exec(normalized);
  if (!match) {
    throw new Error("SKILL.md requires YAML frontmatter delimited by --- with name and description.");
  }

  const frontmatter = match[1] ?? "";
  const rawBody = (match[2] ?? "").trim();
  const fields = new Map<string, string>();

  for (const rawLine of frontmatter.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^disable[-_]model[-_]invocation\b/i.test(trimmed)) {
      throw new Error("SKILL.md frontmatter cannot set disable-model-invocation.");
    }
    const kv = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(trimmed);
    if (!kv) {
      throw new Error("SKILL.md frontmatter contains malformed line.");
    }
    const key = (kv[1] ?? "").toLowerCase();
    if (key === "disable-model-invocation" || key === "disable_model_invocation") {
      throw new Error("SKILL.md frontmatter cannot set disable-model-invocation.");
    }
    fields.set(key, parseYamlScalar(kv[2] ?? ""));
  }

  const rawName = fields.get("name")?.trim() ?? "";
  const rawDesc = fields.get("description")?.trim() ?? "";
  if (!rawName) throw new Error("SKILL.md frontmatter requires a non-empty name.");
  if (!rawDesc) throw new Error("SKILL.md frontmatter requires a non-empty description.");
  if (
    rawName.includes("..") ||
    rawName.includes("/") ||
    rawName.includes("\\") ||
    /disable[-_]model[-_]invocation/i.test(rawName) ||
    /disable[-_]model[-_]invocation/i.test(rawDesc)
  ) {
    throw new Error("SKILL.md frontmatter contains disallowed path or directive tokens.");
  }

  let version: string | undefined;
  if (fields.has("version")) {
    const rawVersion = fields.get("version")?.trim() ?? "";
    if (!isValidSkillVersion(rawVersion)) {
      throw new Error('SKILL.md frontmatter version must be valid semver (for example "1.0.0").');
    }
    version = rawVersion;
  }

  let contributor: string | undefined;
  if (fields.has("contributor")) {
    const rawContributor = fields.get("contributor")?.trim() ?? "";
    if (!isDid(rawContributor) || /disable[-_]model[-_]invocation/i.test(rawContributor)) {
      throw new Error("SKILL.md frontmatter contributor must be a valid DID.");
    }
    contributor = rawContributor;
  }

  const slug = expectedSlug !== undefined ? expectedSlug.trim() : normalizeSkillSlug(rawName);
  if (!isValidSkillSlug(slug)) {
    throw new Error(`Invalid skill slug "${slug}".`);
  }

  const name = cleanLine(rawName, 80);
  const description = cleanLine(rawDesc, 240);
  if (!name || !description) {
    throw new Error("SKILL.md frontmatter requires non-empty name and description.");
  }

  const steps = extractStepsFromBody(rawBody, description);
  const bodyLines = rawBody ? [rawBody] : [`# ${name}`, "", `1. ${description}`];
  const content = [
    "---",
    `name: ${slug}`,
    `description: ${JSON.stringify(description)}`,
    ...(version ? [`version: ${version}`] : []),
    ...(contributor ? [`contributor: ${contributor}`] : []),
    "---",
    "",
    ...bodyLines,
    "",
  ].join("\n");

  return {
    slug,
    name,
    description,
    ...(version ? { version } : {}),
    ...(contributor ? { contributor } : {}),
    body: rawBody,
    content,
    skill: {
      name,
      summary: description,
      steps,
      ...(version ? { version } : {}),
      ...(contributor ? { contributor } : {}),
    },
  };
}

export function renderBotSkillMarkdown(slug: string, skill: BotSkill): string {
  if (!isValidSkillSlug(slug)) {
    throw new Error(`Invalid skill slug "${slug}".`);
  }
  if (skill.version !== undefined && !isValidSkillVersion(skill.version)) {
    throw new Error(`Invalid skill version "${skill.version}".`);
  }
  if (skill.contributor !== undefined && !isDid(skill.contributor)) {
    throw new Error(`Invalid skill contributor DID "${skill.contributor}".`);
  }
  const desc = skill.name === slug ? skill.summary : `${skill.name} — ${skill.summary}`;
  return [
    "---",
    `name: ${slug}`,
    `description: ${JSON.stringify(desc)}`,
    ...(skill.version ? [`version: ${skill.version}`] : []),
    ...(skill.contributor ? [`contributor: ${skill.contributor}`] : []),
    "---",
    "",
    `# ${skill.name}`,
    "",
    ...skill.steps.map((step, i) => `${i + 1}. ${step}`),
    "",
  ].join("\n");
}

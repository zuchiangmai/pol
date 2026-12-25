import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

/** Skills: reusable how-to recipes written as SKILL.md files. */

// A fence is exactly `---` plus optional spaces or tabs on its own line, so `----` is not one.
const FRONTMATTER_FENCE = /^\s*---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/;
const MAX_FRONTMATTER_DEPTH = 32;

export type ParsedSkillMd = {
  name: string;
  description: string;
  body: string;
  /**
   * All frontmatter keys as parsed scalars/structures. Unknown keys are preserved
   * so skills with extra fields round-trip safely.
   */
  frontmatter: Record<string, unknown>;
};

/** Requires YAML frontmatter with `name` and `description`; extra keys are kept in `frontmatter`. */
export function parseSkillMd(content: string): ParsedSkillMd | { error: string } {
  const trimmed = content.replace(/^\uFEFF/, "");
  const match = FRONTMATTER_FENCE.exec(trimmed);
  if (!match) {
    return { error: "SKILL.md must start with YAML frontmatter (--- ... ---)." };
  }
  const frontmatterText = match[1] ?? "";
  const body = trimmed.slice(match[0].length).replace(/^\r?\n/, "");
  let frontmatter: Record<string, unknown>;
  try {
    const parsed = parseSkillFrontmatter(`${frontmatterText}\n`);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("SKILL.md frontmatter must be a YAML object.");
    }
    frontmatter = parsed as Record<string, unknown>;
  } catch (error) {
    return {
      error: error instanceof Error ? error.message : "Invalid SKILL.md frontmatter.",
    };
  }
  const name = stringifySkillField(frontmatter.name);
  const description = stringifySkillField(frontmatter.description);
  if (!name) return { error: "SKILL.md frontmatter requires name." };
  if (!description) return { error: "SKILL.md frontmatter requires description." };
  if (name.length > 80) return { error: "Skill name must be at most 80 characters." };
  if (description.length > 2000) {
    return { error: "Skill description must be at most 2000 characters." };
  }
  return { name, description, body, frontmatter };
}

function parseSkillFrontmatter(text: string): unknown {
  text = text.replace(/^(name|description):[ \t]+null[ \t]*$/gm, '$1: "null"');
  const options = { maxAliasCount: 100, stringKeys: true, uniqueKeys: false } as const;
  try {
    const parsed = parseYaml(text, options);
    assertSafeFrontmatter(parsed);
    return parsed;
  } catch (error) {
    let blockIndent: number | undefined;
    const repaired = text
      .split("\n")
      .map((line) => {
        const indent = line.length - line.trimStart().length;
        if (blockIndent !== undefined && (!line.trim() || indent > blockIndent)) return line;
        blockIndent = undefined;
        const colon = line.indexOf(":");
        const header = colon < 0 ? "" : line.slice(colon + 1).trim();
        const comment = header.indexOf("#");
        const separatedComment =
          comment > 0 && (header[comment - 1] === " " || header[comment - 1] === "\t");
        const indicator = separatedComment ? header.slice(0, comment).trimEnd() : header;
        if (/^[>|][1-9+-]*$/.test(indicator)) {
          blockIndent = indent;
          return line;
        }
        const normalized = line.replace(/^[ \t]+/, (prefix) => prefix.replaceAll("\t", "  "));
        return repairUnknownStringEscapes(quoteLegacyColonScalars(repairLegacyFields(normalized)));
      })
      .join("\n");
    if (repaired === text) throw error;
    const parsed = parseYaml(repaired, options);
    assertSafeFrontmatter(parsed);
    return parsed;
  }
}

function repairLegacyFields(text: string): string {
  return text.replace(
    /^(name|description):[ \t]+([^\r\n]+)$/gm,
    (line, key: string, value: string) => {
      if (/^["'>|]/.test(value)) return line;
      try {
        parseYaml(value);
        return line;
      } catch {
        return `${key}: ${JSON.stringify(value)}`;
      }
    },
  );
}

function quoteLegacyColonScalars(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const colon = line.indexOf(":");
      if (colon < 0 || !/^[ \t]*(?:-[ \t]+)?[A-Za-z_][\w-]*$/.test(line.slice(0, colon)))
        return line;
      let start = colon + 1;
      while (line[start] === " " || line[start] === "\t") start++;
      if (start === colon + 1) return line;
      const value = line.slice(start);
      if (/^["'{[|>!&*?]/.test(value) || !/:[ \t]/.test(value)) return line;
      return `${line.slice(0, start)}${JSON.stringify(value)}`;
    })
    .join("\n");
}

function repairUnknownStringEscapes(text: string): string {
  try {
    parseYaml(text);
    return text;
  } catch {
    // Only invalid YAML needs compatibility repair; valid scalars keep literal backslashes.
  }
  const parts: string[] = [];
  let start = 0;
  let quote = -1;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "\n" || char === "\r") quote = -1;
    else if (quote >= 0 && char === "\\") index++;
    else if (char === '"') {
      if (quote < 0) quote = index;
      else {
        parts.push(text.slice(start, quote));
        parts.push(
          text
            .slice(quote, index + 1)
            .replace(
              /\\(?:["\\/0abtnvfreN_LP]|x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8})|\\/g,
              (sequence) => (sequence.length === 1 ? `${sequence}${sequence}` : sequence),
            ),
        );
        start = index + 1;
        quote = -1;
      }
    }
  }
  parts.push(text.slice(start));
  return parts.join("");
}

function assertSafeFrontmatter(value: unknown): void {
  const ancestors = new Set<object>();
  const checkedDepth = new Map<object, number>();
  const visit = (current: unknown, depth: number) => {
    if (depth > MAX_FRONTMATTER_DEPTH) {
      throw new Error("SKILL.md frontmatter is nested too deeply.");
    }
    if (current === null || typeof current !== "object") return;
    if (ancestors.has(current)) {
      throw new Error("SKILL.md frontmatter cannot contain recursive YAML aliases.");
    }
    if ((checkedDepth.get(current) ?? -1) >= depth) return;
    checkedDepth.set(current, depth);
    ancestors.add(current);
    for (const child of Array.isArray(current) ? current : Object.values(current)) {
      visit(child, depth + 1);
    }
    ancestors.delete(current);
  };
  visit(value, 0);
}

/** Build SKILL.md, preserving unknown frontmatter keys from a prior parse. */
export function buildSkillMd(input: {
  name: string;
  description: string;
  body: string;
  frontmatter?: Record<string, unknown>;
}): string {
  const name = input.name.trim();
  const description = input.description.trim();
  if (!name) throw new Error("Skill name is required.");
  if (!description) throw new Error("Skill description is required.");
  if (name.length > 80) {
    throw new Error("Skill name must be at most 80 characters.");
  }
  if (description.length > 2000) {
    throw new Error("Skill description must be at most 2000 characters.");
  }
  const merged: Record<string, unknown> = { ...(input.frontmatter ?? {}) };
  merged.name = name;
  merged.description = description;
  assertSafeFrontmatter(merged);
  // Stable order: name, description, then remaining keys alphabetically.
  const rank = (key: string) => (key === "name" ? 0 : key === "description" ? 1 : 2);
  const keys = Object.keys(merged).sort((a, b) => {
    const diff = rank(a) - rank(b);
    return diff !== 0 ? diff : a.localeCompare(b);
  });
  const ordered = Object.fromEntries(keys.map((key) => [key, merged[key]]));
  const frontmatter = stringifyYaml(ordered, { indent: 2, lineWidth: 0 }).replace(/\n$/, "");
  const body = input.body.replace(/^\r?\n/, "");
  return `---\n${frontmatter}\n---\n${body.startsWith("\n") ? body : `\n${body}`}`;
}

function stringifyScalar(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function stringifySkillField(value: unknown): string {
  return stringifyScalar(value).trim();
}

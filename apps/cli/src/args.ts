import type { FieldDescription, MapFieldDescription } from "@pol/contract/outcome";
import { base64urlDecode } from "@pol/zu";
import { containsControlChar, parseFieldsFlag, parseMaxItemsFlag } from "./shaping.ts";

interface GlobalCliFlags {
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly local: boolean;
  readonly localSet?: boolean;
  readonly daemon: boolean;
  readonly daemonSet?: boolean;
  readonly schema: boolean;
  readonly list: boolean;
  readonly yes: boolean;
  readonly help: boolean;
  readonly dir?: string;
  readonly city?: string;
  readonly pass?: string;
  readonly input?: string;
  readonly idempotencyKey?: string;
  readonly fields?: readonly string[];
  readonly maxItems?: number;
  readonly rest: readonly string[];
}

export class CliUsageError extends Error {
  override name = "CliUsageError";
}

function rejectControlChars(label: string, value: string): string {
  if (containsControlChar(value)) {
    throw new CliUsageError(`${label} contains invalid control characters`);
  }
  return value;
}

export function assertNoControlChars(label: string, value: string): void {
  if (containsControlChar(value)) {
    throw new CliUsageError(`${label} contains invalid control characters`);
  }
}

function toKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function toCamel(flag: string): string {
  return flag.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

export function extractGlobalFlags(argv: readonly string[]): GlobalCliFlags {
  let json = false;
  let dryRun = false;
  let local = false;
  let localSet = false;
  let daemon = false;
  let daemonSet = false;
  let schema = false;
  let list = false;
  let yes = false;
  let help = false;
  let dir: string | undefined;
  let city: string | undefined;
  let pass: string | undefined;
  let input: string | undefined;
  let idempotencyKey: string | undefined;
  let fields: readonly string[] | undefined;
  let maxItems: number | undefined;
  const rest: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] ?? "";
    if (token === "--") {
      if (rest.length >= 2) rest.push("--");
      rest.push(...argv.slice(i + 1));
      break;
    }
    if (token === "--json") {
      json = true;
      continue;
    }
    if (token === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (token === "--local") {
      local = true;
      localSet = true;
      continue;
    }
    if (token === "--no-local") {
      local = false;
      localSet = true;
      continue;
    }
    if (token === "--daemon") {
      daemon = true;
      daemonSet = true;
      continue;
    }
    if (token === "--no-daemon") {
      daemon = false;
      daemonSet = true;
      continue;
    }
    if (token === "--schema") {
      schema = true;
      continue;
    }
    if (token === "--list") {
      list = true;
      continue;
    }
    if (token === "--yes") {
      yes = true;
      continue;
    }
    if (token === "--help" || token === "-h") {
      help = true;
      continue;
    }
    const takeVal = (name: string): string => {
      const next = argv[i + 1];
      if (next === undefined) throw new CliUsageError(`${name} requires a value`);
      i += 1;
      return next;
    };
    if (token === "--dir") {
      dir = rejectControlChars("--dir", takeVal("--dir"));
      continue;
    }
    if (token.startsWith("--dir=")) {
      dir = rejectControlChars("--dir", token.slice("--dir=".length));
      continue;
    }
    if (token === "--city") {
      city = rejectControlChars("--city", takeVal("--city"));
      continue;
    }
    if (token.startsWith("--city=")) {
      city = rejectControlChars("--city", token.slice("--city=".length));
      continue;
    }
    if (token === "--pass") {
      pass = rejectControlChars("--pass", takeVal("--pass"));
      continue;
    }
    if (token.startsWith("--pass=")) {
      pass = rejectControlChars("--pass", token.slice("--pass=".length));
      continue;
    }
    if (token === "--input") {
      input = takeVal("--input");
      continue;
    }
    if (token.startsWith("--input=")) {
      input = token.slice("--input=".length);
      continue;
    }
    if (token === "--idempotency-key") {
      const val = rejectControlChars("--idempotency-key", takeVal("--idempotency-key")).trim();
      if (val === "") throw new CliUsageError("--idempotency-key requires a non-empty value");
      idempotencyKey = val;
      continue;
    }
    if (token.startsWith("--idempotency-key=")) {
      const val = rejectControlChars("--idempotency-key", token.slice("--idempotency-key=".length)).trim();
      if (val === "") throw new CliUsageError("--idempotency-key requires a non-empty value");
      idempotencyKey = val;
      continue;
    }
    if (token === "--fields") {
      const raw = takeVal("--fields");
      try {
        fields = parseFieldsFlag(raw);
      } catch (err) {
        throw new CliUsageError(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    if (token.startsWith("--fields=")) {
      const raw = token.slice("--fields=".length);
      try {
        fields = parseFieldsFlag(raw);
      } catch (err) {
        throw new CliUsageError(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    if (token === "--max-items") {
      const raw = takeVal("--max-items");
      try {
        maxItems = parseMaxItemsFlag(raw);
      } catch (err) {
        throw new CliUsageError(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    if (token.startsWith("--max-items=")) {
      const raw = token.slice("--max-items=".length);
      try {
        maxItems = parseMaxItemsFlag(raw);
      } catch (err) {
        throw new CliUsageError(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    rest.push(token);
  }

  return {
    json,
    dryRun,
    local,
    ...(localSet ? { localSet: true } : {}),
    daemon,
    ...(daemonSet ? { daemonSet: true } : {}),
    schema,
    list,
    yes,
    help,
    ...(dir !== undefined ? { dir } : {}),
    ...(city !== undefined ? { city } : {}),
    ...(pass !== undefined ? { pass } : {}),
    ...(input !== undefined ? { input } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    rest,
  };
}

function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) {
    prev[j] = j;
  }
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    for (let j = 0; j <= b.length; j++) {
      prev[j] = curr[j] ?? 0;
    }
  }
  return prev[b.length] ?? a.length;
}

export function suggestClosest(input: string, candidates: readonly string[], maxDistance = 2): string | undefined {
  const needle = input.trim().toLowerCase();
  if (needle === "") return undefined;
  const effectiveMax = needle.length <= 2 ? Math.min(maxDistance, 1) : maxDistance;

  let bestCandidate: string | undefined;
  let bestDistance = Number.POSITIVE_INFINITY;
  let bestSameFirst = false;
  let tied = false;

  for (const candidate of candidates) {
    const lower = candidate.toLowerCase();
    if (lower === needle) return candidate;
    const dist = levenshteinDistance(needle, lower);
    const sameFirst = lower[0] === needle[0];
    if (dist < bestDistance || (dist === bestDistance && sameFirst && !bestSameFirst)) {
      bestDistance = dist;
      bestCandidate = candidate;
      bestSameFirst = sameFirst;
      tied = false;
    } else if (dist === bestDistance && sameFirst === bestSameFirst && candidate !== bestCandidate) {
      tied = true;
    }
  }

  if (!tied && bestCandidate !== undefined && bestDistance <= 1 && bestDistance <= effectiveMax) {
    return bestCandidate;
  }

  if (needle.length >= 3) {
    const prefixMatches = candidates.filter((candidate) => candidate.toLowerCase().startsWith(needle));
    if (prefixMatches.length === 1) {
      return prefixMatches[0];
    }
  }

  if (!tied && bestCandidate !== undefined && bestDistance <= effectiveMax) {
    return bestCandidate;
  }

  return undefined;
}

function isScalarField(desc: FieldDescription | undefined): desc is FieldDescription {
  return desc !== undefined && (desc.type === "string" || desc.type === "integer" || desc.type === "boolean" || desc.type === "bytes");
}

function coerceScalar(fieldName: string, desc: FieldDescription, raw: string): unknown {
  switch (desc.type) {
    case "boolean": {
      const lower = raw.trim().toLowerCase();
      if (lower === "true" || lower === "1" || lower === "yes") return true;
      if (lower === "false" || lower === "0" || lower === "no") return false;
      throw new CliUsageError(`--${fieldName} expects a boolean (true/false)`);
    }
    case "integer": {
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || String(parsed) !== raw.trim()) {
        throw new CliUsageError(`--${fieldName} expects an integer`);
      }
      return parsed;
    }
    case "string":
      return raw;
    case "bytes":
      return base64urlDecode(raw);
    case "list": {
      if (raw.trimStart().startsWith("[")) {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) throw new CliUsageError(`--${fieldName} expects a JSON array`);
        return parsed;
      }
      return raw === "" ? [] : raw.split(",");
    }
    case "map": {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new CliUsageError(`--${fieldName} expects a JSON object`);
      }
      return parsed;
    }
    default:
      return raw;
  }
}

export function parseCommandFlags(
  tokens: readonly string[],
  schema: MapFieldDescription,
  baseInput?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = baseInput ? { ...baseInput } : {};
  const fields = schema.fields ?? {};
  const lookup = new Map<string, { readonly name: string; readonly desc: FieldDescription }>();
  const kebabFlags: string[] = [];
  for (const [name, desc] of Object.entries(fields)) {
    const kebab = toKebab(name);
    lookup.set(name, { name, desc });
    lookup.set(kebab, { name, desc });
    kebabFlags.push(kebab);
  }

  const positionals: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (token === "--") {
      positionals.push(...tokens.slice(i + 1));
      break;
    }
    if (!token.startsWith("--")) {
      if (token.startsWith("-") && token.length > 1) {
        throw new CliUsageError(`unknown option ${token}`);
      }
      positionals.push(token);
      continue;
    }
    const eq = token.indexOf("=");
    const rawFlag = eq >= 0 ? token.slice(2, eq) : token.slice(2);
    const hasInline = eq >= 0;
    const inlineVal = hasInline ? token.slice(eq + 1) : undefined;

    if (!hasInline && rawFlag.startsWith("no-")) {
      const targetName = rawFlag.slice(3);
      const entry = lookup.get(targetName) ?? lookup.get(toCamel(targetName));
      if (entry && entry.desc.type === "boolean") {
        out[entry.name] = false;
        continue;
      }
    }

    const entry = lookup.get(rawFlag) ?? lookup.get(toCamel(rawFlag));
    if (!entry) {
      const suggestion = suggestClosest(toKebab(rawFlag), kebabFlags);
      const hint = suggestion ? `; did you mean "--${suggestion}"?` : "";
      throw new CliUsageError(`unknown option --${rawFlag}${hint}`);
    }

    if (entry.desc.type === "boolean") {
      if (hasInline) {
        out[entry.name] = coerceScalar(entry.name, entry.desc, inlineVal ?? "");
      } else {
        out[entry.name] = true;
      }
      continue;
    }

    let rawVal: string;
    if (hasInline) {
      rawVal = inlineVal ?? "";
    } else {
      const next = tokens[i + 1];
      if (next === undefined) throw new CliUsageError(`--${rawFlag} requires a value`);
      i += 1;
      rawVal = next;
    }
    out[entry.name] = coerceScalar(entry.name, entry.desc, rawVal);
  }

  if (positionals.length > 1) {
    throw new CliUsageError(`unexpected positional argument "${positionals[1] ?? ""}"`);
  }

  if (positionals.length === 1) {
    const positional = positionals[0] ?? "";
    const req = schema.req ?? [];
    const fieldNames = Object.keys(fields);
    let targetField: string | undefined;

    if (req.length === 1) {
      const reqField = req[0];
      if (reqField !== undefined && isScalarField(fields[reqField]) && !Object.hasOwn(out, reqField)) {
        targetField = reqField;
      }
    } else if (req.length === 0 && fieldNames.length === 1) {
      const onlyField = fieldNames[0];
      if (onlyField !== undefined && isScalarField(fields[onlyField]) && !Object.hasOwn(out, onlyField)) {
        targetField = onlyField;
      }
    }

    if (targetField === undefined) {
      const requiredFlags = (req.length > 0 ? req : fieldNames).map((name) => `--${toKebab(name)}`);
      const suffix = requiredFlags.length > 0 ? `; pass explicit flags (${requiredFlags.join(", ")})` : "";
      throw new CliUsageError(`unexpected positional argument "${positional}"${suffix}`);
    }

    const targetDesc = fields[targetField];
    if (targetDesc) {
      out[targetField] = coerceScalar(targetField, targetDesc, positional);
    }
  }

  return out;
}

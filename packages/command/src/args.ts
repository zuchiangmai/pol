import { lstatSync, readFileSync } from "node:fs";
import {
  type CommandMeta,
  type CommandToolJsonSchema,
  commandToolsJsonSchema,
  type FieldDescription,
  type MapFieldDescription,
} from "@pol/contract/outcome";
import { base64urlDecode } from "@pol/zu";
import { commandFlag, READ_TIMEOUT_HINT, readTimeoutValue, toKebab } from "./flags.ts";
import { containsControlChar, parseCursorFlag, parseFieldsFlag, parseMaxItemsFlag } from "./shaping.ts";
import { suggestClosest } from "./suggest.ts";

export { suggestClosest };

export interface GlobalCliFlags {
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
  readonly out?: string;
  readonly idempotencyKey?: string;
  readonly fields?: readonly string[];
  readonly maxItems?: number;
  readonly readTimeoutMs?: number;
  readonly cursor?: number;
  readonly cursorRaw?: string;
  readonly rest: readonly string[];
}

/** Thrown when CLI flags or arguments violate syntax or schema constraints. */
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

function toCamel(flag: string): string {
  return flag.replace(/-([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

/** Extracts global `pol` CLI options and returns remaining positional/command tokens. */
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
  let out: string | undefined;
  let idempotencyKey: string | undefined;
  let fields: readonly string[] | undefined;
  let maxItems: number | undefined;
  let readTimeoutMs: number | undefined;
  let cursor: number | undefined;
  let cursorRaw: string | undefined;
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
    if (token.startsWith("--dry-run=")) throw new CliUsageError("Use --dry-run for a preview, or --arg-dry-run for a plugin option.");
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
      if (next === undefined || next.startsWith("--")) throw new CliUsageError(`${name} requires a value`);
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
    if (token === "--out") {
      const val = rejectControlChars("--out", takeVal("--out")).trim();
      if (val === "") throw new CliUsageError("--out requires a non-empty path");
      out = val;
      continue;
    }
    if (token.startsWith("--out=")) {
      const val = rejectControlChars("--out", token.slice("--out=".length)).trim();
      if (val === "") throw new CliUsageError("--out requires a non-empty path");
      out = val;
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
    if (token === "--read-timeout-ms" || token.startsWith("--read-timeout-ms=")) {
      const raw = token === "--read-timeout-ms" ? takeVal(token) : token.slice("--read-timeout-ms=".length);
      readTimeoutMs = readTimeoutValue(raw);
      if (readTimeoutMs === undefined) throw new CliUsageError(`--read-timeout-ms ${READ_TIMEOUT_HINT}`);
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
    if (token === "--cursor") {
      const raw = rejectControlChars("--cursor", takeVal("--cursor"));
      if (raw.trim() === "") throw new CliUsageError("--cursor requires a non-empty value");
      cursorRaw = raw;
      try {
        cursor = parseCursorFlag(raw);
      } catch {
        cursor = undefined;
      }
      continue;
    }
    if (token.startsWith("--cursor=")) {
      const raw = rejectControlChars("--cursor", token.slice("--cursor=".length));
      if (raw.trim() === "") throw new CliUsageError("--cursor requires a non-empty value");
      cursorRaw = raw;
      try {
        cursor = parseCursorFlag(raw);
      } catch {
        cursor = undefined;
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
    ...(out !== undefined ? { out } : {}),
    ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(maxItems !== undefined ? { maxItems } : {}),
    ...(readTimeoutMs !== undefined ? { readTimeoutMs } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    ...(cursorRaw !== undefined ? { cursorRaw } : {}),
    rest,
  };
}

export function readRegularFileBytes(fieldName: string, filePath: string): Uint8Array {
  const cleanPath = rejectControlChars(`--${fieldName}`, filePath);
  const st = lstatSync(cleanPath, { throwIfNoEntry: false });
  if (!st) {
    throw new CliUsageError(`--${fieldName} file not found: "${cleanPath}"`);
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new CliUsageError(`--${fieldName} requires a regular file (not a symlink or directory): "${cleanPath}"`);
  }
  return new Uint8Array(readFileSync(cleanPath));
}

function isScalarField(desc: FieldDescription | undefined): desc is FieldDescription {
  return desc !== undefined && (desc.type === "string" || desc.type === "integer" || desc.type === "boolean" || desc.type === "bytes");
}

function booleanLiteral(raw: string | undefined): boolean | undefined {
  const lower = raw?.trim().toLowerCase();
  if (lower === "true" || lower === "1" || lower === "yes") return true;
  if (lower === "false" || lower === "0" || lower === "no") return false;
  return undefined;
}

function coerceScalar(fieldName: string, desc: FieldDescription, raw: string): unknown {
  switch (desc.type) {
    case "boolean": {
      const parsed = booleanLiteral(raw);
      if (parsed !== undefined) return parsed;
      throw new CliUsageError(`--${fieldName} expects a boolean (true/false)`);
    }
    case "integer": {
      const parsed = Number.parseInt(raw, 10);
      if (!Number.isFinite(parsed) || String(parsed) !== raw.trim()) {
        throw new CliUsageError(`--${fieldName} expects an integer`);
      }
      return parsed;
    }
    case "string": {
      if (fieldName === "code" && raw.startsWith("@") && raw.length > 1) {
        const candidatePath = raw.slice(1);
        if (!containsControlChar(candidatePath)) {
          const st = lstatSync(candidatePath, { throwIfNoEntry: false });
          if (st) {
            if (st.isSymbolicLink() || !st.isFile()) {
              throw new CliUsageError(`--code requires a regular file (not a symlink or directory): "${candidatePath}"`);
            }
            return coerceJsonField(fieldName, desc, readFileSync(candidatePath, "utf8"));
          }
        }
      }
      return coerceJsonField(fieldName, desc, raw);
    }
    case "bytes": {
      if (raw.startsWith("@") && raw.length > 1) {
        return readRegularFileBytes(fieldName, raw.slice(1));
      }
      try {
        return base64urlDecode(raw);
      } catch {
        throw new CliUsageError(`--${fieldName} expects valid base64url bytes or @<filepath>`);
      }
    }
    case "list": {
      if (raw.trimStart().startsWith("[")) {
        const parsed: unknown = JSON.parse(raw);
        if (!Array.isArray(parsed)) throw new CliUsageError(`--${fieldName} expects a JSON array`);
        return coerceJsonField(fieldName, desc, parsed);
      }
      const items = raw === "" ? [] : raw.split(",");
      return coerceJsonField(fieldName, desc, items);
    }
    case "any": {
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    }
    case "map": {
      const parsed: unknown = JSON.parse(raw);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        throw new CliUsageError(`--${fieldName} expects a JSON object`);
      }
      return coerceJsonField(fieldName, desc, parsed);
    }
    default:
      return raw;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isFieldDescription(value: unknown): value is FieldDescription {
  return isRecord(value) && typeof value.type === "string";
}

function stringChoices(field: FieldDescription): readonly string[] | undefined {
  const values = field.enum;
  if (field.type === "string" && Array.isArray(values) && values.length > 0 && values.every((v) => typeof v === "string")) return values;
  return undefined;
}

function projectChoices(field: unknown, schema: unknown): void {
  if (!isFieldDescription(field) || !isRecord(schema)) return;
  const choices = stringChoices(field);
  if (choices) schema.enum = [...choices];
  if (field.type === "list") projectChoices(field.items, schema.items);
  if (field.type === "map" && isRecord(field.fields) && isRecord(schema.properties)) {
    for (const [name, child] of Object.entries(field.fields)) projectChoices(child, schema.properties[name]);
  }
}

export function buildToolSchemas(app: string, commands: Readonly<Record<string, CommandMeta>>): CommandToolJsonSchema[] {
  const tools = commandToolsJsonSchema(app, commands);
  for (const tool of tools) {
    const command = commands[tool.name.slice(app.length + 1)];
    if (!command) continue;
    projectChoices(command.args, tool.inputSchema);
    projectChoices(command.ret, tool.outputSchema);
  }
  return tools;
}

function checkInputKeys(input: Readonly<Record<string, unknown>>, fields: object, prefix = ""): void {
  for (const key of Object.keys(input)) {
    if (Object.hasOwn(fields, key)) continue;
    const suggestion = suggestClosest(key, Object.keys(fields));
    const hint = suggestion ? `. Did you mean "${prefix}${suggestion}"?` : "";
    throw new CliUsageError(`Unknown input field "${prefix}${key}"${hint}`);
  }
}

function coerceJsonField(fieldName: string, desc: FieldDescription, value: unknown): unknown {
  if (value === undefined || value === null) return value;
  if (typeof value === "string") {
    const choices = stringChoices(desc);
    if (choices && !choices.includes(value)) {
      throw new CliUsageError(`Field "${fieldName}" expects one of ${choices.map((item) => JSON.stringify(item)).join(", ")}`);
    }
  }
  if (desc.type === "bytes") {
    if (value instanceof Uint8Array) return value;
    const encoded = isRecord(value) && Object.keys(value).length === 1 && Object.hasOwn(value, "$bytes") ? value.$bytes : value;
    if (typeof encoded === "string") {
      try {
        return base64urlDecode(encoded);
      } catch {
        throw new CliUsageError(`Field "${fieldName}" expects valid base64url bytes`);
      }
    }
    throw new CliUsageError(`Field "${fieldName}" expects base64url bytes or an object with a single "$bytes" string`);
  }
  if (desc.type === "list" && isFieldDescription(desc.items) && Array.isArray(value)) {
    const itemDesc = desc.items;
    return value.map((item, idx) => coerceJsonField(`${fieldName}[${idx}]`, itemDesc, item));
  }
  if (desc.type === "map" && isRecord(desc.fields) && isRecord(value) && !(value instanceof Uint8Array)) {
    checkInputKeys(value, desc.fields, `${fieldName}.`);
    const out: Record<string, unknown> = { ...value };
    for (const [subKey, subDesc] of Object.entries(desc.fields)) {
      if (isFieldDescription(subDesc) && Object.hasOwn(out, subKey) && out[subKey] !== undefined) {
        out[subKey] = coerceJsonField(`${fieldName}.${subKey}`, subDesc, out[subKey]);
      }
    }
    return out;
  }
  return value;
}

/** Coerces base64url `bytes` fields in a parsed JSON input object matching `schema`. */
export function coerceJsonInput(input: Readonly<Record<string, unknown>>, schema: MapFieldDescription): Record<string, unknown> {
  const out: Record<string, unknown> = { ...input };
  const fields = schema.fields ?? {};
  checkInputKeys(input, fields);
  for (const [name, desc] of Object.entries(fields)) {
    if (Object.hasOwn(out, name) && out[name] !== undefined) {
      out[name] = coerceJsonField(name, desc, out[name]);
    }
  }
  return out;
}

/** Parses command-specific CLI flags and single-argument positionals against `schema`. */
export function parseCommandFlags(
  tokens: readonly string[],
  schema: MapFieldDescription,
  baseInput?: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = baseInput ? coerceJsonInput(baseInput, schema) : {};
  const fields = schema.fields ?? {};
  const lookup = new Map<string, { readonly name: string; readonly desc: FieldDescription }>();
  const kebabFlags: string[] = [];
  for (const [name, desc] of Object.entries(fields)) {
    const kebab = toKebab(name);
    lookup.set(name, { name, desc });
    if (!kebab.startsWith("arg-")) lookup.set(kebab, { name, desc });
    lookup.set(`arg-${kebab}`, { name, desc });
    kebabFlags.push(commandFlag(name).slice(2));
  }

  const positionals: string[] = [];
  const booleans = new Set<string>();
  function setBoolean(name: string, value: boolean) {
    if (booleans.has(name)) throw new CliUsageError(`Pass ${commandFlag(name)} only once`);
    booleans.add(name);
    out[name] = value;
  }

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
        if (booleanLiteral(tokens[i + 1]) !== undefined) throw new CliUsageError(`--${rawFlag} does not take a value`);
        setBoolean(entry.name, false);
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
      const literal = booleanLiteral(hasInline ? inlineVal : tokens[i + 1]);
      if (hasInline && literal === undefined) throw new CliUsageError(`--${rawFlag} expects a boolean (true/false)`);
      if (!hasInline && literal !== undefined) i++;
      setBoolean(entry.name, literal ?? true);
      continue;
    }

    let rawVal: string;
    if (hasInline) {
      rawVal = inlineVal ?? "";
    } else {
      const next = tokens[i + 1];
      if (next === undefined || next.startsWith("--")) throw new CliUsageError(`--${rawFlag} requires a value`);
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
      const requiredFlags = (req.length > 0 ? req : fieldNames).map(commandFlag);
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

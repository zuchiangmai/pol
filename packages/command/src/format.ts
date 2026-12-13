import type { ActionOutcome, CommandDescriptor, FieldDescription } from "@pol/contract/outcome";
import { commandFlag } from "./flags.ts";
import type { CreatedApproval } from "./resume.ts";
import { clean, fit, pad, width, wrap } from "./terminal.ts";
import type { AppSchemaEntry } from "./types.ts";

export { formatAppList, formatMainHelp } from "./catalog-format.ts";
export type { AppCatalogMeta, AppGroup, AppSchemaEntry, CommandCatalog } from "./types.ts";

const MAX_CELL_WIDTH = 56;
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const CID_BRAND = Symbol.for("pol.zu.cid");

function emptyResult(options?: HumanFormatOptions): string {
  const hint = clean(options?.returnDoc ?? "");
  if (!hint) return "(none)";
  const columns = terminalColumns(options);
  return ["(none)", ...(columns ? wrap(hint, columns) : [hint])].join("\n");
}

interface HumanFormatOptions {
  readonly truncate?: boolean;
  readonly columns?: number;
  readonly returnDoc?: string | undefined;
}

function isCidLike(value: unknown): value is { readonly bytes: Uint8Array; readonly toString: () => string } {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as {
    readonly [CID_BRAND]?: unknown;
    readonly bytes?: unknown;
    readonly toString?: unknown;
    readonly constructor?: { readonly name?: unknown };
  };
  if (candidate[CID_BRAND] !== true && candidate.constructor?.name !== "Cid") return false;
  return candidate.bytes instanceof Uint8Array && candidate.bytes.byteLength === 36 && typeof candidate.toString === "function";
}

function safeInlineJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item === "bigint") {
      return item >= MIN_SAFE_BIGINT && item <= MAX_SAFE_BIGINT ? Number(item) : item.toString();
    }
    if (item instanceof Uint8Array) {
      return `<bytes:${item.length}>`;
    }
    if (isCidLike(item)) {
      return item.toString();
    }
    return item;
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array) && !isCidLike(value);
}

function isRecordArray(value: readonly unknown[]): value is readonly Record<string, unknown>[] {
  return value.length > 0 && value.every(isRecord);
}

function formatScalarValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "-";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") return String(value);
  if (value instanceof Uint8Array) return `<bytes:${value.length}>`;
  if (isCidLike(value)) return value.toString();
  if (Array.isArray(value)) {
    if (value.length === 0) return "(none)";
    if (value.every((item) => item === null || typeof item !== "object")) {
      return value.map((item) => String(item)).join(", ");
    }
    return safeInlineJson(value);
  }
  if (isRecord(value)) {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (entries.length === 0) return "{}";
    if (entries.every(([, v]) => v === null || typeof v !== "object")) {
      return entries.map(([k, v]) => `${k}=${String(v)}`).join(" ");
    }
    return safeInlineJson(value);
  }
  return String(value);
}

function terminalColumns(options?: HumanFormatOptions): number | undefined {
  if (!(options?.truncate ?? process.stdout.isTTY)) return undefined;
  return Math.max(1, options?.columns ?? (process.stdout.columns || 100));
}

function terminalValue(key: string, value: unknown): string {
  if (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 100_000_000_000 &&
    value < 10_000_000_000_000 &&
    /^(start|end|at|from|until|.*At)$/.test(key)
  ) {
    const date = new Date(value);
    const two = (n: number) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
  }
  return formatScalarValue(value).replace(/data:image\/[^,\s"]+,[^\s"]*/gi, "(image)");
}

const preferred = ["title", "name", "text", "label", "start", "place", "status", "id", "key"];

function visibleColumns(keys: string[], widths: ReadonlyMap<string, number>, columns: number) {
  const priority = [...new Set([...preferred.filter((key) => widths.has(key)), ...keys])];
  const chosen = new Map<string, number>();
  let remaining = columns;
  for (const key of priority) {
    const target = /^(title|name|text|label)$/.test(key) ? 26 : key === "start" || key === "place" ? 16 : 10;
    const min = Math.min(widths.get(key) ?? 0, Math.max(target, width(key)));
    if (chosen.size && remaining < min + 2) continue;
    if (chosen.size) remaining -= 2;
    chosen.set(key, Math.min(min, remaining));
    remaining -= Math.min(min, remaining);
  }
  while (remaining > 0) {
    const before = remaining;
    for (const [key, size] of chosen) {
      if (remaining > 0 && size < (widths.get(key) ?? 0)) {
        chosen.set(key, size + 1);
        remaining--;
      }
    }
    if (before === remaining) break;
  }
  return chosen;
}

export function formatTable(rows: readonly Record<string, unknown>[], options?: HumanFormatOptions): string {
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  if (keys.length === 0) return "(none)";
  const columns = terminalColumns(options);
  const values = rows.map((row) =>
    keys.map((key) => {
      const value = columns === undefined ? formatScalarValue(row[key]) : terminalValue(key, row[key]);
      return value.replace(/\s+/g, " ").trim();
    }),
  );
  const widths = new Map(
    keys.map((key, index) => {
      let size = width(key.toUpperCase());
      for (const row of values) size = Math.max(size, width(row[index] ?? ""));
      return [key, columns === undefined ? size : Math.min(size, MAX_CELL_WIDTH)];
    }),
  );
  const total = [...widths.values()].reduce((n, size) => n + size + 2, -2);
  const visible = columns !== undefined && total > columns ? visibleColumns(keys, widths, columns) : widths;
  const layout = Array.from(visible, ([key, size]) => ({ index: keys.indexOf(key), size }));
  const render = (cells: string[]) =>
    layout
      .map(({ index, size }) => {
        const cell = cells[index] ?? "";
        return pad(columns === undefined ? cell : fit(cell, size), size);
      })
      .join("  ")
      .trimEnd();
  const lines = [render(keys.map((key) => key.toUpperCase())), ...values.map(render)];
  if (columns !== undefined && visible.size < keys.length) {
    lines.push(fit(`+${keys.length - visible.size} columns · --fields or --json for more`, columns));
  }
  return lines.join("\n");
}

function formatKeyValue(entries: readonly (readonly [string, unknown])[], options?: HumanFormatOptions): string {
  if (entries.length === 0) return "(none)";
  const columns = terminalColumns(options);
  const longest = entries.reduce((max, [key]) => Math.max(max, width(key)), 0);
  const size = columns === undefined ? longest : Math.min(longest, Math.floor(columns / 3));
  return entries
    .map(([key, value]) => {
      if (columns === undefined) return `${pad(key, size)}  ${formatScalarValue(value)}`;
      const prefix = `${pad(fit(key, size), size)}  `;
      const lines = wrap(terminalValue(key, value), Math.max(1, columns - size - 2));
      return prefix + lines.join(`\n${" ".repeat(size + 2)}`);
    })
    .join("\n");
}

/** Formats command return payloads into human-readable key-value blocks and tables. */
export function formatHumanData(data: unknown, options?: HumanFormatOptions): string {
  if (data === null || data === undefined) return "OK";
  if (typeof data !== "object") return String(data);
  if (data instanceof Uint8Array) return `<bytes:${data.length}>`;
  if (isCidLike(data)) return data.toString();
  if (Array.isArray(data)) {
    const items: readonly unknown[] = data;
    if (items.length === 0) return "(none)";
    if (isRecordArray(items)) return formatTable(items, options);
    return items.map((item) => formatScalarValue(item)).join("\n");
  }
  if (!isRecord(data)) return String(data);

  const defined = Object.entries(data).filter(([, value]) => value !== undefined);
  if (defined.length === 0) return emptyResult(options);

  const scalarEntries: [string, unknown][] = [];
  const tableSections: [string, readonly Record<string, unknown>[]][] = [];
  const emptyArrayKeys: string[] = [];

  for (const [key, value] of defined) {
    if (Array.isArray(value)) {
      if (value.length === 0) {
        emptyArrayKeys.push(key);
      } else if (isRecordArray(value)) {
        tableSections.push([key, value]);
      } else {
        scalarEntries.push([key, value]);
      }
    } else {
      scalarEntries.push([key, value]);
    }
  }

  if (scalarEntries.length === 0 && tableSections.length === 1 && emptyArrayKeys.length === 0) {
    const only = tableSections[0];
    return only ? formatTable(only[1], options) : "(none)";
  }
  if (scalarEntries.length === 0 && tableSections.length === 0 && emptyArrayKeys.length === 1) {
    return emptyResult(options);
  }

  const blocks: string[] = [];
  if (scalarEntries.length > 0) {
    blocks.push(formatKeyValue(scalarEntries, options));
  }
  for (const [key, rows] of tableSections) {
    blocks.push(`${key} (${rows.length}):\n${formatTable(rows, options)}`);
  }
  for (const key of emptyArrayKeys) {
    blocks.push(`${key}:\n(none)`);
  }
  return blocks.join("\n\n");
}

const commandReference =
  /(^|\b(?:run|try|retry|retrying|via|use|with|check|start|restart|calling|running|from|by|in|or|to)\s+)(["']?)([a-z][\w-]*)\.([a-z][a-z0-9-]*)\2(?=$|[\s,;:!?)]|\.(?:$|\s))/gi;

export function cliNextStep(text: string, app: string, commands: Readonly<Record<string, unknown>>): string {
  return text.replace(commandReference, (match: string, prefix: string, quote: string, owner: string, command: string) =>
    owner === app && Object.hasOwn(commands, command) ? `${prefix}${quote}pol ${owner} ${command}${quote}` : match,
  );
}

/** Formats a failed command outcome or pending approval token into human-readable text. */
export function formatHumanError(outcome: Extract<ActionOutcome<unknown>, { readonly ok: false }>, approval?: CreatedApproval): string {
  const lines: string[] = [];
  if (outcome.error.code === "needs_approval" && approval) {
    lines.push(`Approval required: ${approval.app}.${approval.command}`);
    if (approval.prompt) {
      lines.push(approval.prompt.title);
      for (const [label, value] of approval.prompt.rows) {
        lines.push(`  ${label}: ${value}`);
      }
    }
    lines.push(`Token: ${approval.token}`);
    lines.push(`Next: pol resume ${approval.token}`);
    return lines.join("\n");
  }
  lines.push(`Error (${outcome.error.code}): ${outcome.error.messageKey}`);
  if (outcome.error.nextStep) {
    lines.push(`Next: ${outcome.error.nextStep}`);
  }
  return lines.join("\n");
}

export function formatDryRunHuman(data: {
  readonly app: string;
  readonly command: string;
  readonly effect: string;
  readonly confirm: boolean;
  readonly args: Record<string, unknown>;
}): string {
  return formatKeyValue([
    ["dry-run", `${data.app}.${data.command}`],
    ["effect", data.effect],
    ["confirm", data.confirm],
    ["args", Object.keys(data.args).length > 0 ? safeInlineJson(data.args) : "{}"],
  ]);
}

export function formatAppHelp(entry: AppSchemaEntry): string {
  const names = Object.keys(entry.commands);
  const width = names.reduce((max, name) => Math.max(max, name.length), 0);
  const rows = names.map((name) => {
    const spec = entry.commands[name];
    if (!spec) return `  ${name}`;
    const tag = spec.confirm ? `${spec.effect}, confirm` : spec.effect;
    return `  ${name.padEnd(width)}  [${tag.padEnd(14)}]  ${spec.doc}`;
  });
  return [
    `${entry.app} — ${entry.title}: ${entry.summary}`,
    "",
    `Usage: pol ${entry.app} <command> [options]`,
    "",
    "Commands:",
    ...(rows.length > 0 ? rows : ["  (none)"]),
    "",
    `Run "pol ${entry.app} <command> --help" for command options.`,
  ].join("\n");
}

function fieldValueHint(desc: FieldDescription): string {
  if (Array.isArray(desc.enum) && desc.enum.length > 0) {
    return `<${desc.enum.map((v) => String(v)).join("|")}>`;
  }
  switch (desc.type) {
    case "boolean":
      return "[boolean]";
    case "integer":
      return "<integer>";
    case "bytes":
      return "<base64url|@file>";
    case "list":
      return "<items>";
    case "map":
    case "any":
      return "<json>";
    default:
      return "<string>";
  }
}

function exampleValue(field: unknown, name: string): unknown {
  if (!isRecord(field)) return "example";
  if (Array.isArray(field.enum) && field.enum.length > 0) return field.enum[0];
  switch (field.type) {
    case "integer":
      return name === "start" || name === "end" ? 1900000000000 : 1;
    case "boolean":
      return false;
    case "bytes":
      return { $bytes: "AQID" };
    case "list":
      return [];
    case "map": {
      const result: Record<string, unknown> = {};
      if (Array.isArray(field.req) && isRecord(field.fields)) {
        for (const key of field.req) {
          if (typeof key !== "string") continue;
          result[key] = exampleValue(field.fields[key], key);
        }
      }
      return result;
    }
    case "any":
      return 1;
    default:
      return name === "text" || name === "title" ? "Hello" : "example";
  }
}

function commandExamples(app: string, cmd: string, descriptor: CommandDescriptor): string[] {
  const input = Object.fromEntries(
    (descriptor.args.req ?? []).map((key) => {
      const field = descriptor.args.fields?.[key];
      return [key, field ? exampleValue(field, key) : "example"];
    }),
  );
  const json = JSON.stringify(input).replaceAll("'", "'\\''");
  const base = `pol ${app} ${cmd}`;
  const sample = Object.keys(input).length > 0 ? ` --input '${json}'` : "";
  return ["Examples:", `  ${base}${sample} --local --dry-run --json`, `  pol ${app} --schema`];
}

export function formatCommandHelp(
  entry: AppSchemaEntry,
  cmdName: string,
  descriptor: CommandDescriptor,
  options?: { compact?: boolean },
): string {
  const fields = descriptor.args.fields ?? {};
  const required = new Set(descriptor.args.req ?? []);
  const optionEntries = Object.entries(fields).map(([name, desc]) => {
    const flag = `${commandFlag(name)} ${fieldValueHint(desc)}`;
    const notes: string[] = [];
    if (required.has(name)) notes.push("required");
    if (entry.app === "identity" && cmdName === "create" && name === "submitPlc") {
      notes.push("defaults to false with --local");
    }
    const suffix = notes.length > 0 ? ` (${notes.join(", ")})` : "";
    const doc = typeof desc.doc === "string" && desc.doc !== "" ? desc.doc : "";
    return { flag, text: `${doc}${suffix}`.trim() };
  });
  const width = optionEntries.reduce((max, item) => Math.max(max, item.flag.length), 0);
  const optionRows =
    optionEntries.length > 0
      ? optionEntries.map((item) => (item.text ? `  ${item.flag.padEnd(width)}  ${item.text}` : `  ${item.flag}`))
      : ["  (none)"];
  const effectLabel = descriptor.confirm ? `${descriptor.effect} (requires confirmation)` : descriptor.effect;
  const lines = [
    ...(options?.compact ? [] : [`${entry.app} ${cmdName} — ${descriptor.doc}`, ""]),
    `Effect: ${effectLabel}`,
    `Usage: pol ${entry.app} ${cmdName} [options]`,
    "",
    "Options:",
    ...optionRows,
  ];
  if (!options?.compact) {
    lines.push(
      "",
      ...commandExamples(entry.app, cmdName, descriptor),
      "",
      "Global Options:",
      "  --local  --daemon  --json  --yes  --help  --out <path>  --pass <token>",
      "  --dir <path>  --city <did-or-url>  --input <json|->",
      "  --fields <a,b>  --max-items <n>  --cursor <token|offset>",
      "  --read-timeout-ms <ms>  Wait for city data before returning a partial read",
      "  --dry-run checks arguments and a supplied pass. Access is checked at execution.",
    );
    if (descriptor.effect === "write") lines.push("  --idempotency-key <key>  Deduplicate write retries");
    if (fields.cursor) lines.push("  With --max-items, use --arg-cursor for a numeric page token.");
    if (Object.keys(fields).some((key) => commandFlag(key).startsWith("--arg-"))) {
      lines.push("  --arg- options set plugin inputs separately from global options.");
    }
  }
  const errs = descriptor.errs ? Object.entries(descriptor.errs) : [];
  if (errs.length > 0) {
    const errWidth = errs.reduce((max, [code]) => Math.max(max, code.length), 0);
    lines.push("", "Errors:", ...errs.map(([code, msg]) => `  ${code.padEnd(errWidth)}  ${msg}`));
  }
  return lines.join("\n");
}

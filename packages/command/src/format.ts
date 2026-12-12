import type { ActionOutcome, CommandDescriptor, FieldDescription } from "@pol/contract/outcome";
import type { CreatedApproval } from "./resume.ts";
import type { AppCatalogMeta, AppSchemaEntry } from "./types.ts";

export type { AppCatalogMeta, AppGroup, AppSchemaEntry, CommandCatalog } from "./types.ts";

const MAX_CELL_WIDTH = 56;
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER);
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

const CID_BRAND = Symbol.for("pol.zu.cid");

interface HumanFormatOptions {
  readonly truncate?: boolean;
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

function toKebab(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array) && !isCidLike(value);
}

function isRecordArray(value: readonly unknown[]): value is readonly Record<string, unknown>[] {
  return value.length > 0 && value.every(isRecord);
}

function truncateCell(raw: string, truncate = true, max: number = MAX_CELL_WIDTH): string {
  const single = raw.replace(/\s+/g, " ").trim();
  if (!truncate || single.length <= max) return single;
  return `${single.slice(0, max - 1)}…`;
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

/** Renders an array of plain records as a fixed-width aligned plain-text table. */
export function formatTable(rows: readonly Record<string, unknown>[], options?: HumanFormatOptions): string {
  if (rows.length === 0) return "(none)";
  const columns: string[] = [];
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  if (columns.length === 0) return "(none)";
  const truncate = options?.truncate ?? Boolean(process.stdout.isTTY);
  const header = columns.map((col) => col.toUpperCase());
  const matrix = rows.map((row) => columns.map((col) => truncateCell(formatScalarValue(row[col]), truncate)));
  const widths = columns.map((_, idx) => {
    let w = header[idx]?.length ?? 0;
    for (const line of matrix) {
      const len = line[idx]?.length ?? 0;
      if (len > w) w = len;
    }
    return w;
  });
  const renderRow = (cells: readonly string[]): string =>
    cells
      .map((cell, idx) => (idx === cells.length - 1 ? cell : cell.padEnd(widths[idx] ?? 0)))
      .join("  ")
      .trimEnd();
  return [renderRow(header), ...matrix.map(renderRow)].join("\n");
}

function formatKeyValue(entries: readonly (readonly [string, unknown])[]): string {
  if (entries.length === 0) return "(none)";
  const width = entries.reduce((max, [key]) => Math.max(max, key.length), 0);
  return entries.map(([key, value]) => `${key.padEnd(width)}  ${formatScalarValue(value)}`).join("\n");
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
  if (defined.length === 0) return "(none)";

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
    return "(none)";
  }

  const blocks: string[] = [];
  if (scalarEntries.length > 0) {
    blocks.push(formatKeyValue(scalarEntries));
  }
  for (const [key, rows] of tableSections) {
    blocks.push(`${key} (${rows.length}):\n${formatTable(rows, options)}`);
  }
  for (const key of emptyArrayKeys) {
    blocks.push(`${key}:\n(none)`);
  }
  return blocks.join("\n\n");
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

function formatAppRows(apps: readonly AppCatalogMeta[]): string {
  const width = apps.reduce((max, entry) => Math.max(max, entry.app.length), 0);
  return apps.map((entry) => `  ${entry.app.padEnd(width)}  ${entry.summary}`).join("\n");
}

/** Renders the app catalog for `pol --list` in plain text or JSON. */
export function formatAppList(apps: readonly AppCatalogMeta[], jsonMode: boolean): string {
  if (jsonMode) {
    return JSON.stringify({ apps });
  }
  const system = apps.filter((entry) => entry.group === "system");
  const market = apps.filter((entry) => entry.group === "market");
  return [`System Apps (${system.length}):`, formatAppRows(system), "", `Market Apps (${market.length}):`, formatAppRows(market)].join(
    "\n",
  );
}

/** Renders top-level `pol --help` text with global options and available apps. */
export function formatMainHelp(apps: readonly AppCatalogMeta[]): string {
  return [
    "Pol — local-first city platform CLI",
    "",
    "Usage:",
    "  pol <app> <command> [options]",
    "  pol tui [--city <did-or-url>] [--dir <path>] [--local | --no-local]",
    "  pol <app> --help",
    "  pol <app> <command> --help",
    "  pol --list [--json]",
    "  pol --version [--json]",
    "  pol [<app>] --schema",
    "  pol config <set|get|list|unset> [key] [value] [--dir <path>] [--json]",
    "  pol resume <token> [--dir <path>] [--json]",
    "  pol mcp [--dir <path>] [--city <did-or-url>] [--local | --no-local] [--pass <token-or-file>] [--apps <a,b,c>] [--compact]",
    "  pol svc <list|schema|call> --host <url> [options]",
    "  pol host <status|backup|verify|restore|copy|push> [options]",
    "  pol pass <grant|list|revoke|inspect> [options]",
    "  pol daemon <start|status|stop> [--dir <path>] [--city <did-or-url>] [--local] [--json]",
    "  pol plugin <init|build|check> [options]",
    "  pol completion <bash|zsh|fish>",
    "  pol host-agent <start|get|watch|approve|say|stop|list> --host <url> [options]",
    "  pol --profile <host|dev|device|page|health|cli|mcp|daemon> [--patch <layer.json>]... [--dump]",
    "",
    "Global Options:",
    "  --local                  Run offline using local device storage only",
    "  --daemon                 Route execution through a warm local daemon if running",
    "  --json                   Output strict machine-readable JSON",
    "  --dry-run                Validate arguments and permissions without running",
    "  --fields <a,b,c>         Project output to selected field paths",
    "  --max-items <n>          Cap output arrays to at most n items",
    "  --cursor <offset>        Start output array slicing at 0-based offset",
    "  --dir <path>             Override local data directory",
    "  --city <did-or-url>      Select target city DID or host URL",
    "  --pass <token-or-file>   Scope execution with a cap/grant pass",
    "  --input <json|->         Read command input object from JSON or stdin",
    "  --out <path>             Write binary or formatted output payload to a file",
    "  --idempotency-key <key>  Deduplicate write retries across invocations",
    "  --yes                    Approve confirmation prompts non-interactively",
    "  --list                   List all available apps",
    "  --schema                 Emit machine-readable command schemas",
    "  -V, --version            Show CLI version",
    "  -h, --help               Show help",
    "",
    formatAppList(apps, false),
  ].join("\n");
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
      return "<json>";
    default:
      return "<string>";
  }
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
    const flag = `--${toKebab(name)} ${fieldValueHint(desc)}`;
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
  if (!options?.compact)
    lines.push(
      "",
      "Global Options:",
      descriptor.effect === "read"
        ? "  --local  --daemon  --json  --dry-run  --fields <a,b>  --max-items <n>  --cursor <offset>  --dir <path>  --city <url>  --pass <token>  --input <json|->  --out <path>  --yes  --help"
        : "  --local  --daemon  --json  --dry-run  --fields <a,b>  --max-items <n>  --cursor <offset>  --dir <path>  --city <url>  --pass <token>  --input <json|->  --out <path>  --idempotency-key <key>  --yes  --help",
    );
  const errs = descriptor.errs ? Object.entries(descriptor.errs) : [];
  if (errs.length > 0) {
    const errWidth = errs.reduce((max, [code]) => Math.max(max, code.length), 0);
    lines.push("", "Errors:", ...errs.map(([code, msg]) => `  ${code.padEnd(errWidth)}  ${msg}`));
  }
  return lines.join("\n");
}

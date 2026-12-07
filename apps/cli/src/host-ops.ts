import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { formatHumanData } from "./format.ts";
import { containsControlChar } from "./shaping.ts";

export interface HostCliIo {
  readonly stdout: (line: string) => void;
  readonly stderr: (line: string) => void;
}

export interface HostStatus {
  readonly dir: string;
  readonly dbExists: boolean;
  readonly cityKeyExists: boolean;
  readonly cityDid?: string;
  readonly tables: readonly string[];
  readonly actors: number;
  readonly records: number;
  readonly blobs: number;
}

const DEFAULT_IO: HostCliIo = {
  stdout: (line) => process.stdout.write(`${line}\n`),
  stderr: (line) => process.stderr.write(`${line}\n`),
};

const HOST_USAGE = `Usage:
  pol host status --dir <data-dir> [--json]

Inspect a Pol host data directory read-only without booting the server.`;

const HOST_STATUS_USAGE = `Usage: pol host status --dir <data-dir> [--json]

Inspect host.sqlite, city.json (DID only, never secrets), and blob counts read-only.`;

function emitError(code: string, messageKey: string, nextStep: string, jsonMode: boolean, io: HostCliIo, exitCode: number): number {
  if (jsonMode) {
    io.stdout(
      JSON.stringify({
        ok: false,
        error: {
          code,
          retryable: false,
          messageKey,
          nextStep,
        },
      }),
    );
  } else {
    io.stderr(`pol host: ${messageKey}`);
    if (nextStep !== "") io.stderr(`Next: ${nextStep}`);
  }
  return exitCode;
}

function readPublicCityDid(cityKeyPath: string): string | undefined {
  const st = lstatSync(cityKeyPath, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(cityKeyPath, "utf8")) as { did?: unknown };
    return typeof parsed.did === "string" && parsed.did.trim() !== "" ? parsed.did.trim() : undefined;
  } catch {
    return undefined;
  }
}

function countBlobs(blobsDir: string): number {
  const rootStat = lstatSync(blobsDir, { throwIfNoEntry: false });
  if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) return 0;
  let total = 0;
  for (const entry of readdirSync(blobsDir)) {
    if (entry === "tmp") continue;
    const full = join(blobsDir, entry);
    const st = lstatSync(full, { throwIfNoEntry: false });
    if (!st || st.isSymbolicLink()) continue;
    if (st.isFile()) {
      total += 1;
      continue;
    }
    if (st.isDirectory()) {
      for (const child of readdirSync(full)) {
        const childStat = lstatSync(join(full, child), { throwIfNoEntry: false });
        if (childStat && !childStat.isSymbolicLink() && childStat.isFile()) {
          total += 1;
        }
      }
    }
  }
  return total;
}

function safeScalarCount(db: DatabaseSync, sql: string): number {
  try {
    const row = db.prepare(sql).get() as { n?: unknown } | undefined;
    const num = Number(row?.n ?? 0);
    return Number.isFinite(num) ? num : 0;
  } catch {
    return 0;
  }
}

function tableHasColumn(db: DatabaseSync, table: string, column: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info("${table}")`).all() as { name?: unknown }[];
    return rows.some((row) => row.name === column);
  } catch {
    return false;
  }
}

export function inspectHostDataDir(rawDir: string): HostStatus {
  const dir = resolve(rawDir);
  const dbPath = join(dir, "host.sqlite");
  const cityKeyPath = join(dir, "city.json");
  const dbExists = existsSync(dbPath);
  const cityKeyExists = existsSync(cityKeyPath);
  const cityDid = cityKeyExists ? readPublicCityDid(cityKeyPath) : undefined;
  const blobs = countBlobs(join(dir, "blobs"));

  let tables: string[] = [];
  let actors = 0;
  let records = 0;

  if (dbExists) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {
        name?: unknown;
      }[];
      tables = rows.map((row) => String(row.name ?? "")).filter((name) => name !== "");
      const tableSet = new Set(tables);

      if (tableSet.has("heads")) {
        records = safeScalarCount(db, 'SELECT COUNT(*) AS n FROM "heads"');
        if (tableHasColumn(db, "heads", "by_did")) {
          actors = safeScalarCount(db, 'SELECT COUNT(DISTINCT by_did) AS n FROM "heads"');
        }
      } else if (tableSet.has("records")) {
        records = safeScalarCount(db, 'SELECT COUNT(*) AS n FROM "records"');
        if (tableHasColumn(db, "records", "by_did")) {
          actors = safeScalarCount(db, 'SELECT COUNT(DISTINCT by_did) AS n FROM "records"');
        }
      }

      if (actors === 0 && tableSet.has("actors")) {
        actors = safeScalarCount(db, 'SELECT COUNT(*) AS n FROM "actors"');
      }
    } finally {
      db.close();
    }
  }

  return {
    dir,
    dbExists,
    cityKeyExists,
    ...(cityDid !== undefined ? { cityDid } : {}),
    tables,
    actors,
    records,
    blobs,
  };
}

export async function runHostCli(argv: readonly string[], io: HostCliIo = DEFAULT_IO): Promise<number> {
  const [sub, ...rest] = argv;
  const jsonHint = argv.includes("--json");

  if (!sub) {
    if (jsonHint) {
      return emitError("invalid", "Missing host subcommand.", 'Run "pol host --help" for usage.', true, io, 2);
    }
    io.stderr(HOST_USAGE);
    return 2;
  }

  if (sub === "--help" || sub === "-h") {
    io.stdout(HOST_USAGE);
    return 0;
  }

  if (sub !== "status") {
    if (rest.includes("--help") || rest.includes("-h")) {
      return emitError("invalid", `Unknown host subcommand "${sub}".`, 'Run "pol host --help" for usage.', jsonHint, io, 2);
    }
    return emitError("invalid", `Unknown host subcommand "${sub}".`, 'Run "pol host --help" for usage.', jsonHint, io, 2);
  }

  if (rest.includes("--help") || rest.includes("-h")) {
    io.stdout(HOST_STATUS_USAGE);
    return 0;
  }

  try {
    const { values, positionals } = parseArgs({
      args: [...rest],
      allowPositionals: true,
      options: {
        dir: { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
      strict: true,
    });

    const jsonMode = values.json === true;
    if (values.help === true) {
      io.stdout(HOST_STATUS_USAGE);
      return 0;
    }

    if (positionals.length > 0) {
      return emitError(
        "invalid",
        `Unexpected argument "${positionals[0] ?? ""}".`,
        'Run "pol host status --help" for usage.',
        jsonMode,
        io,
        2,
      );
    }

    if (!values.dir || values.dir.trim() === "") {
      return emitError("invalid", "--dir <data-dir> is required.", 'Run "pol host status --help" for usage.', jsonMode, io, 2);
    }
    if (containsControlChar(values.dir)) {
      return emitError("invalid", "--dir contains invalid control characters.", "Pass a valid data directory path.", jsonMode, io, 2);
    }

    const resolvedDir = resolve(values.dir);
    const dirStat = lstatSync(resolvedDir, { throwIfNoEntry: false });
    if (!dirStat?.isDirectory()) {
      return emitError(
        "not_found",
        `Host data directory does not exist: ${resolvedDir}`,
        "Pass an existing Pol host data directory to --dir.",
        jsonMode,
        io,
        1,
      );
    }

    const status = inspectHostDataDir(resolvedDir);
    if (jsonMode) {
      io.stdout(JSON.stringify({ ok: true, data: status }));
      return 0;
    }
    io.stdout(formatHumanData(status));
    return 0;
  } catch (err) {
    const errCode = err !== null && typeof err === "object" && "code" in err ? String((err as { code?: unknown }).code) : "";
    const isParseErr = errCode.startsWith("ERR_PARSE_ARGS_");
    return emitError(
      isParseErr ? "invalid" : "unavailable",
      err instanceof Error ? err.message : String(err),
      isParseErr ? 'Run "pol host status --help" for usage.' : "Verify the host SQLite database is readable.",
      jsonHint,
      io,
      isParseErr ? 2 : 1,
    );
  }
}

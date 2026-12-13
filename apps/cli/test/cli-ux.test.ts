import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_CATALOG, loadAllAppSchemas } from "@pol/bundle-cli/catalog";
import { formatHumanData, formatHumanError, formatTable } from "@pol/command/format";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { isSqliteExperimentalWarning } from "../src/suppress-sqlite-warning.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const POL_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");

function runPol(
  args: readonly string[],
  envOverrides?: Readonly<Record<string, string>>,
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [POL_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: envOverrides ? { ...process.env, ...envOverrides } : process.env,
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

beforeAll(() => {
  if (!existsSync(POL_BIN)) {
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", "rolldown"), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
}, 60_000);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-ux-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("pol --help and pol --list expose all 32 non-health apps cleanly with exit 0", () => {
  expect(APP_CATALOG).toHaveLength(32);

  const help = runPol(["--help"]);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("System Apps (10):");
  expect(help.stdout).toContain("Market Apps (22):");
  expect(help.stdout).toContain("events");
  expect(help.stdout).toContain("bulletin");
  expect(help.stderr).not.toContain("ERR_PARSE_ARGS");

  const list = runPol(["--list"]);
  expect(list.status).toBe(0);
  expect(list.stdout).not.toContain("health");
  for (const meta of APP_CATALOG) {
    expect(list.stdout).toContain(meta.app);
  }

  const listJson = runPol(["--list", "--json"]);
  expect(listJson.status).toBe(0);
  const parsed = JSON.parse(listJson.stdout) as { apps: { app: string }[] };
  expect(parsed.apps).toHaveLength(32);
});

test("pol <app> --help and pol <app> <cmd> --help never execute commands or touch filesystem", () => {
  const nonexistentHome = join(dir, "missing-home");
  const nonexistentXdg = join(dir, "missing-xdg");
  const isolatedEnv = { HOME: nonexistentHome, XDG_DATA_HOME: nonexistentXdg };

  const bulletinHelp = runPol(["bulletin", "--help"], isolatedEnv);
  expect(bulletinHelp.status).toBe(0);
  expect(bulletinHelp.stdout).toContain("Usage: pol bulletin <command>");
  expect(bulletinHelp.stdout).toContain("list");
  expect(bulletinHelp.stdout).toContain("post");
  expect(bulletinHelp.stdout).toContain("takeDown");
  expect(existsSync(nonexistentHome)).toBe(false);
  expect(existsSync(nonexistentXdg)).toBe(false);

  const listHelp = runPol(["bulletin", "list", "--help"], isolatedEnv);
  expect(listHelp.status).toBe(0);
  expect(listHelp.stdout).toContain("bulletin list —");
  expect(listHelp.stdout).toContain("--limit <integer>");
  expect(listHelp.stdout).toContain("--include-archived [boolean]");
  expect(existsSync(nonexistentHome)).toBe(false);
  expect(existsSync(nonexistentXdg)).toBe(false);

  const eventsHelp = runPol(["events", "--help"], isolatedEnv);
  expect(eventsHelp.status).toBe(0);
  expect(eventsHelp.stdout).toContain("Usage: pol events <command>");
  expect(eventsHelp.stdout).toContain("create");
  expect(existsSync(nonexistentHome)).toBe(false);
  expect(existsSync(nonexistentXdg)).toBe(false);
});

test("unknown flags, unknown apps, unknown commands, and invalid args exit 2 with zero stack traces", () => {
  const bogusGlobal = runPol(["--bogus-flag"]);
  expect(bogusGlobal.status).toBe(2);
  expect(bogusGlobal.stderr).toContain("Unknown option");
  expect(bogusGlobal.stderr).not.toContain("node:internal");
  expect(bogusGlobal.stderr).not.toContain("at parseArgs");

  const bogusApp = runPol(["no-such-app", "list", "--local", "--dir", dir]);
  expect(bogusApp.status).toBe(2);
  expect(bogusApp.stderr).toContain('unknown app "no-such-app"');
  expect(bogusApp.stderr).toContain("Next:");
  expect(readdirSync(dir)).toEqual([]);

  const bogusCmd = runPol(["bulletin", "no-such-cmd", "--local", "--dir", dir]);
  expect(bogusCmd.status).toBe(2);
  expect(bogusCmd.stderr).toContain('unknown command "bulletin no-such-cmd"');
  expect(bogusCmd.stderr).toContain("Next:");
  expect(readdirSync(dir)).toEqual([]);

  const bogusCmdFlag = runPol(["bulletin", "list", "--not-a-flag", "--local", "--dir", dir]);
  expect(bogusCmdFlag.status).toBe(2);
  expect(bogusCmdFlag.stderr).toContain("unknown option --not-a-flag");
  expect(bogusCmdFlag.stderr).not.toContain("node:internal");
  expect(readdirSync(dir)).toEqual([]);

  const missingReq = runPol(["events", "create", "--local", "--json", "--dir", dir]);
  expect(missingReq.status).toBe(2);
  const missingPayload = JSON.parse(missingReq.stdout) as { ok: boolean; error: { code: string; nextStep: string } };
  expect(missingPayload.ok).toBe(false);
  expect(missingPayload.error.code).toBe("invalid");
  expect(missingPayload.error.nextStep).toContain("pol events create --help");
  expect(readdirSync(dir)).toEqual([]);
});

test("missing records suggest a CLI command for direct, JSON and resumed calls", () => {
  const flags = ["--dir", dir, "--local", "--no-daemon"];
  const run = (...args: string[]) => runPol([...args, ...flags]);
  expect(run("identity", "create", "--name", "example", "--json").status).toBe(0);
  for (const [app, command, field] of [
    ["events", "show", "--event"],
    ["spaces", "show", "--id"],
    ["notes", "remove", "--key"],
  ] as const) {
    const args = [app, command, field, "missing", "--yes"];
    const human = run(...args);
    expect(human.status).toBe(1);
    expect(human.stderr).toContain(`pol ${app} list`);
    const json = run(...args, "--json");
    expect(json.status).toBe(1);
    expect(json.stderr).toBe("");
    expect(JSON.parse(json.stdout)).toMatchObject({
      ok: false,
      error: { code: "not_found", nextStep: expect.stringContaining(`pol ${app} list`) },
    });
    expect(run(app, "list", "--json").status).toBe(0);
  }
  const pending = run("notes", "remove", "--key", "missing", "--json");
  const { approval, error } = JSON.parse(pending.stdout);
  expect(error.code).toBe("needs_approval");
  expect(error.nextStep).toContain("pol resume ");
  const resumed = runPol(["resume", approval.token, "--dir", dir, "--json"]);
  expect(resumed.status).toBe(1);
  expect(JSON.parse(resumed.stdout).error.nextStep).toContain("pol notes list");
}, 30000);

test("empty account reads explain how to sign in without changing JSON or filtered results", () => {
  const flags = ["--local", "--dir", dir, "--no-daemon"];
  for (const name of ["whoami", "accounts"]) {
    const args = ["identity", name, ...flags];
    const result = runPol(args);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("pol tui --city <url>");
    expect(result.stdout).toContain("Sign In");
    if (name === "whoami") expect(result.stdout).toContain("Accounts");
    const json = runPol([...args, "--json"]);
    expect(JSON.parse(json.stdout)).toEqual({ ok: true, data: name === "whoami" ? {} : { accounts: [] } });
  }
  const created = runPol(["identity", "create", "--name", "sample", "--json", ...flags]);
  expect(created.status).toBe(0);
  expect(runPol(["identity", "whoami", ...flags]).stdout).not.toContain("Sign In");
  expect(runPol(["identity", "whoami", "--fields", "missing", ...flags]).stdout).not.toContain("Sign In");
}, 30000);

test("identity create --local defaults submitPlc to false and standalone events create works without market/dist", () => {
  const created = runPol(["identity", "create", "--name", "Alice", "--local", "--json", "--dir", dir]);
  expect(created.status, created.stderr).toBe(0);
  const createdJson = JSON.parse(created.stdout) as { ok: boolean; data: { did: string; name: string; recoveryKey: string } };
  expect(createdJson.ok).toBe(true);
  expect(createdJson.data.did).toMatch(/^did:zu:/);
  expect(createdJson.data.name).toBe("alice");
  expect(createdJson.data.recoveryKey.length).toBeGreaterThan(0);

  const accountsHuman = runPol(["identity", "accounts", "--local", "--dir", dir]);
  expect(accountsHuman.status).toBe(0);
  expect(accountsHuman.stdout).toContain("DID");
  expect(accountsHuman.stdout).toContain("alice");
  expect(accountsHuman.stdout.trim().startsWith("{")).toBe(false);

  const cityDid = "did:zu:city00000000000000000001";
  const eventCreated = runPol([
    "events",
    "create",
    "--title",
    "Local Meetup",
    "--start",
    "1790000000000",
    "--local",
    "--json",
    "--dir",
    dir,
    "--city",
    cityDid,
  ]);
  expect(eventCreated.status, eventCreated.stderr).toBe(0);
  const evJson = JSON.parse(eventCreated.stdout) as { ok: boolean; data: { id: string; code: string; slug: string } };
  expect(evJson.ok).toBe(true);
  expect(evJson.data.slug).toContain("local-meetup");

  const bulletinHuman = runPol(["bulletin", "list", "--local", "--dir", dir]);
  expect(bulletinHuman.status).toBe(0);
  expect(bulletinHuman.stdout).toContain("notices:");
  expect(bulletinHuman.stdout).toContain("(none)");
  expect(bulletinHuman.stdout).not.toContain("本城");

  const demosHelp = runPol(["demos", "--help"]);
  expect(demosHelp.status).toBe(0);
  expect(demosHelp.stdout).toContain("Usage: pol demos <command> [options]");
  expect(demosHelp.stdout).toContain("status");
  expect(demosHelp.stdout).toContain("open");
  expect(demosHelp.stdout).not.toContain("--host <url>");

  const helpDemos = runPol(["--help", "demos"]);
  expect(helpDemos.status).toBe(0);
  expect(helpDemos.stdout).toContain("Usage: pol demos <command> [options]");

  const hostAgentHelp = runPol(["host-agent", "--help"]);
  expect(hostAgentHelp.status).toBe(0);
  expect(hostAgentHelp.stdout).toContain("pol host-agent start --host <url>");

  const helpHostAgent = runPol(["--help", "host-agent"]);
  expect(helpHostAgent.status).toBe(0);
  expect(helpHostAgent.stdout).toContain("pol host-agent start --host <url>");

  const demosSchema = runPol(["demos", "--schema"]);
  expect(demosSchema.status).toBe(0);
  const demosSchemaJson = JSON.parse(demosSchema.stdout) as { app: string; commands: Record<string, unknown> };
  expect(demosSchemaJson.app).toBe("demos");
  expect(Object.keys(demosSchemaJson.commands)).toContain("status");

  const hostAgentSchema = runPol(["host-agent", "--schema"]);
  expect(hostAgentSchema.status).toBe(0);
  const hostAgentSchemaJson = JSON.parse(hostAgentSchema.stdout) as { app: string; commands: Record<string, unknown> };
  expect(hostAgentSchemaJson.app).toBe("host-agent");
  expect(Object.keys(hostAgentSchemaJson.commands).sort()).toEqual(["approve", "get", "list", "say", "start", "stop", "watch"]);

  const demosStatus = runPol(["demos", "status", "--local", "--json", "--dir", dir]);
  expect(demosStatus.status, demosStatus.stderr).toBe(0);
  expect(JSON.parse(demosStatus.stdout)).toMatchObject({
    ok: true,
    data: { mode: "none", busy: false, totalTasks: 0 },
  });

  const demosListWithPolHost = runPol(["demos", "list", "--local", "--json", "--dir", dir], {
    POL_HOST: "https://remote.polis.example",
  });
  expect(demosListWithPolHost.status, demosListWithPolHost.stderr).toBe(0);
  expect(JSON.parse(demosListWithPolHost.stdout)).toEqual({
    ok: true,
    data: { total: 0, tasks: [] },
  });
}, 30_000);

test("vault rotateKey --local -> pol resume works end-to-end on built pol.mjs", () => {
  const created = runPol(["identity", "create", "--name", "Alice", "--local", "--json", "--dir", dir]);
  expect(created.status).toBe(0);

  const rotateHuman = runPol(["vault", "rotateKey", "--local", "--dir", dir]);
  expect(rotateHuman.status).toBe(1);
  expect(rotateHuman.stderr).toContain("Approval required: vault.rotateKey");
  expect(rotateHuman.stderr).toContain("Next: pol resume ");

  const rotateJson = runPol(["vault", "rotateKey", "--local", "--json", "--dir", dir]);
  expect(rotateJson.status).toBe(1);
  const parsed = JSON.parse(rotateJson.stdout) as {
    ok: boolean;
    error: { code: string };
    approval?: { token: string };
  };
  expect(parsed.ok).toBe(false);
  expect(parsed.error.code).toBe("needs_approval");
  expect(typeof parsed.approval?.token).toBe("string");

  const resumed = runPol(["resume", parsed.approval?.token ?? "", "--dir", dir, "--json"]);
  expect(resumed.status, resumed.stderr).toBe(0);
  const resumedJson = JSON.parse(resumed.stdout) as { ok: boolean; data: { currentKv: number; versions: number } };
  expect(resumedJson.ok).toBe(true);
  expect(resumedJson.data.currentKv).toBe(2);
}, 30_000);

test("notes write --idempotency-key deduplicates retries and rejects mismatched input across separate pol.mjs subprocesses", () => {
  const help = runPol(["notes", "write", "--help"]);
  expect(help.status).toBe(0);
  expect(help.stdout).toContain("--idempotency-key");

  const emptyKey = runPol(["notes", "write", "--text", "hi", "--local", "--idempotency-key", "   ", "--json", "--dir", dir]);
  expect(emptyKey.status).toBe(2);

  const created = runPol(["identity", "create", "--name", "Alice", "--local", "--json", "--dir", dir]);
  expect(created.status, created.stderr).toBe(0);

  const first = runPol(["notes", "write", "--text", "hi", "--local", "--idempotency-key", "k1", "--json", "--dir", dir]);
  expect(first.status, first.stderr).toBe(0);
  expect(JSON.parse(first.stdout)).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

  const replay = runPol(["notes", "write", "--text", "hi", "--local", "--idempotency-key", "k1", "--json", "--dir", dir]);
  expect(replay.status, replay.stderr).toBe(0);
  expect(JSON.parse(replay.stdout)).toEqual(JSON.parse(first.stdout));

  const conflict = runPol(["notes", "write", "--text", "different", "--local", "--idempotency-key", "k1", "--json", "--dir", dir]);
  expect(conflict.status).toBe(1);
  const conflictJson = JSON.parse(conflict.stdout) as { ok: boolean; error: { code: string } };
  expect(conflictJson.ok).toBe(false);
  expect(conflictJson.error.code).toBe("conflict");

  const listed = runPol(["notes", "list", "--local", "--json", "--dir", dir]);
  expect(listed.status, listed.stderr).toBe(0);
  const listedJson = JSON.parse(listed.stdout) as { ok: boolean; data: { notes: { text?: string }[] } };
  expect(listedJson.ok).toBe(true);
  expect(listedJson.data.notes).toHaveLength(1);
  expect(listedJson.data.notes[0]?.text).toBe("hi");
}, 30_000);

test("stateful CLI subprocess suppresses Node SQLite ExperimentalWarning while preserving other warnings", () => {
  const res = runPol(["notes", "list", "--local", "--json", "--dir", dir]);
  expect(res.status).toBe(0);
  expect(res.stderr).toBe("");
  expect(JSON.parse(res.stdout)).toEqual({ ok: true, data: { notes: [] } });

  expect(isSqliteExperimentalWarning("SQLite is an experimental feature and might change at any time", "ExperimentalWarning")).toBe(true);
  expect(isSqliteExperimentalWarning("SQLite is an experimental feature", { type: "ExperimentalWarning" })).toBe(true);
  const expErr = new Error("SQLite is an experimental feature");
  expErr.name = "ExperimentalWarning";
  expect(isSqliteExperimentalWarning(expErr)).toBe(true);

  expect(isSqliteExperimentalWarning("Fetch API is experimental", "ExperimentalWarning")).toBe(false);
  expect(isSqliteExperimentalWarning("SQLite option deprecated", "DeprecationWarning")).toBe(false);
  expect(isSqliteExperimentalWarning("Something went wrong", "Warning")).toBe(false);
});

test("SSOT catalog derives descriptors for all 32 plugins and human formatters render tables, kv, and errors cleanly", async () => {
  const schemas = await loadAllAppSchemas();
  expect(schemas).toHaveLength(32);
  for (const entry of schemas) {
    expect(Object.keys(entry.commands).length).toBeGreaterThan(0);
    expect(entry.tools.length).toBe(Object.keys(entry.commands).length);
  }

  expect(formatTable([])).toBe("(none)");
  expect(
    formatTable([
      { code: "abc", title: "Alpha" },
      { code: "def", title: "Beta" },
    ]),
  ).toBe(["CODE  TITLE", "abc   Alpha", "def   Beta"].join("\n"));

  expect(formatHumanData({ did: "did:zu:123", name: "alice" })).toBe(["did   did:zu:123", "name  alice"].join("\n"));
  expect(formatHumanData([])).toBe("(none)");
  expect(
    formatHumanError({
      ok: false,
      error: { code: "forbidden", retryable: false, messageKey: "Access denied.", nextStep: "Sign in first." },
    }),
  ).toBe(["Error (forbidden): Access denied.", "Next: Sign in first."].join("\n"));
});

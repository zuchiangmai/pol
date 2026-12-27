import { execFileSync, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { APP_CATALOG } from "@pol/bundle-cli/catalog";
import { runAgentCli } from "@pol/command/agent";
import { CliUsageError, extractGlobalFlags, parseCommandFlags, suggestClosest } from "@pol/command/args";
import { renderCompletion } from "@pol/command/completion";
import { readCliConfig, runConfigCli, setCliConfigValue, unsetCliConfigValue } from "@pol/command/config-store";
import { formatMainHelp } from "@pol/command/format";
import { runSvcCli } from "@pol/command/svc";
import { Services, svcCall, svcList } from "@pol/host";
import { NonceStore, service, type ValueMap } from "@pol/zu";
import { afterEach, beforeAll, beforeEach, expect, test } from "vitest";
import { runCommandCli } from "../src/command.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..", "..", "..");
const DIST_BIN = join(REPO_ROOT, "apps", "cli", "dist", "pol.mjs");
const WRAPPER_BIN = join(REPO_ROOT, "apps", "cli", "bin", "pol.mjs");

function isolatedEnv(rootDir: string, extra?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const base: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: join(rootDir, "home"),
    XDG_DATA_HOME: join(rootDir, "xdg"),
  };
  delete base.POL_CITY;
  delete base.POL_HOST;
  delete base.POL_DAEMON;
  delete base.POL_LOCAL;
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      if (v === undefined) delete base[k];
      else base[k] = v;
    }
  }
  return base;
}

function runPol(
  rootDir: string,
  args: readonly string[],
  envOverrides?: Readonly<Record<string, string | undefined>>,
): { readonly status: number | null; readonly stdout: string; readonly stderr: string } {
  const result = spawnSync(process.execPath, [WRAPPER_BIN, ...args], {
    cwd: REPO_ROOT,
    encoding: "utf8",
    env: isolatedEnv(rootDir, envOverrides),
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

beforeAll(() => {
  if (!existsSync(DIST_BIN)) {
    execFileSync(join(REPO_ROOT, "node_modules", ".bin", "rolldown"), ["-c", "apps/cli/rolldown.config.mjs"], {
      cwd: REPO_ROOT,
      stdio: "pipe",
    });
  }
}, 60_000);

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-cli-ergonomics-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("parseCommandFlags supports zero-ambiguity positional shorthand and rejects ambiguous or duplicate positionals", () => {
  const singleReqSchema = {
    type: "map" as const,
    fields: {
      text: { type: "string" as const },
      title: { type: "string" as const },
      pinned: { type: "boolean" as const },
    },
    req: ["text"],
  };

  expect(parseCommandFlags(["Buy milk"], singleReqSchema)).toEqual({ text: "Buy milk" });
  expect(parseCommandFlags(["Town Hall", "--title", "Civic", "--pinned"], singleReqSchema)).toEqual({
    text: "Town Hall",
    title: "Civic",
    pinned: true,
  });
  expect(parseCommandFlags(["--", "--looks-like-flag"], singleReqSchema)).toEqual({
    text: "--looks-like-flag",
  });
  expect(parseCommandFlags(["Notice"], singleReqSchema, { pinned: true })).toEqual({
    text: "Notice",
    pinned: true,
  });

  expect(() => parseCommandFlags(["--text", "First", "Second"], singleReqSchema)).toThrowError(
    new CliUsageError('unexpected positional argument "Second"; pass explicit flags (--text)'),
  );
  expect(() => parseCommandFlags(["Second"], singleReqSchema, { text: "First" })).toThrowError(
    new CliUsageError('unexpected positional argument "Second"; pass explicit flags (--text)'),
  );
  expect(() => parseCommandFlags(["First", "Second"], singleReqSchema)).toThrowError(
    new CliUsageError('unexpected positional argument "Second"'),
  );

  const singleOptIntSchema = {
    type: "map" as const,
    fields: {
      limit: { type: "integer" as const },
    },
  };
  expect(parseCommandFlags(["25"], singleOptIntSchema)).toEqual({ limit: 25 });
  expect(() => parseCommandFlags(["--limit", "10", "25"], singleOptIntSchema)).toThrowError(
    new CliUsageError('unexpected positional argument "25"; pass explicit flags (--limit)'),
  );

  const multiReqSchema = {
    type: "map" as const,
    fields: {
      title: { type: "string" as const },
      start: { type: "integer" as const },
    },
    req: ["title", "start"],
  };
  expect(() => parseCommandFlags(["Party"], multiReqSchema)).toThrowError(
    new CliUsageError('unexpected positional argument "Party"; pass explicit flags (--title, --start)'),
  );

  const multiOptSchema = {
    type: "map" as const,
    fields: {
      name: { type: "string" as const },
      nickname: { type: "string" as const },
    },
  };
  expect(() => parseCommandFlags(["Alice"], multiOptSchema)).toThrowError(
    new CliUsageError('unexpected positional argument "Alice"; pass explicit flags (--name, --nickname)'),
  );

  const emptySchema = {
    type: "map" as const,
    fields: {},
  };
  expect(() => parseCommandFlags(["extra"], emptySchema)).toThrowError(new CliUsageError('unexpected positional argument "extra"'));

  const extracted = extractGlobalFlags(["notes", "write", "--local", "--", "--raw-note"]);
  expect(extracted.local).toBe(true);
  expect(extracted.localSet).toBe(true);
  expect(extracted.rest).toEqual(["notes", "write", "--", "--raw-note"]);
});

test("positional shorthand executes real notes, bulletin, and identity commands end-to-end", () => {
  const dataDir = join(dir, "pos-data");
  const cityDid = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";

  const ambiguousCreate = runPol(dir, ["identity", "create", "Alice", "--local", "--json", "--dir", dataDir]);
  expect(ambiguousCreate.status).toBe(2);
  const ambiguousJson = JSON.parse(ambiguousCreate.stdout) as { ok: boolean; error: { code: string; messageKey: string } };
  expect(ambiguousJson.ok).toBe(false);
  expect(ambiguousJson.error.code).toBe("invalid");
  expect(ambiguousJson.error.messageKey).toContain('unexpected positional argument "Alice"');
  expect(ambiguousJson.error.messageKey).toContain("--name");

  const created = runPol(dir, ["identity", "create", "--name", "alice", "--local", "--json", "--dir", dataDir]);
  expect(created.status, created.stderr).toBe(0);
  const aliceDid = (JSON.parse(created.stdout) as { data: { did: string } }).data.did;

  const unlocked = runPol(dir, ["identity", "unlock", aliceDid, "--local", "--json", "--dir", dataDir]);
  expect(unlocked.status, unlocked.stderr).toBe(0);
  expect((JSON.parse(unlocked.stdout) as { ok: boolean; data: { active: { did: string } } }).data.active.did).toBe(aliceDid);

  const wrote = runPol(dir, ["notes", "write", "Hello positional world", "--local", "--json", "--dir", dataDir]);
  expect(wrote.status, wrote.stderr).toBe(0);
  expect(JSON.parse(wrote.stdout)).toEqual({ ok: true, data: { written: true, key: expect.any(String) } });

  const wroteDash = runPol(dir, ["notes", "write", "--local", "--json", "--dir", dataDir, "--", "--dash-prefixed-note"]);
  expect(wroteDash.status, wroteDash.stderr).toBe(0);

  const listed = runPol(dir, ["notes", "list", "--local", "--json", "--dir", dataDir]);
  expect(listed.status, listed.stderr).toBe(0);
  const notes = (JSON.parse(listed.stdout) as { data: { notes: Array<{ key: string; text: string }> } }).data.notes;
  expect(notes.map((n) => n.text)).toContain("Hello positional world");
  expect(notes.map((n) => n.text)).toContain("--dash-prefixed-note");

  const targetKey = JSON.parse(wrote.stdout).data.key;
  const opts = ["--local", "--json", "--dir", dataDir];
  const pending = runPol(dir, ["notes", "remove", targetKey, ...opts]);
  expect(pending.status).toBe(1);
  expect(JSON.parse(pending.stdout)).toMatchObject({ ok: false, error: { code: "needs_approval" } });
  const note = runPol(dir, ["notes", "get", targetKey, ...opts]);
  expect(note.status, note.stderr).toBe(0);
  expect(JSON.parse(note.stdout)).toMatchObject({ ok: true, data: { note: { key: targetKey, text: "Hello positional world" } } });
  const removed = runPol(dir, ["notes", "remove", targetKey, "--yes", ...opts]);
  expect(removed.status, removed.stderr).toBe(0);
  expect(JSON.parse(removed.stdout)).toEqual({ ok: true, data: { removed: true, key: targetKey } });
  const absent = runPol(dir, ["notes", "get", "--key", targetKey, ...opts]);
  expect(absent.status).toBe(1);
  expect(JSON.parse(absent.stdout)).toMatchObject({ ok: false, error: { code: "not_found" } });

  const addedCity = runPol(dir, ["hall", "addCity", cityDid, "--name", "Chiang Mai", "--local", "--json", "--dir", dataDir]);
  expect(addedCity.status, addedCity.stderr).toBe(0);
  expect(JSON.parse(addedCity.stdout)).toMatchObject({ ok: true, data: { did: cityDid } });
  const cities = runPol(dir, ["hall", "cities", ...opts]);
  expect(JSON.parse(cities.stdout)).toMatchObject({ ok: true, data: { cities: [{ did: cityDid }] } });

  const postedDry = runPol(dir, [
    "bulletin",
    "post",
    "Water shutoff at noon",
    "--title",
    "Maintenance",
    "--dry-run",
    "--local",
    "--json",
    "--dir",
    dataDir,
  ]);
  expect(postedDry.status, postedDry.stderr).toBe(0);
  expect((JSON.parse(postedDry.stdout) as { data: { args: { text: string; title: string } } }).data.args).toEqual({
    text: "Water shutoff at noon",
    title: "Maintenance",
  });

  const downDry = runPol(dir, ["bulletin", "takeDown", "n1", "--dry-run", "--local", "--json", "--dir", dataDir]);
  expect(downDry.status, downDry.stderr).toBe(0);
  expect((JSON.parse(downDry.stdout) as { data: { args: { id: string } } }).data.args).toEqual({ id: "n1" });

  const multiReq = runPol(dir, ["events", "create", "Meetup", "--local", "--json", "--dir", dataDir]);
  expect(multiReq.status).toBe(2);
  expect((JSON.parse(multiReq.stdout) as { error: { messageKey: string } }).error.messageKey).toContain("(--title, --start)");

  const dupFlag = runPol(dir, ["notes", "write", "--text", "one", "two", "--local", "--json", "--dir", dataDir]);
  expect(dupFlag.status).toBe(2);
  expect((JSON.parse(dupFlag.stdout) as { error: { messageKey: string } }).error.messageKey).toContain(
    'unexpected positional argument "two"',
  );
}, 30_000);

test("suggestClosest and CLI error messages suggest edit-distance and prefix matches without breaking error prefixes", async () => {
  const apps = APP_CATALOG.map((item) => item.app);
  expect(suggestClosest("event", apps)).toBe("events");
  expect(suggestClosest("evnets", apps)).toBe("events");
  expect(suggestClosest("eve", apps)).toBe("events");
  expect(suggestClosest("bul", apps)).toBe("bulletin");
  expect(suggestClosest("writ", ["list", "write", "remove"])).toBe("write");
  expect(suggestClosest("takedown", ["list", "today", "post", "takeDown"])).toBe("takeDown");
  expect(suggestClosest("no-such-app", apps)).toBeUndefined();
  expect(suggestClosest("po", ["poap", "podcast", "post"])).toBeUndefined();

  const outApp: string[] = [];
  const errApp: string[] = [];
  const appCode = await runCommandCli(["event", "list"], {
    stdout: (l) => outApp.push(l),
    stderr: (l) => errApp.push(l),
  });
  expect(appCode).toBe(2);
  expect(errApp.join("\n")).toContain('unknown app "event"');
  expect(errApp.join("\n")).toContain('Did you mean "pol events list"?');

  const outCmd: string[] = [];
  const errCmd: string[] = [];
  const cmdCode = await runCommandCli(["notes", "writ"], {
    stdout: (l) => outCmd.push(l),
    stderr: (l) => errCmd.push(l),
  });
  expect(cmdCode).toBe(2);
  expect(errCmd.join("\n")).toContain('unknown command "notes writ"');
  expect(errCmd.join("\n")).toContain('Did you mean "pol notes write"?');

  const subApp = runPol(dir, ["event", "list", "--json"]);
  expect(subApp.status).toBe(2);
  const subAppJson = JSON.parse(subApp.stdout) as { ok: boolean; error: { code: string; messageKey: string; nextStep: string } };
  expect(subAppJson.error.code).toBe("not_found");
  expect(subAppJson.error.messageKey).toContain('unknown app "event"');
  expect(subAppJson.error.nextStep).toContain('Did you mean "pol events list"?');

  const subCmd = runPol(dir, ["notes", "writ", "--json"]);
  expect(subCmd.status).toBe(2);
  const subCmdJson = JSON.parse(subCmd.stdout) as { ok: boolean; error: { code: string; messageKey: string; nextStep: string } };
  expect(subCmdJson.error.code).toBe("not_found");
  expect(subCmdJson.error.messageKey).toContain('unknown command "notes writ"');
  expect(subCmdJson.error.nextStep).toContain('Did you mean "pol notes write"?');

  const subSchema = runPol(dir, ["event", "--schema"]);
  expect(subSchema.status).toBe(1);
  const subSchemaJson = JSON.parse(subSchema.stdout) as { error: { nextStep: string } };
  expect(subSchemaJson.error.nextStep).toContain('Did you mean "pol events --schema"?');
});

test("pol config set/get/list/unset enforces 0700/0600 permissions, symlink rejection, and zero disk touch on absent read", () => {
  const freshDir = join(dir, "never-created");

  const helpOut: string[] = [];
  expect(runConfigCli(["--help"], { stdout: (l) => helpOut.push(l), stderr: () => {} })).toBe(0);
  expect(helpOut.join("\n")).toContain("pol config set");
  expect(existsSync(freshDir)).toBe(false);

  const listAbsent = runPol(dir, ["config", "list", "--dir", freshDir, "--json"]);
  expect(listAbsent.status, listAbsent.stderr).toBe(0);
  expect(JSON.parse(listAbsent.stdout)).toEqual({ ok: true, data: {} });
  expect(existsSync(freshDir)).toBe(false);

  const getAbsent = runPol(dir, ["config", "get", "host", "--dir", freshDir, "--json"]);
  expect(getAbsent.status, getAbsent.stderr).toBe(0);
  expect(JSON.parse(getAbsent.stdout)).toEqual({ ok: true, data: { key: "host", value: null } });
  expect(existsSync(freshDir)).toBe(false);

  const unsetAbsent = runPol(dir, ["config", "unset", "city", "--dir", freshDir, "--json"]);
  expect(unsetAbsent.status, unsetAbsent.stderr).toBe(0);
  expect(existsSync(freshDir)).toBe(false);

  const cfgDir = join(dir, "private-cfg");
  expect(runPol(dir, ["config", "set", "city", "did:zu:city00000000000000000001", "--dir", cfgDir, "--json"]).status).toBe(0);
  expect(runPol(dir, ["config", "set", "host", "https://polis.exe.xyz", "--dir", cfgDir, "--json"]).status).toBe(0);
  expect(runPol(dir, ["config", "set", "local", "true", "--dir", cfgDir, "--json"]).status).toBe(0);
  expect(runPol(dir, ["config", "set", "daemon", "false", "--dir", cfgDir, "--json"]).status).toBe(0);

  expect(statSync(cfgDir).mode & 0o777).toBe(0o700);
  const cfgFile = join(cfgDir, "config.json");
  expect(statSync(cfgFile).mode & 0o777).toBe(0o600);

  expect(readCliConfig(cfgDir)).toEqual({
    city: "did:zu:city00000000000000000001",
    host: "https://polis.exe.xyz",
    local: true,
    daemon: false,
  });

  const listed = runPol(dir, ["config", "list", "--dir", cfgDir, "--json"]);
  expect(listed.status).toBe(0);
  expect(JSON.parse(listed.stdout)).toEqual({
    ok: true,
    data: {
      city: "did:zu:city00000000000000000001",
      host: "https://polis.exe.xyz",
      local: true,
      daemon: false,
    },
  });

  const gotHost = runPol(dir, ["config", "get", "host", "--dir", cfgDir]);
  expect(gotHost.status).toBe(0);
  expect(gotHost.stdout.trim()).toBe("https://polis.exe.xyz");

  expect(unsetCliConfigValue(cfgDir, "host")).toBe(true);
  const gotUnset = runPol(dir, ["config", "get", "host", "--dir", cfgDir, "--json"]);
  expect(gotUnset.status).toBe(0);
  expect(JSON.parse(gotUnset.stdout)).toEqual({ ok: true, data: { key: "host", value: null } });
  expect(statSync(cfgFile).mode & 0o777).toBe(0o600);

  const badHost = runPol(dir, ["config", "set", "host", "ftp://invalid.example", "--dir", cfgDir, "--json"]);
  expect(badHost.status).toBe(2);
  expect((JSON.parse(badHost.stdout) as { error: { code: string } }).error.code).toBe("invalid");

  const badCity = runPol(dir, ["config", "set", "city", "not-a-did-or-url", "--dir", cfgDir, "--json"]);
  expect(badCity.status).toBe(2);

  const badBool = runPol(dir, ["config", "set", "local", "maybe", "--dir", cfgDir, "--json"]);
  expect(badBool.status).toBe(2);

  const badKey = runPol(dir, ["config", "get", "hsot", "--dir", cfgDir, "--json"]);
  expect(badKey.status).toBe(2);
  expect((JSON.parse(badKey.stdout) as { error: { nextStep: string } }).error.nextStep).toContain("pol config get host");

  const victimFile = join(dir, "victim.json");
  writeFileSync(victimFile, '{"secret":"untouched"}');
  const symlinkCfgDir = join(dir, "symlink-file-dir");
  mkdirSync(symlinkCfgDir, { mode: 0o700 });
  symlinkSync(victimFile, join(symlinkCfgDir, "config.json"));

  expect(() => readCliConfig(symlinkCfgDir)).toThrow(/symlink/);
  expect(() => setCliConfigValue(symlinkCfgDir, "local", "true")).toThrow(/symlink/);
  expect(readFileSync(victimFile, "utf8")).toBe('{"secret":"untouched"}');

  const subSymlinkRead = runPol(dir, ["config", "list", "--dir", symlinkCfgDir, "--json"]);
  expect(subSymlinkRead.status).toBe(1);
  expect((JSON.parse(subSymlinkRead.stdout) as { error: { code: string } }).error.code).toBe("forbidden");

  const targetDir = join(dir, "real-dir");
  mkdirSync(targetDir, { mode: 0o700 });
  const linkedDir = join(dir, "linked-dir");
  symlinkSync(targetDir, linkedDir);
  const subSymlinkDir = runPol(dir, ["config", "set", "local", "true", "--dir", linkedDir, "--json"]);
  expect(subSymlinkDir.status).toBe(1);
  expect((JSON.parse(subSymlinkDir.stdout) as { error: { code: string } }).error.code).toBe("forbidden");

  expect(formatMainHelp(APP_CATALOG)).toContain("pol config <set|get|list|unset>");
  for (const shell of ["bash", "zsh", "fish"] as const) {
    const script = renderCompletion(shell);
    expect(script).toContain("config");
    if (shell === "bash" || shell === "zsh") {
      const check = spawnSync(shell, ["-n"], { input: script, encoding: "utf8" });
      if ((check.error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        expect(check.status, check.stderr).toBe(0);
      }
    }
  }
});

test("scoped CLI discovery only lists the allowed apps, settings, and tools", () => {
  const pass = JSON.stringify({ type: "cap/grant", allow: ["services.status"] });
  const scoped = (...args: string[]) => runPol(dir, [...args, "--dir", dir, "--pass", pass, "--local"]);
  const entry = { app: "services", settings: ["status"], tools: [{ name: "services.status" }] };
  expect(JSON.parse(scoped("services", "--schema").stdout)).toMatchObject(entry);
  expect(JSON.parse(scoped("--schema").stdout)).toMatchObject({ apps: [entry] });
  expect(JSON.parse(scoped("--list", "--json").stdout)).toMatchObject({ apps: [{ app: "services" }] });
  const help = scoped("services", "--help");
  expect(help.stdout).toContain("status");
  expect(help.stdout).not.toContain("setKey");
  expect(scoped("hall", "--schema").status).not.toBe(0);
  const invalid = runPol(dir, ["--schema", "--pass=invalid", "--dir", dir]);
  expect(invalid.status).not.toBe(0);
  expect(JSON.parse(invalid.stdout)).toMatchObject({ ok: false, error: { code: "forbidden" } });
}, 30_000);

test("pol config accepts typed input, preserves positional arguments and previews writes without changing saved defaults", () => {
  const state = join(dir, "settings");
  const config = (...args: string[]) => {
    const result = runPol(dir, ["config", ...args, "--dir", state, "--json"]);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return JSON.parse(result.stdout);
  };
  expect(config("set", "local", "true", "--dry-run")).toMatchObject({ ok: true, dryRun: true });
  const invalid = runPol(dir, ["config", "set", "readTimeoutMs", "2e3", "--dry-run", "--dir", state, "--json"]);
  expect(invalid.status).not.toBe(0);
  expect(existsSync(join(state, "config.json"))).toBe(false);
  expect(config("set", "--input", '{"key":"local","value":true}')).toEqual({ ok: true, data: { key: "local", value: true } });
  expect(config("unset", "local", "--dry-run")).toMatchObject({ ok: true, dryRun: true });
  expect(config("get", "local")).toEqual({ ok: true, data: { key: "local", value: true } });
  expect(config("get", "local", "--fields", "value")).toEqual({ ok: true, data: { value: true }, meta: { fields: ["value"] } });
  const pass = JSON.stringify({ type: "cap/grant", allow: ["config.*"], effects: ["read"] });
  const denied = runPol(dir, ["config", "set", "local", "false", "--pass", pass, "--dir", state, "--json"]);
  expect(denied.status).not.toBe(0);
  expect(JSON.parse(denied.stdout)).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(config("list", "--input", "{}")).toEqual({ ok: true, data: { local: true } });
  expect(config("unset", "local")).toEqual({ ok: true, data: { key: "local", unset: true } });
  expect(config("list")).toEqual({ ok: true, data: {} });
}, 15_000);

test("precedence flag > env > config.json drives command.ts, pol svc, and pol host-agent without touching disk when absent", async () => {
  const absentXdg = join(dir, "absent-xdg");
  const dryNoDisk = runPol(dir, ["notes", "write", "Dry test", "--dry-run", "--json"], {
    XDG_DATA_HOME: absentXdg,
  });
  expect(dryNoDisk.status, dryNoDisk.stderr).toBe(0);
  expect(existsSync(absentXdg)).toBe(false);

  const cfgDir = join(dir, "state-cfg");
  const cityConfig = "did:zu:cityconfig00000000000001";
  const cityEnv = "did:zu:cityenv00000000000000002";
  const cityFlag = "did:zu:cityflag0000000000000003";

  expect(runPol(dir, ["config", "set", "local", "true", "--dir", cfgDir]).status).toBe(0);
  expect(runPol(dir, ["config", "set", "city", cityConfig, "--dir", cfgDir]).status).toBe(0);

  const created = runPol(dir, ["identity", "create", "--name", "alice", "--json", "--dir", cfgDir]);
  expect(created.status, created.stderr).toBe(0);

  const wrote = runPol(dir, ["notes", "write", "Offline from config.json", "--json", "--dir", cfgDir]);
  expect(wrote.status, wrote.stderr).toBe(0);

  const evFromCfg = runPol(dir, ["events", "create", "--title", "Cfg Event", "--start", "1790000000000", "--json", "--dir", cfgDir]);
  expect(evFromCfg.status, evFromCfg.stderr).toBe(0);

  const evFromEnv = runPol(dir, ["events", "create", "--title", "Env Event", "--start", "1790003600000", "--json", "--dir", cfgDir], {
    POL_CITY: cityEnv,
  });
  expect(evFromEnv.status, evFromEnv.stderr).toBe(0);

  const evFromFlag = runPol(
    dir,
    ["events", "create", "--title", "Flag Event", "--start", "1790007200000", "--city", cityFlag, "--json", "--dir", cfgDir],
    { POL_CITY: cityEnv },
  );
  expect(evFromFlag.status, evFromFlag.stderr).toBe(0);

  const listCfg = runPol(dir, ["events", "list", "--json", "--dir", cfgDir]);
  expect((JSON.parse(listCfg.stdout) as { data: { items: Array<{ title: string }> } }).data.items.map((e) => e.title)).toEqual([
    "Cfg Event",
  ]);

  const listEnv = runPol(dir, ["events", "list", "--json", "--dir", cfgDir], { POL_CITY: cityEnv });
  expect((JSON.parse(listEnv.stdout) as { data: { items: Array<{ title: string }> } }).data.items.map((e) => e.title)).toEqual([
    "Env Event",
  ]);

  const listFlag = runPol(dir, ["events", "list", "--city", cityFlag, "--json", "--dir", cfgDir], { POL_CITY: cityEnv });
  expect((JSON.parse(listFlag.stdout) as { data: { items: Array<{ title: string }> } }).data.items.map((e) => e.title)).toEqual([
    "Flag Event",
  ]);

  const buildMockHostHandler = (tag: string, expectedCity: string) => {
    const demoDesc = service({
      $type: "svc",
      v: 1,
      name: `svc-${tag}`,
      doc: `Service ${tag}`,
      calls: {
        ping: {
          anon: true,
          args: { type: "map", fields: {} },
          ret: { type: "map", fields: { hostTag: { type: "string" } } },
        },
      },
    });
    const agentDesc = service({
      $type: "svc",
      v: 1,
      name: "demos",
      doc: `Agent ${tag}`,
      calls: {
        "threads-list": {
          anon: true,
          args: { type: "map", fields: { limit: { type: "integer" } } },
          ret: {
            type: "map",
            fields: {
              threads: {
                type: "list",
                items: {
                  type: "map",
                  fields: { threadId: { type: "string" }, state: { type: "string" }, title: { type: "string" } },
                },
              },
            },
          },
        },
      },
    });
    const services = new Services();
    services.load(expectedCity, {
      description: demoDesc,
      call: async () => ({ hostTag: tag }) satisfies ValueMap,
    });
    services.load(expectedCity, {
      description: agentDesc,
      call: async () => ({ threads: [{ threadId: `job-${tag}`, state: "idle", title: tag }] }) satisfies ValueMap,
    });
    const nonces = new NonceStore();
    const keys = { isCurrentKey: () => false, isKeyOf: () => false };
    return async (webReq: Request): Promise<Response> => {
      const path = new URL(webReq.url).pathname.replace(/^\/\.well-known\//, "");
      if (path === "zu-svc") return svcList.handle(webReq, "", { services, keys, nonces });
      if (path.startsWith("zu-svc/")) return svcCall.handle(webReq, path.slice("zu-svc/".length), { services, keys, nonces });
      return new Response("not found", { status: 404 });
    };
  };

  const hostCfgUrl = "https://cfg.polis.example";
  const hostEnvUrl = "https://env.polis.example";
  const hostFlagUrl = "https://flag.polis.example";

  const handlers = new Map<string, (req: Request) => Promise<Response>>([
    [hostCfgUrl, buildMockHostHandler("cfg", cityConfig)],
    [hostEnvUrl, buildMockHostHandler("env", cityEnv)],
    [hostFlagUrl, buildMockHostHandler("flag", cityFlag)],
  ]);

  const mockFetch: typeof fetch = async (input, init) => {
    const req = input instanceof Request ? input : new Request(String(input), init);
    const origin = new URL(req.url).origin;
    const handler = handlers.get(origin);
    if (!handler) return new Response("unknown mock host", { status: 502 });
    return handler(req);
  };

  expect(runPol(dir, ["config", "set", "host", hostCfgUrl, "--dir", cfgDir]).status).toBe(0);

  const svcDryCfg = runPol(dir, ["svc", "call", "demo", "ping", "--dry-run", "--dir", cfgDir, "--json"]);
  expect(svcDryCfg.status, svcDryCfg.stderr).toBe(0);
  expect(JSON.parse(svcDryCfg.stdout)).toMatchObject({
    ok: true,
    dryRun: true,
    data: { host: hostCfgUrl, city: cityConfig, service: "demo", call: "ping" },
  });

  const svcDryEnv = runPol(dir, ["svc", "call", "demo", "ping", "--dry-run", "--dir", cfgDir, "--json"], {
    POL_HOST: hostEnvUrl,
    POL_CITY: cityEnv,
  });
  expect(svcDryEnv.status, svcDryEnv.stderr).toBe(0);
  expect(JSON.parse(svcDryEnv.stdout)).toMatchObject({
    ok: true,
    dryRun: true,
    data: { host: hostEnvUrl, city: cityEnv },
  });

  const svcDryFlag = runPol(
    dir,
    ["svc", "call", "demo", "ping", "--host", hostFlagUrl, "--city", cityFlag, "--dry-run", "--dir", cfgDir, "--json"],
    { POL_HOST: hostEnvUrl, POL_CITY: cityEnv },
  );
  expect(svcDryFlag.status, svcDryFlag.stderr).toBe(0);
  expect(JSON.parse(svcDryFlag.stdout)).toMatchObject({
    ok: true,
    dryRun: true,
    data: { host: hostFlagUrl, city: cityFlag },
  });

  const hostAgentSubRouted = runPol(dir, ["host-agent", "get", "--dir", cfgDir, "--json"]);
  expect(hostAgentSubRouted.status).toBe(2);
  expect((JSON.parse(hostAgentSubRouted.stdout) as { error: { messageKey: string } }).error.messageKey).toBe("--job <id> is required.");

  const localDemosRouted = runPol(dir, ["demos", "list", "--dir", cfgDir, "--json"]);
  expect(localDemosRouted.status, localDemosRouted.stderr).toBe(1);
  expect(JSON.parse(localDemosRouted.stdout)).toMatchObject({ ok: false, error: { code: "forbidden", retryable: false } });

  const svcOutCfg: string[] = [];
  expect(
    await runSvcCli(["list", "--dir", cfgDir, "--json"], {
      stdout: (l) => svcOutCfg.push(l),
      stderr: () => {},
      fetch: mockFetch,
    }),
  ).toBe(0);
  expect((JSON.parse(svcOutCfg[0] ?? "{}") as { data: { services: Array<{ name: string }> } }).data.services.map((s) => s.name)).toContain(
    "svc-cfg",
  );

  const agentOutCfg: string[] = [];
  expect(
    await runAgentCli(["list", "--dir", cfgDir, "--json"], {
      stdout: (l) => agentOutCfg.push(l),
      stderr: () => {},
      fetch: mockFetch,
    }),
  ).toBe(0);
  expect((JSON.parse(agentOutCfg[0] ?? "{}") as { jobs: Array<{ job: string }> }).jobs[0]?.job).toBe("job-cfg");

  const prevHost = process.env.POL_HOST;
  const prevCity = process.env.POL_CITY;
  process.env.POL_HOST = hostEnvUrl;
  process.env.POL_CITY = cityEnv;
  try {
    const svcOutEnv: string[] = [];
    expect(
      await runSvcCli(["list", "--dir", cfgDir, "--json"], {
        stdout: (l) => svcOutEnv.push(l),
        stderr: () => {},
        fetch: mockFetch,
      }),
    ).toBe(0);
    expect(
      (JSON.parse(svcOutEnv[0] ?? "{}") as { data: { services: Array<{ name: string }> } }).data.services.map((s) => s.name),
    ).toContain("svc-env");

    const agentOutEnv: string[] = [];
    expect(
      await runAgentCli(["list", "--dir", cfgDir, "--json"], {
        stdout: (l) => agentOutEnv.push(l),
        stderr: () => {},
        fetch: mockFetch,
      }),
    ).toBe(0);
    expect((JSON.parse(agentOutEnv[0] ?? "{}") as { jobs: Array<{ job: string }> }).jobs[0]?.job).toBe("job-env");

    const svcOutFlag: string[] = [];
    expect(
      await runSvcCli(["list", "--host", hostFlagUrl, "--city", cityFlag, "--dir", cfgDir, "--json"], {
        stdout: (l) => svcOutFlag.push(l),
        stderr: () => {},
        fetch: mockFetch,
      }),
    ).toBe(0);
    expect(
      (JSON.parse(svcOutFlag[0] ?? "{}") as { data: { services: Array<{ name: string }> } }).data.services.map((s) => s.name),
    ).toContain("svc-flag");

    const agentOutFlag: string[] = [];
    expect(
      await runAgentCli(["list", "--host", hostFlagUrl, "--city", cityFlag, "--dir", cfgDir, "--json"], {
        stdout: (l) => agentOutFlag.push(l),
        stderr: () => {},
        fetch: mockFetch,
      }),
    ).toBe(0);
    expect((JSON.parse(agentOutFlag[0] ?? "{}") as { jobs: Array<{ job: string }> }).jobs[0]?.job).toBe("job-flag");
  } finally {
    if (prevHost === undefined) delete process.env.POL_HOST;
    else process.env.POL_HOST = prevHost;
    if (prevCity === undefined) delete process.env.POL_CITY;
    else process.env.POL_CITY = prevCity;
  }
}, 45_000);

test("bin/pol.mjs prefers dist/pol.mjs when fresh, falls back to src/main.ts when src is newer, and runs dist when src is absent", () => {
  const sandboxPkg = join(dir, "pkg");
  const binDir = join(sandboxPkg, "bin");
  const distDir = join(sandboxPkg, "dist");
  const srcDir = join(sandboxPkg, "src");
  const nestedSrcDir = join(srcDir, "sub");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(nestedSrcDir, { recursive: true });

  const binPath = join(binDir, "pol.mjs");
  const distPath = join(distDir, "pol.mjs");
  const srcMainPath = join(srcDir, "main.ts");
  const nestedSrcFile = join(nestedSrcDir, "helper.ts");

  copyFileSync(WRAPPER_BIN, binPath);
  writeFileSync(distPath, 'process.stdout.write("from-dist\\n");\n');
  writeFileSync(srcMainPath, 'process.stdout.write("from-src\\n");\n');
  writeFileSync(nestedSrcFile, "export const x = 1;\n");

  const tBase = new Date("2026-06-01T00:00:00Z");
  const tNewer = new Date("2026-06-01T00:01:00Z");
  const tNewest = new Date("2026-06-01T00:02:00Z");

  utimesSync(srcMainPath, tBase, tBase);
  utimesSync(nestedSrcFile, tBase, tBase);
  utimesSync(distPath, tNewer, tNewer);

  const runSandboxBin = () =>
    spawnSync(process.execPath, [binPath], {
      cwd: sandboxPkg,
      encoding: "utf8",
    });

  const freshDistRun = runSandboxBin();
  expect(freshDistRun.status, freshDistRun.stderr).toBe(0);
  expect(freshDistRun.stdout.trim()).toBe("from-dist");

  utimesSync(nestedSrcFile, tNewest, tNewest);
  const staleDistRun = runSandboxBin();
  expect(staleDistRun.status, staleDistRun.stderr).toBe(0);
  expect(staleDistRun.stdout.trim()).toBe("from-src");

  rmSync(srcDir, { recursive: true, force: true });
  const packagedOnlyRun = runSandboxBin();
  expect(packagedOnlyRun.status, packagedOnlyRun.stderr).toBe(0);
  expect(packagedOnlyRun.stdout.trim()).toBe("from-dist");
});

test("bin/pol.mjs falls back to src/main.ts when a workspace plugin file under packages/command/src is newer than dist/pol.mjs", () => {
  const sandboxRepo = join(dir, "workspace-repo");
  const binDir = join(sandboxRepo, "apps", "cli", "bin");
  const distDir = join(sandboxRepo, "apps", "cli", "dist");
  const srcDir = join(sandboxRepo, "apps", "cli", "src");
  const commandSrcDir = join(sandboxRepo, "packages", "command", "src");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(distDir, { recursive: true });
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(commandSrcDir, { recursive: true });

  const binPath = join(binDir, "pol.mjs");
  const distPath = join(distDir, "pol.mjs");
  const srcMainPath = join(srcDir, "main.ts");
  const commandFile = join(commandSrcDir, "service.ts");

  copyFileSync(WRAPPER_BIN, binPath);
  writeFileSync(distPath, 'process.stdout.write("from-dist\\n");\n');
  writeFileSync(srcMainPath, 'process.stdout.write("from-src\\n");\n');
  writeFileSync(commandFile, "export const version = 1;\n");

  const tBase = new Date("2026-06-01T00:00:00Z");
  const tBuilt = new Date("2026-06-01T00:01:00Z");
  const tEdited = new Date("2026-06-01T00:02:00Z");

  utimesSync(srcMainPath, tBase, tBase);
  utimesSync(commandFile, tBase, tBase);
  utimesSync(distPath, tBuilt, tBuilt);

  const runSandboxBin = () =>
    spawnSync(process.execPath, [binPath], {
      cwd: sandboxRepo,
      encoding: "utf8",
    });

  const freshRun = runSandboxBin();
  expect(freshRun.status, freshRun.stderr).toBe(0);
  expect(freshRun.stdout.trim()).toBe("from-dist");

  utimesSync(commandFile, tEdited, tEdited);
  const staleRun = runSandboxBin();
  expect(staleRun.status, staleRun.stderr).toBe(0);
  expect(staleRun.stdout.trim()).toBe("from-src");
});

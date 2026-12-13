import { closeSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { renderCompletion } from "@pol/command/completion";
import { readCliConfig, runConfigCli, TERMINAL_PREFS, writeTerminalConfigText } from "@pol/command/config-store";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";
import { client } from "../src/tui/client.ts";
import { Session } from "../src/tui/session.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-defaults-"));
  for (const name of ["POL_CITY", "POL_LOCAL", "POL_DAEMON", "POL_HOST", "POL_READ_TIMEOUT_MS"]) vi.stubEnv(name, undefined);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function config(...args: string[]) {
  let out = "";
  const write = (s: string) => {
    out += s;
  };
  runConfigCli([...args, "--dir", dir, "--json"], { stdout: write, stderr: write });
  return JSON.parse(out);
}

test("settings readers see one complete version during a save", () => {
  for (const [name, save] of [
    ["config.json", (n: number) => config("set", "readTimeoutMs", String(n))],
    [TERMINAL_PREFS, (n: number) => writeTerminalConfigText(dir, JSON.stringify({ version: n }))],
  ] as const) {
    save(12500);
    const path = join(dir, name);
    const reader = openSync(path, "r");
    try {
      save(25000);
      expect(readFileSync(reader, "utf8")).toContain("12500");
      expect(readFileSync(path, "utf8")).toContain("25000");
    } finally {
      closeSync(reader);
    }
  }
  expect(readdirSync(dir).sort()).toEqual(["config.json", TERMINAL_PREFS].sort());
});

async function mcp(name: string, args: Record<string, unknown> = {}) {
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const stdout = new PassThrough();
  expect(
    await runMcpCli(["--dir", dir, "--local"], {
      stdin: Readable.from([`${input}\n`]),
      stdout,
      stderr: new PassThrough(),
    }),
  ).toBe(0);
  return JSON.parse(stdout.read().toString()).result.structuredContent;
}

async function create() {
  const result = await client({ dir, local: true }).call(["identity", "create", "--no-submit-plc", "--save-recovery"]);
  return String(result.data.did);
}

test("config exposes both scopes in each shell and rejects URLs carrying credentials", () => {
  for (const shell of ["bash", "zsh", "fish"] as const) {
    const script = renderCompletion(shell);
    expect(script).toContain("scope");
    expect(script).toContain("device account");
  }
  for (const key of ["city", "host"]) {
    expect(config("set", key, "https://name@example.invalid").ok).toBe(false);
  }
  expect(config("list").data).toEqual({});
});

test("configuration previews, MCP and positional CLI share account scopes", async () => {
  const account = { scope: "account", key: "readTimeoutMs" };
  expect(await mcp("config.set", { ...account, value: 18000 })).toMatchObject({ ok: false });
  expect(config("list").data).toEqual({});
  await create();
  config("set", "readTimeoutMs", "12000");
  for (const options of [
    ["readTimeoutMs", "15000", "--scope", "account"],
    ["--scope=account", "readTimeoutMs", "15000"],
  ]) {
    const lines: string[] = [];
    const code = await runCommandCli(["config", "set", ...options, "--dir", dir, "--dry-run", "--json"], {
      stdout: (s) => lines.push(s),
      stderr: (s) => lines.push(s),
      isTTY: false,
    });
    expect(code, lines.join(" ")).toBe(0);
    expect(JSON.parse(lines.join(""))).toMatchObject({ ok: true, dryRun: true, data: { args: account } });
  }
  expect(await mcp("config.set", { ...account, value: 16000, _dryRun: true })).toMatchObject({ ok: true, dryRun: true });
  expect(await mcp("config.list", { scope: "account" })).toEqual({ ok: true, data: {} });
  expect(await mcp("config.set", { ...account, value: 16000 })).toMatchObject({ ok: true });
  expect(await mcp("config.get", account)).toEqual({ ok: true, data: { key: "readTimeoutMs", value: 16000 } });
  expect(config("get", "readTimeoutMs").data.value).toBe(16000);
  expect(config("get", "readTimeoutMs", "--scope", "device").data.value).toBe(12000);
  expect(await mcp("config.list", { scope: "unrecognized" })).toMatchObject({ ok: false });
  expect(await mcp("config.unset", account)).toMatchObject({ ok: true });
  expect(await mcp("config.list")).toEqual({ ok: true, data: { readTimeoutMs: 12000 } });
}, 30000);

test("account overrides follow the active identity while device defaults survive account changes", async () => {
  expect(config("set", "city", "did:web:shared.invalid")).toMatchObject({ ok: true });
  expect(config("set", "local", "false", "--scope", "account")).toMatchObject({
    ok: false,
    error: { messageKey: expect.stringMatching(/sign in/i) },
  });
  const a = await create();
  expect(config("set", "city", "did:web:first.invalid", "--scope", "account")).toMatchObject({ ok: true });
  expect(config("set", "daemon", "true", "--scope", "device")).toMatchObject({ ok: true });
  expect(config("list", "--scope", "account")).toEqual({ ok: true, data: { city: "did:web:first.invalid" } });
  expect(config("list", "--scope", "device")).toEqual({ ok: true, data: { city: "did:web:shared.invalid", daemon: true } });
  expect((await mcp("hall.current")).data.city).toBe("did:web:first.invalid");
  expect(client({ dir }).label).toBe("did:web:first.invalid");
  vi.stubEnv("POL_CITY", "did:web:env.invalid");
  expect(client({ dir }).label).toBe("did:web:env.invalid");
  expect(client({ dir, city: "did:web:flag.invalid" }).label).toBe("did:web:flag.invalid");
  vi.stubEnv("POL_CITY", undefined);
  await create();
  expect(config("list", "--scope", "account").data).toEqual({});
  expect(readCliConfig(dir)).toEqual({ city: "did:web:shared.invalid", daemon: true });
  expect(config("set", "daemon", "false", "--scope", "account")).toMatchObject({ ok: true });
  expect(readCliConfig(dir).daemon).toBe(false);
  await client({ dir, local: true }).call(["identity", "unlock", "--did", a]);
  expect(readCliConfig(dir)).toEqual({ city: "did:web:first.invalid", daemon: true });
  expect(config("unset", "city", "--scope", "account")).toMatchObject({ ok: true });
  expect(readCliConfig(dir).city).toBe("did:web:shared.invalid");
  expect(readFileSync(join(dir, "config.json"), "utf8")).not.toContain(a);
  expect(config("set", "local", "true", "--scope", "other")).toMatchObject({ ok: false });
}, 20000);

test("TUI can save or reset account defaults and never redirects a draft to a different identity", async () => {
  await create();
  config("set", "readTimeoutMs", "15000");
  const s = new Session(client({ dir, local: true }), () => {});
  await s.start();
  s.menu = s.menuLabels.indexOf("Settings");
  await s.key("return");
  const select = async (title: string) => {
    s.current.selection = s.items.findIndex((row) => row.title === title);
    expect(s.current.selection, title).toBeGreaterThanOrEqual(0);
    await s.key("return");
  };
  await select("Save For");
  expect(s.items.find((row) => row.title === "Save For")?.meta).toBe("This Account");
  await select("Read Timeout");
  await s.key("", "24000");
  await s.key("return");
  expect(client({ dir }).device?.readTimeoutMs).toBe(24000);
  expect(config("list", "--scope", "device").data).toEqual({ readTimeoutMs: 15000 });
  await s.key("backspace");
  expect(client({ dir }).device?.readTimeoutMs).toBe(15000);
  await select("City");
  await s.key("", "did:web:private.invalid");
  await create();
  await s.key("return");
  expect(s.message).toMatch(/account changed/i);
  expect(s.prompt).toBeUndefined();
  s.menu = s.menuLabels.indexOf("Settings");
  await s.key("return");
  expect(s.items.find((row) => row.title === "Save For")?.meta).toBe("This Device");
  await select("City");
  await s.key("", "did:web:private.invalid");
  await create();
  await s.key("return");
  expect(s.message).toMatch(/account changed/i);
  expect(s.prompt).toBeUndefined();
  expect(readCliConfig(dir).city).toBeUndefined();
  expect(readFileSync(join(dir, "config.json"), "utf8")).not.toContain("private.invalid");
}, 20000);

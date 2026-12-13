import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { extractGlobalFlags } from "@pol/command/args";
import { readCliConfig, runConfigCli, setCliConfigValue, unsetCliConfigValue } from "@pol/command/config-store";
import { CommandService } from "@pol/command/service";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";
import { client } from "../src/tui/client.ts";
import { draw } from "../src/tui/render.ts";
import { Session } from "../src/tui/session.ts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-timeout-"));
  vi.stubEnv("XDG_DATA_HOME", dir);
  for (const name of ["POL_CITY", "POL_LOCAL", "POL_DAEMON", "POL_READ_TIMEOUT_MS"]) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

test("read timeout input, storage and reset preserve other defaults", () => {
  const out: string[] = [];
  const config = (...args: string[]) =>
    runConfigCli([...args, "--json", "--dir", dir], {
      stdout: (s) => out.push(s),
      stderr: (s) => {
        throw new Error(s);
      },
    });
  expect(config("set", "readTimeoutMs", "12000")).toBe(0);
  expect(config("get", "readTimeoutMs")).toBe(0);
  expect(JSON.parse(out.at(-1) ?? "")).toMatchObject({ data: { value: 12000 } });
  setCliConfigValue(dir, "daemon", "false");
  setCliConfigValue(dir, "local", "true");
  unsetCliConfigValue(dir, "daemon");
  for (const raw of ["0", "3.5", "60001", "1e3", "nan", ""]) {
    expect(config("set", "readTimeoutMs", raw)).toBe(2);
    expect(() => extractGlobalFlags([`--read-timeout-ms=${raw}`])).toThrow("read-timeout-ms");
  }
  expect(readCliConfig(dir)).toEqual({ local: true, readTimeoutMs: 12000 });
  expect(extractGlobalFlags(["--read-timeout-ms", "1"])).toMatchObject({ rest: [], readTimeoutMs: 1 });
  expect(extractGlobalFlags(["--read-timeout-ms=60000"])).toMatchObject({ rest: [], readTimeoutMs: 60000 });
  expect(config("unset", "readTimeoutMs")).toBe(0);
  expect(readCliConfig(dir)).toEqual({ local: true });
  writeFileSync(join(dir, "config.json"), JSON.stringify({ readTimeoutMs: "3000" }));
  expect(() => readCliConfig(dir)).toThrow("readTimeoutMs");
});

test("CLI, TUI and MCP apply the same online read wait without changing writes or offline reads", async () => {
  const settle = vi.spyOn(CommandService.prototype, "settleReads").mockResolvedValue({ settled: false, offline: false });
  const io = { stdout: (_s: string) => {}, stderr: (_s: string) => {} };
  const read = (...args: string[]) => runCommandCli(["notes", "list", "--dir", dir, "--json", ...args], io);
  const check = async (ms: number, override?: number) => {
    const extra = override ? ["--read-timeout-ms", String(override)] : [];
    settle.mockClear();
    expect(await read(...extra)).toBe(0);
    const result = await client({ dir, ...(override ? { readTimeoutMs: override } : {}) }).call(["notes", "list"]);
    expect(result.status).toBe("partial");
    const stdin = Readable.from([
      `${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "notes.list", arguments: {} } })}\n`,
    ]);
    const stdout = new PassThrough();
    expect(await runMcpCli(["--dir", dir, ...extra], { stdin, stdout, stderr: new PassThrough() })).toBe(0);
    expect(JSON.parse(stdout.read().toString())).toMatchObject({ result: { structuredContent: { ok: true, sync: { settled: false } } } });
    expect(settle.mock.calls.map(([options]) => options?.timeoutMs)).toEqual([ms, ms, ms]);
  };
  await check(10000);
  setCliConfigValue(dir, "readTimeoutMs", "15000");
  await check(15000);
  vi.stubEnv("POL_READ_TIMEOUT_MS", "17000");
  await check(17000);
  await check(500, 500);
  vi.stubEnv("POL_READ_TIMEOUT_MS", "invalid");
  await check(850, 850);
  expect(await read()).not.toBe(0);
  vi.stubEnv("POL_READ_TIMEOUT_MS", undefined);
  settle.mockClear();
  expect(await read("--local")).toBe(0);
  expect(await runCommandCli(["notes", "write", "--text", "Example", "--dir", dir, "--dry-run", "--json"], io)).toBe(0);
  expect(settle).not.toHaveBeenCalled();
}, 25000);

test("Settings can edit, reopen and reset the read wait without overriding a launch flag", async () => {
  const session = new Session(client({ dir, local: true, readTimeoutMs: 9000 }), () => {});
  await session.start();
  session.menu = session.menuLabels.indexOf("Settings");
  await session.key("return");
  session.current.selection = session.items.findIndex((x) => x.title === "Read Timeout");
  expect(session.current.selection).toBeGreaterThanOrEqual(0);
  await session.key("return");
  expect(draw(session, 90, 23).join(" ")).toContain("milliseconds");
  await session.key("", "0");
  await session.key("return");
  expect(session.prompt?.kind).toBe("setting");
  expect(readCliConfig(dir)).toEqual({});
  await session.key("backspace");
  await session.key("", "14000");
  await session.key("return");
  expect(readCliConfig(dir)).toMatchObject({ readTimeoutMs: 14000 });
  expect(session.message).toContain("launch option");
  expect(client({ dir }).device?.readTimeoutMs).toBe(14000);
  expect(session.cli.device?.readTimeoutMs).toBe(9000);
  await session.key("return");
  expect(session.prompt).toMatchObject({ kind: "setting", input: "14000" });
  await session.key("escape");
  await session.key("backspace");
  expect(readCliConfig(dir)).toEqual({});
}, 15000);

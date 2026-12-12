import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import { setCliConfigValue } from "@pol/command/config-store";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runMcpCli } from "../src/mcp.ts";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-mcp-defaults-"));
  vi.stubEnv("XDG_DATA_HOME", dir);
  vi.stubEnv("POL_CITY", undefined);
  vi.stubEnv("POL_LOCAL", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function call(argv: string[], name: string, args: Record<string, unknown> = {}) {
  const input = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const code = await runMcpCli(argv, { stdin: Readable.from([`${input}\n`]), stdout, stderr });
  const output: string = stdout.read()?.toString() ?? "";
  const error: string = stderr.read()?.toString() ?? "";
  const response: unknown = output ? JSON.parse(output) : undefined;
  return { code, error, response };
}

test("MCP uses city defaults from the selected directory and honors environment and command overrides", async () => {
  const explicit = ["--dir", dir, "--local"];
  const current = async (argv: string[], city: string) => {
    expect(await call(argv, "hall.current")).toMatchObject({
      code: 0,
      response: { result: { structuredContent: { ok: true, data: { city } } } },
    });
  };
  writeFileSync(join(dir, "cli-city.json"), JSON.stringify({ did: "did:web:last.invalid", label: "Last City" }));
  await current(explicit, "Last City");
  setCliConfigValue(join(dir, "pol"), "city", "did:web:default.invalid");
  setCliConfigValue(dir, "city", "did:web:configured.invalid");
  await current(["--local"], "did:web:default.invalid");
  await current(explicit, "did:web:configured.invalid");
  vi.stubEnv("POL_CITY", "did:web:env.invalid");
  await current(explicit, "did:web:env.invalid");
  await current([...explicit, "--city", "did:web:flag.invalid"], "did:web:flag.invalid");
}, 15_000);

test("MCP distinguishes an omitted local flag from --no-local", async () => {
  const check = async (flags: string[], local: boolean) => {
    const result = await call(["--dir", dir, ...flags], "identity.create", { _dryRun: true });
    expect(result).toMatchObject({ code: 0, response: { result: { structuredContent: { ok: true, dryRun: true } } } });
    expect(result.response).toHaveProperty("result.structuredContent.data.args", local ? { submitPlc: false } : {});
  };
  setCliConfigValue(dir, "local", "true");
  await check([], true);
  vi.stubEnv("POL_LOCAL", "false");
  await check([], false);
  await check(["--local"], true);
  setCliConfigValue(dir, "local", "false");
  vi.stubEnv("POL_LOCAL", "true");
  await check([], true);
  await check(["--no-local"], false);
}, 15_000);

test("MCP rejects an invalid config before opening its stdio protocol", async () => {
  writeFileSync(join(dir, "config.json"), "{");
  const result = await call(["--dir", dir, "--local"], "hall.current");
  expect(result.code).not.toBe(0);
  expect(result.error).toContain("config.json");
  expect(result.response).toBeUndefined();
});

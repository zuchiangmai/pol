import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { isValueMap } from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { runMcpCli } from "../src/mcp.ts";
import { startCommandRuntime } from "../src/runtime.ts";

const city = { did: "did:web:valley.example", name: "Valley", handle: "valley.example", host: "https://valley.example" };
const secondCity = { did: "did:zu:citybbbbbbbbbbbbbbbbbbbb", name: "Creek" };
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-hall-cities-"));
  vi.stubEnv("POL_CITY", undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function cli(...args: string[]) {
  const out: string[] = [];
  const code = await runCommandCli([...args, "--dir", dir, "--local", "--json", "--no-daemon"], {
    stdout: (line) => out.push(line),
    stderr: () => {},
    isTTY: false,
  });
  const result: unknown = JSON.parse(out.join(""));
  if (!isValueMap(result)) throw new Error("Missing command result");
  expect(code === 0).toBe(result.ok);
  return result;
}

async function create() {
  const { data } = await cli("identity", "create", "--no-submit-plc", "--save-recovery");
  if (!isValueMap(data) || typeof data.did !== "string") throw new Error("Missing DID");
  return data.did;
}

function mcp() {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const lines = createInterface({ input: stdout });
  const responses = lines[Symbol.asyncIterator]();
  const done = runMcpCli(["--dir", dir, "--local", "--apps", "hall"], { stdin, stdout, stderr: new PassThrough() });
  let id = 0;
  return {
    async call(command: string, args = {}) {
      const params = { name: `hall.${command}`, arguments: args };
      stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: ++id, method: "tools/call", params })}\n`);
      const response: unknown = JSON.parse((await responses.next()).value);
      if (!isValueMap(response) || !isValueMap(response.result)) throw new Error("Missing MCP result");
      return response.result.structuredContent;
    },
    async close() {
      stdin.end();
      lines.close();
      expect(await done).toBe(0);
    },
  };
}

test("a guest cannot silently lose a bookmark, and unrecognized or ambiguous cities refuse changes", async () => {
  expect(await cli("hall", "addCity", "--did", city.did)).toMatchObject({
    ok: false,
    error: { code: "forbidden", nextStep: expect.any(String) },
  });
  expect(await cli("hall", "switch", "--input", JSON.stringify({ city: "" }))).toMatchObject({ ok: false, error: { code: "forbidden" } });
  await create();
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [] } });
  for (const command of ["quiet", "forgetCity", "switch"]) {
    expect(await cli("hall", command, "--arg-city", city.did, ...(command === "quiet" ? ["--on"] : []))).toMatchObject({
      ok: false,
      error: { code: "not_found", field: "city" },
    });
  }
  expect(await cli("hall", "quiet", "--arg-city", "Missing", "--on")).toMatchObject({ ok: false, error: { code: "not_found" } });
  for (const did of [city.did, secondCity.did]) {
    expect(await cli("hall", "addCity", "--did", did, "--name", city.name)).toMatchObject({ ok: true });
  }
  expect(await cli("hall", "quiet", "--arg-city", city.name, "--on")).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await cli("hall", "switch", "--arg-city", city.did)).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [{ quiet: false }, { quiet: false }] } });
}, 30_000);

test("cold CLI commands keep city details, quiet and forget changes only for their owner", async () => {
  const first = await create();
  expect(await cli("hall", "addCity", "--input", JSON.stringify(city))).toMatchObject({ ok: true });
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [{ ...city, quiet: false }] } });
  expect(await cli("hall", "quiet", "--arg-city", city.handle, "--on")).toMatchObject({ data: { city: city.did, quiet: true } });
  expect(await cli("hall", "addCity", "--did", city.did, "--name", "Ridge")).toMatchObject({ ok: true });
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [{ ...city, name: "Ridge", quiet: true }] } });
  await create();
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [] } });
  await cli("identity", "unlock", "--did", first);
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [{ ...city, name: "Ridge", quiet: true }] } });
  expect(await cli("hall", "forgetCity", "--arg-city", "ridge")).toMatchObject({ data: { removed: true } });
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [] } });
}, 30_000);

test("a city passed to a read never becomes an account bookmark or sync target", async () => {
  await create();
  for (const command of ["cities", "current"]) {
    expect(await cli("hall", command, "--city", city.did)).toMatchObject({ ok: true });
    expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [] } });
  }
  expect(await cli("hall", "addCity", "--input", JSON.stringify(secondCity))).toMatchObject({ ok: true });
  expect(await cli("hall", "current", "--city", city.did)).toMatchObject({ ok: true });
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [secondCity] } });
}, 30_000);

test("reading Hall in a local runtime does not sign transient cities into the account", async () => {
  await create();
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true });
  try {
    const { ctx } = runtime.app;
    const commands = ctx.get("model.hall")?.commands;
    if (!commands) throw new Error("Missing Hall");
    ctx.places.add(city);
    expect(await commands.cities.run({})).toMatchObject({ data: { cities: [city] } });
  } finally {
    await runtime.dispose();
  }
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [] } });
}, 30_000);

test("MCP and CLI share offline bookmarks across requests and restarts", async () => {
  await create();
  const session = mcp();
  try {
    expect(await session.call("addCity", secondCity)).toMatchObject({ ok: true });
    expect(await session.call("cities")).toMatchObject({ data: { cities: [{ ...secondCity, quiet: false }] } });
    expect(await session.call("quiet", { city: secondCity.name, on: true })).toMatchObject({ ok: true });
    expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [{ ...secondCity, quiet: true }] } });
    expect(await cli("hall", "quiet", "--input", JSON.stringify({ city: secondCity.did, on: false }))).toMatchObject({ ok: true });
    expect(await session.call("cities")).toMatchObject({ data: { cities: [{ ...secondCity, quiet: false }] } });
  } finally {
    await session.close();
  }
  const next = mcp();
  try {
    expect(await next.call("cities")).toMatchObject({ data: { cities: [{ ...secondCity, quiet: false }] } });
    expect(await next.call("forgetCity", { city: secondCity.did })).toMatchObject({ data: { removed: true } });
    expect(await next.call("quiet", { city: secondCity.did, on: true })).toMatchObject({ ok: false, error: { code: "not_found" } });
  } finally {
    await next.close();
  }
  expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [] } });
}, 30_000);

test("a live MCP session follows changes to the signed-in account without carrying bookmarks over", async () => {
  const first = await create();
  const session = mcp();
  try {
    expect(await session.call("addCity", city)).toMatchObject({ ok: true });
    await create();
    expect(await session.call("cities")).toMatchObject({ data: { cities: [] } });
    expect(await session.call("addCity", secondCity)).toMatchObject({ ok: true });
    expect(await cli("hall", "cities")).toMatchObject({ data: { cities: [secondCity] } });
    await cli("identity", "signOut");
    expect(await session.call("cities")).toMatchObject({ data: { cities: [] } });
    await cli("identity", "unlock", "--did", first);
    expect(await session.call("cities")).toMatchObject({ data: { cities: [city] } });
  } finally {
    await session.close();
  }
}, 30_000);

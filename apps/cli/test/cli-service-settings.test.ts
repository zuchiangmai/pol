import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as cliModules from "@pol/bundle-cli/modules";
import { isValueMap } from "@pol/zu";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { buildDeviceRuntimeBoot, startCommandRuntime } from "../src/runtime.ts";

let dir: string;
const setup = { label: "Local", baseUrl: "https://example.invalid/v1", model: "example-model", activate: true };
const marker = "local-only-fixture-value";

beforeEach(() => {
  vi.stubEnv("POL_CITY", "");
  dir = mkdtempSync(join(tmpdir(), "pol-services-"));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function invoke(...args: string[]) {
  let output = "";
  const code = await runCommandCli([...args, "--dir", dir, "--local", "--json", "--no-daemon"], {
    stdout: (line) => {
      output += line;
    },
    stderr: () => {},
    isTTY: false,
  });
  expect(output.includes(marker)).toBe(false);
  const result: unknown = JSON.parse(output);
  return { code, result };
}

async function cli(...args: string[]) {
  const { code, result } = await invoke(...args);
  expect(code).toBe(0);
  if (!isValueMap(result) || result.ok !== true || !isValueMap(result.data)) throw new Error("Command failed");
  return result.data;
}

async function create() {
  const { did } = await cli("identity", "create", "--no-submit-plc", "--save-recovery");
  if (typeof did !== "string") throw new Error("Missing DID");
  return did;
}

test("guest writes and account changes give actionable results without persisting temporary state", async () => {
  const first = await create();
  await create();
  await cli("identity", "signOut");
  expect(await invoke("identity", "unlock")).toMatchObject({
    code: 1,
    result: { ok: false, error: { code: "not_found", field: "did", nextStep: expect.stringContaining("--did") } },
  });
  expect(await cli("identity", "whoami")).toEqual({});
  expect(await invoke("services", "configurePersonalAi", "--input", JSON.stringify({ ...setup, key: marker }))).toMatchObject({
    code: 1,
    result: { ok: false, error: { code: "forbidden" } },
  });
  expect(await cli("identity", "unlock", "--did", first)).toMatchObject({ active: { did: first, unlocked: true } });
  expect((await cli("services", "status")).personalAi).toBeUndefined();
});

test("service settings survive cold commands only for their owner and stay encrypted on this device", async () => {
  const first = await create();
  await cli("services", "configurePersonalAi", "--input", JSON.stringify({ ...setup, key: marker }));
  await cli("services", "choose", "--service", "example", "--source", "preferred");
  await cli("services", "importEnv", "--text", `FIXTURE_KEY=${marker}`);
  await cli("services", "setKey", "--name", "EXTRA_KEY", "--value", marker);
  const restored = await cli("services", "status");
  expect(restored.personalAi).toMatchObject({ model: setup.model, hasKey: true });
  expect(restored.loose).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "FIXTURE_KEY", secret: true }),
      expect.objectContaining({ name: "EXTRA_KEY", secret: true }),
    ]),
  );
  expect(restored.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: "ai", active: "personal-ai" }),
      expect.objectContaining({ name: "example", chosen: "preferred" }),
    ]),
  );
  for (const file of readdirSync(dir, { withFileTypes: true })) {
    if (file.isFile()) expect(readFileSync(join(dir, file.name)).includes(marker)).toBe(false);
  }
  await create();
  const second = await cli("services", "status");
  expect(second.personalAi).toBeUndefined();
  expect(second.loose).toEqual([]);
  expect(second.rows).not.toContainEqual(expect.objectContaining({ name: "example" }));
  await cli("identity", "unlock", "--did", first);
  expect((await cli("services", "status")).personalAi).toMatchObject({ model: setup.model, hasKey: true });
  const pending = { code: 1, result: { ok: false, error: { code: "needs_approval" } } };
  expect(await invoke("services", "clearPersonalAi")).toMatchObject(pending);
  expect(await invoke("services", "deleteKey", "--name", "EXTRA_KEY")).toMatchObject(pending);
  expect(await cli("services", "status")).toEqual(restored);
  await cli("services", "clearPersonalAi", "--yes");
  await cli("services", "deleteKey", "--name", "EXTRA_KEY", "--yes");
  const cleared = await cli("services", "status");
  expect(cleared.personalAi).toBeUndefined();
  expect(cleared.loose).toEqual([expect.objectContaining({ name: "FIXTURE_KEY", secret: true })]);
}, 30000);

test("long-lived commands drop the previous provider on switch and sign out, and follow other processes", async () => {
  const first = await create();
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true });
  try {
    const services = runtime.app.ctx.get("model.services")?.commands;
    const identity = runtime.app.ctx.get("model.identity")?.commands;
    if (!services || !identity) throw new Error("Missing services or identity");
    expect((await services.configurePersonalAi.run(setup)).ok).toBe(true);
    expect(await services.status.run({})).toMatchObject({ ok: true, data: { personalAi: { model: setup.model } } });
    expect((await identity.create.run({ submitPlc: false })).ok).toBe(true);
    const afterSwitch = await services.status.run({});
    expect(afterSwitch.ok && afterSwitch.data.personalAi).toBeUndefined();
    expect(runtime.app.ctx.get("svc.ai")).toBeUndefined();
    await cli("identity", "unlock", "--did", first);
    await runtime.catchUp();
    expect(runtime.app.ctx.get("svc.ai")).toBeDefined();
    await cli("services", "clearPersonalAi", "--yes");
    await runtime.catchUp();
    expect(runtime.app.ctx.get("svc.ai")).toBeUndefined();
    await cli("services", "configurePersonalAi", "--input", JSON.stringify(setup));
    await runtime.catchUp();
    expect(runtime.app.ctx.get("svc.ai")).toBeDefined();
    await identity.signOut.run({});
    const afterExit = await services.status.run({});
    expect(afterExit.ok && afterExit.data.personalAi).toBeUndefined();
    expect(runtime.app.ctx.get("svc.ai")).toBeUndefined();
  } finally {
    await runtime.dispose();
  }
}, 30000);

test("removing an account discards its local provider settings even when the identity returns", async () => {
  const did = await create();
  await cli("services", "configurePersonalAi", "--input", JSON.stringify(setup));
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true });
  try {
    const identity = runtime.app.ctx.get("model.identity");
    if (!identity) throw new Error("Missing identity");
    const keys = identity.keysStore();
    const held = await keys.get(did);
    if (!held) throw new Error("Missing account");
    expect(runtime.app.ctx.get("svc.ai")).toBeDefined();
    expect((await identity.commands.removeAccount.run({ did })).ok).toBe(true);
    await keys.save(held);
    await runtime.catchUp();
    expect(runtime.app.ctx.get("keys")?.did()).toBe(did);
    expect(runtime.app.ctx.get("svc.ai")).toBeUndefined();
  } finally {
    await runtime.dispose();
  }
}, 30000);

test("another plugin receives the saved provider on a cold start, including the latest model", async () => {
  await create();
  await cli("services", "configurePersonalAi", "--input", JSON.stringify({ ...setup, key: marker }));
  const runtime = await startCommandRuntime({ profile: "cli", target: "archive", dir, local: true });
  try {
    const first = runtime.app.ctx.get("svc.ai");
    if (!first) throw new Error("Missing saved provider");
    expect(await first.call("state", {})).toMatchObject({ model: setup.model });
    let accepted = false;
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      accepted = url === `${setup.baseUrl}/chat/completions` && new Headers(init.headers).get("authorization") === `Bearer ${marker}`;
      return Response.json({ choices: [{ message: { content: "ok" } }] });
    });
    await first.call("chat", { messages: [{ role: "user", content: "test" }] });
    expect(accepted).toBe(true);
    const services = runtime.app.ctx.get("model.services")?.commands;
    if (!services) throw new Error("Missing services");
    const changedHost = await services.configurePersonalAi.run({ ...setup, baseUrl: "https://another.invalid/v1" });
    expect(changedHost.ok).toBe(false);
    expect(await services.status.run({})).toMatchObject({ ok: true, data: { personalAi: { baseUrl: setup.baseUrl } } });
    await cli("services", "configurePersonalAi", "--input", JSON.stringify({ ...setup, model: "another-model" }));
    await runtime.catchUp();
    expect(await runtime.app.ctx.get("svc.ai")?.call("state", {})).toMatchObject({ model: "another-model" });
  } finally {
    await runtime.dispose();
  }
}, 30000);

test("unreadable local settings disable the stale provider without blocking account access or overwriting data", async () => {
  const did = await create();
  await cli("services", "configurePersonalAi", "--input", JSON.stringify(setup));
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true });
  try {
    const services = runtime.app.ctx.get("model.services")?.commands;
    const kv = runtime.app.ctx.get("keys")?.keyring();
    if (!kv || !services) throw new Error("Missing local services");
    const name = `services:${did}`;
    const saved = await kv.get(name);
    if (!saved) throw new Error("Missing settings");
    const broken = new Uint8Array([0]);
    expect(runtime.app.ctx.get("svc.ai")).toBeDefined();
    await kv.put(name, broken);
    await runtime.catchUp();
    expect(runtime.app.ctx.get("svc.ai")).toBeUndefined();
    expect((await services.status.run({})).ok).toBe(false);
    expect((await services.configurePersonalAi.run(setup)).ok).toBe(false);
    expect(await kv.get(name)).toEqual(broken);
    await kv.put(name, saved);
    await runtime.catchUp();
    expect(runtime.app.ctx.get("svc.ai")).toBeDefined();
    const write = vi.spyOn(kv, "put").mockRejectedValueOnce(new Error("Storage unavailable"));
    try {
      expect((await services.configurePersonalAi.run({ ...setup, model: "unsaved" })).ok).toBe(false);
      expect(await services.status.run({})).toMatchObject({ ok: true, data: { personalAi: { model: setup.model } } });
      expect(await kv.get(name)).toEqual(saved);
    } finally {
      write.mockRestore();
    }
  } finally {
    await runtime.dispose();
  }
}, 30000);

test("cold commands without a service dependency keep the Services app disabled", async () => {
  await create();
  const shipped = vi.spyOn(cliModules, "readShippedEntries").mockReturnValue([
    {
      name: "example",
      version: "1.0.0",
      title: "Example",
      summary: "Example",
      category: "tools",
      icon: "",
      color: "",
      default: false,
      for: [],
      desk: false,
      cid: "",
      grants: {},
      services: [],
    },
  ]);
  try {
    for (const target of ["notes", "example"]) {
      const { overlay } = await buildDeviceRuntimeBoot({ profile: "cli", dir, local: true, target });
      expect(overlay.patches).toContainEqual({ op: "disabled", id: "app-services", disabled: true });
    }
  } finally {
    shipped.mockRestore();
  }
}, 30000);

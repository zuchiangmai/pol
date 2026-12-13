import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { runCommandCli } from "../src/command.ts";
import { type CommandRuntime, startCommandRuntime } from "../src/runtime.ts";

function device() {
  const dir = mkdtempSync(join(tmpdir(), "pol-account-"));
  vi.stubEnv("POL_CITY", undefined);
  vi.stubEnv("POL_DAEMON_BROKER", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  const run = async (argv: string[], expectedDid?: string | null, warmRuntime?: CommandRuntime) => {
    const out: string[] = [];
    const code = await runCommandCli(
      [...argv, "--local", "--dir", dir, "--json"],
      { stdout: (line) => out.push(line), stderr: () => {}, isTTY: false },
      { ...(expectedDid !== undefined ? { expectedDid } : {}), ...(warmRuntime ? { warmRuntime } : {}) },
    );
    expect(out).toHaveLength(1);
    const result: unknown = JSON.parse(out[0] ?? "");
    return { code, result };
  };
  const create = async () => {
    const { code, result } = await run(["identity", "create", "--no-submit-plc", "--no-daemon"]);
    expect(code).toBe(0);
    const data = result && typeof result === "object" && "data" in result ? result.data : undefined;
    if (!data || typeof data !== "object" || !("did" in data) || typeof data.did !== "string") throw new Error("Missing identity");
    return data.did;
  };
  return { dir, run, create };
}

const changed = { code: 1, result: { ok: false, error: { code: "conflict", field: "expectedDid", retryable: false } } };

test("a draft made before an external switch cannot write to the next account", async () => {
  const { run, create } = device();
  const first = await create();
  const second = await create();
  const write = ["notes", "write", "--text", "Pending draft"];
  expect(await run([...write, "--yes"], first)).toMatchObject(changed);
  expect(await run(["notes", "list"], second)).toMatchObject({ code: 0, result: { data: { notes: [] } } });
  expect(await run(write, second)).toMatchObject({ code: 0, result: { data: { written: true } } });
  expect(await run(["notes", "list"], first)).toMatchObject(changed);
  expect(await run(["identity", "signOut"], first)).toMatchObject(changed);
  expect(await run(["identity", "unlock", "--did", first], first)).toMatchObject(changed);
  expect(await run(["identity", "whoami"])).toMatchObject({ result: { data: { active: { did: second } } } });
}, 30_000);

test("guarded dispatch remains local with a running daemon and enforces scoped passes", async () => {
  const { dir, run, create } = device();
  const first = await create();
  const daemon = await startCommandRuntime({ profile: "daemon", dir, local: true });
  try {
    vi.stubEnv("POL_DAEMON", "1");
    const second = await create();
    const write = ["notes", "write", "--text", "Pending draft"];
    expect(await run(write, first)).toMatchObject(changed);
    const pass = JSON.stringify({ type: "cap/grant", allow: ["notes.list"] });
    expect(await run([...write, "--pass", pass], second)).toMatchObject({ result: { error: { code: "forbidden" } } });
    expect(await run(["notes", "list"])).toMatchObject({ code: 0, result: { data: { notes: [] } } });
    vi.stubEnv("POL_DAEMON_BROKER", "test-broker");
    expect(await run(write, second)).toMatchObject({ result: { error: { code: "forbidden" } } });
  } finally {
    await daemon.app.ctx.daemon.shutdown();
    await daemon.dispose({ flush: false });
  }
}, 30_000);

test("an account switch during a confirmation cancels the original action", async () => {
  const { dir, run, create } = device();
  const first = await create();
  const runtime = await startCommandRuntime({ profile: "cli", dir, local: true });
  try {
    let second = "";
    runtime.app.ctx.confirm.setHandler(async () => {
      second = await create();
      return true;
    });
    const errors: string[] = [];
    const code = await runCommandCli(
      ["identity", "removeAccount", "--local", "--dir", dir],
      { stdout: () => {}, stderr: (line) => errors.push(line), isTTY: true },
      { expectedDid: first, warmRuntime: runtime },
    );
    expect(code).toBe(1);
    expect(errors.join(" ")).toContain("The active account changed.");
    expect(await run(["identity", "whoami"])).toMatchObject({ result: { data: { active: { did: second } } } });
  } finally {
    await runtime.dispose({ flush: false });
  }
}, 30_000);

test("guarded calls follow external sign-in and sign-out before reading or issuing an approval", async () => {
  const { dir, run, create } = device();
  const did = await create();
  const runtime = await startCommandRuntime({ profile: "cli", dir, local: true });
  try {
    expect(await run(["identity", "whoami"], null, runtime)).toMatchObject(changed);
    expect(await run(["identity", "signOut"], did)).toMatchObject({ code: 0 });
    const stale = await run(["identity", "removeAccount"], did, runtime);
    expect(stale).toMatchObject(changed);
    expect(stale.result).not.toHaveProperty("approval");
    expect(await run(["identity", "whoami"], null, runtime)).toMatchObject({ code: 0, result: { data: {} } });
    expect(await run(["identity", "unlock", "--did", did], null)).toMatchObject({ code: 0 });
    expect(await run(["identity", "whoami"], null, runtime)).toMatchObject(changed);
    expect(await run(["identity", "whoami"], did, runtime)).toMatchObject({
      code: 0,
      result: { data: { active: { did } } },
    });
  } finally {
    await runtime.dispose({ flush: false });
  }
}, 30_000);

test("a warm device keeps records, attachments and drafts in the active DID's Pod through external and local switches", async () => {
  const { dir, run, create } = device();
  const first = await create();
  const runtime = await startCommandRuntime({ profile: "cli", dir, local: true });
  const root = runtime.app.ctx;
  const caller = root
    .intercept("data", { read: ["draft/item"], write: ["draft/item"] })
    .intercept("files", { write: ["text/plain"] })
    .intercept("keys", { types: ["pol/note"] });
  const drafts = () => caller.data.read("draft/item");
  const entries = () => root.store.localQuery({ by: first, type: "pol/note" });
  const bytes = new TextEncoder().encode("first attachment");
  try {
    await caller.data.write("draft/item", "one", { text: "first" });
    const file = await caller.files.put(bytes, "text/plain");
    await caller.store.write({ type: "pol/note", key: "one", to: first, body: { text: "first", file: file.ref } });
    expect(await entries()).toHaveLength(1);
    expect(await drafts()).toHaveLength(1);
    const second = await create();
    expect(await run(["identity", "whoami"], second, runtime)).toMatchObject({ code: 0 });
    expect(await entries()).toHaveLength(0);
    expect(await drafts()).toHaveLength(0);
    expect(await root.files.bytesLocal(file.cid)).toBeUndefined();
    expect(root.store.inspect().dbName).toBe(`pol-records:${second}`);
    await caller.data.write("draft/item", "one", { text: "second" });
    expect(await run(["identity", "signOut"], second, runtime)).toMatchObject({ code: 0 });
    expect(await entries()).toHaveLength(0);
    expect(await drafts()).toHaveLength(0);
    expect(await root.files.bytesLocal(file.cid)).toBeUndefined();
    await caller.data.write("draft/item", "one", { text: "guest" });
    expect(await drafts()).toMatchObject([{ value: { text: "guest" } }]);
    expect(readdirSync(dir).filter((name) => name.startsWith("data-") && name.includes("visitor"))).toEqual([]);
    expect(await run(["identity", "unlock", "--did", first], null, runtime)).toMatchObject({ code: 0 });
    expect(root.store.inspect().dbName).toBe(`pol-records:${first}`);
    expect(await entries()).toHaveLength(1);
    expect(await drafts()).toMatchObject([{ value: { text: "first" } }]);
    expect(await root.files.bytesLocal(file.cid)).toEqual(bytes);
    expect(await run(["identity", "unlock", "--did", second], first, runtime)).toMatchObject({ code: 0 });
    expect(await drafts()).toMatchObject([{ value: { text: "second" } }]);
  } finally {
    await runtime.dispose({ flush: false });
  }
}, 30_000);

test("independent accounts can reuse an idempotency key without replaying another account's result", async () => {
  const { run, create } = device();
  const first = await create();
  const write = (text: string) => ["notes", "write", "--text", text, "--idempotency-key", "same-retry-key"];
  expect(await run(write("A"), first)).toMatchObject({ code: 0 });
  const second = await create();
  expect(await run(write("B"), second)).toMatchObject({ code: 0 });
  expect(await run(write("B"), second)).toMatchObject({ code: 0 });
  expect(await run(["notes", "list"], second)).toMatchObject({ result: { data: { notes: [{ text: "B" }] } } });
  expect(await run(["identity", "unlock", "--did", first], second)).toMatchObject({ code: 0 });
  expect(await run(write("A"), first)).toMatchObject({ code: 0 });
  expect(await run(["notes", "list"], first)).toMatchObject({ result: { data: { notes: [{ text: "A" }] } } });
}, 30_000);

test("a warm reader retries an external write when its SQLite delta or payload was unavailable", async () => {
  const { dir, run, create } = device();
  const did = await create();
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true });
  try {
    const root = runtime.app.ctx;
    const db = root.nodeStorage.recordDb(root.store.inspect().dbName);
    const list = async () => (await runtime.commandsOf("notes"))?.list?.run({}, runtime.dispatchEnv("notes"));
    expect(await list()).toMatchObject({ ok: true, data: { notes: [] } });
    const before = root.store.currentWatermark();
    expect(await run(["notes", "write", "--text", "new"], did)).toMatchObject({ code: 0 });
    const delta = await db.deltaSince(before.seq);
    expect(delta.cids.length).toBeGreaterThan(0);
    const interrupted = new Error("Interrupted read");
    vi.spyOn(db, "deltaSince")
      .mockRejectedValueOnce(interrupted)
      .mockResolvedValueOnce({ ...delta, records: [], truncated: true });
    vi.spyOn(db, "records").mockRejectedValueOnce(interrupted);
    for (let i = 0; i < 2; i++) {
      await expect(runtime.catchUp()).rejects.toThrow("Interrupted read");
      expect(root.store.currentWatermark()).toEqual(before);
    }
    expect(await runtime.catchUp()).toBeGreaterThan(0);
    expect(await list()).toMatchObject({ ok: true, data: { notes: [{ text: "new" }] } });
  } finally {
    vi.restoreAllMocks();
    await runtime.dispose({ flush: false });
  }
}, 30_000);

test("a local mutation between an external write and catch-up cannot hide the external change", async () => {
  const { dir, run, create } = device();
  const did = await create();
  const runtime = await startCommandRuntime({ profile: "mcp", dir, local: true });
  try {
    const root = runtime.app.ctx;
    const list = async () => (await runtime.commandsOf("notes"))?.list?.run({}, runtime.dispatchEnv("notes"));
    expect(await list()).toMatchObject({ ok: true, data: { notes: [] } });
    expect(await run(["notes", "write", "--text", "external"], did)).toMatchObject({ code: 0 });
    const local = root.intercept("keys", { types: ["sample/other"] });
    await local.store.write({ type: "sample/other", key: "item", to: did, body: { text: "local" } });
    await runtime.catchUp();
    expect(await list()).toMatchObject({ ok: true, data: { notes: [{ text: "external" }] } });
  } finally {
    await runtime.dispose({ flush: false });
  }
}, 30_000);

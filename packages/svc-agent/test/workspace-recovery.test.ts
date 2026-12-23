import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Storage } from "@pol/host";
import { KeyState, memoryQuota } from "@pol/svc-kit";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { DEFAULT_CHECKPOINT_KEEP_COUNT, LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import { PolSessionMetaDoc } from "../src/pi-extensions.ts";
import type { SandboxBackend } from "../src/sandbox.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { createBuiltinTools, ToolRegistry } from "../src/tools.ts";

const city = "did:zu:cccccccccccccccccccccccc";
const asker = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const cleanup: Array<() => void> = [];

afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "pol-agent-restore-"));
  cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

async function mount(root: string, closeSandboxOnDone = true, hasGate = true) {
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vm"));
  const config = Config({});
  const { meter } = memoryQuota(() => 10_000).register(agentMeter(config));
  const history: string[][] = [];
  const faults = { chatOnly: false, readOnly: false, exports: 0, missing: false, refuseBoot: false, emptyExport: false, failedExports: 0 };
  const base = vm.sandbox();
  const sandbox = {
    ...base,
    hasSession: () => vm.vmDirs.size > 0,
    async checkSession() {
      return !faults.missing;
    },
    async ensureSession() {
      if (faults.refuseBoot) throw new Error("The cloud computer is unavailable.");
    },
    async exportWorkspace(...args: Parameters<NonNullable<SandboxBackend["exportWorkspace"]>>) {
      faults.exports++;
      if (faults.failedExports > 0) {
        faults.failedExports--;
        throw new Error("Cannot export this time");
      }
      if (faults.emptyExport) return new Uint8Array();
      if (!base.exportWorkspace) throw new Error("Expected workspace export");
      return base.exportWorkspace(...args);
    },
  };
  const checkpoints = new LocalDiskCheckpointStore(root);
  const { runner, gate } = agentProvider({
    city,
    config,
    store,
    storage,
    meter,
    checkpoints,
    closeSandboxOnDone,
    tools: new ToolRegistry(createBuiltinTools({ store, storage, getSandbox: () => sandbox, sandboxTimeoutMs: config.sandboxTimeoutMs })),
    getSandbox: () => sandbox,
    ...(hasGate ? { getPublicGateUrl: vm.getPublicGateUrl } : {}),
    keys: new KeyState("mock"),
    completer: {
      provider: "Mock",
      model: "restore",
      async chat(req) {
        if (!faults.chatOnly && req.messages.at(-1)?.role === "user") {
          return {
            model: "restore",
            tokens: 5,
            cut: false,
            text: "",
            calls: [
              faults.readOnly
                ? { id: `files-${history.length}`, type: "function", function: { name: "ls", arguments: '{"path":"."}' } }
                : {
                    id: `files-${history.length}`,
                    type: "function",
                    function: { name: "write", arguments: JSON.stringify({ path: ".pol-turn-marker", content: String(history.length) }) },
                  },
            ],
          };
        }
        history.push(req.messages.filter((msg) => msg.role === "user").map((msg) => msg.content));
        return { model: "restore", tokens: 5, cut: false, text: "Finished" };
      },
    },
    is: () => true,
  });
  vm.attach(gate);
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    runner.dispose();
    await store.close();
    storage.close();
  }
  cleanup.push(close);
  return { runner, store, vm, sandbox, history, faults, checkpoints, gate, close, meter };
}

function attachment(name: string) {
  return { name, mime: "text/plain", text: name };
}

test("only offline Recap restores with a deck size the transfer from the compressed archive", async () => {
  const h = await mount(workspace());
  const load = vi.spyOn(h.sandbox, "importWorkspace").mockResolvedValue(undefined);
  const job = { id: "restore", city, asker, owner: asker };
  const source = { id: "b1".repeat(16), event: `${asker}~talk`, from: [`${asker}~recording`], pictures: [], transcript: "text" };
  const deck = { ...source, presentationFile: { cid: "slides", mime: "application/pdf", size: 100 } };
  const recap = vi.spyOn(h.store, "recap");
  const signal = new AbortController().signal;
  const archive = new Uint8Array(131_073);
  const restore = (net: boolean) => h.runner["importSandboxWorkspace"](h.sandbox, job, archive, 120_000, signal, net);
  recap.mockReturnValue(deck);
  await restore(false);
  expect(load).toHaveBeenLastCalledWith(job.id, archive, 120_000, signal, false, undefined, undefined, false, 122_000);
  await restore(true);
  expect(load).toHaveBeenLastCalledWith(
    job.id,
    archive,
    120_000,
    signal,
    true,
    expect.objectContaining({ mode: "pull" }),
    undefined,
    false,
  );
  recap.mockReturnValue(source);
  await restore(false);
  expect(load).toHaveBeenLastCalledWith(job.id, archive, 120_000, signal, false, undefined, undefined, false, 120_000);
  recap.mockReturnValue(undefined);
  await restore(false);
  expect(load).toHaveBeenLastCalledWith(job.id, archive, 120_000, signal, false, undefined, undefined, false, 120_000);
  expect(load).toHaveBeenCalledTimes(4);
});

test("a computer that cannot reach the gate restores and saves in one direct transfer sized to the archive", async () => {
  const h = await mount(workspace());
  const reach = vi.fn(() => false);
  Object.assign(h.sandbox, { canReachHost: reach });
  const load = vi.spyOn(h.sandbox, "importWorkspace").mockRejectedValue(new Error("sandbox timed out after 170000ms"));
  const save = vi.spyOn(h.sandbox, "exportWorkspace").mockResolvedValue(new Uint8Array([1]));
  const job = { id: "restore", city, asker, owner: asker };
  const signal = new AbortController().signal;
  const archive = new Uint8Array(50 * 131_072);
  await expect(h.runner["importSandboxWorkspace"](h.sandbox, job, archive, 120_000, signal, undefined)).rejects.toThrow(/timed out/);
  expect(load).toHaveBeenCalledTimes(1);
  const [restoredId, restoredBytes, ...restoreArgs] = load.mock.calls[0] ?? [];
  expect(restoredId).toBe(job.id);
  expect(restoredBytes).toBe(archive);
  expect(restoreArgs).toEqual([120_000, signal, undefined, undefined, undefined, false, 170_000]);
  expect(reach).toHaveBeenCalledWith(job.id, undefined);
  await h.runner["exportSandboxWorkspace"](h.sandbox, job as never, 120_000, signal, undefined);
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenCalledWith(job.id, 120_000, signal, undefined, undefined);
});

test("a cold personal chat reuses restored materials but updates changed and new inputs", async () => {
  const root = workspace();
  const first = await mount(root);
  const files = Array.from({ length: 40 }, (_, i) => ({
    name: `page-${i}.bin`,
    mime: "application/octet-stream",
    base64: randomBytes(i === 0 ? 512_000 : 85_000).toString("base64"),
  }));
  const { job } = first.runner.start(asker, {
    bot: "editor",
    continueBot: true,
    ask: "Read the sources",
    attachments: [...files, attachment("notes")],
  });
  await first.runner.drain();
  expect(first.store.getJob(job)?.state).toBe("done");
  await first.close();

  const next = await mount(root, false);
  next.runner.say(asker, job, "Write the article", {
    attachments: [{ ...attachment("notes"), text: "edits" }, attachment("outline")],
  });
  await next.runner.drain();
  expect(next.store.getJob(job)?.state).toBe("done");
  expect(next.history.at(-1)).toEqual(["Read the sources", "Write the article"]);
  const dir = next.vm.vmDirs.values().next().value?.workspace;
  if (!dir) throw new Error("Expected the original conversation's workspace");
  for (const file of files) expect(readFileSync(join(dir, "bots", "editor", "inputs", file.name)).toString("base64")).toBe(file.base64);
  expect(readFileSync(join(dir, "bots", "editor", "inputs/notes"), "utf8")).toBe("edits");
  expect(readFileSync(join(dir, "bots", "editor", "inputs/outline"), "utf8")).toBe("outline");
  expect(next.vm.rawCommands.filter((command) => command.includes("dd of="))).toHaveLength(0);
  expect(next.vm.rawCommands.filter((command) => command.startsWith("ssh ")).length).toBeLessThan(12);
});

test.each(["unavailable", "broken"])("a cold workspace restores generated CID files when the public gate is %s", async (gate) => {
  const root = workspace();
  const first = await mount(root, false);
  const { job } = first.runner.start(asker, { bot: "editor", continueBot: true, ask: "Create a file" });
  await first.runner.drain();
  const workspaceDir = first.vm.vmDirs.values().next().value?.workspace;
  if (!workspaceDir) throw new Error("Expected the first workspace");
  const bytes = randomBytes(90_000);
  writeFileSync(join(workspaceDir, "bots/editor/generated.bin"), bytes);
  first.runner.say(asker, job, "Save the file");
  await first.runner.drain();
  expect(first.store.getJob(job)?.state).toBe("done");
  await first.close();

  const next = await mount(root, false, gate === "broken");
  let downloads = 0;
  next.vm.attach({
    async handle(request) {
      if (new URL(request.url).pathname.includes("/transfer/blob/")) {
        downloads++;
        return new Response(null, { status: 503 });
      }
      return next.gate.handle(request);
    },
  });
  next.runner.say(asker, job, "Restore the file");
  await next.runner.drain();
  expect(downloads).toBe(gate === "broken" ? 1 : 0);
  expect(next.store.getJob(job)?.state).toBe("done");
  const restored = next.vm.vmDirs.values().next().value?.workspace;
  if (!restored) throw new Error("Expected a restored workspace");
  expect(readFileSync(join(restored, "bots/editor/generated.bin")).equals(bytes)).toBe(true);
});

test("missing blobs and same-size replacements are staged even after a successful archive pull", async () => {
  const root = workspace();
  const first = await mount(root);
  const binary = (name: string) => ({ name, mime: "application/octet-stream", base64: randomBytes(90_000).toString("base64") });
  const missing = binary("a.bin");
  const updated = binary("b.bin");
  const { job } = first.runner.start(asker, { ask: "Save the inputs", attachments: [missing, binary("b.bin")] });
  await first.runner.drain();
  expect(first.store.getJob(job)?.state).toBe("done");
  await first.close();
  const next = await mount(root, false);
  let pulls = 0;
  next.vm.attach({
    async handle(request) {
      if (new URL(request.url).pathname.includes("/transfer/blob/") && pulls++ === 0) return new Response(null, { status: 404 });
      return next.gate.handle(request);
    },
  });
  next.runner.say(asker, job, "Check both inputs", { attachments: [updated] });
  await next.runner.drain();
  expect(next.store.getJob(job)?.state).toBe("done");
  expect(pulls).toBe(2);
  const dir = next.vm.vmDirs.values().next().value?.workspace;
  if (!dir) throw new Error("Expected the restored workspace");
  for (const file of [missing, updated])
    expect(readFileSync(join(dir, "bots", `.task-${job}`, "inputs", file.name)).toString("base64")).toBe(file.base64);
});

test("a branch still has its source workspace and all input files after a queued restart and another message", async () => {
  const root = workspace();
  const first = await mount(root);
  const source = first.runner.start(asker, { ask: "Source", attachments: [attachment("original")] });
  await first.runner.drain();
  const { job } = first.runner.start(asker, { ask: "Branch", fromJob: source.job, attachments: [attachment("branch")] });
  await first.close();

  const next = await mount(root, false);
  next.runner.say(asker, job, "Add this", { attachments: [attachment("later")] });
  await next.runner.drain();
  expect(next.store.getJob(job)?.state).toBe("done");
  expect(next.history.at(-1)).toEqual(["Source", "Branch", "Add this"]);
  const dir = next.vm.vmDirs.values().next().value?.workspace;
  if (!dir) throw new Error("Expected the resumed workspace");
  for (const name of ["original", "branch", "later"])
    expect(readFileSync(join(dir, "bots", `.task-${job}`, "inputs", name), "utf8")).toBe(name);
});

test("a branch can chat before importing its files without forking Pi again", async () => {
  const h = await mount(workspace(), false);
  const source = h.runner.start(asker, { ask: "Source" });
  await h.runner.drain();
  h.faults.chatOnly = true;
  const { job } = h.runner.start(asker, { ask: "Branch", fromJob: source.job });
  await h.runner.drain();
  expect(h.store.getCheckpointState(job, 2)?.workspaceSeq).toBe(1);
  expect(await h.store.homeConversation(job)).toBe(h.store.getJob(job)?.conversationId);
  h.faults.chatOnly = false;
  h.runner.say(asker, job, "Read files");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["Source", "Branch", "Read files"]);
});

test.each(["local", "provider"])("a %s eviction restores the Pi session even when the runner remembers a live VM", async (eviction) => {
  const h = await mount(workspace(), false);
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  if (eviction === "local") await h.sandbox.closeSession?.(teamComputerKey(city, asker));
  else {
    h.faults.missing = true;
    const dir = h.vm.vmDirs.values().next().value?.workspace;
    if (!dir) throw new Error("Expected the original workspace");
    rmSync(dir, { recursive: true, force: true });
  }
  h.runner.say(asker, job, "Next");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["First", "Next"]);
});

test("memory edits after eviction cannot start a blank computer over saved files", async () => {
  const h = await mount(workspace(), false);
  const bot = "editor";
  const { job } = h.runner.start(asker, { bot, ask: "Start" });
  await h.runner.drain();
  const dir = h.vm.vmDirs.values().next().value?.workspace;
  if (!dir) throw new Error("Expected the original workspace");
  writeFileSync(join(dir, "bots", bot, "report.txt"), "Saved work");
  h.runner.say(asker, job, "Save");
  await h.runner.drain();
  await h.sandbox.closeSession?.(teamComputerKey(city, asker));
  const before = h.vm.rawCommands.length;
  h.store.saveMemory({ city, owner: asker, bot, topic: "Style", text: "Write briefly.", now: 1 });
  await h.runner.refreshBotWorkspaces(asker, bot);
  expect(h.vm.rawCommands).toHaveLength(before);
  h.runner.say(asker, job, "Open the report");
  await h.runner.drain();
  const restored = h.vm.vmDirs.values().next().value?.workspace;
  if (!restored) throw new Error("Expected the restored workspace");
  expect(readFileSync(join(restored, "bots", bot, "report.txt"), "utf8")).toBe("Saved work");
  expect(readFileSync(join(restored, "bots", bot, "MEMORY.md"), "utf8")).toContain("Write briefly.");
});

test("damage detected while starting a tool cannot run it on an older archive", async () => {
  const root = workspace();
  const h = await mount(root, false);
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  h.runner.say(asker, job, "Second");
  await h.runner.drain();
  const dir = join(root, "agent-checkpoints", city.replaceAll(":", "_"), asker.replaceAll(":", "_"), job);
  const exports = h.faults.exports;
  const load = vi.spyOn(h.sandbox, "importWorkspace");
  const open = vi.spyOn(h.sandbox, "openExecutionEnv");
  let checked = false;
  h.sandbox.checkSession = async () => {
    checked = true;
    writeFileSync(join(dir, "2.tar.zst"), "damaged");
    return false;
  };
  h.runner.say(asker, job, "Use the second version");
  await h.runner.drain();
  expect(checked).toBe(true);
  expect(["failed", "stopped"]).toContain(h.store.getJob(job)?.state);
  expect(load).not.toHaveBeenCalled();
  expect(open).not.toHaveBeenCalled();
  expect(h.faults.exports).toBe(exports);
  expect(h.store.selectedWorkspace(job)).toBe(2);
});

test("only a new private job for the same Bot inherits its files through a chat-only start", async () => {
  const root = workspace();
  const h = await mount(root, false);
  const bot = "editor";
  const source = h.runner.start(asker, { bot, ask: "Start" });
  await h.runner.drain();
  const dir = h.vm.vmDirs.values().next().value?.workspace;
  if (!dir) throw new Error("Expected the original workspace");
  writeFileSync(join(dir, "bots", bot, "private.txt"), "private");
  h.runner.say(asker, source.job, "Save files");
  await h.runner.drain();
  h.faults.chatOnly = true;
  const exports = h.faults.exports;
  const context = { id: "a".repeat(24), title: "Project", tasks: [] };
  const other = h.runner.start(asker, {
    bot,
    id: `dmp_${"a".repeat(24)}_${"b".repeat(64)}`,
    continueBot: false,
    ask: "Other scope",
    projectContext: JSON.stringify(context),
  });
  await h.runner.drain();
  expect(h.store.workspaceVersion(other.job, 1)).toBeNull();
  expect(h.store.getBotHead(city, asker, bot)?.latestCkptJobId).toBe(source.job);
  const { job } = h.runner.start(asker, { bot, continueBot: false, ask: "Chat" });
  await h.runner.drain();
  h.runner.say(asker, job, "Continue");
  await h.runner.drain();
  expect(h.faults.exports).toBe(exports);
  expect(h.store.getComputer(teamComputerKey(city, asker))?.homeSeq).toBe(2);
  await h.close();
  const next = await mount(root, false);
  next.runner.say(asker, job, "Read files");
  await next.runner.drain();
  const restored = next.vm.vmDirs.values().next().value?.workspace;
  if (!restored) throw new Error("Expected the private workspace");
  expect(readFileSync(join(restored, "bots", bot, "private.txt"), "utf8")).toBe("private");
});

test("a plain task saves a conversation without a computer", async () => {
  const h = await mount(workspace());
  h.faults.refuseBoot = true;
  h.faults.chatOnly = true;
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  expect(h.history).toEqual([["First"]]);
  expect(h.store.getJob(job)?.state).toBe("done");
  expect(h.store.getCheckpointState(job, 1)).toMatchObject({ workspaceArchive: false, workspaceSeq: null });
  expect(h.vm.rawCommands).toEqual([]);
  expect(h.faults.exports).toBe(0);
});

test("a text-only checkpoint can be branched or rewound before the first computer request", async () => {
  const root = workspace();
  const first = await mount(root);
  first.faults.chatOnly = true;
  const { job } = first.runner.start(asker, { ask: "Draft by Thursday" });
  await first.runner.drain();
  first.runner.say(asker, job, "Move to Friday");
  await first.runner.drain();
  const branch = first.runner.start(asker, { ask: "Confirm", fromJob: job });
  await first.runner.drain();
  expect(first.history.at(-1)).toEqual(["Draft by Thursday", "Move to Friday", "Confirm"]);
  expect(first.store.getJob(branch.job)?.state).toBe("done");
  for (const id of [job, branch.job]) {
    const conversation = first.store.getJob(id)?.conversationId as ConversationId;
    expect(await first.store.runtime.harness.snapshot(PolSessionMetaDoc, conversation, BACKGROUND_CONTEXT)).toMatchObject({
      jobId: id,
      owner: asker,
    });
  }
  await first.runner.restore(asker, { job, seq: 1 });
  expect(first.vm.rawCommands).toEqual([]);
  await first.close();
  const next = await mount(root);
  next.runner.say(asker, job, "Read the files");
  await next.runner.drain();
  expect(next.history.at(-1)).toEqual(["Draft by Thursday", "Read the files"]);
  expect(next.faults.exports).toBe(1);
});

test("file versions survive chat, pruning, restart and a branch without rewinding Pi", async () => {
  const root = workspace();
  const first = await mount(root, false);
  const { job } = first.runner.start(asker, { ask: "Draft" });
  await first.runner.drain();
  const dir = first.vm.vmDirs.values().next().value?.workspace;
  if (!dir) throw new Error("Expected the workspace");
  writeFileSync(join(dir, "draft.txt"), "saved");
  first.runner.say(asker, job, "Save");
  await first.runner.drain();
  const exports = first.faults.exports;
  first.faults.chatOnly = true;
  const edits = Array.from({ length: DEFAULT_CHECKPOINT_KEEP_COUNT + 1 }, (_, i) => `Edit ${i}`);
  for (const edit of edits) {
    first.runner.say(asker, job, edit);
    await first.runner.drain();
  }
  expect(first.faults.exports).toBe(exports);
  const seq = edits.length + 2;
  expect(first.store.getCheckpointState(job, seq)).toMatchObject({ workspaceSeq: 2 });
  expect(first.checkpoints.list(city, asker, job).map((c) => c.seq)).toContain(2);
  await first.close();
  const next = await mount(root, false);
  next.runner.say(asker, job, "Apply");
  await next.runner.drain();
  expect(next.history.at(-1)).toEqual(["Draft", "Save", ...edits, "Apply"]);
  const restored = next.vm.vmDirs.values().next().value?.workspace;
  if (!restored) throw new Error("Expected the restored workspace");
  expect(readFileSync(join(restored, "draft.txt"), "utf8")).toBe("saved");
  const branch = next.runner.start(asker, { ask: "Branch", fromJob: job, fromCheckpoint: seq });
  await next.runner.drain();
  expect(next.store.getJob(branch.job)?.state).toBe("done");
  expect(next.history.at(-1)).toEqual(["Draft", "Save", ...edits, "Branch"]);
});

test("a damaged archive falls back to the newest verified one and an unreadable history never starts fresh", async () => {
  const root = workspace();
  const h = await mount(root);
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  h.runner.say(asker, job, "Second");
  await h.runner.drain();
  const dir = join(root, "agent-checkpoints", city.replaceAll(":", "_"), asker.replaceAll(":", "_"), job);
  expect(existsSync(join(dir, "2.tar.zst"))).toBe(true);
  writeFileSync(join(dir, "2.tar.zst"), "damaged");
  h.runner.say(asker, job, "Third");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["First", "Third"]);
  expect(h.store.eventsAfter(job, 0).some((event) => event.kind === "checkpoint" && JSON.parse(event.data).restoredSeq === 1)).toBe(true);
  writeFileSync(join(dir, "manifest.json"), "[]");
  h.runner.say(asker, job, "Fourth");
  await h.runner.drain();
  expect(h.history).toHaveLength(3);
  expect(h.store.getJob(job)).toMatchObject({ state: "failed", error: expect.stringMatching(/workspace/i) });
});

test("pure chat cannot make a failed export look like a saved workspace", async () => {
  const h = await mount(workspace(), false);
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  h.faults.emptyExport = true;
  h.runner.say(asker, job, "Second");
  await h.runner.drain();
  expect(h.store.getCheckpointState(job, 2)?.workspaceUnavailable).toBe(true);
  h.faults.chatOnly = true;
  const count = h.vm.rawCommands.length;
  h.runner.say(asker, job, "Chat");
  await h.runner.drain();
  expect(h.vm.rawCommands).toHaveLength(count);
  expect(h.store.getCheckpointState(job, 3)?.workspaceUnavailable).toBe(true);
  expect(h.store.selectedWorkspace(job)).toBe(1);
  h.faults.chatOnly = false;
  h.faults.emptyExport = false;
  await h.sandbox.closeSession?.(teamComputerKey(city, asker));
  h.runner.say(asker, job, "Open");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["First", "Open"]);
});

test("an empty export never replaces the last full workspace when older snapshots are pruned", async () => {
  const h = await mount(workspace(), false);
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  h.faults.emptyExport = true;
  for (let i = 0; i < DEFAULT_CHECKPOINT_KEEP_COUNT; i++) {
    h.runner.say(asker, job, "Again");
    await h.runner.drain();
  }
  expect(h.store.getCheckpointState(job, 1)?.workspaceArchive).toBe(true);
  expect(h.checkpoints.list(city, asker, job)).toHaveLength(DEFAULT_CHECKPOINT_KEEP_COUNT);
  await h.sandbox.closeSession?.(teamComputerKey(city, asker));
  h.faults.emptyExport = false;
  h.runner.say(asker, job, "Next");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["First", "Next"]);
});

test("a rejected checkpoint follow-up leaves the conversation, memory and selected workspace intact", async () => {
  const h = await mount(workspace());
  h.faults.chatOnly = true;
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  h.runner.say(asker, job, "Keep this revision");
  await h.runner.drain();
  await h.store.sealTurnEnvelope(job, 9, () => "Existing memory");
  const before = await h.store.homeConversation(job);
  const seq = h.store.selectedWorkspace(job);
  vi.spyOn(h.meter, "check").mockImplementationOnce(() => {
    throw new Error("No credit");
  });
  await expect(h.runner.restore(asker, { job, seq: 1, ask: "Rewind" })).rejects.toThrow("No credit");
  expect(await h.store.homeConversation(job)).toBe(before);
  expect(h.store.getJob(job)?.conversationId).toBe(before);
  expect(h.store.selectedWorkspace(job)).toBe(seq);
  expect(await h.store.getTurnEnvelope(job, 9)).toBe("Existing memory");
  h.runner.say(asker, job, "Next");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["First", "Keep this revision", "Next"]);
});

test("a checkpoint opened before a new message cannot replace the newer turn", async () => {
  const h = await mount(workspace());
  h.faults.chatOnly = true;
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  const before = await h.store.homeConversation(job);
  const restore = h.runner.restore(asker, { job, seq: 1, ask: "Rewind" });
  h.runner.say(asker, job, "Newer turn");
  await expect(restore).rejects.toMatchObject({ word: "conflict" });
  await h.runner.drain();
  expect(await h.store.homeConversation(job)).toBe(before);
  expect(h.history).toEqual([["First"], ["First", "Newer turn"]]);
});

test("a follow-up submitted directly from a restored checkpoint is no longer pending", async () => {
  const h = await mount(workspace());
  const { job } = h.runner.start(asker, { ask: "Source" });
  await h.runner.drain();
  await h.runner.restore(asker, { job, seq: 1, ask: "Continue from here" });
  const inputSeq = h.store.maxEventSeq(job);
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["Source", "Continue from here"]);
  expect(h.store.getJob(job)?.submittedEventSeq).toBe(inputSeq);
});

test.each([true, false])("a manual restore stays on the selected checkpoint after restart (queued follow-up %s)", async (queued) => {
  const root = workspace();
  const first = await mount(root);
  const { job } = first.runner.start(asker, { ask: "First" });
  await first.runner.drain();
  first.runner.say(asker, job, "Discard this version");
  await first.runner.drain();
  await first.runner.restore(asker, { job, seq: 1, ...(queued ? { ask: "After rewind" } : {}) });
  await first.close();
  const next = await mount(root);
  if (!queued) next.runner.say(asker, job, "After rewind");
  await next.runner.drain();
  expect(await next.store.homeConversation(job)).toBe(next.store.getJob(job)?.conversationId);
  expect(next.history.at(-1)).toEqual(["First", "After rewind"]);
  next.runner.say(asker, job, "Next");
  await next.runner.drain();
  expect(next.history.at(-1)).toEqual(["First", "After rewind", "Next"]);
});

test("a failed first export is retried before the VM is removed", async () => {
  const h = await mount(workspace());
  h.faults.failedExports = 1;
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  h.runner.say(asker, job, "Next");
  await h.runner.drain();
  expect(h.history.at(-1)).toEqual(["First", "Next"]);
});

test("a missing first archive is reported before Pi can silently start over", async () => {
  const h = await mount(workspace());
  h.faults.emptyExport = true;
  const { job } = h.runner.start(asker, { ask: "First" });
  await h.runner.drain();
  await h.sandbox.closeSession?.(teamComputerKey(city, asker));
  h.faults.emptyExport = false;
  h.runner.say(asker, job, "Next");
  await h.runner.drain();
  expect(h.history).toHaveLength(1);
  expect(h.store.getJob(job)?.error).toMatch(/workspace/i);
});

test("in-process PiVm stages multi-chunk and long UTF-8 paths without spawning shells and interoperates with system tar", async () => {
  const root = workspace();
  const fastVm = createPiVm(join(root, "fast-vm"));
  const fastSandbox = fastVm.sandbox();
  const shellVm = createPiVm(join(root, "shell-vm"), { piBinDir: root });
  const shellSandbox = shellVm.sandbox();
  const longPath = `inputs/${"中文目录与长文件名-".repeat(8)}a'b.bin`;
  const payload = new Uint8Array(randomBytes(90_013));

  try {
    await fastSandbox.stageFiles?.(
      "job-fast",
      [
        { path: longPath, bytes: payload },
        { path: "notes/summary.md", bytes: Buffer.from("kept intact", "utf8") },
      ],
      10_000,
    );
    const archive = await fastSandbox.exportWorkspace?.("job-fast", 10_000);
    if (!archive) throw new Error("Expected exported archive");

    await expect(fastSandbox.importWorkspace?.("job-fast", Buffer.from("corrupt"), 10_000)).rejects.toThrow();
    const fastDir = fastVm.vmDirs.values().next().value?.workspace;
    if (!fastDir) throw new Error("Expected fast workspace");
    expect(readFileSync(join(fastDir, "notes/summary.md"), "utf8")).toBe("kept intact");
    expect(fastVm.shellCommands).toEqual([]);

    symlinkSync(root, join(fastDir, "escape"));
    const escapingArchive = await fastSandbox.exportWorkspace?.("job-fast", 10_000);
    rmSync(join(fastDir, "escape"), { force: true });
    if (!escapingArchive) throw new Error("Expected escaping archive");
    await expect(fastSandbox.importWorkspace?.("job-fast", escapingArchive, 10_000)).rejects.toThrow();
    expect(readFileSync(join(fastDir, "notes/summary.md"), "utf8")).toBe("kept intact");

    await shellSandbox.importWorkspace?.("job-shell", archive, 15_000);
    const shellDir = shellVm.vmDirs.values().next().value?.workspace;
    if (!shellDir) throw new Error("Expected shell workspace");
    expect(Buffer.compare(readFileSync(join(shellDir, longPath)), Buffer.from(payload))).toBe(0);

    const shellArchive = await shellSandbox.exportWorkspace?.("job-shell", 15_000);
    if (!shellArchive) throw new Error("Expected shell-exported archive");
    const peer = join(shellDir, "peer");
    mkdirSync(peer);
    writeFileSync(join(peer, "summary.md"), "peer content");
    const bots = join(shellDir, "bots");
    symlinkSync("peer", bots);
    for (const merge of [true, false]) {
      await expect(
        shellSandbox.importWorkspace?.("job-shell", archive, 15000, undefined, undefined, undefined, "bots/editor", merge),
      ).rejects.toThrow();
      expect(existsSync(join(peer, "editor"))).toBe(false);
    }
    rmSync(bots);
    const editor = join(bots, "editor");
    mkdirSync(editor, { recursive: true });
    symlinkSync("../../peer", join(editor, "notes"));
    await shellSandbox.importWorkspace?.("job-shell", archive, 15000, undefined, undefined, undefined, "bots/editor", true);
    expect(readFileSync(join(peer, "summary.md"), "utf8")).toBe("peer content");
    const recovered = readdirSync(editor).find((name) => name.startsWith("Recovered-"));
    if (!recovered) throw new Error("missing recovered workspace");
    expect(readFileSync(join(editor, recovered, "files", "notes", "summary.md"), "utf8")).toBe("kept intact");
    expect(JSON.parse(readFileSync(join(editor, recovered, "conflicts.json"), "utf8"))).toEqual([
      { original: "notes", recovered: `${recovered}/files/notes` },
    ]);
    await fastSandbox.importWorkspace?.("job-restored", shellArchive, 10_000);
    const restoredDir = [...fastVm.vmDirs.values()][1]?.workspace;
    if (!restoredDir) throw new Error("Expected restored workspace");
    expect(Buffer.compare(readFileSync(join(restoredDir, longPath)), Buffer.from(payload))).toBe(0);
    expect(readFileSync(join(restoredDir, "notes/summary.md"), "utf8")).toBe("kept intact");
    expect(fastVm.shellCommands).toEqual([]);
  } finally {
    await fastSandbox.dispose?.();
    await shellSandbox.dispose?.();
  }
});

test.each([false, true])(
  "staging never follows another assistant's directory or file aliases (shell %s)",
  async (shell) => {
    const root = workspace();
    const vm = createPiVm(join(root, "guest"), shell ? { piBinDir: root } : {});
    const sandbox = vm.sandbox();
    const id = "team:fixture";
    try {
      await sandbox.ensureSession?.(id, 10000);
      const dir = vm.vmDirs.get(sandbox.vmNameOf?.(id) ?? "")?.workspace;
      if (!dir) throw new Error("missing fixture workspace");
      const editor = join(dir, "bots", "editor"),
        peer = join(dir, "bots", "peer");
      mkdirSync(editor, { recursive: true });
      mkdirSync(peer, { recursive: true });
      writeFileSync(join(peer, "note.txt"), "peer-original");
      symlinkSync("../peer", join(editor, "inputs"));
      symlinkSync("../peer/note.txt", join(editor, "alias.txt"));
      const path = "bots/editor/inputs/note.txt";
      const bytes = Buffer.from("staged");
      for (const file of [
        { path, bytes, reuseIfUnchanged: true, clearDirs: ["bots/editor/.pol/skills"], ensureDirs: ["shared"] },
        { path, bytes: randomBytes(90013) },
        { path: "bots/editor/alias.txt", bytes },
        { path: "bots/editor/.pol/SESSION.txt", bytes, ensureDirs: ["bots/editor/inputs/new"] },
        { path: "bots/editor/.pol/SESSION.txt", bytes, clearDirs: ["bots/editor/inputs/note.txt"] },
      ]) {
        await expect(sandbox.stageFiles?.(id, [file], 10000)).rejects.toThrow();
        expect(readFileSync(join(peer, "note.txt"), "utf8")).toBe("peer-original");
        expect(readlinkSync(join(editor, "alias.txt"))).toBe("../peer/note.txt");
        expect(existsSync(join(peer, "new"))).toBe(false);
      }
      rmSync(join(editor, "inputs"));
      await sandbox.stageFiles?.(id, [{ path, bytes, ensureDirs: ["shared"] }], 10000);
      expect(readFileSync(join(editor, "inputs", "note.txt"), "utf8")).toBe("staged");
      expect(readFileSync(join(peer, "note.txt"), "utf8")).toBe("peer-original");
    } finally {
      await sandbox.dispose?.();
    }
  },
  45000,
);

test("a read-only workspace turn skips re-exporting and preserves workspaceSeq", async () => {
  const root = workspace();
  const h = await mount(root, false);
  const { job } = h.runner.start(asker, { ask: "Write a file" });
  await h.runner.drain();
  expect(h.store.getJob(job)?.state).toBe("done");
  expect(h.faults.exports).toBe(1);
  expect(h.store.getCheckpointState(job, 1)).toMatchObject({ workspaceArchive: true });

  h.faults.readOnly = true;
  h.runner.say(asker, job, "Inspect files read-only");
  await h.runner.drain();
  expect(h.store.getJob(job)?.state).toBe("done");
  expect(h.faults.exports).toBe(1);
  expect(h.store.getCheckpointState(job, 2)).toMatchObject({ workspaceArchive: false, workspaceSeq: 1 });
  expect(h.store.workspaceVersion(job, 2)).toBe(1);
});

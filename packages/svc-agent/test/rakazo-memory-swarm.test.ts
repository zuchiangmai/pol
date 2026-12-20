import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { Storage } from "@pol/host";
import { asObject, CityServiceHub, KeyState, memoryQuota } from "@pol/svc-kit";
import { READ_TOOL_RESULT, TOOL_RESULT_UNAVAILABLE } from "rakazo-context";
import { afterEach, expect, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../src/agent.ts";
import { LocalDiskCheckpointStore } from "../src/checkpoints.ts";
import type { AgentChatAnswer, AgentChatRequest } from "../src/runner.ts";
import { AgentStore, agentDbPath, teamComputerKey } from "../src/store.ts";
import { createPiVm } from "../src/testing.ts";
import { type AgentTool, createBuiltinTools, type ReadWebPageFn, ToolRegistry } from "../src/tools.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const OWNER = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

async function makeHarness(
  chat: (req: AgentChatRequest) => Promise<Partial<AgentChatAnswer>> | Partial<AgentChatAnswer>,
  options?: {
    readonly root?: string;
    readonly cleanupRoot?: boolean;
    readonly now?: () => number;
    readonly extraTools?: readonly AgentTool[];
    readonly readWebPage?: ReadWebPageFn;
  },
) {
  const root = options?.root ?? mkdtempSync(join(tmpdir(), "pol-rakazo-swarm-"));
  const shouldRemoveRoot = options?.cleanupRoot ?? options?.root === undefined;
  const storage = new Storage(root);
  const store = await AgentStore.open(agentDbPath(root));
  const vm = createPiVm(join(root, "vms"));
  const sandbox = vm.sandbox();
  const config = Config({ who: "anyone" });
  const { meter } = memoryQuota(() => 1_000_000).register(agentMeter(config));
  const requests: AgentChatRequest[] = [];
  const builtins = createBuiltinTools({
    store,
    storage,
    getSandbox: () => sandbox,
    sandboxTimeoutMs: config.sandboxTimeoutMs,
    ...(options?.readWebPage ? { readWebPage: options.readWebPage } : {}),
    ...(options?.now ? { now: options.now } : {}),
  });
  const registry = new ToolRegistry(builtins);
  for (const extra of options?.extraTools ?? []) {
    registry.register(extra);
  }
  const { provider, runner, gate, routines } = agentProvider({
    city: CITY,
    config,
    store,
    storage,
    checkpoints: new LocalDiskCheckpointStore(root),
    tools: registry,
    getSandbox: () => sandbox,
    getPublicGateUrl: vm.getPublicGateUrl,
    getCitySite: () => "https://city.example",
    closeSandboxOnDone: false,
    hub: new CityServiceHub({ root, city: CITY, env: {} }),
    keys: new KeyState("mock-rakazo-swarm-key"),
    meter,
    ...(options?.readWebPage ? { readWebPage: options.readWebPage } : {}),
    ...(options?.now ? { now: options.now } : {}),
    completer: {
      provider: "DeepSeek",
      model: "deepseek-flash",
      async chat(req) {
        requests.push(req);
        const reply = await chat(req);
        return { model: "deepseek-flash", tokens: 20, cut: false, text: "Done.", ...reply };
      },
    },
    is: (asker, who) => (who === "coordinator" ? asker === OWNER : true),
  });
  vm.attach(gate);
  let closed = false;
  const close = async (removeRoot = false) => {
    if (!closed) {
      closed = true;
      runner.dispose();
      await sandbox.dispose?.();
      await store.close();
      storage.close();
    }
    if (removeRoot) rmSync(root, { recursive: true, force: true });
  };
  cleanups.push(() => close(shouldRemoveRoot));
  return { root, storage, store, vm, sandbox, provider, runner, gate, routines, requests, close };
}

function lastUserText(req: AgentChatRequest): string {
  return req.messages.findLast((m) => m.role === "user")?.content ?? "";
}

function lastToolText(req: AgentChatRequest): string {
  return req.messages.findLast((m) => m.role === "tool")?.content ?? "";
}

test("multi-turn wire stability keeps system and earlier turn envelopes 100% byte-identical across personal_memory mutations", async () => {
  let clock = Date.parse("2026-08-17T10:00:00Z");
  let callCounter = 0;
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];

  const h = await makeHarness(
    (req) => {
      const next = queuedCalls.shift();
      const cacheReadTokens = req.messages.length > 2 ? 120 : 0;
      if (next) {
        return {
          text: "",
          usage: { inputTokens: 200, outputTokens: 25, cacheReadTokens, cacheWriteTokens: 0, estimated: false },
          calls: [
            { id: `wire_${++callCounter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } },
          ],
        };
      }
      return {
        text: `Reply ${h.requests.length}.`,
        usage: { inputTokens: 200, outputTokens: 25, cacheReadTokens, cacheWriteTokens: 0, estimated: false },
      };
    },
    { now: () => clock },
  );
  const ownerCtx = { asker: OWNER, to: CITY };

  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Baseline",
    text: "Initial fact alpha.",
    now: clock,
  });

  queuedCalls.push({
    name: "pol_personal_memory",
    arguments: { action: "save", topic: "Notes", text: "Mutated fact beta." },
  });
  const job = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Turn one question" }, ownerCtx)).job);
  await h.runner.drain();

  const pend1 = h.store.getJob(job)?.pending;
  expect(pend1?.tool).toBe("personal_memory");
  await h.provider.call("approve", { job, callId: pend1!.callId, allow: true }, ownerCtx);
  await h.runner.drain();

  const turn1Step1 = h.requests[0]!;
  const turn1Final = h.requests.at(-1)!;
  const toolNames = turn1Step1.tools?.map((t) => t.function.name) ?? [];
  expect(toolNames).toContain("pol_personal_memory");
  expect(toolNames).not.toContain("pol_remember");
  expect(toolNames).not.toContain("pol_scratchpad");
  expect(turn1Step1.messages.filter((m) => m.role === "system")).toHaveLength(1);
  expect(turn1Step1.messages[0]!.content).not.toContain("<durable_memory>");
  expect(turn1Step1.messages[1]!.content).toContain("Initial fact alpha.");
  expect(
    Buffer.from(JSON.stringify(turn1Final.messages.slice(0, 2))).equals(Buffer.from(JSON.stringify(turn1Step1.messages.slice(0, 2)))),
  ).toBe(true);
  const turn1PrefixLen = turn1Final.messages.length;

  clock += 5_000;
  await h.provider.call("memory-save", { bot: "bot-a", topic: "Notes", text: "Mutated fact delta." }, ownerCtx);
  const beforeTurn2Count = h.requests.length;
  await h.provider.call("say", { job, text: "Turn two question" }, ownerCtx);
  await h.runner.drain();

  const turn2First = h.requests[beforeTurn2Count]!;
  const turn2Final = h.requests.at(-1)!;
  expect(
    Buffer.from(JSON.stringify(turn2First.messages.slice(0, turn1PrefixLen))).equals(Buffer.from(JSON.stringify(turn1Final.messages))),
  ).toBe(true);
  expect(lastUserText(turn2First)).toContain("Mutated fact beta.");
  expect(lastUserText(turn2First)).toContain("Mutated fact delta.");
  expect(turn2First.messages[1]!.content).not.toContain("Mutated fact beta.");

  clock += 5_000;
  const beforeTurn3Count = h.requests.length;
  await h.provider.call("say", { job, text: "Turn three question" }, ownerCtx);
  await h.runner.drain();

  const turn3First = h.requests[beforeTurn3Count]!;
  expect(
    Buffer.from(JSON.stringify(turn3First.messages.slice(0, turn1PrefixLen))).equals(Buffer.from(JSON.stringify(turn1Final.messages))),
  ).toBe(true);
  expect(
    Buffer.from(JSON.stringify(turn3First.messages.slice(0, turn2Final.messages.length))).equals(
      Buffer.from(JSON.stringify(turn2Final.messages)),
    ),
  ).toBe(true);
}, 15_000);

test("oversized JSON tool output shortens preserving id/cursor and recovers full 4 KB pages via read_tool_result", async () => {
  const fullPayload = {
    id: "cat_7788",
    nextCursor: "cur_page_2",
    status: "ok",
    summary: "Catalog index",
    payload: `MARKER_START ${"segment-alpha ".repeat(800)} MARKER_MID_42 ${"segment-beta ".repeat(800)} MARKER_END`,
  };
  const expectedFullText = JSON.stringify(fullPayload);
  expect(Buffer.byteLength(expectedFullText, "utf8")).toBeGreaterThan(20_000);

  const fetchCatalogTool: AgentTool = {
    name: "fetch_catalog",
    description: "Returns a large JSON catalog payload.",
    parameters: { type: "object", properties: {} },
    async execute() {
      return fullPayload;
    },
  };

  let stage: "call_catalog" | "read_pages" | "done" | "stale_read" = "call_catalog";
  let recoveryId = "";
  let shortenedToolOutput = "";
  const recoveredChunks: string[] = [];
  let staleReadOutput = "";
  let callCounter = 0;

  const h = await makeHarness(
    (req) => {
      if (stage === "call_catalog") {
        stage = "read_pages";
        return {
          text: "",
          calls: [{ id: `cat_${++callCounter}`, type: "function", function: { name: "pol_fetch_catalog", arguments: "{}" } }],
        };
      }
      if (stage === "read_pages") {
        const lastTool = lastToolText(req);
        if (!shortenedToolOutput) {
          shortenedToolOutput = lastTool;
          const match = /read_tool_result, id "([^"]+)"/.exec(lastTool);
          if (!match?.[1]) throw new Error(`Expected recovery notice, got: ${lastTool.slice(0, 200)}`);
          recoveryId = match[1];
          return {
            text: "",
            calls: [
              {
                id: `rec_${++callCounter}`,
                type: "function",
                function: { name: READ_TOOL_RESULT, arguments: JSON.stringify({ id: recoveryId, offset: 0 }) },
              },
            ],
          };
        }
        const page = JSON.parse(lastTool) as { untrusted: boolean; text: string; offset: number; nextOffset?: number };
        expect(page.untrusted).toBe(true);
        recoveredChunks.push(page.text);
        if (page.nextOffset !== undefined) {
          return {
            text: "",
            calls: [
              {
                id: `rec_${++callCounter}`,
                type: "function",
                function: { name: READ_TOOL_RESULT, arguments: JSON.stringify({ id: recoveryId, offset: page.nextOffset }) },
              },
            ],
          };
        }
        stage = "done";
        return { text: "Recovered all pages." };
      }
      if (stage === "stale_read") {
        const last = req.messages.at(-1);
        if (last?.role === "tool") {
          staleReadOutput = last.content;
          stage = "done";
          return { text: "Unavailable as expected." };
        }
        return {
          text: "",
          calls: [
            {
              id: `stale_${++callCounter}`,
              type: "function",
              function: { name: READ_TOOL_RESULT, arguments: JSON.stringify({ id: recoveryId, offset: 0 }) },
            },
          ],
        };
      }
      return { text: "Done." };
    },
    { extraTools: [fetchCatalogTool] },
  );
  const ownerCtx = { asker: OWNER, to: CITY };

  const job = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Fetch catalog" }, ownerCtx)).job);
  await h.runner.drain();

  expect(h.requests[0]?.tools?.map((t) => t.function.name)).toContain(READ_TOOL_RESULT);
  expect(h.requests[0]?.tools?.map((t) => t.function.name)).not.toContain(`pol_${READ_TOOL_RESULT}`);
  expect(shortenedToolOutput).toContain(`[Rakazo shortened this result. Read it with read_tool_result, id "${recoveryId}".]`);
  const jsonBody = shortenedToolOutput.slice(shortenedToolOutput.indexOf("\n") + 1);
  const parsedShort = JSON.parse(jsonBody) as Record<string, unknown>;
  expect(parsedShort.contextTruncated).toBe(true);
  expect(parsedShort.id).toBe("cat_7788");
  expect(parsedShort.nextCursor).toBe("cur_page_2");
  expect(parsedShort.status).toBe("ok");

  expect(recoveredChunks.length).toBeGreaterThan(4);
  const reassembled = recoveredChunks.join("");
  expect(reassembled).toBe(expectedFullText);
  expect(reassembled).toContain("MARKER_START");
  expect(reassembled).toContain("MARKER_MID_42");
  expect(reassembled).toContain("MARKER_END");

  stage = "stale_read";
  await h.provider.call("say", { job, text: "Try reading previous turn id" }, ownerCtx);
  await h.runner.drain();
  expect(JSON.parse(staleReadOutput)).toEqual({ error: TOOL_RESULT_UNAVAILABLE });
}, 15_000);

test("privacy isolation leaks zero durable memory in privateCall, Garden, Recap, and delegated runs", async () => {
  const botSecret = "BOT_SWARM_SECRET_111";

  const recorded: AgentChatRequest[] = [];
  const h = await makeHarness(async (req) => {
    recorded.push(req);
    return { text: "Ok." };
  });

  h.store.saveMemory({ city: CITY, owner: OWNER, bot: "bot-a", topic: "Private", text: botSecret, now: 100 });

  const ownerCtx = { asker: OWNER, to: CITY };
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Seed direct turn envelope" }, ownerCtx);
  await h.runner.drain();
  const directDump = JSON.stringify(recorded);
  expect(directDump).toContain(botSecret);

  const assertZeroLeaks = (reqs: readonly AgentChatRequest[]) => {
    expect(reqs.length).toBeGreaterThan(0);
    const dump = JSON.stringify(reqs);
    expect(dump).not.toContain(botSecret);
    expect(dump).not.toContain("<durable_memory>");
  };

  const project = "cd".repeat(12);
  const gardenClientId = `dmp_${project}_${"f".repeat(64)}`;
  const { job: gardenJob } = h.runner.start(OWNER, {
    bot: "bot-a",
    continueBot: false,
    id: gardenClientId,
    ask: "Build garden site",
    projectContext: JSON.stringify({ id: project, title: "Garden Site", brief: "Site brief", tasks: [] }),
  });
  await h.runner.drain();
  recorded.length = 0;
  await h.runner.callModelForJob(
    gardenJob,
    { messages: [{ role: "user", content: "Garden private commission" }], slot: "main", maxTokens: 200, think: false, user: OWNER },
    true,
  );
  assertZeroLeaks(recorded);

  recorded.length = 0;
  await h.provider.call(
    "start",
    { bot: "bot-a", continueBot: true, ask: "Delegated request on same home job" },
    { asker: OWNER, to: CITY, holder: "guest", cap: "guest-pass" },
  );
  await h.runner.drain();
  assertZeroLeaks(recorded);

  recorded.length = 0;
  const { job: recapJobId } = h.runner.start(
    OWNER,
    {
      bot: "bot-a",
      continueBot: false,
      role: "editor",
      profile: "writing",
      plugins: [],
      uses: ["blobs", "vision"],
      ask: "Draft recap",
    },
    {
      kind: "routine",
      eventPayload: {
        manual: true,
        recap: {
          id: "bb".repeat(16),
          event: "evt-swarm",
          from: ["recording"],
          reviewOnly: true,
          transcript: "transcript",
          pictures: [],
        },
      },
    },
  );
  expect(h.store.recap(recapJobId)?.event).toBe("evt-swarm");
  await h.runner.drain();
  if (recorded.length === 0) {
    await h.runner.callModelForJob(
      recapJobId,
      { messages: [{ role: "user", content: "Draft recap summary" }], slot: "writing", maxTokens: 200, think: false, user: OWNER },
      false,
    );
  }
  assertZeroLeaks(recorded);

  recorded.length = 0;
  await h.provider.call(
    "start",
    {
      bot: "bot-a",
      continueBot: true,
      role: "general",
      profile: "assistant",
      plugins: ["garden"],
      uses: ["blobs", "vision"],
      attachments: [
        { name: "Selected-Garden.html", mime: "text/html", text: "<main>Site</main>" },
        { name: "Selected-Garden.json", mime: "application/json", text: "{}" },
      ],
      ask: "Refine my personal homepage heading.",
    },
    ownerCtx,
  );
  await h.runner.drain();
  assertZeroLeaks(recorded);
}, 15_000);

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc & 1) === 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = Buffer.from(type, "ascii");
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  typeBytes.copy(out, 4);
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 8 + data.length);
  return out;
}

function makeSolidPng(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(height * (1 + width * 3));
  const compressed = deflateSync(raw);
  return Buffer.concat([signature, pngChunk("IHDR", ihdr), pngChunk("IDAT", compressed), pngChunk("IEND", Buffer.alloc(0))]);
}

const TINY_PNG_BYTES = makeSolidPng(4, 4);

test("a pass cannot read or fork the owner’s private history, instructions or memory", async () => {
  let clock = Date.parse("2026-08-20T10:00:00Z");
  let callCounter = 0;
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const recorded: AgentChatRequest[] = [];

  const h = await makeHarness(
    (req) => {
      recorded.push(req);
      const next = queuedCalls.shift();
      if (next) {
        return {
          text: "",
          calls: [
            { id: `priv_${++callCounter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } },
          ],
        };
      }
      return { text: "Done." };
    },
    { now: () => clock },
  );
  const ownerCtx = { asker: OWNER, to: CITY };
  const delegatedCtx = { asker: OWNER, to: CITY, holder: "guest", cap: "guest-pass" };

  const memSecret = "MEM_SECRET_ALPHA_999";

  queuedCalls.push(
    { name: "pol_personal_memory", arguments: { action: "recall" } },
    { name: "pol_personal_memory", arguments: { action: "save", topic: "Private", text: memSecret } },
  );
  const job = String(
    (
      await h.provider.call(
        "start",
        { bot: "bot-a", continueBot: true, ask: "Save private notes", soul: "secret owner instruction" },
        ownerCtx,
      )
    ).job,
  );
  await h.runner.drain();

  const memPending = h.store.getJob(job)?.pending;
  expect(h.store.getJob(job)?.state).toBe("waiting_approval");
  expect(memPending?.tool).toBe("personal_memory");

  await expect(h.provider.call("get", { job }, delegatedCtx)).rejects.toMatchObject({ word: "deny" });
  await expect(h.provider.call("approve", { job, callId: memPending!.callId, allow: true }, delegatedCtx)).rejects.toMatchObject({
    word: "deny",
  });

  const events = h.store.eventsAfter(job, 0);
  const privateToolCalls = events.filter((ev) => {
    if (ev.kind !== "tool_call") return false;
    return asObject(JSON.parse(ev.data))?.tool === "personal_memory";
  });
  expect(privateToolCalls.length).toBe(2);
  for (const ev of privateToolCalls) {
    expect(asObject(JSON.parse(ev.data))?.input).toEqual({});
  }

  await h.provider.call("approve", { job, callId: memPending!.callId, allow: true }, ownerCtx);
  await h.runner.drain();
  expect(h.store.getJob(job)?.state).toBe("done");

  clock += 1_000;
  recorded.length = 0;
  const personal = h.store.getBotHead(CITY, OWNER, "bot-a");
  await expect(h.provider.call("bot-home", { bot: "bot-a", markRead: true }, delegatedCtx)).rejects.toMatchObject({ word: "deny" });
  expect(await h.provider.call("bots-status", {}, delegatedCtx)).toEqual({ bots: [] });
  await expect(h.provider.call("memory-list", { bot: "bot-a" }, delegatedCtx)).rejects.toMatchObject({ word: "deny" });
  await expect(h.provider.call("memory-save", { bot: "bot-a", id: "overwrite", text: "Wrong" }, delegatedCtx)).rejects.toMatchObject({
    word: "deny",
  });
  await expect(h.provider.call("memory-delete", { bot: "bot-a", id: "wrong" }, delegatedCtx)).rejects.toMatchObject({ word: "deny" });
  await expect(h.provider.call("routine-list", { bot: "bot-a" }, delegatedCtx)).rejects.toMatchObject({ word: "deny" });
  const delegated = await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Delegated request on home job" }, delegatedCtx);
  expect(delegated.job).not.toBe(job);
  await h.runner.drain();
  expect(h.store.getBotHead(CITY, OWNER, "bot-a")).toEqual(personal);

  expect(recorded.length).toBeGreaterThan(0);
  expect(JSON.stringify(recorded)).not.toContain(memSecret);

  const delegatedMessages = recorded[0]!.messages;
  expect(delegatedMessages.filter((message) => message.role !== "system").map((message) => message.role)).toEqual(["user"]);
  expect(JSON.stringify(delegatedMessages)).not.toMatch(/Save private notes|pol_personal_memory|secret owner instruction/);
  for (const other of [
    { ...delegatedCtx, cap: "different" },
    { ...delegatedCtx, holder: "different" },
  ]) {
    const job = String(delegated.job);
    await expect(h.provider.call("get", { job }, other)).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("say", { job, text: "unauthorized" }, other)).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("stop", { job }, other)).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("checkpoints", { job }, other)).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("restore", { job, seq: 1 }, other)).rejects.toMatchObject({ word: "deny" });
    await expect(h.provider.call("approve", { job, callId: "x", allow: true }, other)).rejects.toMatchObject({ word: "deny" });
  }

  clock += 1_000;
  recorded.length = 0;
  await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Direct owner follow-up" }, ownerCtx);
  await h.runner.drain();
  expect(JSON.stringify(recorded)).toContain(memSecret);
}, 15_000);

test("tool returning a PNG image does not receive a duplicate durable_memory envelope in the same turn", async () => {
  let clock = Date.parse("2026-08-23T10:00:00Z");
  let callCounter = 0;
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const turnRequests: AgentChatRequest[] = [];

  const h = await makeHarness(
    (req) => {
      turnRequests.push(req);
      const next = queuedCalls.shift();
      if (next) {
        return {
          text: "",
          calls: [
            { id: `img_${++callCounter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } },
          ],
        };
      }
      return { text: "Looked at screenshot." };
    },
    { now: () => clock },
  );
  const ownerCtx = { asker: OWNER, to: CITY };

  h.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Visual",
    text: "Single envelope invariant.",
    now: clock,
  });

  queuedCalls.push({ name: "ls", arguments: {} });
  const job = String((await h.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Boot VM" }, ownerCtx)).job);
  await h.runner.drain();

  const vmName = h.sandbox.vmNameOf?.(teamComputerKey(CITY, OWNER));
  const ws = h.vm.vmDirs.get(vmName ?? "")?.workspace;
  expect(ws).toBeTruthy();
  writeFileSync(join(ws!, "bots", "bot-a", "shot.png"), TINY_PNG_BYTES);

  clock += 1_000;
  turnRequests.length = 0;
  queuedCalls.push({ name: "read", arguments: { path: "shot.png" } });
  await h.provider.call("say", { job, text: "Inspect shot.png" }, ownerCtx);
  await h.runner.drain();

  expect(turnRequests.length).toBeGreaterThanOrEqual(2);
  const step1 = turnRequests[0]!;
  const step2 = turnRequests[1]!;

  const syntheticImageMsg = step2.messages.find((m) => m.role === "user" && m.content === "Attached images from tool results.");
  expect(syntheticImageMsg, JSON.stringify(step2.messages)).toBeDefined();
  expect(syntheticImageMsg?.images?.length).toBe(1);
  expect(syntheticImageMsg?.content).toBe("Attached images from tool results.");

  const step2TurnMessages = step2.messages.slice(step1.messages.length - 1);
  const turnDump = step2TurnMessages.map((m) => m.content).join("\n");
  expect(turnDump.match(/<durable_memory>/g) ?? []).toHaveLength(1);
  expect(step2.messages[step1.messages.length - 1]?.content).toBe(step1.messages.at(-1)?.content);
}, 15_000);

test("post-approval wake for personal_memory preserves sealed Turn 1 envelope across restart and syncs workspace mirrors", async () => {
  const sharedRoot = mkdtempSync(join(tmpdir(), "pol-rakazo-wake-baseline-"));
  cleanups.push(() => rmSync(sharedRoot, { recursive: true, force: true }));
  let clock = Date.parse("2026-08-24T10:00:00Z");
  let callCounter = 0;
  const queuedCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const ownerCtx = { asker: OWNER, to: CITY };

  const h1 = await makeHarness(
    () => {
      const next = queuedCalls.shift();
      if (next) {
        return {
          text: "",
          calls: [
            { id: `wake_${++callCounter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } },
          ],
        };
      }
      return { text: "Done." };
    },
    { root: sharedRoot, cleanupRoot: false, now: () => clock },
  );

  h1.store.saveMemory({
    city: CITY,
    owner: OWNER,
    bot: "bot-a",
    topic: "Legacy",
    text: "Original pre-existing memory baseline.",
    now: clock,
  });

  queuedCalls.push({
    name: "pol_personal_memory",
    arguments: { action: "save", topic: "Panel", text: "Approved across restart." },
  });
  const job = String((await h1.provider.call("start", { bot: "bot-a", continueBot: true, ask: "Turn one with approval" }, ownerCtx)).job);
  await h1.runner.drain();

  const turn1UserMsg = h1.requests[0]!.messages[1]!;
  expect(turn1UserMsg.content).toContain("Original pre-existing memory baseline.");
  const pending = h1.store.getJob(job)?.pending;
  expect(h1.store.getJob(job)?.state).toBe("waiting_approval");
  expect(pending?.tool).toBe("personal_memory");
  await h1.close(false);

  clock += 2_000;
  const h2 = await makeHarness(
    () => {
      const next = queuedCalls.shift();
      if (next) {
        return {
          text: "",
          calls: [
            { id: `wake_${++callCounter}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.arguments) } },
          ],
        };
      }
      return { text: "Approved and verified." };
    },
    { root: sharedRoot, cleanupRoot: false, now: () => clock },
  );

  queuedCalls.push({ name: "pol_personal_memory", arguments: { action: "recall" } }, { name: "ls", arguments: {} });
  await h2.provider.call("approve", { job, callId: pending!.callId, allow: true }, ownerCtx);
  await h2.runner.drain();

  expect(h2.store.getJob(job)?.state).toBe("done");
  expect(h2.requests.length).toBeGreaterThanOrEqual(1);
  expect(h2.requests[0]!.messages[1]!.content).toBe(turn1UserMsg.content);
  expect(h2.store.getMemoryMarkdown(CITY, OWNER, "bot-a")).toContain("Approved across restart.");

  const vmName = h2.sandbox.vmNameOf?.(teamComputerKey(CITY, OWNER));
  const ws = h2.vm.vmDirs.get(vmName ?? "")?.workspace;
  expect(ws).toBeTruthy();
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("Approved across restart.");

  clock += 2_000;
  const savedRpc = await h2.provider.call("memory-save", { bot: "bot-a", topic: "Panel", text: "Saved via memory-save RPC." }, ownerCtx);
  const savedId = String(asObject(savedRpc.memory)?.id ?? "");
  expect(savedId).toBeTruthy();
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).toContain("Saved via memory-save RPC.");

  clock += 2_000;
  await h2.provider.call("memory-delete", { bot: "bot-a", id: savedId }, ownerCtx);
  expect(readFileSync(join(ws!, "bots", "bot-a", ".pol", "MEMORY.md"), "utf8")).not.toContain("Saved via memory-save RPC.");
}, 15_000);

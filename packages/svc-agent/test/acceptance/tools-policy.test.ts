import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCommands, modelPreview, s } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import { deliver, Storage as HostStorage, type Stat, staticKeys } from "@pol/host";
import { KeyState, memoryQuota, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  type Cid,
  createGenesis,
  decode,
  nextAt,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  resolvePath,
  rotationKey,
  type ServiceClient,
  secretKeySigner,
  signRecord,
  sortPrev,
  type ValueMap,
} from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import { type CityRecordSigner, createBuiltinTools, ToolRegistry } from "../../src/index.ts";
import type { TurnAuthCtx } from "../../src/modules.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { PluginAgentTool } from "../../src/plugin-tools.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { MODEL_SUMMARY_CHARS, ToolsPolicy } from "../../src/tools-policy.ts";

const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const CAROL = "did:zu:dddddddddddddddddddddddd";

type Turn = (req: AgentChatRequest) => AgentChatAnswer;

const usage = { inputTokens: 6, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
const say = (text: string): AgentChatAnswer => ({ text, model: "mock-model", tokens: 10, usage, cut: false });
const call = (id: string, name: string, args: Record<string, unknown>): AgentChatAnswer => ({
  text: "",
  calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  model: "mock-model",
  tokens: 12,
  usage,
  cut: false,
});

function scripted(turns: Turn[]) {
  const seen: AgentChatRequest[] = [];
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: true,
    async chat(req) {
      seen.push(req);
      const turn = turns[seen.length - 1];
      if (!turn) throw new Error(`unexpected model call ${seen.length}`);
      return turn(req);
    },
  };
  return { completer, seen };
}

interface BoardArgs {
  readonly list: Record<never, never>;
  readonly transcript: Record<never, never>;
  readonly draft: { readonly text: string };
  readonly post: { readonly text: string };
  readonly purge: Record<never, never>;
}

interface BoardRet {
  readonly list: { readonly count: number; readonly notes: readonly string[] };
  readonly transcript: { readonly title: string; readonly content: string; readonly segments: number };
  readonly draft: { readonly draft: number };
  readonly post: { readonly posted: number };
  readonly purge: { readonly removed: number };
}

function boardPlugin() {
  const notes: string[] = [];
  const drafts: string[] = [];
  const transcript = Array.from({ length: 900 }, (_, i) => `[${i}] A long sentence from the talk about the city garden, part ${i}.`).join(
    "\n",
  );
  const commands = defineCommands<BoardArgs, BoardRet>({
    list: {
      doc: "List notes posted on the board.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ count: s.int(), notes: s.array(s.string()) }),
      run: async () => ({ ok: true, data: { count: notes.length, notes: [...notes] } }),
      toModelOutput: (out) => `${out.count} notes: ${out.notes.join("; ")}`,
    },
    transcript: {
      doc: "Export the full transcript of the last talk.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ title: s.string(), content: s.string(200_000), segments: s.int() }),
      run: async () => ({ ok: true, data: { title: "Garden talk", content: transcript, segments: 900 } }),
      toModelOutput: (out) => modelPreview(`${out.title} (${out.segments} segments):\n${out.content}`, "Read the rest with board_range."),
    },
    draft: {
      doc: "Keep an unpublished draft note for review.",
      effect: "draft",
      args: s.object({ text: s.string(4000) }),
      ret: s.object({ draft: s.int() }),
      run: async ({ text }) => {
        drafts.push(text);
        return { ok: true, data: { draft: drafts.length } };
      },
    },
    post: {
      doc: "Post a note on the public board.",
      effect: "write",
      args: s.object({ text: s.string(4000) }),
      ret: s.object({ posted: s.int() }),
      run: async ({ text }) => {
        notes.push(text);
        return { ok: true, data: { posted: notes.length } };
      },
    },
    purge: {
      doc: "Remove every note from the board.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ removed: s.int() }),
      run: async () => ({ ok: true, data: { removed: notes.splice(0).length } }),
    },
  });
  return { commands, notes, drafts, transcript };
}

async function cityKeys(root: string, now: () => number) {
  const storage = new HostStorage(join(root, "records"), { now });
  const signer = secretKeySigner(randomSecretKey());
  const { did: city } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  const keys = staticKeys({ [city]: [signer.pub] });
  const write = async (type: string, key: string, body: ValueMap | null): Promise<{ stat: Stat; cid?: Cid }> => {
    const held = storage.existing(city)?.atPath(type, key) ?? [];
    const { current } = resolvePath(held, storage.lookup);
    const prev = sortPrev(current.map((r) => r.cid));
    const ref = body === null ? null : bodyCid(body);
    const signed = await signRecord(
      {
        by: city,
        to: city,
        type,
        key,
        at: nextAt(
          now(),
          current.map((r) => r.header.at),
        ),
        ...(prev.length > 0 ? { prev } : {}),
        body: ref,
      },
      signer,
    );
    const cid = recordCid(signed);
    const res = await deliver({ storage, keys }, { recs: [signed], blocks: ref && body ? { [ref.toString()]: body } : {} });
    const stat = res[cid.toString()] ?? "bad";
    return stat === "ok" ? { stat, cid } : { stat };
  };
  let signed = 0;
  const citySigner: CityRecordSigner = {
    putRecord: (type, key, body) => {
      signed++;
      return write(type, key, body);
    },
    remove: (type, key) => write(type, key, null),
  };
  return { storage, city, citySigner, signed: () => signed };
}

async function mount(turns: Turn[]) {
  const root = mkdtempSync(join(tmpdir(), "pol-policy-"));
  const now = () => 1_797_000_000_000;
  const { storage, city, citySigner, signed } = await cityKeys(root, now);
  const coordinators = new Set([ALICE]);
  const is = (did: string | undefined, who: Who) =>
    did !== undefined && (who === "coordinator" ? coordinators.has(did) : did === ALICE || did === CAROL);
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root));
  const registry = new ToolRegistry(
    createBuiltinTools({ storage, store, citySigner, is, getSandbox: () => undefined, sandboxTimeoutMs: 10_000, now }),
  );
  const board = boardPlugin();
  for (const [name, who] of [
    ["list", "resident"],
    ["transcript", "resident"],
    ["draft", "resident"],
    ["post", "resident"],
    ["purge", "coordinator"],
  ] as const) {
    registry.register(
      new PluginAgentTool(city, { plugin: "board", name: `board_${name}`, who, capability: "records", command: board.commands[name] }),
    );
  }
  const policy = new ToolsPolicy({
    registry,
    is,
    currentCid: (owner, type, key) => storage.existing(owner)?.current(type, key)?.cid.toString() ?? null,
    now,
  });
  const { completer, seen } = scripted(turns);
  const config = Config({});
  const { meter } = memoryQuota(() => 500_000).register(agentMeter(config));
  const { provider, runner, engine } = agentProvider({
    city,
    store,
    agentDb,
    agentTools: policy,
    config,
    meter,
    tools: registry,
    keys: new KeyState("mock-policy"),
    is,
    getSandbox: () => undefined,
    completer,
  });
  onTestFinished(() => {
    runner.dispose();
    agentDb.close();
    store.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });
  const client = (asker: string) =>
    ({ call: (name: string, input: ValueMap) => provider.call(name, input, { asker, to: city }) }) as unknown as ServiceClient<
      typeof description
    >;
  const notices = () =>
    (storage.existing(city)?.select({ type: "notice/post", to: city }) ?? []).map((rec) => {
      const bytes = rec.header.body ? storage.existing(city)?.getBody(rec.header.body) : undefined;
      return { key: rec.header.key, body: bytes ? decode(bytes) : null };
    });
  const auth = (asker: string, scope: "city" | "self"): TurnAuthCtx => ({
    city,
    jobId: "job_unit",
    scope,
    ownerDid: scope === "city" ? city : asker,
    askerDid: asker,
    payerDid: scope === "city" ? city : asker,
    isCoordinator: coordinators.has(asker),
  });
  return { city, client, engine, policy, board, seen, notices, signed, coordinators, auth };
}

const results = (events: readonly { kind: string; data: string }[]) =>
  events.filter((ev) => ev.kind === "tool_result").map((ev) => JSON.parse(ev.data) as Record<string, unknown>);

test("reads and drafts run at once with no cloud computer, and the model sees the summary while the UI keeps the raw result", async () => {
  const h = await mount([
    () => call("r1", "board_list", {}),
    () => call("d1", "board_draft", { text: "Garden day moves to Sunday" }),
    () => say("Drafted it."),
  ]);
  const names = (await h.policy.listAvailableTools(h.auth(CAROL, "self"))).map((t) => [t.name, t.effect]);
  expect(names).toEqual(
    expect.arrayContaining([
      ["board_list", "read"],
      ["board_draft", "draft"],
      ["board_post", "write"],
      ["search_records", "read"],
      ["propose_draft", "draft"],
    ]),
  );
  expect(names.map(([name]) => name)).not.toContain("board_purge");
  expect(names.map(([name]) => name)).not.toContain("publish_city_notice");
  expect(names.map(([name]) => name)).not.toContain("event_materials");

  const { job } = await h.client(CAROL).call("start", { scope: "self", ask: "Check the board and draft a note" });
  await h.engine.idle();
  const got = await h.client(CAROL).call("get", { job });
  expect(got.state).toBe("done");
  expect(got.trace).toMatchObject({ vmAcquired: false, vmUsedMs: 0, toolCalls: 2 });
  const [list, draft] = results(got.events);
  expect(list).toMatchObject({ tool: "board_list", status: "ok", output: "0 notes: ", raw: { count: 0, notes: [] } });
  expect(draft).toMatchObject({ tool: "board_draft", status: "ok", raw: { draft: 1 } });
  expect(h.board.drafts).toEqual(["Garden day moves to Sunday"]);
  expect(got.events.some((ev) => ev.kind === "approval_req")).toBe(false);
  expect(h.seen[0]?.tools?.map((t) => t.function.name)).toContain("board_list");

  const kept = await h.policy.invoke(h.auth(CAROL, "self"), {
    callId: "p1",
    name: "propose_draft",
    input: { type: "notice/post", key: "recap", summary: "Garden recap", body: { text: "Sunday" } },
  });
  expect(kept).toEqual({
    kind: "ok",
    uiPayload: { draft: { type: "notice/post", key: "recap", summary: "Garden recap", body: { text: "Sunday" }, tainted: false } },
    modelSummary: 'Kept the draft "Garden recap" for notice/post/recap. Nothing is published until a person approves a publish step.',
  });
});

test("a plugin write waits for approval with a readable preview, changes nothing until approved and runs once", async () => {
  const h = await mount([() => call("w1", "board_post", { text: "Garden day moves to Sunday" }), () => say("Posted.")]);
  const { job } = await h.client(CAROL).call("start", { scope: "self", ask: "Post the garden note" });
  await vi.waitFor(async () => expect((await h.client(CAROL).call("get", { job })).state).toBe("waiting_approval"));
  const waiting = await h.client(CAROL).call("get", { job });
  const request = JSON.parse(waiting.events.find((ev) => ev.kind === "approval_req")?.data ?? "{}");
  expect(request).toMatchObject({ tool: "board_post", title: "Approve board_post", summary: "Garden day moves to Sunday" });
  expect(h.board.notes).toEqual([]);

  await h.client(CAROL).call("approve", { job, callId: "w1", allow: true });
  await h.engine.idle();
  const done = await h.client(CAROL).call("get", { job });
  expect(done.state).toBe("done");
  expect(h.board.notes).toEqual(["Garden day moves to Sunday"]);
  expect(results(done.events)).toEqual([expect.objectContaining({ tool: "board_post", status: "ok", raw: { posted: 1 } })]);
  expect(done.trace?.vmAcquired).toBe(false);
});

test("a city notice is signed by the city only after a coordinator approves, exactly once", async () => {
  const h = await mount([
    () => call("n1", "publish_city_notice", { title: "Garden day", text: "Sunday 10am at the plaza." }),
    () => say("Done."),
  ]);
  const { job } = await h.client(ALICE).call("start", { scope: "city", ask: "Announce garden day" });
  await vi.waitFor(async () => expect((await h.client(ALICE).call("get", { job })).state).toBe("waiting_approval"));
  expect(h.notices()).toEqual([]);
  expect(h.signed()).toBe(0);

  await h.client(ALICE).call("approve", { job, callId: "n1", allow: true });
  await h.engine.idle();
  const done = await h.client(ALICE).call("get", { job });
  expect(done.state).toBe("done");
  expect(results(done.events)[0]).toMatchObject({
    tool: "publish_city_notice",
    status: "ok",
    raw: { published: true, type: "notice/post" },
  });
  expect(h.signed()).toBe(1);
  expect(h.notices()).toEqual([
    {
      key: expect.stringMatching(/^notice-[0-9a-f]{20}$/),
      body: { title: "Garden day", text: "Sunday 10am at the plaza.", via: { agent: ALICE, job } },
    },
  ]);

  const found = await h.policy.invoke(h.auth(ALICE, "city"), { callId: "s1", name: "search_records", input: { type: "notice/post" } });
  if (found.kind !== "ok") throw new Error(`search_records returned ${found.kind}`);
  expect(found.uiPayload).toMatchObject({ records: [{ type: "notice/post", at: 1_797_000_000_000 }] });
  expect(found.modelSummary).toContain('"at":"2026-12-11 (Fri) 14:40 UTC"');
  expect(found.modelSummary).not.toContain("1797000000000");
});

test("a large transcript reaches the UI whole while the model gets a bounded preview with a paging hint", async () => {
  const h = await mount([() => call("t1", "board_transcript", {}), () => say("Summarized.")]);
  const { job } = await h.client(CAROL).call("start", { scope: "self", ask: "Summarize the talk" });
  await h.engine.idle();
  const got = await h.client(CAROL).call("get", { job });
  const [row] = results(got.events);
  const raw = row?.raw as { content: string };
  expect(new TextEncoder().encode(raw.content).byteLength).toBeGreaterThan(32 * 1024);
  expect(raw.content).toBe(h.board.transcript);
  const output = String(row?.output);
  expect(output.length).toBeLessThanOrEqual(MODEL_SUMMARY_CHARS + 200);
  expect(output).toMatch(/more characters not shown\. Read the rest with board_range\.$/);
  const second = h.seen[1]?.messages.find((m) => m.role === "tool");
  expect(String(second?.content).length).toBeLessThan(MODEL_SUMMARY_CHARS + 200);
});

test("standing is checked on every call: strangers and former coordinators are denied with a clear reason", async () => {
  const h = await mount([]);
  expect(await h.policy.invoke(h.auth(CAROL, "city"), { callId: "x", name: "board_list", input: {} })).toEqual({
    kind: "denied",
    reason: "Only city coordinators can use the city assistant.",
  });
  expect(await h.policy.listAvailableTools(h.auth(CAROL, "city"))).toEqual([]);
  expect(await h.policy.invoke(h.auth(CAROL, "self"), { callId: "x", name: "board_purge", input: {} })).toEqual({
    kind: "denied",
    reason: "There is no tool named board_purge that you can use here.",
  });
  expect(await h.policy.invoke(h.auth(ALICE, "city"), { callId: "p1", name: "board_purge", input: {} })).toMatchObject({
    kind: "needs_approval",
  });
  h.coordinators.delete(ALICE);
  expect(
    await h.policy.invoke(
      { ...h.auth(ALICE, "city"), isCoordinator: true },
      { callId: "p1", name: "board_purge", input: {} },
      { approved: { approvedBy: ALICE, idempotencyKey: "job_unit:p1" } },
    ),
  ).toEqual({ kind: "denied", reason: "Only city coordinators can use the city assistant." });
  expect(h.board.notes).toEqual([]);
});

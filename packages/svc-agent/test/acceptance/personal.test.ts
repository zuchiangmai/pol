import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defineCommands, s } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath, PERSONAL_JOB_RETENTION_MS } from "../../src/agent-db.ts";
import { LocalDiskCheckpointStore } from "../../src/checkpoints.ts";
import { LazySandbox } from "../../src/lazy-sandbox.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { PluginAgentTool } from "../../src/plugin-tools.ts";
import type { SandboxBackend } from "../../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";
import { ToolsPolicy } from "../../src/tools-policy.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANNA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const DAVE = "did:zu:dddddddddddddddddddddddd";
const ERIN = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const PROFILE = "Prefers oolong tea, writes in a warm voice 偏好乌龙茶";
const NOTE = "Allergic to peanuts 对花生过敏";
const LATER = "Training for the Doi Suthep run 准备素贴山跑步";
const SECRETS = [PROFILE, NOTE, LATER, "oolong", "乌龙茶", "peanuts", "花生", "Doi Suthep", "素贴山"];

type Turn = (req: AgentChatRequest) => AgentChatAnswer | Promise<AgentChatAnswer>;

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

function fakeCloud() {
  const live = new Map<string, Map<string, string>>();
  const written: string[] = [];
  const backend: SandboxBackend = {
    name: "fake",
    async ensureSession(id) {
      live.set(id, new Map());
    },
    async exec(req) {
      const files = live.get(req.sessionId ?? "");
      if (!files) throw new Error("no session");
      written.push(req.code);
      const [verb, path, ...rest] = req.code.split(" ");
      if (verb === "write" && path) files.set(`/workspace/${path}`, rest.join(" "));
      return { stdout: "ok", stderr: "", exitCode: 0 };
    },
    async exportWorkspace(id) {
      return new TextEncoder().encode(JSON.stringify([...(live.get(id) ?? new Map())]));
    },
    async closeSession(id) {
      for (const [path, text] of live.get(id) ?? []) written.push(`${path}\n${text}`);
      live.delete(id);
    },
  };
  return { backend, written };
}

function board() {
  const posted: string[] = [];
  const commands = defineCommands<{ readonly post: { readonly text: string } }, { readonly post: { readonly posted: number } }>({
    post: {
      doc: "Post a note on the public board.",
      effect: "write",
      args: s.object({ text: s.string(400) }),
      ret: s.object({ posted: s.int() }),
      run: async ({ text }) => {
        posted.push(text);
        return { ok: true, data: { posted: posted.length } };
      },
    },
  });
  return { commands, posted };
}

function mount(turns: Turn[], budgets: Record<string, number> = { [DAVE]: 10_000_000, [ERIN]: 10_000_000 }) {
  const root = mkdtempSync(join(tmpdir(), "pol-personal-"));
  const clock = { now: Date.UTC(2026, 11, 17, 4) };
  const now = () => clock.now;
  const quotaPath = join(root, "quota.db");
  const quota = new Quota({
    ledger: new QuotaLedger(quotaPath),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => [], aliases: () => new Map() },
    now,
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing ledger");
  for (const [revision, [key, amount]] of Object.entries(budgets).entries()) ledger.configure({ key, amount, by: CITY, revision });
  ledger.bindPrice("sandbox", () => 30);
  const cloud = fakeCloud();
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root), now);
  const checkpoints = new LocalDiskCheckpointStore(root);
  const pool = new LazySandbox({ backend: () => cloud.backend, db: agentDb, checkpoints, timeoutMs: () => 10_000, now });
  const is = (did: string | undefined, who?: string) =>
    who === "coordinator" ? did === ANNA : did === DAVE || did === ERIN || did === ANNA;
  const registry = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000, now }));
  const notes = board();
  registry.register(
    new PluginAgentTool(CITY, {
      plugin: "board",
      name: "board_post",
      who: "resident",
      capability: "records",
      command: notes.commands.post,
    }),
  );
  const seen: AgentChatRequest[] = [];
  let turn = 0;
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: true,
    async chat(req: AgentChatRequest) {
      seen.push(req);
      const next = turns[turn++];
      if (!next) throw new Error(`unexpected model call ${turn}`);
      return next(req);
    },
  };
  const config = Config({});
  const { meter } = quota.register(agentMeter(config));
  const { provider, runner, engine, purgeExpired } = agentProvider({
    city: CITY,
    store,
    agentDb,
    agentTools: new ToolsPolicy({ registry, is: (did, who) => is(did, who), sandbox: pool, now }),
    sandboxPool: pool,
    checkpoints,
    config,
    meter,
    ledger,
    tools: registry,
    keys: new KeyState("mock-personal"),
    is: (did, who) => is(did, who),
    getSandbox: () => cloud.backend,
    completer,
    now,
  });
  onTestFinished(() => {
    runner.dispose();
    agentDb.close();
    store.close();
    quota.ledger.close();
    rmSync(root, { recursive: true, force: true });
  });
  const client = (asker: string) =>
    ({ call: (name: string, input: ValueMap) => provider.call(name, input, { asker, to: CITY }) }) as unknown as ServiceClient<
      typeof description
    >;
  return { root, clock, cloud, client, engine, agentDb, checkpoints, notes, seen, purgeExpired };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

const leaks = (haystack: string) => SECRETS.filter((secret) => haystack.includes(secret));

const memoryBlock = (req: AgentChatRequest | undefined) =>
  String(req?.messages.find((m) => m.role === "user" && String(m.content).startsWith("<recalled-memory>"))?.content ?? "");

const word = async (pending: Promise<unknown>) => {
  try {
    await pending;
    return "ok";
  } catch (err) {
    return (err as { readonly word?: string }).word ?? String(err);
  }
};

test("a resident's personal profile and notes reach the model as user context, touch no disk or cloud computer, and the job is gone after 7 days", async () => {
  const h = mount([
    () => call("h1", "sandbox_run", { code: "write draft.md three paragraphs about the night market" }),
    () => call("w1", "board_post", { text: "Night market recap is up" }),
    () => say("Posted the recap."),
    () => say("Noted for your run."),
  ]);
  const { job } = await h.client(DAVE).call("start", {
    scope: "self",
    ask: "Draft and post the night market recap",
    ephemeralProfile: PROFILE,
    ephemeralNotes: [{ id: "note-1", text: NOTE }],
  });
  await vi.waitFor(async () => expect((await h.client(DAVE).call("get", { job })).state).toBe("waiting_approval"));
  await h.engine.idle();
  expect(h.engine.holdsEphemeral(job)).toBe(true);
  await h.client(DAVE).call("approve", { job, callId: "w1", allow: true });
  await h.engine.idle();
  expect((await h.client(DAVE).call("get", { job })).state).toBe("done");
  expect(h.engine.holdsEphemeral(job)).toBe(false);

  const first = memoryBlock(h.seen[0]);
  expect(first).toContain(PROFILE);
  expect(first).toContain(NOTE);
  expect(h.seen[0]?.messages.find((m) => m.role === "system")?.content).not.toContain(PROFILE);
  expect(memoryBlock(h.seen[2])).toBe(first);

  await h.client(DAVE).call("say", { job, text: "Also remember my run", mode: "followup", ephemeralProfile: LATER });
  await h.engine.idle();
  const later = memoryBlock(h.seen[3]);
  expect(later).toContain(LATER);
  expect(later).not.toContain(PROFILE);
  expect(h.engine.holdsEphemeral(job)).toBe(false);

  const got = await h.client(DAVE).call("get", { job });
  const injected = got.events.filter((ev) => ev.kind === "memory").map((ev) => JSON.parse(ev.data) as unknown);
  expect(injected).toEqual([
    { ids: [], role: "user", ephemeral: { profileChars: PROFILE.length, notes: 1 } },
    { ids: [], role: "user", ephemeral: { profileChars: LATER.length, notes: 0 } },
  ]);
  expect(got.trace).toMatchObject({ vmAcquired: true, usedMemoryIds: [] });
  expect(h.notes.posted).toEqual(["Night market recap is up"]);
  expect(h.cloud.written.length).toBeGreaterThan(0);
  expect(leaks(h.cloud.written.join("\n"))).toEqual([]);

  expect(h.checkpoints.list(CITY, DAVE, job).length).toBeGreaterThan(0);
  const disk = filesUnder(h.root)
    .map((path) => readFileSync(path).toString("utf8"))
    .join("\n");
  expect(leaks(disk)).toEqual([]);

  h.clock.now += PERSONAL_JOB_RETENTION_MS - 1;
  expect(h.purgeExpired()).toBe(0);
  h.clock.now += 2;
  expect(h.purgeExpired()).toBe(1);
  const raw = new DatabaseSync(agentSqlitePath(h.root), { readOnly: true });
  const left = ["jobs", "job_events", "job_inbox", "job_step_writes", "history_fts"].map((table) =>
    Number(raw.prepare(`select count(*) as n from ${table} where ${table === "jobs" ? "id" : "job_id"} = ?`).get(job)?.n),
  );
  raw.close();
  expect(left).toEqual([0, 0, 0, 0, 0]);
  expect(h.checkpoints.list(CITY, DAVE, job)).toEqual([]);
  expect(await word(h.client(DAVE).call("get", { job }))).toBe("none");
});

test("residents run their own assistant within their own budget and can never reach each other's jobs or the city's", async () => {
  const h = mount([() => say("Hi Dave."), () => say("Hi Erin.")], { [DAVE]: 10_000_000, [ERIN]: 0 });
  const dave = await h.client(DAVE).call("start", { scope: "self", ask: "Hello" });
  await h.engine.idle();
  expect(await h.client(DAVE).call("get", { job: dave.job })).toMatchObject({ state: "done", owner: DAVE, scope: "self" });

  expect(await word(h.client(ERIN).call("get", { job: dave.job }))).toBe("none");
  expect(await word(h.client(ERIN).call("say", { job: dave.job, text: "peek", mode: "followup" }))).toBe("none");
  expect(await word(h.client(ERIN).call("stop", { job: dave.job }))).toBe("none");
  expect(await word(h.client(ERIN).call("approve", { job: dave.job, callId: "x", allow: true }))).toBe("none");
  expect(await word(h.client(ERIN).call("start", { scope: "city", ask: "City things" }))).toBe("deny");
  expect(await word(h.client(ERIN).call("item-list", { scope: "city" }))).toBe("deny");
  expect((await h.client(ERIN).call("list", {})).jobs.map((j) => j.job)).not.toContain(dave.job);

  const erin = await h.client(ERIN).call("start", { scope: "self", ask: "Hello" });
  await h.engine.idle();
  const got = await h.client(ERIN).call("get", { job: erin.job });
  expect(got).toMatchObject({ state: "failed", owner: ERIN });
  expect(got.error).toMatch(/allowance|budget|limit/i);
  expect(h.seen).toHaveLength(1);
  expect(await word(h.client(DAVE).call("get", { job: erin.job }))).toBe("none");
});

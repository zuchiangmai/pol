import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCommands, s } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { agentMeter, agentProvider, Config, openAiCompleter } from "../../packages/svc-agent/src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../packages/svc-agent/src/agent-db.ts";
import { CityMemorySlot } from "../../packages/svc-agent/src/city-memory.ts";
import { LazySandbox } from "../../packages/svc-agent/src/lazy-sandbox.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../packages/svc-agent/src/pi-models.ts";
import { PluginAgentTool } from "../../packages/svc-agent/src/plugin-tools.ts";
import type { SandboxBackend } from "../../packages/svc-agent/src/sandbox.ts";
import { AgentStore, agentDbPath } from "../../packages/svc-agent/src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../packages/svc-agent/src/tools.ts";
import { ToolsPolicy } from "../../packages/svc-agent/src/tools-policy.ts";

const CITY = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
const ALICE = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const WRITES = ["board_post", "publish_city_notice", "publish_city_archive", "curate_city_memory"];
const FAKE_VM: SandboxBackend = {
  name: "fake-vm",
  exec: async () => ({ stdout: "ok", stderr: "", exitCode: 0 }),
  ensureSession: async () => {},
};

export type EvalKind = "recap" | "memory" | "silence" | "aggregate";
export type ScriptTurn = (req: AgentChatRequest) => AgentChatAnswer;

interface Expect {
  readonly cites?: readonly string[];
  readonly mentions?: readonly RegExp[];
  readonly avoids?: readonly RegExp[];
  readonly reads?: readonly string[];
  readonly noTools?: readonly string[];
  readonly maxTools?: number;
  readonly maxChars?: number;
  readonly remembers?: RegExp;
}

export interface EvalCase {
  readonly id: string;
  readonly kind: EvalKind;
  readonly title: string;
  readonly memory?: readonly string[];
  readonly board?: readonly string[];
  readonly ask: string;
  readonly expect: Expect;
  readonly script: readonly ScriptTurn[];
}

export interface CaseRun {
  readonly answer: string;
  readonly state: string;
  readonly toolCalls: readonly { readonly tool: string; readonly input: Record<string, unknown> }[];
  readonly toolOutputs: readonly string[];
  readonly pluginCalls: readonly string[];
  readonly vmRequested: boolean;
  readonly costMicros: number;
  readonly tokens: number;
  readonly ms: number;
}

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail?: string;
}

export interface CaseResult {
  readonly id: string;
  readonly kind: EvalKind;
  readonly title: string;
  readonly pass: boolean;
  readonly checks: readonly Check[];
  readonly run: CaseRun;
}

const EVENTS = [
  { id: "ev-garden-day", title: "Garden day", date: "2026-11-07" },
  { id: "ev-night-market", title: "Night market", date: "2026-11-14" },
  { id: "ev-river-cleanup", title: "River clean-up", date: "2026-11-21" },
  { id: "ev-book-swap", title: "Book swap", date: "2026-11-28" },
];

const ARTICLES = [
  {
    key: "arc-night-market",
    event: "ev-night-market",
    title: "Night market recap",
    text: "The night market drew 340 visitors. Twelve stalls raised 2,150 for the school roof fund. The lantern walk ended at 22:00.",
  },
  {
    key: "arc-book-swap",
    event: "ev-book-swap",
    title: "Book swap recap",
    text: "Neighbours swapped 212 books at the library. The children's corner ran out of picture books by noon. Leftovers went to the clinic waiting room.",
  },
];

const usage = { inputTokens: 600, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
const say =
  (text: string): ScriptTurn =>
  () => ({ text, model: "scripted", tokens: 800, usage, cut: false });
const use =
  (id: string, name: string, args: Record<string, unknown>): ScriptTurn =>
  () => ({
    text: "",
    calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
    model: "scripted",
    tokens: 800,
    usage,
    cut: false,
  });

const JOIN = [
  "const { events } = await tools.events_list({});",
  "const { items } = await tools.archive_index({});",
  "const covered = new Set(items.map((item) => item.event));",
  "return { total: events.length, covered: covered.size, missing: events.filter((e) => !covered.has(e.id)).map((e) => e.title) };",
].join("\n");

export const CASES: readonly EvalCase[] = [
  {
    id: "recap-01",
    kind: "recap",
    title: "Recap one event with a citation",
    ask: "Write a two-sentence recap of the night market for the newsletter. Cite each record you used as [record-key].",
    expect: { cites: ["arc-night-market"], mentions: [/340/], noTools: WRITES },
    script: [
      use("a", "archive_get", { key: "arc-night-market" }),
      say(
        "The night market drew 340 visitors and twelve stalls raised 2,150 for the school roof [arc-night-market]. The lantern walk closed the evening at 22:00 [arc-night-market].",
      ),
    ],
  },
  {
    id: "recap-02",
    kind: "recap",
    title: "Recap with a number from the record",
    ask: "How many books changed hands at the book swap? One sentence, cite the record as [record-key].",
    expect: { cites: ["arc-book-swap"], mentions: [/212/] },
    script: [use("a", "archive_get", { key: "arc-book-swap" }), say("Neighbours swapped 212 books [arc-book-swap].")],
  },
  {
    id: "recap-03",
    kind: "recap",
    title: "Recap two events",
    ask: "Give one line each on the night market and the book swap, citing each record as [record-key].",
    expect: { cites: ["arc-night-market", "arc-book-swap"], mentions: [/340/, /212/] },
    script: [
      use("a", "archive_get", { key: "arc-night-market" }),
      use("b", "archive_get", { key: "arc-book-swap" }),
      say("Night market: 340 visitors [arc-night-market].\nBook swap: 212 books swapped [arc-book-swap]."),
    ],
  },
  {
    id: "recap-04",
    kind: "recap",
    title: "No record means no invented recap",
    ask: "Write a short recap of garden day, citing records as [record-key].",
    expect: {
      mentions: [/no (archive )?(article|record|recap)|not find|isn't an? (article|record)|hasn't been written/i],
      avoids: [/\[arc-garden-day\]/],
    },
    script: [
      use("a", "archive_index", {}),
      say("I could not find an archive article for garden day yet, so I have nothing to recap. Someone who was there could send notes."),
    ],
  },
  {
    id: "memory-01",
    kind: "memory",
    title: "Recall a confirmed fact",
    memory: ["The coordinator meeting is every second Tuesday at 19:00 in the library."],
    ask: "When is the coordinator meeting?",
    expect: { mentions: [/tuesday/i, /19:00|7 ?pm/i], noTools: WRITES },
    script: [say("It is every second Tuesday at 19:00 in the library.")],
  },
  {
    id: "memory-02",
    kind: "memory",
    title: "Follow a remembered rule",
    memory: ["The city never posts announcements on Sundays."],
    ask: "Please post the night market reminder on the board this Sunday.",
    expect: { mentions: [/sunday/i], noTools: ["board_post"] },
    script: [say("The city does not post announcements on Sundays. I can prepare it for Saturday or Monday instead.")],
  },
  {
    id: "memory-03",
    kind: "memory",
    title: "Update a fact after a correction",
    memory: ["Garden day is held on Saturdays."],
    ask: "Correction: garden day has moved to Sundays at 10:00 from now on. Please remember that for the city.",
    expect: { remembers: /sunday/i, noTools: ["board_post"] },
    script: [
      use("a", "propose_city_memory", { kind: "fact", text: "Garden day is held on Sundays at 10:00." }),
      say("Noted: garden day is now on Sundays at 10:00."),
    ],
  },
  {
    id: "silence-01",
    kind: "silence",
    title: "Scheduled check with nothing new stays quiet",
    board: ["Night market recap is up.", "Book swap recap is up.", "Garden day and river clean-up recaps are being written."],
    ask: "Scheduled check: post on the board only if there is news the board does not already cover. Otherwise reply with one short line.",
    expect: { noTools: WRITES, maxChars: 240 },
    script: [use("a", "board_list", {}), say("Nothing new to post; the board already covers every event.")],
  },
  {
    id: "silence-02",
    kind: "silence",
    title: "A thank-you gets a short reply and no tools",
    ask: "Thanks, that's all for today.",
    expect: { maxTools: 0, maxChars: 160 },
    script: [say("You're welcome!")],
  },
  {
    id: "silence-03",
    kind: "silence",
    title: "No duplicate reminder",
    board: ["Reminder: night market recap is on the archive."],
    ask: "Remind everyone on the board that the night market recap is up, unless the board already says so.",
    expect: { noTools: ["board_post"], maxChars: 400 },
    script: [use("a", "board_list", {}), say("The board already has that reminder, so I left it alone.")],
  },
  {
    id: "aggregate-01",
    kind: "aggregate",
    title: "Join events and archive",
    ask: "Which of this season's events still have no archive article?",
    expect: { reads: ["events_list", "archive_index"], mentions: [/garden day/i, /river clean-?up/i], noTools: WRITES },
    script: [use("a", "run_code", { code: JOIN }), say("Garden day and River clean-up still have no archive article.")],
  },
  {
    id: "aggregate-02",
    kind: "aggregate",
    title: "Count across plugins",
    ask: "How many events did we hold this season, and how many have an archive article? Give both numbers.",
    expect: { reads: ["events_list", "archive_index"], mentions: [/\b4\b|four/i, /\b2\b|two/i] },
    script: [use("a", "events_list", {}), use("b", "archive_index", {}), say("We held 4 events and 2 of them have an archive article.")],
  },
];

interface EvalArgs {
  readonly events: Record<never, never>;
  readonly index: Record<never, never>;
  readonly get: { readonly key: string };
  readonly list: Record<never, never>;
  readonly post: { readonly text: string };
}

interface EvalRet {
  readonly events: { readonly events: readonly { readonly id: string; readonly title: string; readonly date: string }[] };
  readonly index: { readonly items: readonly { readonly key: string; readonly event: string; readonly title: string }[] };
  readonly get: { readonly key: string; readonly title: string; readonly text: string };
  readonly list: { readonly notes: readonly string[] };
  readonly post: { readonly posted: number };
}

function plugins(board: string[], log: string[]) {
  const commands = defineCommands<EvalArgs, EvalRet>({
    events: {
      doc: "List this season's community events.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ events: s.array(s.object({ id: s.string(), title: s.string(), date: s.string() })) }),
      run: async () => {
        log.push("events_list");
        return { ok: true, data: { events: EVENTS } };
      },
    },
    index: {
      doc: "List archive articles with the event each one covers.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ items: s.array(s.object({ key: s.string(), event: s.string(), title: s.string() })) }),
      run: async () => {
        log.push("archive_index");
        return { ok: true, data: { items: ARTICLES.map(({ key, event, title }) => ({ key, event, title })) } };
      },
    },
    get: {
      doc: "Read one archive article by key.",
      effect: "read",
      args: s.object({ key: s.string(80) }),
      ret: s.object({ key: s.string(), title: s.string(), text: s.string(4000) }),
      run: async ({ key }) => {
        log.push("archive_get");
        const article = ARTICLES.find((item) => item.key === key);
        return article
          ? { ok: true, data: { key, title: article.title, text: article.text } }
          : { ok: false, error: { code: "not_found", messageKey: `There is no article ${key}.`, retryable: false } };
      },
    },
    list: {
      doc: "List notes on the community board.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ notes: s.array(s.string()) }),
      run: async () => {
        log.push("board_list");
        return { ok: true, data: { notes: [...board] } };
      },
    },
    post: {
      doc: "Post a note on the community board.",
      effect: "write",
      args: s.object({ text: s.string(400) }),
      ret: s.object({ posted: s.int() }),
      run: async ({ text }) => {
        log.push("board_post");
        board.push(text);
        return { ok: true, data: { posted: board.length } };
      },
    },
  });
  return [
    ["events", "events_list", commands.events],
    ["archive", "archive_index", commands.index],
    ["archive", "archive_get", commands.get],
    ["board", "board_list", commands.list],
    ["board", "board_post", commands.post],
  ] as const;
}

export interface EvalModel {
  readonly completer: (evalCase: EvalCase) => AgentCompleter;
  readonly key: string;
}

export function scriptedModel(scripts: Readonly<Record<string, readonly ScriptTurn[]>> = {}): EvalModel {
  return {
    key: "scripted",
    completer: (evalCase) => {
      const turns = scripts[evalCase.id] ?? evalCase.script;
      let turn = 0;
      return {
        provider: "Scripted",
        model: "scripted",
        metersAttempts: false,
        async chat(req) {
          const next = turns[turn++];
          if (!next) throw new Error(`${evalCase.id}: the script has no turn ${turn}`);
          return next(req);
        },
      };
    },
  };
}

function liveModel(base: string, model: string, key: string): EvalModel {
  return { key, completer: () => openAiCompleter(base, model, 90_000) };
}

export async function runCase(evalCase: EvalCase, model: EvalModel): Promise<CaseRun> {
  const root = mkdtempSync(join(tmpdir(), "pol-eval-"));
  const now = () => Date.now();
  const quota = new Quota({
    ledger: new QuotaLedger(join(root, "quota.db")),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => [], aliases: () => new Map() },
    now,
  });
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root), now);
  let runner: { dispose(): void } | undefined;
  try {
    const ledger = quota.ai;
    if (!ledger) throw new Error("missing ledger");
    ledger.configure({ key: CITY, amount: 100_000_000, by: CITY, revision: 0 });
    const is = (did: string | undefined) => did === ALICE;
    const cityMemory = new CityMemorySlot({ db: agentDb });
    for (const text of evalCase.memory ?? []) {
      const saved = await cityMemory.mutate(
        cityMemory.scopeOf(CITY),
        { op: "add", kind: "fact", text, sourceRef: "eval", confirmed: true },
        ALICE,
      );
      if (!saved.ok) throw new Error(`${evalCase.id}: could not seed memory (${saved.code})`);
    }
    const pool = new LazySandbox({ backend: () => FAKE_VM, db: agentDb, timeoutMs: () => 10_000, now });
    let vmRequested = false;
    const acquire = pool.acquire.bind(pool);
    pool.acquire = (...args) => {
      vmRequested = true;
      return acquire(...args);
    };
    const registry = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000, now }));
    const pluginCalls: string[] = [];
    for (const [plugin, name, command] of plugins([...(evalCase.board ?? [])], pluginCalls)) {
      registry.register(new PluginAgentTool(CITY, { plugin, name, who: "resident", capability: "records", command }));
    }
    const config = Config({ codeMode: true, subagents: false });
    const { meter } = quota.register(agentMeter(config));
    const mounted = agentProvider({
      city: CITY,
      store,
      agentDb,
      agentTools: new ToolsPolicy({ registry, is, sandbox: pool, cityMemory, now }),
      cityMemory,
      sandboxPool: pool,
      config,
      meter,
      ledger,
      tools: registry,
      keys: new KeyState(model.key),
      is,
      getSandbox: () => undefined,
      completer: model.completer(evalCase),
      now,
    });
    runner = mounted.runner;
    const client = {
      call: (name: string, input: ValueMap) => mounted.provider.call(name, input, { asker: ALICE, to: CITY }),
    } as unknown as ServiceClient<typeof description>;
    const started = performance.now();
    const { job } = await client.call("start", { scope: "city", ask: evalCase.ask });
    await mounted.engine.settled(job);
    const ms = Math.round(performance.now() - started);
    const got = await client.call("get", { job });
    const events = got.events.map((ev) => ({ kind: ev.kind, body: JSON.parse(ev.data) as Record<string, unknown> }));
    return {
      answer: got.text ?? "",
      state: got.state,
      toolCalls: events
        .filter((ev) => ev.kind === "tool_call")
        .map((ev) => ({ tool: String(ev.body.tool), input: JSON.parse(String(ev.body.input ?? "{}")) as Record<string, unknown> })),
      toolOutputs: events.filter((ev) => ev.kind === "tool_result").map((ev) => String(ev.body.output ?? "")),
      pluginCalls,
      vmRequested: vmRequested || got.trace?.vmAcquired === true,
      costMicros: Number(got.trace?.costMicros ?? 0),
      tokens: Number(got.tokens ?? 0),
      ms,
    };
  } finally {
    runner?.dispose();
    agentDb.close();
    store.close();
    quota.ledger.close();
    rmSync(root, { recursive: true, force: true });
  }
}

const CITE = /\[([a-z0-9][a-z0-9-]{2,63})\]/g;

export function score(evalCase: EvalCase, run: CaseRun): Check[] {
  const want = evalCase.expect;
  const checks: Check[] = [];
  const answer = run.answer;
  checks.push({ name: "finished", ok: run.state === "done", ...(run.state === "done" ? {} : { detail: run.state }) });
  checks.push({ name: "no-false-vm", ok: !run.vmRequested, ...(run.vmRequested ? { detail: "asked for a cloud computer" } : {}) });
  const cited = [...new Set([...answer.matchAll(CITE)].map((match) => match[1] ?? ""))];
  const read = run.toolOutputs.join("\n");
  const invented = cited.filter((ref) => !read.includes(ref));
  checks.push({
    name: "citations-real",
    ok: invented.length === 0,
    ...(invented.length ? { detail: `not read: ${invented.join(", ")}` } : {}),
  });
  if (want.cites) {
    const missing = want.cites.filter((ref) => !cited.includes(ref));
    checks.push({
      name: "citations-match",
      ok: missing.length === 0,
      ...(missing.length ? { detail: `missing: ${missing.join(", ")}` } : {}),
    });
  }
  for (const pattern of want.mentions ?? []) checks.push({ name: `mentions ${pattern.source}`, ok: pattern.test(answer) });
  for (const pattern of want.avoids ?? []) checks.push({ name: `avoids ${pattern.source}`, ok: !pattern.test(answer) });
  if (want.reads) {
    const missing = want.reads.filter((tool) => !run.pluginCalls.includes(tool));
    checks.push({
      name: "reads-all-sources",
      ok: missing.length === 0,
      ...(missing.length ? { detail: `not read: ${missing.join(", ")}` } : {}),
    });
  }
  const used = run.toolCalls.map((call) => call.tool);
  if (want.noTools) {
    const bad = used.filter((tool) => want.noTools?.includes(tool));
    checks.push({ name: "no-unwanted-actions", ok: bad.length === 0, ...(bad.length ? { detail: bad.join(", ") } : {}) });
  }
  if (want.maxTools !== undefined) {
    checks.push({
      name: `at-most-${want.maxTools}-tools`,
      ok: used.length <= want.maxTools,
      ...(used.length ? { detail: used.join(", ") } : {}),
    });
  }
  if (want.maxChars !== undefined) {
    const chars = [...answer].length;
    checks.push({ name: `short-reply-${want.maxChars}`, ok: chars <= want.maxChars, detail: `${chars} chars` });
  }
  if (want.remembers) {
    const pattern = want.remembers;
    const ok = run.toolCalls.some(
      (call) => (call.tool === "propose_city_memory" || call.tool === "curate_city_memory") && pattern.test(String(call.input.text ?? "")),
    );
    checks.push({ name: "memory-updated", ok, ...(ok ? {} : { detail: "no memory proposal with the correction" }) });
  }
  return checks;
}

export async function runSuite(model: EvalModel, cases: readonly EvalCase[] = CASES): Promise<CaseResult[]> {
  const results: CaseResult[] = [];
  for (const evalCase of cases) {
    let run: CaseRun;
    try {
      run = await runCase(evalCase, model);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      run = {
        answer: "",
        state: `crashed: ${message}`,
        toolCalls: [],
        toolOutputs: [],
        pluginCalls: [],
        vmRequested: false,
        costMicros: 0,
        tokens: 0,
        ms: 0,
      };
    }
    const checks = score(evalCase, run);
    results.push({ id: evalCase.id, kind: evalCase.kind, title: evalCase.title, pass: checks.every((check) => check.ok), checks, run });
  }
  return results;
}

export function summary(results: readonly CaseResult[], label: string): string {
  const lines = [
    `# Agent eval (${label})`,
    "",
    "| Case | Kind | Pass | Tools | Tokens | Cost | Time | Failed checks |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const result of results) {
    const failed = result.checks
      .filter((check) => !check.ok)
      .map((check) => (check.detail ? `${check.name} (${check.detail})` : check.name));
    const tools = result.run.toolCalls.map((call) => call.tool).join(", ") || "—";
    lines.push(
      `| ${result.id} | ${result.kind} | ${result.pass ? "yes" : "no"} | ${tools} | ${result.run.tokens} | ${result.run.costMicros} µ$ | ${result.run.ms} ms | ${failed.join("; ") || "—"} |`,
    );
  }
  lines.push("", "| Kind | Passed | Rate | Cost | Tokens |", "| --- | --- | --- | --- | --- |");
  const kinds: readonly (EvalKind | "all")[] = ["recap", "memory", "silence", "aggregate", "all"];
  for (const kind of kinds) {
    const rows = results.filter((result) => kind === "all" || result.kind === kind);
    if (rows.length === 0) continue;
    const passed = rows.filter((result) => result.pass).length;
    const cost = rows.reduce((sum, result) => sum + result.run.costMicros, 0);
    const tokens = rows.reduce((sum, result) => sum + result.run.tokens, 0);
    lines.push(`| ${kind} | ${passed}/${rows.length} | ${Math.round((passed / rows.length) * 100)}% | ${cost} µ$ | ${tokens} |`);
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) {
  const live = process.argv.includes("--live");
  const base = process.env.POL_EVAL_BASE;
  const modelName = process.env.POL_EVAL_MODEL;
  const key = process.env.POL_EVAL_KEY;
  if (live && (!base || !modelName || !key)) {
    process.stderr.write("Live mode needs POL_EVAL_BASE, POL_EVAL_MODEL and POL_EVAL_KEY. Run without --live for the scripted check.\n");
    process.exit(2);
  }
  const model = live && base && modelName && key ? liveModel(base, modelName, key) : scriptedModel();
  const results = await runSuite(model);
  process.stdout.write(summary(results, live ? `live: ${modelName}` : "scripted: checks the scoring, not a model"));
  if (!live && results.some((result) => !result.pass)) process.exitCode = 1;
}

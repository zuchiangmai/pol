import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineCommands, s } from "@pol/app-kit";
import type { description } from "@pol/contract/svc/agent";
import { KeyState, memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import type { ServiceClient, ValueMap } from "@pol/zu";
import { onTestFinished, vi } from "vitest";
import { agentMeter, agentProvider, Config } from "../../src/agent.ts";
import { AgentDb, agentSqlitePath } from "../../src/agent-db.ts";
import { LazySandbox } from "../../src/lazy-sandbox.ts";
import type { AgentChatAnswer, AgentChatRequest, AgentCompleter } from "../../src/pi-models.ts";
import { PluginAgentTool } from "../../src/plugin-tools.ts";
import type { SandboxBackend } from "../../src/sandbox.ts";
import { AgentStore, agentDbPath } from "../../src/store.ts";
import { createBuiltinTools, ToolRegistry } from "../../src/tools.ts";
import { ToolsPolicy } from "../../src/tools-policy.ts";

export const CITY = "did:zu:cccccccccccccccccccccccc";
export const CAROL = "did:zu:dddddddddddddddddddddddd";
const FAKE_VM: SandboxBackend = {
  name: "fake-vm",
  exec: async () => ({ stdout: "ok", stderr: "", exitCode: 0 }),
  ensureSession: async () => {},
};

export type Turn = (req: AgentChatRequest) => AgentChatAnswer | Promise<AgentChatAnswer>;

const usage = { inputTokens: 600, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0, estimated: false };
export const say = (text: string): AgentChatAnswer => ({ text, model: "mock-model", tokens: 1000, usage, cut: false });
export const call = (id: string, name: string, args: Record<string, unknown>): AgentChatAnswer => ({
  text: "",
  calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }],
  model: "mock-model",
  tokens: 1000,
  usage,
  cut: false,
});

interface PlanArgs {
  readonly events: Record<never, never>;
  readonly index: Record<never, never>;
  readonly post: { readonly text: string };
}

interface PlanRet {
  readonly events: { readonly events: readonly { readonly id: string; readonly title: string }[] };
  readonly index: { readonly items: readonly { readonly event: string; readonly article: string }[] };
  readonly post: { readonly posted: number };
}

function plugins() {
  const posted: string[] = [];
  const calls: string[] = [];
  const commands = defineCommands<PlanArgs, PlanRet>({
    events: {
      doc: "List the city's recent events.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ events: s.array(s.object({ id: s.string(), title: s.string() })) }),
      run: async () => {
        calls.push("events_list");
        return {
          ok: true,
          data: {
            events: [
              { id: "ev1", title: "Garden day" },
              { id: "ev2", title: "Night market" },
              { id: "ev3", title: "River clean-up" },
            ],
          },
        };
      },
    },
    index: {
      doc: "List archive articles and the event each one covers.",
      effect: "read",
      args: s.object({}),
      ret: s.object({ items: s.array(s.object({ event: s.string(), article: s.string() })) }),
      run: async () => {
        calls.push("archive_index");
        return { ok: true, data: { items: [{ event: "ev2", article: "arc-night-market" }] } };
      },
    },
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
  return { commands, posted, calls };
}

export function mountPhase2(opts: { readonly turns: readonly Turn[]; readonly child?: Turn; readonly config?: Record<string, unknown> }) {
  const root = mkdtempSync(join(tmpdir(), "pol-phase2-"));
  const now = () => Date.UTC(2026, 11, 17, 4);
  const quotaPath = join(root, "quota.db");
  const quota = new Quota({
    ledger: new QuotaLedger(quotaPath),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => [], aliases: () => new Map() },
    now,
  });
  const ledger = quota.ai;
  if (!ledger) throw new Error("missing ledger");
  ledger.configure({ key: CAROL, amount: 10_000_000, by: CITY, revision: 0 });
  const store = new AgentStore(agentDbPath(root));
  const agentDb = new AgentDb(agentSqlitePath(root), now);
  const pool = new LazySandbox({ backend: () => FAKE_VM, db: agentDb, timeoutMs: () => 10_000, now });
  const acquire = vi.spyOn(pool, "acquire");
  const is = (did: string | undefined) => did === CAROL;
  const registry = new ToolRegistry(createBuiltinTools({ store, getSandbox: () => undefined, sandboxTimeoutMs: 10_000, now }));
  const plugin = plugins();
  for (const [plugin_, name, command] of [
    ["events", "events_list", plugin.commands.events],
    ["archive", "archive_index", plugin.commands.index],
    ["board", "board_post", plugin.commands.post],
  ] as const) {
    registry.register(new PluginAgentTool(CITY, { plugin: plugin_, name, who: "resident", capability: "records", command }));
  }
  const seen: AgentChatRequest[] = [];
  const childSeen: AgentChatRequest[] = [];
  let turn = 0;
  const completer: AgentCompleter = {
    provider: "Mock",
    model: "mock-model",
    metersAttempts: false,
    async chat(req: AgentChatRequest) {
      if (String(req.messages[0]?.content ?? "").startsWith("You are a helper")) {
        childSeen.push(req);
        if (!opts.child) throw new Error("unexpected helper call");
        return opts.child(req);
      }
      seen.push(req);
      const next = opts.turns[turn++];
      if (!next) throw new Error(`unexpected model call ${turn}`);
      return next(req);
    },
  };
  const config = Config({ codeMode: true, subagents: true, ...opts.config });
  const { meter } = quota.register(agentMeter(config));
  const { provider, runner, engine } = agentProvider({
    city: CITY,
    store,
    agentDb,
    agentTools: new ToolsPolicy({ registry, is, sandbox: pool, now }),
    sandboxPool: pool,
    config,
    meter,
    ledger,
    tools: registry,
    keys: new KeyState("mock-phase2"),
    is,
    getSandbox: () => undefined,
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
  const client = {
    call: (name: string, input: ValueMap) => provider.call(name, input, { asker: CAROL, to: CITY }),
  } as unknown as ServiceClient<typeof description>;
  const spent = (job: string) => ledger.reports().taskTotal(CAROL, job)?.spent ?? 0;
  return { client, engine, agentDb, plugin, seen, childSeen, acquire, spent };
}

export const toolResults = (events: readonly { kind: string; data: string }[]) =>
  events.filter((ev) => ev.kind === "tool_result").map((ev) => JSON.parse(ev.data) as Record<string, unknown>);

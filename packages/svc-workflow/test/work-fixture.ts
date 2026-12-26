import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseAssistantRoster, s } from "@pol/app-kit";
import type { AgentJobState } from "@pol/contract/svc/demos";
import { CITY_FEED_AGENT, CITY_RECAP_AGENT, CITY_REPLAY_AGENT } from "@pol/contract/svc/workflow";
import type {
  CityAgentEntry,
  CityPracticeReviewInput,
  CityRoster,
  CityWorkInput,
  CityWorkReceipt,
  CityWorkService,
} from "@pol/svc-city-mcp";
import { type AiBudget, SvcFailure } from "@pol/svc-kit";

export function agentDbPath(root: string): string {
  return join(root, "demos", "test-work.sqlite");
}

export interface StoredJobRow {
  id: string;
  city: string;
  owner: string;
  bot?: string;
  state: AgentJobState;
  text: string;
  error?: string;
  tokensUsed: number;
  updatedAt: number;
  dispatch?: { readonly kind: string; readonly practice?: "record" | "report" };
}

const CityAgentShape = s.object({
  id: s.text(64),
  name: s.text(140),
  duty: s.text(1500),
  status: s.oneOf("active", "paused", "revoked"),
  revision: s.int(),
});

function parseCityAgents(entries: unknown): CityAgentEntry[] {
  if (!Array.isArray(entries)) throw new SvcFailure("bad", "Invalid city roster.");
  const ids = new Set<string>();
  return entries.map((value: unknown) => {
    if (
      !CityAgentShape.is(value) ||
      Object.keys(value).length !== 5 ||
      value.revision < 1 ||
      ids.has(value.id) ||
      !/^[a-z0-9_-]+$/i.test(value.id)
    ) {
      throw new SvcFailure("bad", "Check the city assistant list.");
    }
    ids.add(value.id);
    const { id, name, duty, status, revision } = value;
    return { id, name, duty, status, revision };
  });
}

export class AgentStore {
  readonly db: DatabaseSync;

  private constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_rosters (
        city TEXT NOT NULL,
        owner_did TEXT NOT NULL,
        revision TEXT NOT NULL,
        state TEXT NOT NULL,
        PRIMARY KEY (city, owner_did)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS test_jobs (
        id TEXT PRIMARY KEY,
        json TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS test_work_receipts (
        request_id TEXT PRIMARY KEY,
        agent_id TEXT NOT NULL,
        job_id TEXT NOT NULL
      ) STRICT;
    `);
  }

  static async open(path: string): Promise<AgentStore> {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    return new AgentStore(new DatabaseSync(path));
  }

  async close(): Promise<void> {
    this.db.close();
  }

  getJob(id: string): StoredJobRow | undefined {
    const row = this.db.prepare("SELECT json FROM test_jobs WHERE id = ?").get(id) as { json?: string } | undefined;
    return row?.json ? (JSON.parse(row.json) as StoredJobRow) : undefined;
  }

  putJob(job: StoredJobRow): void {
    this.db
      .prepare("INSERT INTO test_jobs (id, json) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET json = excluded.json")
      .run(job.id, JSON.stringify(job));
  }

  updateJob(id: string, patch: { state?: AgentJobState; text?: string; error?: string; tokensUsed?: number; updatedAt?: number }): void {
    const cur = this.getJob(id);
    if (!cur) return;
    if (patch.state !== undefined) cur.state = patch.state;
    if (patch.text !== undefined) cur.text = patch.text;
    if (patch.error !== undefined) cur.error = patch.error;
    if (patch.tokensUsed !== undefined) cur.tokensUsed = patch.tokensUsed;
    if (patch.updatedAt !== undefined) cur.updatedAt = patch.updatedAt;
    this.putJob(cur);
  }

  getWorkReceipt(requestId: string): { requestId: string; agentId: string; jobId: string } | undefined {
    const row = this.db.prepare("SELECT request_id, agent_id, job_id FROM test_work_receipts WHERE request_id = ?").get(requestId) as
      | { request_id: string; agent_id: string; job_id: string }
      | undefined;
    return row ? { requestId: row.request_id, agentId: row.agent_id, jobId: row.job_id } : undefined;
  }

  putWorkReceipt(rec: { requestId: string; agentId: string; jobId: string }): void {
    this.db
      .prepare(
        "INSERT INTO test_work_receipts (request_id, agent_id, job_id) VALUES (?, ?, ?) ON CONFLICT(request_id) DO UPDATE SET agent_id = excluded.agent_id, job_id = excluded.job_id",
      )
      .run(rec.requestId, rec.agentId, rec.jobId);
  }

  private writeRoster(
    scope: { readonly city: string; readonly owner: string },
    edit: (prior: { revision: string; state: string }) => string | undefined,
    changed?: () => void,
  ) {
    const prior = this.rosters.read(scope);
    const state = edit(prior);
    if (state === undefined) return { ...prior, conflict: true };
    if (prior.state === state) return prior;
    const revision = randomBytes(16).toString("hex");
    this.db
      .prepare(
        "INSERT INTO agent_rosters (city, owner_did, revision, state) VALUES (?, ?, ?, ?) ON CONFLICT(city, owner_did) DO UPDATE SET revision = excluded.revision, state = excluded.state",
      )
      .run(scope.city, scope.owner, revision, state);
    changed?.();
    return { revision, state, conflict: false };
  }

  readonly rosters = {
    read: ({ city, owner }: { readonly city: string; readonly owner: string }) => {
      const row = this.db.prepare("SELECT revision, state FROM agent_rosters WHERE city = ? AND owner_did = ?").get(city, owner) as
        | { revision?: string; state?: string }
        | undefined;
      return { revision: String(row?.revision ?? ""), state: String(row?.state ?? ""), conflict: false };
    },
    save: (scope: { readonly city: string; readonly owner: string }, base: string, state: string) => {
      if (scope.city === scope.owner) throw new SvcFailure("deny");
      if (
        typeof base !== "string" ||
        (base && !/^[a-f0-9]{32}$/.test(base)) ||
        typeof state !== "string" ||
        Buffer.byteLength(state) > 1_048_576 ||
        !parseAssistantRoster(state)
      ) {
        throw new SvcFailure("bad", "Check the assistant list.");
      }
      return this.writeRoster(scope, (prior) => (prior.revision === base ? state : undefined));
    },
    forCity: (city: string): CityRoster => {
      const scope = { city, owner: city };
      const readEntries = (): CityAgentEntry[] => {
        const { state } = this.rosters.read(scope);
        return state ? parseCityAgents(JSON.parse(state)) : [];
      };
      const change = (edit: (entries: CityAgentEntry[]) => void, changed?: () => void) => {
        this.writeRoster(
          scope,
          ({ state }) => {
            const entries = state ? parseCityAgents(JSON.parse(state)) : [];
            edit(entries);
            return JSON.stringify(parseCityAgents(entries));
          },
          changed,
        );
      };
      return {
        city,
        list: () => readEntries(),
        get: (id) => readEntries().find((a) => a.id === id),
        initialize: (legacy, defaults = []) => {
          const prior = parseCityAgents(legacy);
          change((entries) => {
            if (entries.length && prior.length) {
              const saved = new Map(entries.map((entry) => [entry.id, JSON.stringify(entry)]));
              if (prior.some((entry) => saved.get(entry.id) !== JSON.stringify(entry))) {
                throw new SvcFailure("bad", "Check both city rosters.");
              }
            }
            if (!entries.length) entries.push(...prior);
            for (const agent of parseCityAgents(defaults)) {
              if (!entries.some((entry) => entry.id === agent.id)) entries.unshift(agent);
            }
          });
        },
        migrateBuiltIns: (defaults) => {
          change((entries) => {
            const byId = new Map(entries.map((entry) => [entry.id, entry]));
            const materials = byId.get("materials");
            const pairing = byId.get("pairing");
            const legacyReplay = [materials, pairing].filter((item): item is CityAgentEntry => item !== undefined);
            const replayStatus: CityAgentEntry["status"] = !legacyReplay.length
              ? "active"
              : legacyReplay.some((item) => item.status === "active")
                ? "active"
                : legacyReplay.some((item) => item.status === "paused")
                  ? "paused"
                  : "revoked";
            const replay: CityAgentEntry = byId.get(CITY_REPLAY_AGENT) ?? {
              id: CITY_REPLAY_AGENT,
              name: defaults.replay.name,
              duty: defaults.replay.duty,
              status: replayStatus,
              revision: Math.max(1, materials?.revision ?? 1, pairing?.revision ?? 1),
            };
            const legacyEditor = byId.get("assigning-editor");
            const recap: CityAgentEntry = byId.get(CITY_RECAP_AGENT) ?? {
              id: CITY_RECAP_AGENT,
              name: defaults.recap.name,
              duty: defaults.recap.duty,
              status: legacyEditor?.status ?? "active",
              revision: Math.max(1, legacyEditor?.revision ?? 1),
            };
            const feed: CityAgentEntry = byId.get(CITY_FEED_AGENT) ?? {
              id: CITY_FEED_AGENT,
              name: defaults.feed.name,
              duty: defaults.feed.duty,
              status: "active",
              revision: 1,
            };
            const reserved = new Set([CITY_REPLAY_AGENT, CITY_RECAP_AGENT, CITY_FEED_AGENT, "materials", "pairing", "assigning-editor"]);
            const custom = entries.filter((entry) => !reserved.has(entry.id));
            entries.splice(0, entries.length, replay, recap, feed, ...custom);
          });
          this.db.prepare("UPDATE test_work_receipts SET agent_id = ? WHERE agent_id IN ('materials', 'pairing')").run(CITY_REPLAY_AGENT);
          this.db.prepare("UPDATE test_work_receipts SET agent_id = ? WHERE agent_id = 'assigning-editor'").run(CITY_RECAP_AGENT);
        },
        add: (agent) => {
          change((entries) => {
            if (entries.some((a) => a.id === agent.id)) throw new SvcFailure("bad", "Duplicate assistant ID.");
            entries.push({ id: agent.id, name: agent.name, duty: agent.duty, status: "active", revision: 1 });
          });
        },
        update: (id, revision, patch) => {
          let updated: CityAgentEntry | undefined;
          change((entries) => {
            const idx = entries.findIndex((a) => a.id === id);
            const item = idx >= 0 ? entries[idx] : undefined;
            if (!item || item.revision !== revision || item.status === "revoked") {
              throw new SvcFailure("bad", "Assistant revision mismatch.");
            }
            updated = { ...item, name: patch.name, duty: patch.duty, revision: revision + 1 };
            entries[idx] = updated;
          });
          if (!updated) throw new SvcFailure("bad", "Assistant not found.");
          return updated;
        },
        setStatus: (id, revision, status, changed) => {
          change((entries) => {
            const idx = entries.findIndex((a) => a.id === id);
            const item = idx >= 0 ? entries[idx] : undefined;
            if (!item || item.revision !== revision || item.status === "revoked") {
              throw new SvcFailure("bad", "Assistant revision mismatch.");
            }
            entries[idx] = { ...item, status, revision: revision + 1 };
          }, changed);
        },
      };
    },
  };
}

export function createCityWork(opts: {
  readonly store: AgentStore;
  readonly city: string;
  readonly ledger: AiBudget | undefined;
  readonly now: () => number;
  readonly isCoordinator: (who: string) => boolean;
  readonly maxChars: () => number;
  readonly check: () => void;
  readonly submit: (job: StoredJobRow) => void;
  readonly stop: (jobId: string) => void;
}): CityWorkService {
  const { store, city, ledger, now, isCoordinator } = opts;

  const primaryInfo = (coordinator: string): { readonly bot: string; readonly revision: string } | undefined => {
    if (!isCoordinator(coordinator)) return undefined;
    const saved = store.rosters.read({ city, owner: coordinator });
    if (!saved.state) return undefined;
    const parsed = parseAssistantRoster(saved.state);
    if (!parsed) return undefined;
    return { bot: parsed.main, revision: saved.revision };
  };

  const toReceipt = (requestId: string): CityWorkReceipt | undefined => {
    const rec = store.getWorkReceipt(requestId);
    if (!rec) return undefined;
    const job = store.getJob(rec.jobId);
    if (!job) return undefined;
    const cost = ledger?.reports().taskTotal(city, rec.jobId);
    let text = job.text;
    if (job.dispatch?.kind === "evidence" && job.dispatch.practice && text.trim().startsWith("{")) {
      try {
        const parsed = JSON.parse(text) as { report?: unknown };
        if (typeof parsed.report === "string") text = parsed.report;
      } catch {}
    }
    return {
      requestId,
      agentId: rec.agentId,
      job: rec.jobId,
      task: requestId,
      city,
      owner: city,
      payer: city,
      ...(job.bot !== undefined ? { bot: job.bot } : {}),
      state: job.state,
      text,
      ...(job.error !== undefined ? { error: job.error } : {}),
      spent: cost?.spent ?? 0,
      held: cost?.held ?? 0,
      pending: cost?.pending ?? 0,
      unresolved: cost?.unresolved ?? 0,
      attempts: cost?.attempts ?? 0,
      tokens: job.tokensUsed,
    };
  };

  const runWork = (input: CityWorkInput, practice?: "record" | "report"): CityWorkReceipt => {
    const existing = toReceipt(input.requestId);
    if (existing) return existing;
    opts.check();
    const jobId = `job_${input.requestId}`;
    const row: StoredJobRow = {
      id: jobId,
      city,
      owner: city,
      ...(input.replyTo ? { bot: input.replyTo.bot } : {}),
      state: "queued",
      text: "",
      tokensUsed: 0,
      updatedAt: now(),
      ...(practice ? { dispatch: { kind: "evidence", practice } } : {}),
    };
    store.putJob(row);
    store.putWorkReceipt({ requestId: input.requestId, agentId: input.agentId, jobId });
    opts.submit(row);
    const built = toReceipt(input.requestId);
    if (!built) throw new Error("Missing receipt");
    return built;
  };

  return {
    persist: async () => undefined,
    primary: (coord) => primaryInfo(coord)?.bot,
    primaryBinding: (coord) => primaryInfo(coord),
    submit: (input) => runWork(input, input.practice),
    get: toReceipt,
    stop: (requestId) => {
      const rec = store.getWorkReceipt(requestId);
      if (!rec) return undefined;
      opts.stop(rec.jobId);
      store.updateJob(rec.jobId, { state: "stopped", updatedAt: now() });
      return toReceipt(requestId);
    },
    reviewPractice: (input: CityPracticeReviewInput) =>
      runWork(
        {
          requestId: input.requestId,
          agentId: input.agentId,
          prompt: `Review ${input.sourceIds.join(",")}`,
          budgetMicros: input.budgetMicros,
          authorized: input.authorized,
        },
        "report",
      ),
    acceptPractice: () => undefined,
  };
}

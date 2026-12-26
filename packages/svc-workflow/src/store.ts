import { DatabaseSync } from "node:sqlite";
import {
  type BoardRule,
  type BoardTask,
  CITY_FEED_AGENT,
  CITY_RECAP_AGENT,
  CITY_REPLAY_AGENT,
  type Method,
  type WorkRoom,
} from "@pol/contract/svc/workflow";
import type { CityRoster } from "@pol/svc-city-mcp";
import { feedAgent, type Release, recapAgent, replayAgent, seedMethod } from "./rules.ts";
import type { Policy, ServiceWork, Subscription } from "./services.ts";

function migrateLegacyAgentId(id: string): string {
  if (id === "materials" || id === "pairing") return CITY_REPLAY_AGENT;
  if (id === "assigning-editor") return CITY_RECAP_AGENT;
  return id;
}

function migrateTaskAgents(task: BoardTask): BoardTask {
  return {
    ...task,
    agentId: migrateLegacyAgentId(task.agentId),
    charges: Array.isArray(task.charges)
      ? task.charges.map((charge) => ({ ...charge, agentId: migrateLegacyAgentId(charge.agentId) }))
      : task.charges,
  };
}

function migrateReleaseAgents(release: Release): Release {
  return {
    ...release,
    rule: {
      ...release.rule,
      agentId: migrateLegacyAgentId(release.rule.agentId),
      reviewerId: migrateLegacyAgentId(release.rule.reviewerId),
    },
  };
}

type Consent = { bot: string; revision: string };
interface BoardReceiptRecord {
  readonly fingerprint: string;
  readonly action: string;
  readonly updatedAt: number;
}
export interface Work {
  key: string;
  task: BoardTask;
  release: Release;
  source: string;
  selected: string;
  question: string;
  rounds: number;
  binding: string;
  pendingReply: string;
  pendingBill?: { requestId: string; job: string; agentId: string };
  reviews?: { agentId: string; sourceIds: string[] }[];
  chargeMonths?: Record<string, number>;
  pausedByHuman: boolean;
  reviewed: boolean;
  revoked: boolean;
  completedWrite: boolean;
}
interface Registry {
  service: Policy;
  serviceWork: ServiceWork;
  serviceRoute: string;
  subscription: Subscription;
  serviceSpend: number;
  method: Method;
  rule: Release;
  history: Release;
  live: Release;
  consent: Consent;
  work: Work;
  room: WorkRoom;
  receipt: string | BoardReceiptRecord;
  dispatch: string;
}
export class RegistryStore {
  readonly db: DatabaseSync;
  constructor(path: string, city: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(
      "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS board(kind TEXT,id TEXT,body TEXT NOT NULL, PRIMARY KEY(kind,id)) STRICT; CREATE INDEX IF NOT EXISTS board_work ON board(json_extract(body,'$.task.ruleId')) WHERE kind='work';",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS board_payments ON board(json_extract(body,'$.task.ruleId')) WHERE kind='work' AND json_type(body,'$.pendingBill')='object'",
    );
    this.db.exec(
      "CREATE INDEX IF NOT EXISTS board_inbox ON board(json_extract(body,'$.task.status') IN ('completed','terminated')) WHERE kind='work'; CREATE INDEX IF NOT EXISTS board_contacts ON board(json_extract(body,'$.owner'),json_extract(body,'$.state')='closed') WHERE kind='room'",
    );
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS board_all_inbox ON board(json_extract(body,'$.task.status') IN ('completed','terminated')) WHERE kind IN ('work','serviceWork');
      CREATE INDEX IF NOT EXISTS board_service_queue ON board(json_extract(body,'$.task.ruleId'),json_extract(body,'$.task.status')) WHERE kind='serviceWork';
      CREATE INDEX IF NOT EXISTS board_subscription ON board(json_extract(body,'$.owner'),json_extract(body,'$.job')) WHERE kind='subscription';
      CREATE INDEX IF NOT EXISTS board_in_flight ON board(json_extract(body,'$.task.ruleId')) WHERE kind='serviceWork' AND json_extract(body,'$.attempt') IS NOT NULL;
    `);
    if (!this.get("receipt", "city")) {
      this.atomic(() => {
        this.put("receipt", "city", city);
        this.put("method", seedMethod.id, { ...seedMethod, contributor: city });
      });
    }
    if (this.get("receipt", "city") !== city) {
      this.close();
      throw new Error("Wrong city for this board.");
    }
    this.migratePrimaryConsentBots();
  }
  private migratePrimaryConsentBots() {
    const consents = this.db
      .prepare("SELECT id, body FROM board WHERE kind='consent' AND json_extract(body,'$.bot')='pol'")
      .all() as Array<{ id: string; body: string }>;
    const rooms = this.db.prepare("SELECT id, body FROM board WHERE kind='room' AND json_extract(body,'$.bot')='pol'").all() as Array<{
      id: string;
      body: string;
    }>;
    if (!consents.length && !rooms.length) return;
    this.atomic(() => {
      for (const row of consents) {
        const parsed = JSON.parse(String(row.body)) as Consent;
        if (parsed.bot === "pol") this.put("consent", row.id, { ...parsed, bot: "demos" });
      }
      for (const row of rooms) {
        const parsed = JSON.parse(String(row.body)) as WorkRoom;
        if (parsed.bot !== "pol") continue;
        const messages = Array.isArray(parsed.messages)
          ? parsed.messages.map((m) => (m.role === "bot" && m.author === "pol" ? { ...m, author: "demos" } : m))
          : parsed.messages;
        this.put("room", row.id, { ...parsed, bot: "demos", messages });
      }
    });
  }
  private migrateBoardAgentReferences(legacyStatus: ReadonlyMap<string, string>) {
    const halted = (id: string) => {
      const status = legacyStatus.get(id);
      return status === "paused" || status === "revoked";
    };
    const rows = this.db
      .prepare("SELECT kind, id, body FROM board WHERE kind IN ('service','serviceWork','rule','live','history','work','room')")
      .all() as Array<{ kind: string; id: string; body: string }>;
    const haltedLiveIds = new Set<string>();
    for (const row of rows) {
      if (row.kind !== "live") continue;
      const parsed = JSON.parse(String(row.body)) as Release;
      if (parsed.rule.status === "active" && (halted(parsed.rule.agentId) || halted(parsed.rule.reviewerId))) {
        haltedLiveIds.add(row.id);
      }
    }
    for (const row of rows) {
      const raw = String(row.body);
      if (row.kind === "service") {
        const parsed = JSON.parse(raw) as Policy;
        const nextAgent = migrateLegacyAgentId(parsed.service.agentId);
        const shouldPause = parsed.service.status === "active" && halted(parsed.service.agentId);
        if (nextAgent !== parsed.service.agentId || shouldPause) {
          this.put("service", row.id, {
            ...parsed,
            service: {
              ...parsed.service,
              agentId: nextAgent,
              ...(shouldPause ? { status: "paused" } : {}),
            },
          });
        }
      } else if (row.kind === "serviceWork") {
        const parsed = JSON.parse(raw) as ServiceWork;
        const nextTask = migrateTaskAgents(parsed.task);
        if (JSON.stringify(nextTask) !== JSON.stringify(parsed.task)) {
          this.put("serviceWork", row.id, { ...parsed, task: nextTask });
        }
      } else if (row.kind === "rule" || row.kind === "live" || row.kind === "history") {
        const parsed = JSON.parse(raw) as Release;
        const migrated = migrateReleaseAgents(parsed);
        const shouldPause =
          (row.kind === "live" || row.kind === "rule") &&
          migrated.rule.status === "active" &&
          (haltedLiveIds.has(row.id) || halted(parsed.rule.agentId) || halted(parsed.rule.reviewerId));
        const next: Release = shouldPause ? { ...migrated, rule: { ...migrated.rule, status: "paused", nextAt: 0 } } : migrated;
        if (JSON.stringify(next) !== JSON.stringify(parsed)) {
          this.put(row.kind, row.id, next);
        }
      } else if (row.kind === "work") {
        const parsed = JSON.parse(raw) as Work;
        const nextTask = migrateTaskAgents(parsed.task);
        const nextRelease = migrateReleaseAgents(parsed.release);
        const nextBill = parsed.pendingBill
          ? { ...parsed.pendingBill, agentId: migrateLegacyAgentId(parsed.pendingBill.agentId) }
          : undefined;
        let nextReviews = parsed.reviews;
        if (Array.isArray(parsed.reviews)) {
          const merged = new Map<string, string[]>();
          for (const item of parsed.reviews) {
            const targetId = migrateLegacyAgentId(item.agentId);
            const list = merged.get(targetId) ?? [];
            for (const src of item.sourceIds) if (!list.includes(src)) list.push(src);
            merged.set(targetId, list);
          }
          nextReviews = Array.from(merged, ([agentId, sourceIds]) => ({ agentId, sourceIds }));
        }
        const next: Work = {
          ...parsed,
          task: nextTask,
          release: nextRelease,
          ...(nextBill ? { pendingBill: nextBill } : {}),
          ...(nextReviews !== undefined ? { reviews: nextReviews } : {}),
        };
        if (JSON.stringify(next) !== JSON.stringify(parsed)) {
          this.put("work", row.id, next);
        }
      } else if (row.kind === "room") {
        const parsed = JSON.parse(raw) as WorkRoom;
        const messages = Array.isArray(parsed.messages)
          ? parsed.messages.map((m) => (m.role === "agent" ? { ...m, author: migrateLegacyAgentId(m.author) } : m))
          : parsed.messages;
        if (JSON.stringify(messages) !== JSON.stringify(parsed.messages)) {
          this.put("room", row.id, { ...parsed, messages });
        }
      }
    }
  }
  bindRoster(roster: CityRoster) {
    if (roster.city !== this.get("receipt", "city")) throw new Error("Wrong city for this roster.");
    const hadV1 = Boolean(this.get("receipt", "agent-roster"));
    const hadV2 = Boolean(this.get("receipt", "agent-roster-v2"));
    if (hadV2) {
      if (!roster.get(CITY_REPLAY_AGENT) || !roster.get(CITY_RECAP_AGENT) || !roster.get(CITY_FEED_AGENT)) {
        throw new Error("Restore the city's agent roster before starting the board.");
      }
      return;
    }
    if (hadV1 && !roster.list().length) {
      throw new Error("Restore the city's agent roster before starting the board.");
    }
    if (!hadV1) {
      this.atomic(() => {
        const old = this.db.prepare("SELECT id, body FROM board WHERE kind='agent' ORDER BY rowid DESC").all();
        if (old.length) {
          roster.initialize(
            old.map((row) => {
              const agent: unknown = JSON.parse(String(row.body));
              if (!agent || typeof agent !== "object" || !("id" in agent) || agent.id !== row.id)
                throw new Error("Check the stored city agent ID.");
              return agent;
            }),
          );
          this.db.exec("DELETE FROM board WHERE kind='agent'");
        }
        this.put("receipt", "agent-roster", roster.city);
      });
    }
    this.atomic(() => {
      const legacyStatus = new Map<string, string>();
      for (const id of ["materials", "pairing"]) {
        const status = roster.get(id)?.status;
        if (status) legacyStatus.set(id, status);
      }
      roster.migrateBuiltIns({ replay: replayAgent, recap: recapAgent, feed: feedAgent });
      this.migrateBoardAgentReferences(legacyStatus);
      this.put("receipt", "agent-roster-v2", roster.city);
    });
    if (!roster.get(CITY_REPLAY_AGENT) || !roster.get(CITY_RECAP_AGENT) || !roster.get(CITY_FEED_AGENT)) {
      throw new Error("Restore the city's agent roster before starting the board.");
    }
  }
  atomic<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  get<K extends keyof Registry>(kind: K, id: string): Registry[K] | undefined {
    const row = this.db.prepare("SELECT body FROM board WHERE kind=? AND id=?").get(kind, id);
    return row ? JSON.parse(String(row.body)) : undefined;
  }
  all<K extends keyof Registry>(kind: K, limit = 1000): Registry[K][] {
    return this.db
      .prepare("SELECT body FROM board WHERE kind=? ORDER BY rowid DESC LIMIT ?")
      .all(kind, limit)
      .map((r) => JSON.parse(String(r.body)));
  }
  put<K extends keyof Registry>(kind: K, id: string, value: Registry[K]) {
    this.db
      .prepare("INSERT INTO board VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body")
      .run(kind, id, JSON.stringify(value));
  }
  drop(kind: keyof Registry, id: string) {
    this.db.prepare("DELETE FROM board WHERE kind=? AND id=?").run(kind, id);
  }
  serviceFull(id: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM board WHERE kind='serviceWork' AND json_extract(body,'$.task.ruleId')=? AND json_extract(body,'$.task.status') IN ('queued','running') LIMIT 1 OFFSET 99",
      )
      .get(id);
  }
  serviceQueue(id: string, limit = 100): ServiceWork[] {
    return this.db
      .prepare(
        "SELECT body FROM board WHERE kind='serviceWork' AND json_extract(body,'$.task.ruleId')=? AND json_extract(body,'$.task.status') IN ('queued','running') ORDER BY rowid LIMIT ?",
      )
      .all(id, limit)
      .map((row) => JSON.parse(String(row.body)));
  }
  inFlight(id: string): ServiceWork | undefined {
    const row = this.db
      .prepare(
        "SELECT body FROM board WHERE kind='serviceWork' AND json_extract(body,'$.task.ruleId')=? AND json_extract(body,'$.attempt') IS NOT NULL LIMIT 1",
      )
      .get(id);
    return row && JSON.parse(String(row.body));
  }
  addCost(id: string, period: number, amount: number) {
    const key = `${id}-${period}`;
    if (amount) this.put("serviceSpend", key, (this.get("serviceSpend", key) ?? 0) + amount);
  }
  serviceCost(id: string, period: number) {
    const work = this.inFlight(id)?.task;
    return { spent: this.get("serviceSpend", `${id}-${period}`) ?? 0, held: Number(work?.held ?? 0) + Number(work?.pending ?? 0) };
  }
  subscriptions(owner: string, job?: string): Subscription[] {
    const sql =
      "SELECT body FROM board WHERE kind='subscription' AND json_extract(body,'$.owner')=? " +
      (job === undefined ? "" : "AND json_extract(body,'$.job')=? ") +
      "ORDER BY rowid DESC LIMIT 100";
    return this.db
      .prepare(sql)
      .all(owner, ...(job === undefined ? [] : [job]))
      .map((row) => JSON.parse(String(row.body)));
  }
  recentWork(): BoardTask[] {
    return this.db
      .prepare(
        "SELECT json_extract(body,'$.task') task FROM board WHERE kind IN ('work','serviceWork') ORDER BY json_extract(body,'$.task.status') IN ('completed','terminated'), rowid DESC LIMIT 250",
      )
      .all()
      .map((row) => JSON.parse(String(row.task)));
  }
  roomsFor(owner: string): WorkRoom[] {
    return this.db
      .prepare(
        "SELECT body FROM board WHERE kind='room' AND json_extract(body,'$.owner')=? ORDER BY json_extract(body,'$.state')='closed',rowid DESC LIMIT 500",
      )
      .all(owner)
      .map((row) => JSON.parse(String(row.body)));
  }
  pending(): Work[] {
    return this.db
      .prepare(
        "SELECT body FROM board WHERE kind='work' AND json_extract(body,'$.task.status') NOT IN ('completed','terminated') ORDER BY rowid",
      )
      .all()
      .map((r) => JSON.parse(String(r.body)));
  }
  paying(ruleId: string) {
    return !!this.db
      .prepare(
        "SELECT 1 FROM board WHERE kind='work' AND json_type(body,'$.pendingBill')='object' AND json_extract(body,'$.task.ruleId')=? LIMIT 1",
      )
      .get(ruleId);
  }
  unsettled(): Work[] {
    return this.db
      .prepare("SELECT body FROM board WHERE kind='work' AND json_type(body,'$.pendingBill')='object'")
      .all()
      .map((row) => JSON.parse(String(row.body)));
  }
  cost(rule: BoardRule, start: number) {
    const row = this.db
      .prepare(
        `SELECT sum(CASE WHEN coalesce(period.value,json_extract(work.body,'$.task.createdAt'))>=?
             THEN json_extract(charge.value,'$.spent') ELSE 0 END) spent,
             sum(json_extract(charge.value,'$.held')+json_extract(charge.value,'$.pending')) held
         FROM board work JOIN json_each(work.body,'$.task.charges') charge
         LEFT JOIN json_each(work.body,'$.chargeMonths') period ON period.key=json_extract(charge.value,'$.job')
         WHERE work.kind='work' AND json_extract(work.body,'$.task.ruleId')=?`,
      )
      .get(start, rule.id);
    return { spent: Number(row?.spent ?? 0), held: Number(row?.held ?? 0) };
  }
  purge(now: number) {
    this.db
      .prepare(
        "UPDATE board SET body=json_set(body,'$.messages',json(COALESCE((SELECT json_group_array(json(value)) FROM json_each(board.body,'$.messages') WHERE json_extract(value,'$.at')>?), '[]'))) WHERE kind='room' AND json_extract(body,'$.messages[0].at')<=?",
      )
      .run(now, now);
  }
  close() {
    this.db.close();
  }
}

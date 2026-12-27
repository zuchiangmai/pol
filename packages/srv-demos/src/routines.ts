import { randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { loadSkillCatalog, manifest, parseSkill, type SkillManifestEntry } from "agents/skills";
import { Cron } from "croner";
import { buildSkillMd, parseSkillMd } from "rakazo-context/agent-skill";
import type { DemosThreadState, DemosTriggerKind, SqliteWriteGate } from "./collab.ts";
import { formatSenderHeader } from "./senders.ts";
import { wrapUntrustedDataFence } from "./tool-gate.ts";

export interface DemosSkillSummary {
  readonly slug: string;
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
  readonly markdown: string;
  readonly revision: string;
  readonly canRestore: boolean;
}

export interface DemosRoutineRecord {
  readonly id: string;
  readonly ownerId: string;
  readonly botId: string;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly schedule?: string;
  readonly timezone: string;
  readonly eventType?: string;
  readonly lastRunAt?: number;
  readonly lastThreadId?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export function resolvePortableSkillsDir(): string | undefined {
  let cur = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 5; i++) {
    const candidate = join(cur, "skills");
    if (existsSync(candidate)) return candidate;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  return undefined;
}

function skillMarkdown(slug: string, given: string): { markdown: string; description: string } {
  const parsed = parseSkillMd(given);
  if ("error" in parsed) throw new Error(`Skill ${slug}: ${parsed.error}`);
  const markdown = parseSkill(given, { directory: slug }).ok ? given : buildSkillMd({ ...parsed, name: slug });
  return { markdown, description: parsed.description };
}

function checkSchedule(schedule: string, timezone: string): void {
  let next: Date | null;
  try {
    next = new Cron(schedule, { timezone, paused: true }).nextRun();
  } catch (err) {
    throw new Error(`Schedule "${schedule}" (${timezone}) is not valid: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!next) throw new Error(`Schedule "${schedule}" (${timezone}) has no next run.`);
}

export interface RoutineTurnSubmission {
  readonly ownerId: string;
  readonly botId: string;
  readonly prompt: string;
  readonly requestId: string;
  readonly triggerKind?: DemosTriggerKind;
  readonly originKind?: string;
  readonly originRoutineId?: string;
  readonly originTriggerJson?: string;
  readonly threadId?: string;
}

export class RoutineAndSkillManager {
  readonly #db: DatabaseSync;
  readonly #builtins = new Map<string, { name: string; summary: string; body: string; markdown: string; steps: string[] }>();
  readonly #crons = new Map<string, Cron>();
  readonly #onCustomSkillSaved: ((ownerId: string, botId: string, slug: string, markdown: string) => void) | undefined;
  readonly #submitRoutineTurn: (req: RoutineTurnSubmission) => Promise<{ threadId: string; state: DemosThreadState }>;
  readonly #prepareWebhookTurn: ((req: RoutineTurnSubmission) => { threadId: string }) | undefined;
  readonly #wakeWebhookTurns:
    | ((requestPrefix: string, targets?: readonly { threadId: string; ownerId: string; botId: string }[]) => Promise<void>)
    | undefined;
  readonly #writeGate: SqliteWriteGate | undefined;
  readonly #now: () => number;

  constructor(opts: {
    db: DatabaseSync;
    skillsDir?: string;
    onCustomSkillSaved?: (ownerId: string, botId: string, slug: string, markdown: string) => void;
    submitRoutineTurn: (req: RoutineTurnSubmission) => Promise<{ threadId: string; state: DemosThreadState }>;
    prepareWebhookTurn?: (req: RoutineTurnSubmission) => { threadId: string };
    wakeWebhookTurns?: (requestPrefix: string, targets?: readonly { threadId: string; ownerId: string; botId: string }[]) => Promise<void>;
    writeGate?: SqliteWriteGate;
    now?: () => number;
  }) {
    this.#db = opts.db;
    this.#onCustomSkillSaved = opts.onCustomSkillSaved;
    this.#submitRoutineTurn = opts.submitRoutineTurn;
    this.#prepareWebhookTurn = opts.prepareWebhookTurn;
    this.#wakeWebhookTurns = opts.wakeWebhookTurns;
    this.#writeGate = opts.writeGate;
    this.#now = opts.now ?? Date.now;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS demos_custom_skills (
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        slug TEXT NOT NULL,
        name TEXT NOT NULL,
        summary TEXT NOT NULL,
        markdown TEXT NOT NULL,
        revision TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        PRIMARY KEY (owner_id, bot_id, slug)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS demos_routines (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        bot_id TEXT NOT NULL,
        name TEXT NOT NULL,
        prompt TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        schedule TEXT,
        timezone TEXT NOT NULL DEFAULT 'UTC',
        event_type TEXT,
        last_run_at INTEGER,
        last_thread_id TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS idx_demos_routines_owner
        ON demos_routines (owner_id, bot_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_demos_routines_event
        ON demos_routines (enabled, event_type);
      CREATE TABLE IF NOT EXISTS demos_webhook_events (
        event_id TEXT PRIMARY KEY,
        event_type TEXT NOT NULL,
        seq INTEGER,
        received_at INTEGER NOT NULL
      ) STRICT;
    `);
    this.#loadBuiltins(opts.skillsDir ?? resolvePortableSkillsDir());
  }

  #loadBuiltins(root: string | undefined): void {
    if (!root || !existsSync(root)) return;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const mdPath = join(root, entry.name, "SKILL.md");
      if (!existsSync(mdPath)) continue;
      const markdown = readFileSync(mdPath, "utf8");
      const parsed = parseSkill(markdown, { directory: entry.name });
      const summary = parsed.ok ? parsed.value.description : entry.name;
      const body = parsed.ok ? parsed.value.body : markdown;
      const steps = markdown
        .split("\n")
        .filter((l) => /^\s*(?:[-*]|\d+\.)\s+/.test(l))
        .slice(0, 12)
        .map((l) => l.replace(/^\s*(?:[-*]|\d+\.)\s+/, "").trim());
      this.#builtins.set(entry.name, {
        name: entry.name,
        summary,
        body,
        markdown,
        steps: steps.length > 0 ? steps : [summary],
      });
    }
  }

  async renderSkillsPrompt(ownerId: string, botId: string): Promise<string | undefined> {
    const entries: SkillManifestEntry[] = [];
    for (const [slug, b] of this.#builtins.entries()) {
      entries.push({ name: slug, description: b.summary, body: b.body });
    }
    const customRows = this.#db
      .prepare("SELECT slug, summary, markdown FROM demos_custom_skills WHERE owner_id = ? AND bot_id = ?")
      .all(ownerId, botId) as { slug: string; summary: string; markdown: string }[];
    for (const r of customRows) {
      const parsed = parseSkill(r.markdown, { directory: r.slug });
      const idx = entries.findIndex((e) => e.name === r.slug);
      const item: SkillManifestEntry = {
        name: r.slug,
        description: parsed.ok ? parsed.value.description : r.summary,
        body: parsed.ok ? parsed.value.body : r.markdown,
      };
      if (idx >= 0) entries[idx] = item;
      else entries.push(item);
    }
    if (entries.length === 0) return undefined;
    const catalog = await loadSkillCatalog([manifest({ id: `skills:${ownerId}:${botId}`, skills: entries })]);
    const basePrompt = catalog.prompt();
    return [
      "Portable skills are synced in your workspace under `.agents/skills/<skill-name>/SKILL.md` (with optional `.agents/skills/<skill-name>/scripts/*`).",
      "When a request matches an available skill, read `.agents/skills/<skill-name>/SKILL.md` using `read` before executing.",
      basePrompt,
    ]
      .filter(Boolean)
      .join("\n\n");
  }

  listSkills(ownerId: string, botId: string): DemosSkillSummary[] {
    const out: DemosSkillSummary[] = [];
    for (const [slug, b] of this.#builtins.entries()) {
      out.push({
        slug,
        name: b.name,
        summary: b.summary,
        steps: b.steps,
        markdown: b.markdown,
        revision: "builtin",
        canRestore: false,
      });
    }
    const rows = this.#db
      .prepare("SELECT slug, name, summary, markdown, revision FROM demos_custom_skills WHERE owner_id = ? AND bot_id = ?")
      .all(ownerId, botId) as { slug: string; name: string; summary: string; markdown: string; revision: string }[];
    for (const r of rows) {
      const steps = r.markdown
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && !l.startsWith("---"))
        .slice(0, 16);
      const item: DemosSkillSummary = {
        slug: r.slug,
        name: r.name,
        summary: r.summary,
        steps: steps.length > 0 ? steps : [r.summary],
        markdown: r.markdown,
        revision: r.revision,
        canRestore: this.#builtins.has(r.slug),
      };
      const idx = out.findIndex((s) => s.slug === r.slug);
      if (idx >= 0) out[idx] = item;
      else out.push(item);
    }
    return out;
  }

  changeSkill(opts: {
    ownerId: string;
    botId: string;
    slug: string;
    action: "upsert" | "delete" | "restore" | string;
    name?: string;
    summary?: string;
    steps?: readonly string[];
    markdown?: string;
  }): DemosSkillSummary[] {
    if (opts.action === "delete" || opts.action === "restore") {
      this.#db
        .prepare("DELETE FROM demos_custom_skills WHERE owner_id = ? AND bot_id = ? AND slug = ?")
        .run(opts.ownerId, opts.botId, opts.slug);
      return this.listSkills(opts.ownerId, opts.botId);
    }
    const name = opts.name?.trim() || opts.slug;
    const given = opts.markdown?.trim() ? skillMarkdown(opts.slug, opts.markdown) : undefined;
    const summary = opts.summary?.trim() || given?.description || name;
    const body = `${(opts.steps ?? [summary]).map((s, i) => `${i + 1}. ${s}`).join("\n")}\n`;
    const markdown = given?.markdown ?? buildSkillMd({ name: opts.slug, description: summary, body });
    const rev = randomUUID().slice(0, 8);
    this.#db
      .prepare(
        `INSERT INTO demos_custom_skills (owner_id, bot_id, slug, name, summary, markdown, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(owner_id, bot_id, slug) DO UPDATE SET
           name = excluded.name, summary = excluded.summary, markdown = excluded.markdown,
           revision = excluded.revision, updated_at = excluded.updated_at`,
      )
      .run(opts.ownerId, opts.botId, opts.slug, name, summary, markdown, rev, Date.now());
    this.#onCustomSkillSaved?.(opts.ownerId, opts.botId, opts.slug, markdown);
    return this.listSkills(opts.ownerId, opts.botId);
  }

  copyCustomSkills(sourceOwnerId: string, sourceBotId: string, targetOwnerId: string, targetBotId: string): number {
    const rows = this.#db
      .prepare("SELECT slug, name, summary, markdown FROM demos_custom_skills WHERE owner_id = ? AND bot_id = ?")
      .all(sourceOwnerId, sourceBotId) as { slug: string; name: string; summary: string; markdown: string }[];
    for (const r of rows) {
      this.changeSkill({
        ownerId: targetOwnerId,
        botId: targetBotId,
        slug: r.slug,
        action: "upsert",
        name: r.name,
        summary: r.summary,
        markdown: r.markdown,
      });
    }
    return rows.length;
  }

  upsertRoutine(opts: {
    id?: string;
    ownerId: string;
    botId: string;
    name: string;
    prompt: string;
    enabled?: boolean;
    schedule?: string;
    timezone?: string;
    eventType?: string;
  }): DemosRoutineRecord {
    const id = opts.id?.trim() || `rtn_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = Date.now();
    const tz = opts.timezone?.trim() || "UTC";
    const schedule = opts.schedule?.trim() || undefined;
    if (schedule) checkSchedule(schedule, tz);
    const existing = this.getRoutine(id);
    if (existing && existing.ownerId !== opts.ownerId) throw new Error(`Routine ${id} not found.`);
    const enabled = opts.enabled !== false ? 1 : 0;
    this.#db
      .prepare(
        `INSERT INTO demos_routines (id, owner_id, bot_id, name, prompt, enabled, schedule, timezone, event_type, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           bot_id = excluded.bot_id,
           name = excluded.name,
           prompt = excluded.prompt,
           enabled = excluded.enabled,
           schedule = excluded.schedule,
           timezone = excluded.timezone,
           event_type = excluded.event_type,
           updated_at = excluded.updated_at`,
      )
      .run(id, opts.ownerId, opts.botId, opts.name, opts.prompt, enabled, schedule ?? null, tz, opts.eventType ?? null, now, now);
    this.#armCron(id);
    const saved = this.getRoutine(id);
    if (!saved) throw new Error(`Failed to load routine ${id}`);
    return saved;
  }

  getRoutine(id: string): DemosRoutineRecord | undefined {
    const r = this.#db.prepare("SELECT * FROM demos_routines WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return r ? mapRoutineRow(r) : undefined;
  }

  listRoutines(ownerId: string, botId?: string): DemosRoutineRecord[] {
    const rows = (
      botId
        ? this.#db.prepare("SELECT * FROM demos_routines WHERE owner_id = ? AND bot_id = ? ORDER BY updated_at DESC").all(ownerId, botId)
        : this.#db.prepare("SELECT * FROM demos_routines WHERE owner_id = ? ORDER BY updated_at DESC").all(ownerId)
    ) as Record<string, unknown>[];
    return rows.map(mapRoutineRow);
  }

  removeRoutine(ownerId: string, id: string): boolean {
    const res = this.#db.prepare("DELETE FROM demos_routines WHERE id = ? AND owner_id = ?").run(id, ownerId);
    if (res.changes === 0) return false;
    this.#crons.get(id)?.stop();
    this.#crons.delete(id);
    return true;
  }

  async runRoutineNow(
    ownerId: string,
    id: string,
    opts?: { readonly triggerJson?: string; readonly threadId?: string },
  ): Promise<{ threadId?: string; state: DemosThreadState; skipped?: boolean; reason?: string }> {
    const r = this.getRoutine(id);
    if (!r || r.ownerId !== ownerId) return { state: "failed", skipped: true, reason: "Routine not found." };
    const now = this.#now();
    const slotKey = `routine:${r.id}:${now}`;
    const originTriggerJson = opts?.triggerJson ?? JSON.stringify({ kind: "manual", routineId: r.id, slotKey, triggeredAt: now });
    const res = await this.#submitRoutineTurn({
      ownerId: r.ownerId,
      botId: r.botId,
      prompt: r.prompt,
      requestId: slotKey,
      triggerKind: "routine",
      originKind: "routine",
      originRoutineId: r.id,
      originTriggerJson,
      ...(opts?.threadId ? { threadId: opts.threadId } : {}),
    });
    this.#db.prepare("UPDATE demos_routines SET last_run_at = ?, last_thread_id = ? WHERE id = ?").run(this.#now(), res.threadId, id);
    return { threadId: res.threadId, state: res.state };
  }

  async ingestWebhook(opts: {
    eventId: string;
    eventType: string;
    seq?: number;
    targetOwnerId?: string;
    targetBotId?: string;
    payload: unknown;
  }): Promise<{ accepted: boolean; matchedCount: number }> {
    const cleanId = opts.eventId.trim() || `ev_${randomUUID()}`;
    const prefix = `wh:${cleanId}:`;
    const payloadText = typeof opts.payload === "string" ? opts.payload : JSON.stringify(opts.payload ?? {}, null, 2);
    const fencedPayload = wrapUntrustedDataFence(`webhook:${opts.eventType}`, payloadText);
    const sender = formatSenderHeader({ kind: "webhook", id: cleanId, name: opts.eventType });

    if (this.#prepareWebhookTurn) {
      const prepareTurn = this.#prepareWebhookTurn;
      const runTx = () => {
        this.#db.exec("SAVEPOINT demos_ingest_webhook");
        try {
          const existing = this.#db.prepare("SELECT event_id FROM demos_webhook_events WHERE event_id = ?").get(cleanId) as
            | { event_id: string }
            | undefined;
          if (existing) {
            this.#db.exec("RELEASE SAVEPOINT demos_ingest_webhook");
            return { accepted: false, matchedCount: 0, targets: [] as { threadId: string; ownerId: string; botId: string }[] };
          }
          const now = this.#now();
          this.#db
            .prepare("INSERT INTO demos_webhook_events (event_id, event_type, seq, received_at) VALUES (?, ?, ?, ?)")
            .run(cleanId, opts.eventType, opts.seq ?? null, now);
          const rows = (
            opts.targetOwnerId
              ? this.#db
                  .prepare("SELECT * FROM demos_routines WHERE enabled = 1 AND event_type = ? AND owner_id = ?")
                  .all(opts.eventType, opts.targetOwnerId)
              : this.#db.prepare("SELECT * FROM demos_routines WHERE enabled = 1 AND event_type = ?").all(opts.eventType)
          ) as Record<string, unknown>[];
          const targets: { threadId: string; ownerId: string; botId: string }[] = [];
          let matchedCount = 0;
          for (const row of rows) {
            const r = mapRoutineRow(row);
            if (opts.targetBotId && r.botId !== opts.targetBotId) continue;
            matchedCount += 1;
            const originTriggerJson = JSON.stringify({
              kind: "event",
              routineId: r.id,
              eventId: cleanId,
              eventType: opts.eventType,
              ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
            });
            const prepared = prepareTurn({
              ownerId: r.ownerId,
              botId: r.botId,
              prompt: `${sender}\n${r.prompt}\n\n${fencedPayload}`,
              requestId: `wh:${cleanId}:${r.id}`,
              triggerKind: "webhook",
              originKind: "event",
              originRoutineId: r.id,
              originTriggerJson,
            });
            this.#db
              .prepare("UPDATE demos_routines SET last_run_at = ?, last_thread_id = ? WHERE id = ?")
              .run(now, prepared.threadId, r.id);
            targets.push({ threadId: prepared.threadId, ownerId: r.ownerId, botId: r.botId });
          }
          this.#db.exec("RELEASE SAVEPOINT demos_ingest_webhook");
          return { accepted: true, matchedCount, targets };
        } catch (err) {
          this.#db.exec("ROLLBACK TO SAVEPOINT demos_ingest_webhook; RELEASE SAVEPOINT demos_ingest_webhook");
          throw err;
        }
      };

      const outcome = this.#writeGate ? await this.#writeGate(runTx) : runTx();
      if (this.#wakeWebhookTurns) {
        await this.#wakeWebhookTurns(prefix, outcome.targets);
      }
      return { accepted: outcome.accepted, matchedCount: outcome.matchedCount };
    }

    const existing = this.#db.prepare("SELECT event_id FROM demos_webhook_events WHERE event_id = ?").get(cleanId) as
      | { event_id: string }
      | undefined;
    if (existing) return { accepted: false, matchedCount: 0 };

    const now = this.#now();
    this.#db
      .prepare("INSERT INTO demos_webhook_events (event_id, event_type, seq, received_at) VALUES (?, ?, ?, ?)")
      .run(cleanId, opts.eventType, opts.seq ?? null, now);

    const rows = (
      opts.targetOwnerId
        ? this.#db
            .prepare("SELECT * FROM demos_routines WHERE enabled = 1 AND event_type = ? AND owner_id = ?")
            .all(opts.eventType, opts.targetOwnerId)
        : this.#db.prepare("SELECT * FROM demos_routines WHERE enabled = 1 AND event_type = ?").all(opts.eventType)
    ) as Record<string, unknown>[];

    let matchedCount = 0;
    for (const row of rows) {
      const r = mapRoutineRow(row);
      if (opts.targetBotId && r.botId !== opts.targetBotId) continue;
      matchedCount += 1;
      const originTriggerJson = JSON.stringify({
        kind: "event",
        routineId: r.id,
        eventId: cleanId,
        eventType: opts.eventType,
        ...(opts.seq !== undefined ? { seq: opts.seq } : {}),
      });
      const res = await this.#submitRoutineTurn({
        ownerId: r.ownerId,
        botId: r.botId,
        prompt: `${sender}\n${r.prompt}\n\n${fencedPayload}`,
        requestId: `wh:${cleanId}:${r.id}`,
        triggerKind: "webhook",
        originKind: "event",
        originRoutineId: r.id,
        originTriggerJson,
      });
      this.#db.prepare("UPDATE demos_routines SET last_run_at = ?, last_thread_id = ? WHERE id = ?").run(this.#now(), res.threadId, r.id);
    }
    return { accepted: true, matchedCount };
  }

  startAllCrons(): void {
    const rows = this.#db.prepare("SELECT id FROM demos_routines WHERE enabled = 1 AND schedule IS NOT NULL").all() as {
      id: string;
    }[];
    for (const r of rows) this.#armCron(r.id);
  }

  stopAllCrons(): void {
    for (const c of this.#crons.values()) c.stop();
    this.#crons.clear();
  }

  #armCron(id: string): void {
    this.#crons.get(id)?.stop();
    this.#crons.delete(id);
    const r = this.getRoutine(id);
    if (!r?.enabled || !r.schedule) return;
    try {
      const job = new Cron(r.schedule, { timezone: r.timezone }, () => {
        const now = this.#now();
        const minuteSlot = Math.floor(now / 60_000);
        const originTriggerJson = JSON.stringify({
          kind: "schedule",
          routineId: r.id,
          schedule: r.schedule,
          minuteSlot,
        });
        void this.#submitRoutineTurn({
          ownerId: r.ownerId,
          botId: r.botId,
          prompt: r.prompt,
          requestId: `cron:${r.id}:${minuteSlot}`,
          triggerKind: "routine",
          originKind: "routine",
          originRoutineId: r.id,
          originTriggerJson,
        })
          .then((res) => {
            this.#db
              .prepare("UPDATE demos_routines SET last_run_at = ?, last_thread_id = ? WHERE id = ?")
              .run(this.#now(), res.threadId, r.id);
          })
          .catch((err: unknown) => console.warn(JSON.stringify({ source: "demos.routine", id: r.id, error: String(err) })));
      });
      this.#crons.set(id, job);
    } catch {
      return;
    }
  }
}

function mapRoutineRow(r: Record<string, unknown>): DemosRoutineRecord {
  return {
    id: String(r.id),
    ownerId: String(r.owner_id),
    botId: String(r.bot_id),
    name: String(r.name),
    prompt: String(r.prompt),
    enabled: Number(r.enabled) === 1,
    ...(typeof r.schedule === "string" && r.schedule ? { schedule: r.schedule } : {}),
    timezone: String(r.timezone || "UTC"),
    ...(typeof r.event_type === "string" && r.event_type ? { eventType: r.event_type } : {}),
    ...(typeof r.last_run_at === "number" ? { lastRunAt: r.last_run_at } : {}),
    ...(typeof r.last_thread_id === "string" ? { lastThreadId: r.last_thread_id } : {}),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

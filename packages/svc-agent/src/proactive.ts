import type { WorkItemKind } from "@pol/contract/svc/agent";
import type { Storage } from "@pol/host";
import { asObject, type Who } from "@pol/svc-kit";
import type { AgentDb, QuietHours, RoutineRow, WorkItemRow } from "./agent-db.ts";
import { sha256Hex } from "./manuscript-compose.ts";
import type { ToolCall, ToolDefinition, ToolInvocation, ToolInvokeOptions, ToolPolicyBridge, TurnAuthCtx } from "./modules.ts";
import { cityEventFacts } from "./recap-sources.ts";
import { evaluateScheduleDue, localClockInZone, parseRoutineSchedule } from "./routines.ts";

export const CITY_ROUTINE_BOT = "city-routine";
const RAISE_TOOL = "raise_city_item";
const FAILED_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const SUMMARY_CHARS = 160;
const TITLE_CHARS = 80;
const TICK_MS = 60_000;

type Change = "created" | "reopened" | "updated" | "same";

type RoutineCheck = "acted" | "waited" | "silent";

export interface WebhookSettings {
  readonly url: string;
  readonly quietHours?: QuietHours;
  readonly timezone: string;
}

interface RoutineFiring {
  readonly routine: string;
  readonly state: string;
  readonly job?: string;
  readonly check?: RoutineCheck;
  readonly reason?: string;
}

interface Notice {
  readonly title: string;
  readonly summary: string;
  readonly link: string;
}

interface ProactiveDeps {
  readonly city: string;
  readonly db: AgentDb;
  readonly storage?: Storage;
  readonly is: (did: string | undefined, who: Who) => boolean;
  readonly now: () => number;
  readonly site: () => string | undefined;
  readonly webhook: () => WebhookSettings | undefined;
  readonly startRoutineJob: (routine: RoutineRow, ask: string) => Promise<string>;
  readonly settled: (jobId: string) => Promise<void>;
  readonly post?: (url: string, body: Notice) => Promise<boolean>;
  readonly onError?: (err: unknown) => void;
}

const clip = (text: string, max: number) => {
  const chars = [...text.replace(/\s+/gu, " ").trim()];
  return chars.length <= max ? chars.join("") : `${chars.slice(0, max - 1).join("")}…`;
};

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function minutesOf(clock: string): number {
  const [h, m] = clock.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function quietDelayMs(now: number, quiet: QuietHours | undefined, timezone: string): number {
  if (!quiet) return 0;
  const start = minutesOf(quiet.start);
  const end = minutesOf(quiet.end);
  if (start === end) return 0;
  const local = localClockInZone(now, timezone).minutesOfDay;
  const inside = start < end ? local >= start && local < end : local >= start || local < end;
  if (!inside) return 0;
  return ((end - local + 1440) % 1440) * 60_000 - (now % 60_000);
}

function summaryOf(item: WorkItemRow): string {
  const about = asObject(JSON.parse(item.aboutJson)) ?? {};
  if (item.kind === "event_recap") {
    const parts = [
      plural(Number(about.recordings ?? 0), "recording", "recordings"),
      plural(Number(about.decks ?? 0), "slide deck", "slide decks"),
      plural(Number(about.photos ?? 0), "photo", "photos"),
    ];
    return `${parts.join(", ")} in the archive, and no article yet.`;
  }
  if (item.kind === "event_preflight") {
    const missing = Array.isArray(about.missing) ? about.missing.join(", ") : "details";
    return `It starts within 24 hours and is missing: ${missing}.`;
  }
  if (item.kind === "pending_review") return "A city assistant job needs a coordinator before it can go on.";
  return clip(typeof about.summary === "string" && about.summary ? about.summary : item.title, SUMMARY_CHARS);
}

async function postJson(url: string, body: Notice): Promise<boolean> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export class ProactiveEngine {
  private readonly deps: ProactiveDeps;
  private readonly raised = new Map<string, { item: WorkItemRow; change: Change }[]>();
  private running: Promise<unknown> | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private interval: ReturnType<typeof setInterval> | undefined;
  private disposed = false;

  constructor(deps: ProactiveDeps) {
    this.deps = deps;
  }

  poke(delayMs = 500): void {
    if (this.disposed || !this.interval || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().catch((err) => this.deps.onError?.(err));
    }, delayMs);
    this.timer.unref?.();
  }

  startTimer(): void {
    if (this.disposed || this.interval) return;
    this.interval = setInterval(() => void this.tick().catch((err) => this.deps.onError?.(err)), TICK_MS);
    this.interval.unref?.();
    this.poke();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
  }

  async tick(): Promise<void> {
    if (this.disposed) return;
    await this.sweep();
    await this.fireDueRoutines();
  }

  async sweep(): Promise<readonly WorkItemRow[]> {
    while (this.running) await this.running.catch(() => undefined);
    const run = this.sweepOnce();
    this.running = run;
    try {
      return await run;
    } finally {
      this.running = undefined;
    }
  }

  private async sweepOnce(): Promise<readonly WorkItemRow[]> {
    const { db, city } = this.deps;
    const now = this.deps.now();
    const fresh: WorkItemRow[] = [];
    const seed = (kind: WorkItemKind, key: string, title: string, about: Record<string, unknown>, hash: string) => {
      const out = db.upsertWorkItem({
        city,
        ownerDid: city,
        kind,
        dedupeKey: `${kind}:${key}`,
        title: clip(title, TITLE_CHARS),
        aboutJson: JSON.stringify(about),
        sourceHash: hash,
      });
      if (out.change === "created" || out.change === "reopened") fresh.push(out.item);
      return `${kind}:${key}`;
    };
    if (this.deps.storage) {
      const facts = await cityEventFacts({ city, storage: this.deps.storage, now, is: this.deps.is });
      const recaps = facts.recaps.map((fact) =>
        seed(
          "event_recap",
          fact.ref,
          `Write up “${fact.title}”`,
          { event: fact.ref, path: fact.path, start: fact.start, recordings: fact.recordings, decks: fact.decks, photos: fact.photos },
          fact.hash,
        ),
      );
      db.settleWorkItems(city, city, "event_recap", recaps);
      const preflights = facts.preflights.map((fact) =>
        seed(
          "event_preflight",
          fact.ref,
          `Finish “${fact.title}” before it starts`,
          { event: fact.ref, start: fact.start, missing: fact.missing },
          fact.hash,
        ),
      );
      db.settleWorkItems(city, city, "event_preflight", preflights);
    }
    const reviews = db.cityJobsNeedingPeople(city, now - FAILED_WINDOW_MS).map((job) => {
      const pending = job.pendingJson ? asObject(JSON.parse(job.pendingJson)) : undefined;
      const title =
        job.state === "waiting_approval"
          ? `Approve: ${typeof pending?.title === "string" ? pending.title : "a change the city assistant prepared"}`
          : job.state === "needs_reconcile"
            ? "Check whether a city change took effect"
            : "A city assistant job stopped with an error";
      const hash = sha256Hex(JSON.stringify([job.state, pending?.callId ?? "", job.reconcileJson ?? ""])).slice(0, 32);
      return seed("pending_review", job.id, title, { job: job.id, state: job.state }, hash);
    });
    db.settleWorkItems(city, city, "pending_review", reviews);
    fresh.push(...db.wakeSnoozed(city, now));
    for (const item of fresh) this.announce(item, this.deps.webhook());
    await this.flush();
    return fresh;
  }

  private announce(item: WorkItemRow, hook: WebhookSettings | undefined, quiet?: QuietHours): "now" | "later" | "none" {
    if (!hook?.url) return "none";
    const now = this.deps.now();
    const site = this.deps.site()?.replace(/\/+$/, "") ?? "";
    const notice: Notice = {
      title: clip(item.title, TITLE_CHARS),
      summary: clip(summaryOf(item), SUMMARY_CHARS),
      link: `${site}/demos?item=${encodeURIComponent(item.id)}`,
    };
    const delay = quietDelayMs(now, quiet ?? hook.quietHours, hook.timezone);
    this.deps.db.queueNotice(this.deps.city, item.id, JSON.stringify(notice), now + delay);
    return delay > 0 ? "later" : "now";
  }

  async flush(): Promise<number> {
    const hook = this.deps.webhook();
    if (!hook?.url) return 0;
    const post = this.deps.post ?? postJson;
    let sent = 0;
    for (const notice of this.deps.db.dueNotices(this.deps.city, this.deps.now())) {
      const body = asObject(JSON.parse(notice.payloadJson)) ?? {};
      const ok = await post(hook.url, {
        title: String(body.title ?? ""),
        summary: String(body.summary ?? ""),
        link: String(body.link ?? ""),
      });
      if (ok || notice.attempts + 1 >= MAX_ATTEMPTS) this.deps.db.settleNotice(notice.id, { sent: true });
      else this.deps.db.settleNotice(notice.id, { sent: false, retryAt: this.deps.now() + RETRY_MS });
      if (ok) sent++;
    }
    return sent;
  }

  async fireDueRoutines(): Promise<readonly RoutineFiring[]> {
    const now = this.deps.now();
    const out: RoutineFiring[] = [];
    for (const routine of this.deps.db.listRoutines(this.deps.city)) {
      if (!routine.enabled) continue;
      let due: ReturnType<typeof evaluateScheduleDue>;
      try {
        due = evaluateScheduleDue(parseRoutineSchedule(routine.schedule), routine.timezone, routine.cursor, now);
      } catch (err) {
        this.deps.onError?.(err);
        continue;
      }
      if (!due.due) continue;
      out.push(await this.fire(routine, { cursor: due.nextCursor, once: due.disableAfter }));
    }
    return out;
  }

  async fire(routine: RoutineRow, slot: { readonly cursor?: string; readonly once?: boolean } = {}): Promise<RoutineFiring> {
    const { db } = this.deps;
    const cursor = slot.cursor !== undefined ? { cursor: slot.cursor } : {};
    if (!this.deps.is(routine.creatorDid, "coordinator")) {
      db.recordRoutineRun(routine.id, { ...cursor, lastStatus: "denied", enabled: false });
      return { routine: routine.id, state: "denied", reason: "The person who set this check is no longer a coordinator." };
    }
    const ask = [
      routine.prompt.trim(),
      "",
      `[Scheduled check “${routine.name}”] Read what you need with your tools. For each thing a coordinator must act on, call ${RAISE_TOOL} once with a short title and a one-line summary. Never copy transcripts, private notes or secrets into an item. If nothing needs attention, raise nothing and answer in one short line.`,
    ].join("\n");
    const jobId = await this.deps.startRoutineJob(routine, ask);
    await this.deps.settled(jobId);
    const job = db.getJob(jobId);
    const raised = this.raised.get(jobId) ?? [];
    this.raised.delete(jobId);
    let deferred = false;
    for (const { item, change } of raised) {
      if (change !== "created" && change !== "reopened") continue;
      if (routine.notifyChannel === "webhook" && this.announce(item, this.deps.webhook(), routine.quietHours) === "later") deferred = true;
    }
    await this.flush();
    const check: RoutineCheck = job?.state === "waiting_approval" || deferred ? "waited" : raised.length > 0 ? "acted" : "silent";
    db.recordRoutineRun(routine.id, {
      ...cursor,
      lastStatus: job?.state ?? "failed",
      lastCheckStatus: check,
      lastJob: jobId,
      ...(slot.once ? { enabled: false } : {}),
    });
    return { routine: routine.id, state: job?.state ?? "failed", job: jobId, check };
  }

  routineOf(jobId: string): RoutineRow | undefined {
    const bot = this.deps.db.getJob(jobId)?.botId ?? "";
    if (!bot.startsWith(`${CITY_ROUTINE_BOT}:`)) return undefined;
    return this.deps.db.getRoutine(bot.slice(CITY_ROUTINE_BOT.length + 1));
  }

  raise(jobId: string, routine: RoutineRow, input: Record<string, unknown>): ToolInvocation {
    const title = typeof input.title === "string" ? clip(input.title, TITLE_CHARS) : "";
    const summary = typeof input.summary === "string" ? clip(input.summary, SUMMARY_CHARS) : "";
    if (!title) return { kind: "denied", reason: "Give the item a short title." };
    const day = localClockInZone(this.deps.now(), routine.timezone).dateKey;
    const key = typeof input.key === "string" && input.key.trim() ? clip(input.key, 80) : day;
    const out = this.deps.db.upsertWorkItem({
      city: this.deps.city,
      ownerDid: this.deps.city,
      kind: "scheduled_notice",
      dedupeKey: `scheduled_notice:${routine.id}:${key}`,
      title,
      aboutJson: JSON.stringify({ routine: routine.id, job: jobId, summary }),
      sourceHash: sha256Hex(JSON.stringify([title, summary])).slice(0, 32),
    });
    const list = this.raised.get(jobId) ?? [];
    list.push(out);
    this.raised.set(jobId, list);
    return {
      kind: "ok",
      uiPayload: { item: out.item.id, change: out.change },
      modelSummary: out.change === "same" ? "That item is already raised." : `Raised the item “${title}” for the coordinators.`,
    };
  }
}

const RAISE_DEFINITION: ToolDefinition = {
  name: RAISE_TOOL,
  description:
    "Raise one shared item for the city's coordinators from a scheduled check. Use a short title and a one-line summary. Never include transcripts, private notes or secrets.",
  effect: "draft",
  inputSchema: {
    type: "object",
    required: ["title", "summary"],
    properties: {
      title: { type: "string", maxLength: TITLE_CHARS },
      summary: { type: "string", maxLength: SUMMARY_CHARS },
      key: { type: "string", description: "Optional stable key so the same thing is raised only once, such as an event reference." },
    },
  },
};

export class WorkItemTools implements ToolPolicyBridge {
  private readonly inner: ToolPolicyBridge;
  private readonly db: AgentDb;
  private readonly proactive: () => ProactiveEngine | undefined;

  constructor(inner: ToolPolicyBridge, db: AgentDb, proactive: () => ProactiveEngine | undefined) {
    this.inner = inner;
    this.db = db;
    this.proactive = proactive;
  }

  async listAvailableTools(ctx: TurnAuthCtx): Promise<readonly ToolDefinition[]> {
    const base = await this.inner.listAvailableTools(ctx);
    if (!this.routine(ctx)) return base;
    return [...base.filter((def) => def.effect === "read"), RAISE_DEFINITION];
  }

  async invoke(ctx: TurnAuthCtx, call: ToolCall, opts: ToolInvokeOptions = {}): Promise<ToolInvocation> {
    const routine = this.routine(ctx);
    const engine = this.proactive();
    if (routine && engine) {
      const input = asObject(call.input);
      if (call.name === RAISE_TOOL) return input ? engine.raise(ctx.jobId, routine, input) : { kind: "denied", reason: "Bad arguments." };
      const def = (await this.inner.listAvailableTools(ctx)).find((tool) => tool.name === call.name);
      if (def?.effect !== "read") return { kind: "denied", reason: "A scheduled check only reads and raises items." };
      return this.inner.invoke(ctx, call, opts);
    }
    const effect = (await this.inner.listAvailableTools(ctx)).find((tool) => tool.name === call.name)?.effect;
    const out = await this.inner.invoke(ctx, call, opts);
    const itemId = this.db.getJob(ctx.jobId)?.itemId;
    const item = itemId ? this.db.getWorkItem(itemId) : undefined;
    if (!item || out.kind !== "ok" || asObject(out.uiPayload)?.error !== undefined) return out;
    if (opts.approved && item.state !== "dismissed") {
      this.db.updateWorkItem(item.id, {
        state: "done",
        output: {
          kind: "published",
          tool: call.name,
          job: ctx.jobId,
          approvedBy: opts.approved.approvedBy,
          summary: clip(out.modelSummary, 400),
        },
      });
    } else if (effect === "draft" && (item.state === "doing" || item.state === "new" || item.state === "review")) {
      this.db.updateWorkItem(item.id, {
        state: "review",
        output: { kind: "draft", tool: call.name, job: ctx.jobId, by: ctx.askerDid, summary: clip(out.modelSummary, 400) },
      });
    }
    return out;
  }

  private routine(ctx: TurnAuthCtx): RoutineRow | undefined {
    return ctx.scope === "city" ? this.proactive()?.routineOf(ctx.jobId) : undefined;
  }
}

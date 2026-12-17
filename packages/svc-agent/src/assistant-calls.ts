import { createHash } from "node:crypto";
import type { AgentJobState, AgentSayMode, AgentScope } from "@pol/contract/svc/agent";
import { SvcFailure } from "@pol/svc-kit";
import type { AgentDb } from "./agent-db.ts";
import type { AiSdkEngine } from "./engine.ts";
import type { EphemeralContext } from "./modules.ts";
import { resolveJobOwner } from "./roles.ts";

export const CITY_ASSISTANT_BOT = "city-default";
export const SELF_ASSISTANT_BOT = "self-default";

interface EphemeralInput {
  readonly ephemeralProfile?: string | undefined;
  readonly ephemeralNotes?: readonly { readonly id: string; readonly text: string }[] | undefined;
}

interface StartInput extends EphemeralInput {
  readonly id?: string | undefined;
  readonly scope?: string | undefined;
  readonly itemId?: string | undefined;
  readonly ask: string;
}

interface SayInput extends EphemeralInput {
  readonly job: string;
  readonly text: string;
  readonly mode?: string | undefined;
}

interface Caller {
  readonly asker: string;
  readonly delegated: boolean;
}

const POLL_MS: Partial<Record<AgentJobState, number>> = { running: 150, queued: 400 };

const ACTIVE_JOB: readonly AgentJobState[] = ["queued", "running", "waiting_approval", "needs_reconcile"];

const hashId = (...parts: readonly string[]) => `job_${createHash("sha256").update(parts.join("\n")).digest("hex").slice(0, 24)}`;

function ephemeralOf(input: EphemeralInput): EphemeralContext | undefined {
  if (input.ephemeralProfile === undefined && input.ephemeralNotes === undefined) return undefined;
  return {
    ...(input.ephemeralProfile !== undefined ? { profile: input.ephemeralProfile } : {}),
    ...(input.ephemeralNotes !== undefined ? { notes: input.ephemeralNotes.map((note) => ({ id: note.id, text: note.text })) } : {}),
  };
}

interface AssistantDeps {
  readonly city: string;
  readonly db: AgentDb;
  readonly engine: AiSdkEngine;
  readonly isCoordinator: (did: string) => boolean;
}

export class AssistantCalls {
  private readonly opts: AssistantDeps;

  constructor(opts: AssistantDeps) {
    this.opts = opts;
  }

  owns(jobId: string): boolean {
    return this.opts.db.getJob(jobId) !== undefined;
  }

  private visible(jobId: string, caller: Caller) {
    const job = this.opts.db.getJob(jobId);
    if (job && job.city === this.opts.city && job.scope === "city" && job.ownerDid !== caller.asker && !caller.delegated) {
      if (!this.opts.isCoordinator(caller.asker)) throw new SvcFailure("deny", "Only coordinators can use the city's shared assistant.");
      return job;
    }
    const allowed =
      job &&
      job.city === this.opts.city &&
      !caller.delegated &&
      (job.ownerDid === caller.asker || (job.scope === "city" && this.opts.isCoordinator(caller.asker)));
    if (!allowed) throw new SvcFailure("none", "There is no such job.");
    return job;
  }

  async start(input: StartInput, caller: Caller) {
    const scope = input.scope as AgentScope;
    if (caller.delegated) throw new SvcFailure("deny", "Only the person themselves can start their assistant.");
    if (scope === "city" && !this.opts.isCoordinator(caller.asker)) {
      throw new SvcFailure("deny", "Only coordinators can use the city's shared assistant.");
    }
    const owner = scope === "city" ? this.opts.city : caller.asker;
    const bot = scope === "city" ? CITY_ASSISTANT_BOT : SELF_ASSISTANT_BOT;
    let ask = input.ask;
    let jobId = input.id === undefined ? undefined : hashId(this.opts.city, caller.asker, scope, input.id);
    if (input.itemId !== undefined) {
      let item = this.opts.db.getWorkItem(input.itemId);
      if (!item || item.city !== this.opts.city || item.ownerDid !== owner) throw new SvcFailure("none", "No such work item.");
      const running = item.jobId ? this.opts.db.getJob(item.jobId) : undefined;
      if (running && ACTIVE_JOB.includes(running.state)) {
        return { job: running.id, state: running.state, bot, owner, scope, itemId: item.id };
      }
      if (item.state === "done" || item.state === "dismissed") throw new SvcFailure("conflict", "This item is closed. Reopen it first.");
      if (item.assigneeDid !== undefined && item.assigneeDid !== caller.asker) {
        throw new SvcFailure("conflict", "Another coordinator is already working on this item.");
      }
      if (item.assigneeDid === undefined || item.state !== "doing") {
        const claimed = this.opts.db.actOnWorkItem(item.id, "claim", { actor: caller.asker, expectedVersion: item.version });
        if (!claimed.ok) throw new SvcFailure("conflict", "Someone else changed the item first. Read it again.");
        item = claimed.value;
      }
      jobId = hashId(this.opts.city, item.id, String(item.version));
      ask = `[City item ${item.id}: ${item.title}]\nDetails: ${item.aboutJson}\n\n${input.ask}`;
    }
    const ephemeral = ephemeralOf(input);
    const ref = await this.opts.engine.start(
      {
        city: this.opts.city,
        scope,
        ownerDid: owner,
        askerDid: caller.asker,
        payerDid: owner,
        botId: bot,
        ask,
        ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
        ...(ephemeral ? { ephemeral } : {}),
      },
      jobId,
    );
    if (input.itemId !== undefined && this.opts.db.getWorkItem(input.itemId)?.jobId !== ref.jobId) {
      this.opts.db.updateWorkItem(input.itemId, { jobId: ref.jobId });
    }
    return {
      job: ref.jobId,
      state: ref.state,
      bot,
      owner,
      scope,
      ...(input.itemId !== undefined ? { itemId: input.itemId } : {}),
    };
  }

  async get(input: { readonly job: string; readonly after?: number | bigint | undefined }, caller: Caller) {
    this.visible(input.job, caller);
    const snap = await this.opts.engine.getSnapshot(input.job, input.after === undefined ? 0 : Number(input.after));
    return {
      job: snap.jobId,
      bot: snap.botId,
      owner: snap.ownerDid,
      scope: snap.scope,
      ...(snap.itemId !== undefined ? { itemId: snap.itemId } : {}),
      state: snap.state,
      steps: snap.steps,
      tokens: snap.tokens,
      ...(snap.model !== undefined ? { model: snap.model } : {}),
      ...(snap.text !== undefined ? { text: snap.text } : {}),
      ...(snap.draftText !== undefined ? { draftText: snap.draftText } : {}),
      pollMs: POLL_MS[snap.state] ?? 0,
      tainted: false,
      ...(snap.stopReason !== undefined ? { stopReason: snap.stopReason } : {}),
      ...(snap.error !== undefined ? { error: snap.error } : {}),
      ...(snap.pending ? { pending: { ...snap.pending } } : {}),
      ...(snap.reconcile ? { reconcile: { ...snap.reconcile } } : {}),
      trace: { ...snap.trace, usedMemoryIds: [...snap.trace.usedMemoryIds] },
      events: snap.events.map((ev) => ({ ...ev })),
    };
  }

  async list(input: { readonly owner?: string | undefined; readonly bot?: string | undefined; readonly limit: number }, caller: Caller) {
    if (caller.delegated) return [];
    const owner = resolveJobOwner(this.opts.city, caller.asker, input.owner, this.opts.isCoordinator);
    const bot = input.bot?.trim() || undefined;
    const rows = this.opts.db.listJobs(this.opts.city, owner, input.limit, bot);
    return Promise.all(
      rows.map(async (row) => {
        const snap = await this.opts.engine.getSnapshot(row.id);
        const asked = snap.events.find((ev) => ev.kind === "user");
        const body: { readonly text?: unknown } = asked ? JSON.parse(asked.data) : {};
        return {
          job: row.id,
          bot: row.botId,
          owner: row.ownerDid,
          state: row.state,
          ask: typeof body.text === "string" ? body.text : "",
          steps: snap.steps,
          tokens: snap.tokens,
          ...(snap.model !== undefined ? { model: snap.model } : {}),
          createdAt: row.createdAt,
          updatedAt: row.updatedAt,
        };
      }),
    );
  }

  private state(jobId: string) {
    return { job: jobId, state: this.opts.db.getJob(jobId)?.state ?? "failed" };
  }

  async approve(
    input: { readonly job: string; readonly callId: string; readonly allow: boolean; readonly input?: string | undefined },
    caller: Caller,
  ) {
    this.visible(input.job, caller);
    await this.opts.engine.approve(input.job, {
      callId: input.callId,
      allow: input.allow,
      approverDid: caller.asker,
      ...(input.input !== undefined ? { input: input.input } : {}),
    });
    return this.state(input.job);
  }

  async say(input: SayInput, caller: Caller) {
    this.visible(input.job, caller);
    const ephemeral = ephemeralOf(input);
    const mode: AgentSayMode = input.mode === "followup" ? "followup" : "steer";
    await this.opts.engine.say(input.job, { askerDid: caller.asker, text: input.text, ...(ephemeral ? { ephemeral } : {}) }, mode);
    return this.state(input.job);
  }

  async stop(input: { readonly job: string }, caller: Caller) {
    this.visible(input.job, caller);
    await this.opts.engine.stop(input.job, "stopped by user");
    return this.state(input.job);
  }
}

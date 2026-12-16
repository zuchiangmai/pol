import { type AiBudget, runBillable } from "@pol/svc-kit";
import type { AgentDb } from "./agent-db.ts";
import type { CheckpointStore } from "./checkpoints.ts";
import type { CheckpointMeta, InputRef, LazySandboxPool, SandboxHandle } from "./modules.ts";
import type { SandboxBackend, SandboxExecRequest, SandboxExecResult, SandboxStagedFile } from "./sandbox.ts";

const SANDBOX_PROVIDER = "exe.dev";
const IDLE_PAUSE_MS = 60_000;

interface LazySandboxOptions {
  readonly backend: () => SandboxBackend | undefined;
  readonly db: AgentDb;
  readonly checkpoints?: CheckpointStore;
  readonly timeoutMs: () => number;
  readonly now: () => number;
  readonly idleMs?: number;
  readonly onError?: (err: unknown) => void;
  readonly readInput?: (ref: InputRef) => Promise<Uint8Array | undefined>;
  readonly skill?: () => Uint8Array | undefined;
}

interface Held {
  readonly handle: SandboxHandle;
  readonly backend: SandboxBackend;
  readonly egress: readonly string[];
}

class SandboxUnavailableError extends Error {}

export class LazySandbox implements LazySandboxPool {
  private readonly opts: LazySandboxOptions;
  private readonly held = new Map<string, Held>();
  private readonly pending = new Map<string, Promise<SandboxHandle>>();
  private readonly used = new Map<string, number>();
  private readonly idle = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(opts: LazySandboxOptions) {
    this.opts = opts;
  }

  available(): boolean {
    return this.opts.backend()?.ensureSession !== undefined;
  }

  isHeld(jobId: string): boolean {
    return this.held.has(jobId);
  }

  acquire(
    jobId: string,
    opts: { readonly egressAllowlist: readonly string[]; readonly inputs?: readonly InputRef[] },
  ): Promise<SandboxHandle> {
    const current = this.held.get(jobId);
    if (current) return Promise.resolve(current.handle);
    const inflight = this.pending.get(jobId);
    if (inflight) return inflight;
    const started = this.start(jobId, opts).finally(() => this.pending.delete(jobId));
    this.pending.set(jobId, started);
    return started;
  }

  async exec(jobId: string, req: Omit<SandboxExecRequest, "sessionId" | "egressAllowlist" | "allowNet">): Promise<SandboxExecResult> {
    const held = this.held.get(jobId);
    if (!held) throw new SandboxUnavailableError("No cloud computer is held for this job.");
    this.stopIdle(jobId);
    try {
      return await held.backend.exec({
        ...req,
        sessionId: jobId,
        allowNet: held.egress.length > 0,
        egressAllowlist: held.egress,
      });
    } finally {
      if (this.held.get(jobId) === held) this.armIdle(jobId);
    }
  }

  async checkpointAndPause(jobId: string): Promise<CheckpointMeta | null> {
    const held = this.held.get(jobId);
    if (!held) return null;
    let meta: CheckpointMeta | null = null;
    const job = this.opts.db.getJob(jobId);
    try {
      if (job && this.opts.checkpoints && held.backend.exportWorkspace) {
        const archive = await held.backend.exportWorkspace(jobId, this.opts.timeoutMs(), undefined, held.egress.length > 0);
        const saved = this.opts.checkpoints.save(job.city, job.ownerDid, jobId, "approval", archive, this.opts.now());
        this.opts.checkpoints.prune(job.city, job.ownerDid, jobId);
        this.opts.db.moveJob(jobId, [job.state], job.state, { checkpointSeq: saved.seq });
        meta = { seq: saved.seq, bytes: saved.bytes, createdAt: saved.createdAt };
      }
    } finally {
      await this.close(jobId, held);
    }
    return meta;
  }

  async release(jobId: string): Promise<{ readonly vmUsedMs: number }> {
    const held = this.held.get(jobId);
    if (held) await this.close(jobId, held);
    const vmUsedMs = this.used.get(jobId) ?? 0;
    this.used.delete(jobId);
    return { vmUsedMs };
  }

  private async start(
    jobId: string,
    opts: { readonly egressAllowlist: readonly string[]; readonly inputs?: readonly InputRef[] },
  ): Promise<SandboxHandle> {
    const backend = this.opts.backend();
    if (!backend?.ensureSession) throw new SandboxUnavailableError("No cloud computer is configured for this city.");
    const egress = [...opts.egressAllowlist];
    const allowNet = egress.length > 0;
    const timeout = this.opts.timeoutMs();
    const acquiredAt = this.opts.now();
    await backend.ensureSession(jobId, timeout, undefined, allowNet);
    const held: Held = { backend, egress, handle: { jobId, vmName: backend.vmNameOf?.(jobId) ?? jobId, acquiredAt } };
    this.held.set(jobId, held);
    void backend.warmStandby?.().catch(() => {});
    try {
      const job = this.opts.db.getJob(jobId);
      if (job && job.checkpointSeq > 0 && backend.importWorkspace) {
        const archive = this.opts.checkpoints?.load(job.city, job.ownerDid, jobId, job.checkpointSeq);
        if (archive) await backend.importWorkspace(jobId, archive, timeout, undefined, allowNet);
      }
      const files = await this.stage(opts.inputs ?? []);
      if (files.length > 0 && backend.stageFiles) await backend.stageFiles(jobId, files, timeout, undefined, allowNet);
    } catch (err) {
      await this.close(jobId, held);
      throw err;
    }
    this.armIdle(jobId);
    return held.handle;
  }

  private armIdle(jobId: string) {
    this.stopIdle(jobId);
    const timer = setTimeout(() => {
      this.idle.delete(jobId);
      this.checkpointAndPause(jobId).catch((err: unknown) => this.opts.onError?.(err));
    }, this.opts.idleMs ?? IDLE_PAUSE_MS);
    timer.unref?.();
    this.idle.set(jobId, timer);
  }

  private stopIdle(jobId: string) {
    const timer = this.idle.get(jobId);
    if (timer) clearTimeout(timer);
    this.idle.delete(jobId);
  }

  private async stage(inputs: readonly InputRef[]): Promise<SandboxStagedFile[]> {
    const files: SandboxStagedFile[] = [];
    const skill = this.opts.skill?.();
    if (skill) files.push({ path: "/workspace/SKILL.md", bytes: skill });
    for (const input of inputs) {
      const bytes = await this.opts.readInput?.(input);
      const name = input.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 120) || "input";
      if (bytes) files.push({ path: `/workspace/inputs/${name}`, bytes });
    }
    return files;
  }

  private async close(jobId: string, held: Held) {
    this.stopIdle(jobId);
    this.held.delete(jobId);
    this.used.set(jobId, (this.used.get(jobId) ?? 0) + Math.max(0, this.opts.now() - held.handle.acquiredAt));
    if (held.backend.closeSession) await held.backend.closeSession(jobId);
    else held.backend.releaseSession?.(jobId);
  }
}

export async function chargeSandbox(ledger: AiBudget | undefined, payer: string, task: string, vmUsedMs: number, step: string) {
  if (!ledger || vmUsedMs <= 0) return;
  const rate = ledger.unitPrice("sandbox", SANDBOX_PROVIDER);
  if (rate === undefined) return;
  const seconds = Math.max(1, Math.ceil(vmUsedMs / 1000));
  const cost = rate * seconds;
  await runBillable(
    { ledger, payer, service: "sandbox", purpose: "sandbox", task, step },
    { provider: SANDBOX_PROVIDER, ceiling: cost, price: `micros/second=${rate}` },
    async () => seconds,
    () => ({ cost, source: "configured", units: seconds, estimated: true }),
  );
}

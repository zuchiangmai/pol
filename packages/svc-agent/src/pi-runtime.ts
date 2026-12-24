import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import { BACKGROUND_CONTEXT as ctx } from "@earendil-works/chord/context";
import {
  type ConversationId,
  type Cursor,
  createRegistry,
  Harness,
  type HarnessOptions,
  LiveDoc,
  type Registry,
  type Storage,
  type SubmissionId,
  type SubmissionRecord,
  ToolTask,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { asObject } from "@pol/svc-kit";
import { clientSubmissionKey, PolSessionMetaDoc, type PolSessionMetaState, submissionKey } from "./pi-extensions.ts";

interface InterruptedAdmission {
  readonly turn: string;
  readonly seq: number | undefined;
  readonly input: SubmissionRecord;
  readonly prior: SubmissionRecord[];
  readonly foreground: boolean;
  readonly blocked: boolean;
}

interface PiRuntimeHandle {
  readonly registry: Registry;
  readonly harness: Harness;
  config?: HarnessOptions;
  readonly interrupted: Map<string, InterruptedAdmission>;
}

export interface ActiveThreadProbe {
  readonly id: string;
  readonly city: string;
  readonly owner: string;
  readonly asker: string;
  readonly holder?: string;
  readonly cap?: string;
  readonly state: string;
  readonly taskId?: string;
  readonly conversationId?: number;
  readonly retryAt: number;
  readonly capacityAttempts: number;
  readonly turnInputs: readonly { readonly seq: number; readonly kind: string; readonly requestId?: string }[];
}

type AdmissionListener = (conversationId: number, meta: PolSessionMetaState, at?: number) => void;

const closing = new Map<string, Promise<unknown>>();
const live = new Map<string, Promise<PiRuntime>>();

export class PiRuntime {
  readonly storage: Storage;
  readonly runtime: PiRuntimeHandle;
  readonly events = new EventEmitter();
  private readonly admissionListeners = new Set<AdmissionListener>();
  private closed = false;
  private users = 0;

  private constructor(storage: Storage, runtime: PiRuntimeHandle) {
    this.storage = storage;
    this.runtime = runtime;
    this.events.setMaxListeners(0);
  }

  static async open(root: string | undefined): Promise<{ readonly pool: PiRuntime; readonly freshlyOpened: boolean }> {
    const path = root ? resolve(root, "agent", "durable.sqlite") : ":memory:";
    const existing = root ? live.get(path) : undefined;
    const opening = existing ?? PiRuntime.initialize(path);
    if (root && !existing) live.set(path, opening);
    try {
      const current = await opening;
      if (current.closed) return PiRuntime.open(root);
      const freshlyOpened = current.users === 0;
      current.users++;
      return { pool: current, freshlyOpened };
    } catch (error) {
      if (live.get(path) === opening) live.delete(path);
      throw error;
    }
  }

  private static async initialize(path: string): Promise<PiRuntime> {
    await closing.get(path);
    const storage = await openNodeSqliteStorage(path);
    const registry = createRegistry();
    let runtime!: PiRuntimeHandle;
    let harness: Harness;
    try {
      harness = await Harness.open(
        storage,
        {
          registry,
          now: () => runtime?.config?.now?.() ?? Date.now(),
          settings: () => {
            const value = runtime.config?.settings;
            return typeof value === "function" ? value() : value;
          },
          env: (target, context) => runtime.config?.env?.(target, context),
          models: () => {
            const value = runtime.config?.models;
            if (!value) throw new Error("Agent models are unavailable.");
            return typeof value === "function" ? value() : value;
          },
        },
        ctx,
      );
    } catch (error) {
      await storage.close(ctx).catch(() => undefined);
      throw error;
    }
    runtime = { registry, harness, interrupted: new Map() };
    const pool = new PiRuntime(storage, runtime);
    harness.observeCommits({
      advance: ({ changes }) => {
        for (const change of changes) {
          if (change.type !== "document" || change.kind !== "change" || change.record.kind !== PolSessionMetaDoc.definition.kind) continue;
          const scope = change.record.scope;
          if (scope.kind !== "conversation") continue;
          const meta = change.value as PolSessionMetaState;
          if (meta.admission && changes.some((c) => c.type === "submission" && c.value.id === meta.admission?.id)) {
            const at = runtime.config?.now?.() ?? Date.now();
            for (const listener of pool.admissionListeners) {
              listener(scope.conversationId, meta, at);
            }
          }
        }
      },
      end: () => {},
    });
    const closed = harness.closed;
    harness.subscribeClose(() => {
      pool.closed = true;
      if (path === ":memory:") return;
      live.delete(path);
      closing.set(path, closed);
      void closed.then(() => closing.delete(path));
    });
    return pool;
  }

  onAdmission(listener: AdmissionListener): () => void {
    this.admissionListeners.add(listener);
    return () => {
      this.admissionListeners.delete(listener);
    };
  }

  async inspectActive(activeThreads: readonly ActiveThreadProbe[], onAdmission: AdmissionListener): Promise<void> {
    const { harness } = this.runtime;
    const storage = this.storage;
    for (const job of activeThreads) {
      if (
        !job.taskId ||
        job.conversationId === undefined ||
        (job.state !== "running" && job.state !== "queued") ||
        (job.retryAt > 0 && job.capacityAttempts === 0)
      ) {
        continue;
      }
      const home = job.conversationId as ConversationId;
      const meta = await harness.snapshot(PolSessionMetaDoc, home, ctx);
      if (meta?.admission?.turn !== job.taskId) continue;
      const { id, seq } = meta.admission;
      let input = await storage.submission(id as SubmissionId, ctx);
      const admittedInput = seq !== undefined ? job.turnInputs.find((item) => item.seq === seq) : undefined;
      const expectedRequestId =
        input?.type === "input" && admittedInput?.requestId
          ? clientSubmissionKey(job.asker, admittedInput.requestId, job.holder, job.cap)
          : input && input.type !== "write"
            ? submissionKey(job.id, seq ?? job.taskId, input.type)
            : undefined;
      if (
        meta.jobId !== job.id ||
        meta.owner !== job.owner ||
        meta.asker !== job.asker ||
        meta.city !== job.city ||
        !input ||
        input.type === "write" ||
        input.conversationId !== home ||
        input.requestId !== expectedRequestId
      ) {
        throw new Error("Invalid Pi submission binding.");
      }
      onAdmission(home, meta);
      while (input.status === "done") {
        const next: SubmissionRecord | undefined = await storage.submissionByRequest(
          home,
          submissionKey(job.id, input.answer, "auto"),
          ctx,
        );
        if (!next || next.type === "write") break;
        input = next;
      }
      const liveDoc = input.status === "queued" || input.status === "placed" ? await harness.snapshot(LiveDoc, home, ctx) : undefined;
      let blocked = input.status === "unanswered" && input.reason === "aborted";
      for (const slot of [...(liveDoc?.tools ?? []), ...(liveDoc?.nestedTools ?? [])]) {
        if (slot.status === "done" || (slot.status === "pending" && !slot.taskId)) continue;
        const task = slot.taskId ? await storage.task(slot.taskId, ctx) : undefined;
        const checkpoint = task && task.state.status !== "terminal" && asObject(task.state.checkpoint);
        const call = asObject(task?.input);
        const matches =
          "parentTaskId" in slot
            ? call?.kind === "nested" && call.parent === slot.parentTaskId && asObject(call.call)?.id === slot.callId
            : call?.kind === "model" && call.callId === slot.callId && typeof call.assistant === "number";
        if (
          !task ||
          task.conversationId !== home ||
          task.kind !== ToolTask.definition.name ||
          task.abortRequested ||
          !matches ||
          !checkpoint ||
          !(
            checkpoint.phase === "call" ||
            checkpoint.phase === "parked" ||
            (checkpoint.phase === "execute" && checkpoint.replay === "safe")
          )
        ) {
          blocked = true;
          break;
        }
      }
      const prior: SubmissionRecord[] = [];
      const first = meta.admission.first;
      if (first === undefined) {
        for (const item of job.turnInputs) {
          if (item.seq >= (seq ?? 0) || (item.kind !== "steer" && item.kind !== "user")) continue;
          const reqKey = item.requestId
            ? clientSubmissionKey(job.asker, item.requestId, job.holder, job.cap)
            : submissionKey(job.id, item.seq, "input");
          const previous = await storage.submissionByRequest(home, reqKey, ctx);
          if (previous?.type === "input") prior.push(previous);
        }
      } else if (first !== id) {
        const validPriorKeys = new Set<string>();
        for (const item of job.turnInputs) {
          if (item.seq >= (seq ?? Infinity) || (item.kind !== "steer" && item.kind !== "user")) continue;
          validPriorKeys.add(submissionKey(job.id, item.seq, "input"));
          if (item.requestId) validPriorKeys.add(clientSubmissionKey(job.asker, item.requestId, job.holder, job.cap));
        }
        let cursor: Cursor | undefined;
        do {
          const page = await storage.scanSubmissions({ conversationId: home, order: "descending" }, 64, cursor, ctx);
          for (const previous of page.items) {
            if (previous.id < first || previous.id >= id || previous.type !== "input") continue;
            if (previous.requestId && validPriorKeys.has(previous.requestId)) prior.push(previous);
          }
          cursor = (page.items.at(-1)?.id ?? 0) > first ? page.next : undefined;
        } while (cursor);
        prior.reverse();
      }
      this.runtime.interrupted.set(job.id, {
        prior,
        turn: job.taskId,
        seq,
        input,
        foreground: meta.foreground !== false,
        blocked,
      });
    }
  }

  async release(): Promise<void> {
    if (--this.users > 0) return;
    if (this.users === 0) {
      await this.runtime.harness.close(ctx);
    }
  }
}

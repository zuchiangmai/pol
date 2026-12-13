import type { AppData } from "@pol/app-kit";
import { type CatalogJob, Prefs } from "./records.ts";

const MAX_BUFFERED_JOBS = 64;
const jobKey = (id: string) => `catalog-${id}`;
const RETRY_SECONDS = [3, 15, 60] as const;
const MAX_RETRY_SECONDS = 300;
type Entry = { job: CatalogJob; failures: number; secondsLeft: number };
export const retryableCatalogError = (error: unknown): error is Error =>
  error instanceof Error && "word" in error && (error.word === "offline" || error.word === "busy");

export function catalogQueue(options: {
  data: AppData;
  ready: Promise<void>;
  active: (job: CatalogJob) => boolean;
  state?: (job: CatalogJob) => "ready" | "waiting" | "cancel";
  run: (job: CatalogJob) => Promise<void>;
  pause?: ((ms: number) => Promise<void>) | undefined;
}) {
  const { data, ready, active, run, pause } = options;
  const pending = new Map<string, Entry>();
  const deferred = new Set<string>();
  let overflow = false;
  let draining = false;
  let changed = false;
  let disposed = false;
  const enqueue = (job: CatalogJob) => {
    if (pending.has(job.id) || deferred.has(job.id)) return;
    if (pending.size >= MAX_BUFFERED_JOBS) {
      overflow = true;
      return;
    }
    pending.set(job.id, { job, failures: 0, secondsLeft: 0 });
  };
  const refill = async () => {
    overflow = false;
    const saved = await Prefs.list(data);
    for (const {
      value: { job },
    } of saved) {
      if (disposed || overflow) break;
      if (job && active(job)) enqueue(job);
    }
  };
  let ticking = false;
  const tick = async () => {
    if (ticking || !pause) return;
    ticking = true;
    try {
      while (!disposed) {
        const delayed = [...pending.values()].filter((item) => item.secondsLeft > 0);
        if (!delayed.length) return;
        await pause(1000);
        if (disposed) return;
        let due = false;
        for (const item of delayed) {
          if (--item.secondsLeft === 0) due = true;
        }
        if (due) wake();
      }
    } finally {
      ticking = false;
    }
  };
  const drain = async () => {
    if (disposed || (!pending.size && !overflow)) return;
    if (draining) {
      changed = true;
      return;
    }
    draining = true;
    try {
      do {
        changed = false;
        if (overflow && pending.size < MAX_BUFFERED_JOBS) await refill();
        for (const item of pending.values()) {
          if (disposed) return;
          const { job } = item;
          const state = active(job) ? (options.state?.(job) ?? "ready") : "cancel";
          if (state === "waiting") continue;
          if (state === "ready") {
            if (item.secondsLeft) continue;
            try {
              await run(job);
            } catch (error) {
              if (disposed) return;
              if (retryableCatalogError(error)) {
                item.secondsLeft = RETRY_SECONDS[item.failures] ?? MAX_RETRY_SECONDS;
                item.failures++;
                void tick().catch(() => undefined);
                continue;
              }
            }
          }
          if (disposed) return;
          await data.remove(Prefs.type, jobKey(job.id)).catch(() => deferred.add(job.id));
          pending.delete(job.id);
        }
      } while (changed || (overflow && pending.size < MAX_BUFFERED_JOBS));
    } finally {
      draining = false;
    }
  };
  const wake = () => void drain().catch(() => undefined);
  void ready
    .then(() => {
      if (disposed) return;
      overflow = true;
      wake();
    })
    .catch(() => undefined);
  return {
    wake,
    async add(job: CatalogJob) {
      if (disposed || !active(job) || pending.has(job.id)) return;
      await Prefs.put(data, jobKey(job.id), { job }).catch(() => undefined);
      if (disposed) return;
      enqueue(job);
      wake();
    },
    dispose() {
      disposed = true;
      pending.clear();
      deferred.clear();
    },
  };
}

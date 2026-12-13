import type { AppData } from "@pol/app-kit";
import { type CatalogJob, Prefs } from "./records.ts";

const MAX_BUFFERED_JOBS = 64;
const jobKey = (id: string) => `catalog-${id}`;
const transient = (error: unknown) => error instanceof Error && "word" in error && (error.word === "offline" || error.word === "busy");

export function catalogQueue(options: {
  data: AppData;
  ready: Promise<void>;
  active: (job: CatalogJob) => boolean;
  waiting?: (job: CatalogJob) => boolean;
  run: (job: CatalogJob) => Promise<void>;
  pause: (ms: number) => Promise<void>;
}) {
  const { data, ready, active, run, pause } = options;
  const pending = new Map<string, CatalogJob>();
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
    pending.set(job.id, job);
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
  const attempt = async (job: CatalogJob) => {
    for (const delay of [0, 3000, 15000]) {
      if (delay) await pause(delay);
      if (disposed || !active(job)) return true;
      try {
        await run(job);
        return true;
      } catch (error) {
        if (!transient(error)) return true;
      }
    }
    return false;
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
        for (const job of pending.values()) {
          if (disposed) return;
          if (options.waiting?.(job)) continue;
          const finished = await attempt(job);
          if (disposed) return;
          if (finished) await data.remove(Prefs.type, jobKey(job.id)).catch(() => deferred.add(job.id));
          else deferred.add(job.id);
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

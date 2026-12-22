import { type AppData, classifyServiceFailure } from "@pol/app-kit";
import { type CatalogJob, Prefs } from "./records.ts";

const MAX_BUFFERED_JOBS = 64;
const jobKey = (id: string) => `catalog-${id}`;
const RETRY_SECONDS = [3, 15, 60] as const;
const MAX_RETRY_SECONDS = 300;
export type CatalogTarget = Pick<CatalogJob, "id" | "city" | "by">;
type Hold = CatalogTarget & { failures: number; secondsLeft: number };
export const retryableCatalogError = (error: unknown): error is Error => {
  if (!(error instanceof Error)) return false;
  const failure = classifyServiceFailure(error, { dispatched: true });
  return failure.word !== undefined && failure.retryable && failure.kind !== "rate_limited";
};

export function catalogQueue(options: {
  data: AppData;
  ready: Promise<void>;
  active: (job: CatalogTarget) => boolean;
  state?: (job: CatalogTarget) => "ready" | "waiting" | "cancel";
  run: (job: CatalogJob) => Promise<void>;
  pause?: ((ms: number) => Promise<void>) | undefined;
}) {
  const { data, ready, active, run, pause } = options;
  const stateOf = (job: CatalogTarget) => (active(job) ? (options.state?.(job) ?? "ready") : "cancel");
  const pending = new Map<string, CatalogJob>();
  const held = new Map<string, Hold>();
  const deferred = new Set<string>();
  let overflow = false;
  let draining = false;
  let changed = false;
  let disposed = false;
  const hold = ({ id, city, by }: CatalogJob, failed: boolean) => {
    pending.delete(id);
    const item = held.get(id) ?? { id, city, by, failures: 0, secondsLeft: 0 };
    if (failed) {
      item.secondsLeft = RETRY_SECONDS[item.failures] ?? MAX_RETRY_SECONDS;
      item.failures++;
    }
    held.set(id, item);
  };
  const finish = async (id: string) => {
    await data.remove(Prefs.type, jobKey(id)).catch(() => deferred.add(id));
    pending.delete(id);
    held.delete(id);
  };
  const enqueue = (job: CatalogJob) => {
    if (pending.has(job.id) || deferred.has(job.id) || held.get(job.id)?.secondsLeft) return;
    if (stateOf(job) === "waiting") return hold(job, false);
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
  let ticking = false;
  const tick = async () => {
    if (ticking || !pause) return;
    ticking = true;
    try {
      while (!disposed) {
        const delayed = [...held.values()].filter((item) => item.secondsLeft > 0);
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
    if (disposed || (!pending.size && !held.size && !overflow)) return;
    if (draining) {
      changed = true;
      return;
    }
    draining = true;
    try {
      do {
        changed = false;
        for (const item of held.values()) {
          if (disposed) return;
          const state = stateOf(item);
          if (state === "cancel") await finish(item.id);
          else if (state === "ready" && !item.secondsLeft && !pending.has(item.id)) overflow = true;
        }
        if (overflow && pending.size < MAX_BUFFERED_JOBS) await refill();
        for (const job of pending.values()) {
          if (disposed) return;
          const state = stateOf(job);
          if (state === "waiting") {
            hold(job, false);
            continue;
          }
          if (state === "ready") {
            try {
              await run(job);
            } catch (error) {
              if (disposed) return;
              if (retryableCatalogError(error)) {
                hold(job, true);
                void tick().catch(() => undefined);
                continue;
              }
            }
          }
          if (disposed) return;
          await finish(job.id);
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
      held.clear();
      deferred.clear();
    },
  };
}

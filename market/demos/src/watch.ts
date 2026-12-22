import { classifyServiceFailure, normalizeStreamEvents } from "@pol/app-kit";
import { hasOpenTask } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import type { RemoteAgentGetPayload } from "./remote.ts";

const MAX_RETRY_AFTER_MS = 5 * 60_000;
const WATCH_BACKOFF_BASE_MS = 400;
const WATCH_BACKOFF_MAX_MS = 10_000;
const DRAFT_INTERVAL_MS = 100;

export function isRetryableError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "word" in error && error.word === "full") return false;
  return classifyServiceFailure(error, { dispatched: true }).retryable;
}

export function jitterMs(ms: number, random: () => number): number {
  return Math.round(ms - (random() * ms) / 2);
}

export function backoffBaseMs(consecutiveErrors: number): number {
  if (consecutiveErrors <= 0) return WATCH_BACKOFF_BASE_MS;
  return Math.min(WATCH_BACKOFF_MAX_MS, WATCH_BACKOFF_BASE_MS * 2 ** Math.min(consecutiveErrors - 1, 10));
}

function retryDelayMs(error: unknown, backoffMs: number, random: () => number): number {
  const asked = typeof error === "object" && error !== null && "retryAfterMs" in error ? error.retryAfterMs : undefined;
  if (typeof asked === "number" && Number.isFinite(asked) && asked >= 0) {
    return Math.min(Math.max(asked, backoffMs), MAX_RETRY_AFTER_MS);
  }
  return jitterMs(backoffMs, random);
}

export const isRunning = (task: { readonly state: string }) => task.state === "queued" || task.state === "running";

interface Subscription {
  stop(): void;
  wake(reason: "resume" | "queued" | "reconnect"): void;
}

interface TaskSubscriptionsOptions {
  readonly onEcho?:
    | ((snapshot: RemoteAgentGetPayload, events: readonly RemoteAgentGetPayload["events"][number][]) => void | Promise<void>)
    | undefined;
}

function readPollDelayMs(snapshot: RemoteAgentGetPayload): number | undefined {
  const raw = snapshot.pollMs;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.max(10, Math.trunc(raw));
  if (typeof raw === "bigint" && raw > 0n) return Math.max(10, Math.trunc(Number(raw)));
  return undefined;
}

export function taskSubscriptions(ctx: Pick<DemosCtx, "svc.agent" | "clock" | "random" | "city">, options?: TaskSubscriptionsOptions) {
  const active = new Map<string, Subscription>();
  const needsWatch = (task: { readonly state: string }) => (ctx["svc.agent"]?.watch ? hasOpenTask(task.state) : isRunning(task));
  const cancel = (job: string) => active.get(job)?.stop();
  const random = () => (ctx.random.bytes(1)[0] ?? 0) / 256;

  function follow(
    job: string,
    cursor: () => number,
    apply: (snap: RemoteAgentGetPayload, cursor: number) => void | Promise<void>,
  ): Promise<RemoteAgentGetPayload | undefined> {
    cancel(job);
    const { me, did } = ctx.city.source.getSnapshot();
    return new Promise((resolve, reject) => {
      let failures = 0;
      let generation = 0;
      let detach: (() => void) | undefined;
      let waiting = false;
      let refresh: "resume" | "queued" | undefined;
      let healedGapAt: number | undefined;

      const validSnapshotOwner = (owner: string | undefined): boolean => {
        if (!owner) return false;
        if (me !== "" && owner === me) return true;
        return did !== "" && owner === did;
      };

      const unavailableError = () => Object.assign(new Error("This conversation is unavailable."), { word: "deny" });

      const release = () => {
        generation++;
        const close = detach;
        detach = undefined;
        close?.();
      };
      const finish = (snapshot?: RemoteAgentGetPayload, error?: unknown) => {
        active.delete(job);
        release();
        if (error !== undefined) reject(error);
        else resolve(snapshot);
      };
      const connect = () => {
        release();
        waiting = false;
        refresh = undefined;
        const attempt = generation;
        const agent = ctx["svc.agent"];
        if (!agent) {
          waiting = true;
          return;
        }
        const after = cursor();
        let watchQueue: Promise<void> = Promise.resolve();
        let inFlightUpdates = 0;
        let held: RemoteAgentGetPayload | undefined;
        let resting = false;
        const enqueueWatchUpdate = (snapshot: RemoteAgentGetPayload): Promise<void> => {
          inFlightUpdates += 1;
          watchQueue = watchQueue.then(async () => {
            try {
              await receive(snapshot);
            } finally {
              inFlightUpdates -= 1;
            }
          });
          return watchQueue;
        };
        const rest = () => {
          if (!ctx.clock.pause) return;
          resting = true;
          const wake = () => {
            resting = false;
            const latest = held;
            held = undefined;
            if (latest && generation === attempt) void enqueueWatchUpdate(latest);
          };
          void ctx.clock.pause(DRAFT_INTERVAL_MS).then(wake, wake);
        };
        const receive = async (incoming: RemoteAgentGetPayload): Promise<boolean> => {
          if (generation !== attempt) return false;
          const city = ctx.city.source.getSnapshot();
          if (!me || city.me !== me || city.did !== did || !validSnapshotOwner(incoming.owner) || incoming.job !== job) {
            finish(undefined, unavailableError());
            return false;
          }
          const draftOnly = !!agent.watch && incoming.state === "running" && !!incoming.draftText && !incoming.events.length;
          held = draftOnly && resting ? incoming : undefined;
          if (held) return true;
          if (draftOnly) rest();

          let snapshot = incoming;
          const accepted = cursor();
          let applyAfter = accepted;
          let activeAttempt = attempt;

          if (snapshot.events.length > 0) {
            const batch = normalizeStreamEvents(snapshot.events, accepted);
            if (agent.watch) {
              if (batch.events.length === 0) return true;
              if (batch.hasGap && accepted > 0) {
                if (healedGapAt !== accepted) {
                  healedGapAt = accepted;
                  connect();
                  return false;
                }
                release();
                const healAttempt = generation;
                activeAttempt = healAttempt;
                try {
                  const full = await agent.call("get", { job, after: 0 });
                  if (generation !== healAttempt) return false;
                  const latestCity = ctx.city.source.getSnapshot();
                  if (!me || latestCity.me !== me || latestCity.did !== did || !validSnapshotOwner(full.owner) || full.job !== job) {
                    finish(undefined, unavailableError());
                    return false;
                  }
                  const fullBatch = normalizeStreamEvents(full.events, 0);
                  snapshot = { ...full, events: [...fullBatch.events] };
                  applyAfter = 0;
                  healedGapAt = undefined;
                } catch (healErr) {
                  if (generation === healAttempt) scheduleBackoff(healErr, healAttempt);
                  return false;
                }
              } else {
                healedGapAt = undefined;
                if (batch.events.length !== snapshot.events.length || batch.events.some((ev, i) => ev !== snapshot.events[i])) {
                  snapshot = { ...snapshot, events: [...batch.events] };
                }
              }
            } else if (batch.hasGap && accepted > 0) {
              release();
              const healAttempt = generation;
              activeAttempt = healAttempt;
              try {
                const full = await agent.call("get", { job, after: 0 });
                if (generation !== healAttempt) return false;
                const latestCity = ctx.city.source.getSnapshot();
                if (!me || latestCity.me !== me || latestCity.did !== did || !validSnapshotOwner(full.owner) || full.job !== job) {
                  finish(undefined, unavailableError());
                  return false;
                }
                const fullBatch = normalizeStreamEvents(full.events, 0);
                snapshot = { ...full, events: [...fullBatch.events] };
                applyAfter = 0;
              } catch (healErr) {
                if (generation === healAttempt) scheduleBackoff(healErr, healAttempt);
                return false;
              }
            } else if (batch.events.length > 0) {
              snapshot = { ...snapshot, events: [...batch.events] };
            }
          }

          if (
            refresh === "queued" &&
            snapshot.events.some((e) => Number(e.seq) > applyAfter && (e.kind === "user" || e.kind === "steer"))
          ) {
            refresh = "resume";
          }
          try {
            await apply(snapshot, applyAfter);
            if (options?.onEcho && snapshot.events.length > 0) {
              await options.onEcho(snapshot, snapshot.events);
            }
          } catch (error) {
            if (generation === activeAttempt) finish(undefined, error);
            return false;
          }
          if (generation !== activeAttempt) return false;
          failures = 0;
          if (!needsWatch(snapshot)) {
            if (refresh === "queued") {
              connect();
            } else {
              finish(snapshot);
            }
            return false;
          }
          if (activeAttempt !== attempt && agent.watch) {
            connect();
            return false;
          }
          return true;
        };

        const scheduleBackoff = (error: unknown, expectedGen: number) => {
          if (generation !== expectedGen) return;
          if (error !== undefined && !isRetryableError(error)) {
            finish(undefined, error);
            return;
          }
          release();
          waiting = true;
          if (error === undefined || !ctx.clock.pause) {
            if (refresh) connect();
            return;
          }
          const pending = generation;
          const delay = retryDelayMs(error, backoffBaseMs(++failures), random);
          void ctx.clock.pause(delay).then(
            () => {
              if (pending === generation) connect();
            },
            (err: unknown) => {
              if (pending === generation) finish(undefined, err);
            },
          );
        };

        const end = (error?: unknown) => {
          scheduleBackoff(error, attempt);
        };

        try {
          if (!agent.watch) {
            void (async () => {
              try {
                const snapshot = await agent.call("get", { job, after });
                const keepWatching = await receive(snapshot);
                if (!keepWatching || generation !== attempt) return;
                if (refresh) {
                  connect();
                  return;
                }
                waiting = true;
                const pollMs = readPollDelayMs(snapshot);
                if (pollMs !== undefined && ctx.clock.pause) {
                  const pending = generation;
                  await ctx.clock.pause(pollMs);
                  if (pending === generation) connect();
                }
              } catch (pollErr) {
                end(pollErr);
              }
            })();
            return;
          }
          const onWatchEnd = (error?: unknown): void => {
            if (inFlightUpdates === 0) {
              end(error);
              return;
            }
            void watchQueue.then(() => {
              end(error);
            });
          };
          const close = agent.watch("get", { job, after }, enqueueWatchUpdate, onWatchEnd);
          if (attempt === generation) detach = close;
          else close();
        } catch (error) {
          end(error);
        }
      };
      active.set(job, {
        stop: () => finish(),
        wake: (reason) => {
          if (waiting || reason === "reconnect") connect();
          else if (refresh !== "queued") refresh = reason;
        },
      });
      connect();
    });
  }

  return {
    follow,
    needsWatch,
    has: (job: string) => active.has(job),
    wakeJob: (job: string, queued: boolean) => active.get(job)?.wake(queued ? "queued" : "resume"),
    cancel,
    cancelAll: () => {
      for (const subscription of active.values()) subscription.stop();
    },
    wake: (reconnect = false) => {
      for (const subscription of active.values()) subscription.wake(reconnect ? "reconnect" : "resume");
    },
  };
}

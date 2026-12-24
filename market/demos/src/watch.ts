import { classifyServiceFailure } from "@pol/app-kit";
import { hasOpenTask } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import { callAgentView, type RemoteAgentViewPayload } from "./remote.ts";
import { LIVE_THROTTLE_MS, type WireTurnEntryLike } from "./turn-store.ts";

const MAX_RETRY_AFTER_MS = 5 * 60_000;
const WATCH_BACKOFF_BASE_MS = 400;
const WATCH_BACKOFF_MAX_MS = 10_000;
const VIEW_WINDOW_LIMIT = 50;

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
  readonly onEcho?: ((snapshot: RemoteAgentViewPayload, newEntries: readonly WireTurnEntryLike[]) => void | Promise<void>) | undefined;
}

function readPollDelayMs(snapshot: RemoteAgentViewPayload): number | undefined {
  const raw = snapshot.meta.pollMs;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Math.max(10, Math.trunc(raw));
  if (typeof raw === "bigint" && raw > 0n) return Math.max(10, Math.trunc(Number(raw)));
  return undefined;
}

function sameToolsSig(
  tools: readonly { readonly callId: string; readonly name: string; readonly status: string; readonly app?: string }[] | undefined,
): string {
  if (!tools || tools.length === 0) return "";
  return tools.map((t) => `${t.callId}:${t.name}:${t.status}:${t.app ?? ""}`).join("|");
}

function sameQueuedSig(queued: RemoteAgentViewPayload["queued"]): string {
  if (!queued || queued.length === 0) return "";
  return queued.map((q) => `${q.submissionId}:${q.mode}:${q.requestId ?? ""}`).join("|");
}

export function taskSubscriptions(ctx: Pick<DemosCtx, "svc.agent" | "clock" | "random" | "city">, options?: TaskSubscriptionsOptions) {
  const active = new Map<string, Subscription>();
  const needsWatch = (task: { readonly state: string }) => (ctx["svc.agent"]?.watch ? hasOpenTask(task.state) : isRunning(task));
  const cancel = (job: string) => active.get(job)?.stop();
  const random = () => (ctx.random.bytes(1)[0] ?? 0) / 256;

  function follow(
    job: string,
    cursor: () => number,
    apply: (snap: RemoteAgentViewPayload, cursor: number, replaceEntries: boolean) => void | Promise<void>,
  ): Promise<RemoteAgentViewPayload | undefined> {
    cancel(job);
    const { me, did } = ctx.city.source.getSnapshot();
    return new Promise((resolve, reject) => {
      let failures = 0;
      let generation = 0;
      let detach: (() => void) | undefined;
      let waiting = false;
      let refresh: "resume" | "queued" | undefined;
      let lastConvId: number | undefined;
      let lastState: string | undefined;
      let lastToolsSig = "";
      let lastQueuedSig = "";
      let lastHasPending = false;
      let lastHasQuestion = false;
      let gapAttemptedKey = "";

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
      const finish = (snapshot?: RemoteAgentViewPayload, error?: unknown) => {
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
        const fromEntryId = cursor();
        let watchQueue: Promise<void> = Promise.resolve();
        let inFlightUpdates = 0;
        let held: RemoteAgentViewPayload | undefined;
        let resting = false;
        const enqueueWatchUpdate = (snapshot: RemoteAgentViewPayload): Promise<void> => {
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
          void ctx.clock.pause(LIVE_THROTTLE_MS).then(wake, wake);
        };
        const receive = async (incoming: RemoteAgentViewPayload): Promise<boolean> => {
          if (generation !== attempt) return false;
          const city = ctx.city.source.getSnapshot();
          if (
            !me ||
            city.me !== me ||
            city.did !== did ||
            !incoming ||
            !incoming.meta ||
            !validSnapshotOwner(incoming.meta.owner) ||
            incoming.job !== job
          ) {
            finish(undefined, unavailableError());
            return false;
          }

          const accepted = cursor();
          const convId = incoming.conversationId !== undefined ? Number(incoming.conversationId) : undefined;
          const convChanged = convId !== undefined && lastConvId !== undefined && convId !== lastConvId;
          let minInEntryId: number | undefined;
          let maxInEntryId = 0;
          for (const entry of incoming.entries) {
            const id = Number(entry.entryId);
            if (!Number.isFinite(id)) continue;
            if (minInEntryId === undefined || id < minInEntryId) minInEntryId = id;
            if (id > maxInEntryId) maxInEntryId = id;
          }
          const hasNewEntries = convChanged || maxInEntryId > accepted;
          const toolsSig = sameToolsSig(incoming.live?.tools);
          const queuedSig = sameQueuedSig(incoming.queued);
          const hasPending = incoming.pending !== undefined;
          const hasQuestion = incoming.question !== undefined;

          if (!convChanged && incoming.entries.length > 0 && maxInEntryId < accepted && incoming.meta.state === "done") {
            return true;
          }

          const liveOnly =
            !!agent.watch &&
            !hasNewEntries &&
            !convChanged &&
            incoming.meta.state === "running" &&
            (lastState === undefined || lastState === "running") &&
            Boolean(incoming.live?.text) &&
            toolsSig === lastToolsSig &&
            queuedSig === lastQueuedSig &&
            hasPending === lastHasPending &&
            hasQuestion === lastHasQuestion;

          held = liveOnly && resting ? incoming : undefined;
          if (held) return true;
          if (liveOnly) rest();

          let snapshot = incoming;
          const applyCursor = convChanged ? 0 : accepted;
          const activeAttempt = attempt;

          const gapKey = minInEntryId !== undefined ? `${accepted}:${minInEntryId}` : "";
          if (
            !convChanged &&
            accepted > 0 &&
            minInEntryId !== undefined &&
            minInEntryId > accepted + 1 &&
            agent.watch &&
            gapKey !== gapAttemptedKey
          ) {
            gapAttemptedKey = gapKey;
            try {
              const bridge = await agent.call("entries", {
                job,
                afterEntryId: accepted,
                beforeEntryId: minInEntryId,
                limit: 200,
              });
              if (generation !== activeAttempt) return false;
              if (Array.isArray(bridge?.entries)) {
                if (bridge.entries.length > 0) {
                  snapshot = {
                    ...snapshot,
                    entries: [...bridge.entries, ...snapshot.entries],
                    hasMoreBefore: bridge.hasMoreBefore,
                    ...(bridge.beforeEntryId !== undefined ? { beforeEntryId: bridge.beforeEntryId } : {}),
                  };
                }
              } else {
                connect();
                return false;
              }
            } catch {
              if (generation === activeAttempt) connect();
              return false;
            }
          }

          const newEntries = convChanged ? snapshot.entries : snapshot.entries.filter((e) => Number(e.entryId) > applyCursor);

          if (refresh === "queued" && (newEntries.some((e) => e.kind === "user") || (snapshot.queued?.length ?? 0) > 0)) {
            refresh = "resume";
          }

          try {
            await apply(snapshot, applyCursor, convChanged);
            if (options?.onEcho && (newEntries.length > 0 || (snapshot.queued?.length ?? 0) > 0)) {
              await options.onEcho(snapshot, newEntries);
            }
          } catch (error) {
            if (generation === activeAttempt) finish(undefined, error);
            return false;
          }

          if (generation !== activeAttempt) return false;
          if (snapshot.conversationId !== undefined) lastConvId = Number(snapshot.conversationId);
          lastState = snapshot.meta.state;
          lastToolsSig = toolsSig;
          lastQueuedSig = queuedSig;
          lastHasPending = hasPending;
          lastHasQuestion = hasQuestion;
          failures = 0;

          if (!needsWatch(snapshot.meta)) {
            if (refresh === "queued") {
              connect();
            } else {
              finish(snapshot);
            }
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
                const { view: snapshot } = await callAgentView(agent, {
                  job,
                  ...(fromEntryId > 0 ? { fromEntryId } : {}),
                  limit: VIEW_WINDOW_LIMIT,
                });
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
          const close = agent.watch(
            "view",
            { job, ...(fromEntryId > 0 ? { fromEntryId } : {}), limit: VIEW_WINDOW_LIMIT },
            enqueueWatchUpdate,
            onWatchEnd,
          );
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

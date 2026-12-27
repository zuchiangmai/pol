import { classifyServiceFailure } from "@pol/app-kit";
import { hasOpenTask } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import {
  callThreadGet,
  extractSubscribeMessages,
  isThreadSubscribeSnapshot,
  mapThreadState,
  messagesToTurnEntries,
  type RemoteThreadSnapshot,
  type RemoteThreadSubscribeSnapshot,
} from "./remote.ts";
import { LIVE_THROTTLE_MS, type WireTurnEntryLike } from "./turn-store.ts";

const MAX_RETRY_AFTER_MS = 5 * 60_000;
const WATCH_BACKOFF_BASE_MS = 400;
const WATCH_BACKOFF_MAX_MS = 10_000;
const VIEW_WINDOW_LIMIT = 50;
const DEFAULT_POLL_DELAY_MS = 350;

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

export type WatchFrame =
  | { readonly kind: "get"; readonly snapshot: RemoteThreadSnapshot }
  | { readonly kind: "subscribe"; readonly snapshot: RemoteThreadSubscribeSnapshot };

interface Subscription {
  stop(): void;
  wake(reason: "resume" | "queued" | "reconnect"): void;
}

interface TaskSubscriptionsOptions {
  readonly onEcho?: ((frame: WatchFrame, newEntries: readonly WireTurnEntryLike[]) => void | Promise<void>) | undefined;
}

function sameToolsSig(
  tools: readonly { readonly callId: string; readonly name: string; readonly status: string; readonly app?: string }[] | undefined,
): string {
  if (!tools || tools.length === 0) return "";
  return tools.map((t) => `${t.callId}:${t.name}:${t.status}:${t.app ?? ""}`).join("|");
}

function sameQueuedSig(queued: RemoteThreadSnapshot["queued"] | undefined): string {
  if (!queued || queued.length === 0) return "";
  return queued.map((q) => `${q.dispatchId}:${q.mode ?? q.triggerKind}:${q.requestId}`).join("|");
}

export function taskSubscriptions(ctx: Pick<DemosCtx, "svc.demos" | "clock" | "random" | "city">, options?: TaskSubscriptionsOptions) {
  const active = new Map<string, Subscription>();
  const needsWatch = (task: { readonly state: string }) => {
    const mapped = mapThreadState(task.state);
    return ctx["svc.demos"]?.watch ? hasOpenTask(mapped) : isRunning({ state: mapped });
  };
  const cancel = (job: string) => active.get(job)?.stop();
  const random = () => (ctx.random.bytes(1)[0] ?? 0) / 256;

  function follow(
    job: string,
    cursor: () => { readonly seq: number; readonly eventSeq: number },
    apply: (frame: WatchFrame, afterSeq: number, replaceEntries: boolean) => void | Promise<void>,
  ): Promise<WatchFrame | undefined> {
    cancel(job);
    const { me, did } = ctx.city.source.getSnapshot();
    return new Promise((resolve, reject) => {
      let failures = 0;
      let generation = 0;
      let detach: (() => void) | undefined;
      let waiting = false;
      let refresh: "resume" | "queued" | undefined;
      let lastState: string | undefined;
      let lastToolsSig = "";
      let lastQueuedSig = "";
      let lastEventCursor = 0;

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
      const finish = (frame?: WatchFrame, error?: unknown) => {
        active.delete(job);
        release();
        if (error !== undefined) reject(error);
        else resolve(frame);
      };
      const connect = () => {
        release();
        waiting = false;
        refresh = undefined;
        const attempt = generation;
        const agent = ctx["svc.demos"];
        if (!agent) {
          waiting = true;
          return;
        }
        const cur = cursor();
        const startEventSeq = Math.max(cur.eventSeq, lastEventCursor);
        let watchQueue: Promise<void> = Promise.resolve();
        let inFlightUpdates = 0;
        let held: WatchFrame | undefined;
        let resting = false;

        const enqueueWatchUpdate = (frame: WatchFrame): Promise<void> => {
          inFlightUpdates += 1;
          watchQueue = watchQueue.then(async () => {
            try {
              await receive(frame);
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

        const receive = async (frame: WatchFrame): Promise<boolean> => {
          if (generation !== attempt) return false;
          const city = ctx.city.source.getSnapshot();
          const threadId = frame.kind === "get" ? frame.snapshot.thread.threadId : frame.snapshot.threadId;
          const ownerDid = frame.kind === "get" ? frame.snapshot.thread.ownerDid : frame.snapshot.thread?.ownerDid;
          if (!me || city.me !== me || city.did !== did || threadId !== job || (ownerDid !== undefined && !validSnapshotOwner(ownerDid))) {
            finish(undefined, unavailableError());
            return false;
          }

          const accepted = cursor();
          const rawState = frame.kind === "get" ? frame.snapshot.thread.state : frame.snapshot.state;
          const mappedState = mapThreadState(rawState);
          const wireMessages = frame.kind === "get" ? frame.snapshot.messages : extractSubscribeMessages(frame.snapshot);
          const nextEventCursor = Number(frame.snapshot.cursor ?? 0);
          const hasEvents =
            frame.kind === "subscribe" &&
            (frame.snapshot.events.length > 0 || nextEventCursor > Math.max(accepted.eventSeq, lastEventCursor));
          const hasUpdatedMessage = wireMessages.some(
            (m) => Number(m.seq) > accepted.seq || Number(m.eventSeq ?? 0) > Math.max(accepted.eventSeq, lastEventCursor),
          );
          const live = frame.snapshot.live;
          const toolsSig = sameToolsSig(live?.tools);
          const queuedSig = frame.kind === "get" ? sameQueuedSig(frame.snapshot.queued) : lastQueuedSig;

          const liveOnly =
            !!agent.watch &&
            !hasUpdatedMessage &&
            !hasEvents &&
            mappedState === "running" &&
            (lastState === undefined || lastState === "running") &&
            Boolean(live?.text) &&
            toolsSig === lastToolsSig &&
            queuedSig === lastQueuedSig;

          held = liveOnly && resting ? frame : undefined;
          if (held) return true;
          if (liveOnly) rest();

          const activeAttempt = attempt;
          const entries = messagesToTurnEntries(wireMessages);
          const newEntries = entries.filter((e) => e.entryId > accepted.seq);

          if (
            refresh === "queued" &&
            (newEntries.some((e) => e.kind === "user") || (frame.kind === "get" && frame.snapshot.queued.length > 0))
          ) {
            refresh = "resume";
          }

          try {
            await apply(frame, accepted.seq, false);
            if (options?.onEcho && (newEntries.length > 0 || (frame.kind === "get" && frame.snapshot.queued.length > 0))) {
              await options.onEcho(frame, newEntries);
            }
          } catch (error) {
            if (generation === activeAttempt) finish(undefined, error);
            return false;
          }

          if (generation !== activeAttempt) return false;
          lastState = mappedState;
          lastToolsSig = toolsSig;
          lastQueuedSig = queuedSig;
          if (nextEventCursor > lastEventCursor) lastEventCursor = nextEventCursor;
          failures = 0;

          if (!needsWatch({ state: mappedState })) {
            if (refresh === "queued") {
              connect();
            } else {
              finish(frame);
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
                const { snapshot } = await callThreadGet(agent, {
                  threadId: job,
                  ...(cur.seq > 0 ? { afterSeq: cur.seq } : {}),
                  limit: VIEW_WINDOW_LIMIT,
                });
                const keepWatching = await receive({ kind: "get", snapshot });
                if (!keepWatching || generation !== attempt) return;
                if (refresh) {
                  connect();
                  return;
                }
                waiting = true;
                if (ctx.clock.pause) {
                  const pending = generation;
                  await ctx.clock.pause(DEFAULT_POLL_DELAY_MS);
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
            "threads-subscribe",
            {
              threadId: job,
              ...(startEventSeq > 0 ? { afterEventSeq: startEventSeq } : cur.seq > 0 ? { afterSeq: cur.seq } : {}),
              limit: 200,
            },
            (raw: unknown) => {
              if (isThreadSubscribeSnapshot(raw)) {
                void enqueueWatchUpdate({ kind: "subscribe", snapshot: raw });
              }
            },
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

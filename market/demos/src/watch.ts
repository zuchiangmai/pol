import { hasOpenTask } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import type { RemoteAgentGetPayload } from "./remote.ts";
import { eventBatch, eventCursor } from "./storage.ts";

const MAX_RETRY_AFTER_MS = 5 * 60_000;
const WATCH_BACKOFF_BASE_MS = 400;
const WATCH_BACKOFF_MAX_MS = 10_000;
const DRAFT_INTERVAL_MS = 100;

const RETRYABLE_WORDS: ReadonlySet<string> = new Set(["offline", "timeout", "busy", "stale", "registering"]);
const PERMANENT_WORDS: ReadonlySet<string> = new Set(["auth", "deny", "none", "bad", "closed", "unregistered", "big", "full"]);

function errorStatus(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("status" in error)) return undefined;
  const { status } = error;
  return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}

export function isRetryableError(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "word" in error && typeof error.word === "string" && error.word !== "") {
    if (RETRYABLE_WORDS.has(error.word)) return true;
    if (PERMANENT_WORDS.has(error.word)) return false;
  }
  const status = errorStatus(error);
  if (status === undefined || status === 0 || status < 400) return true;
  return status >= 500 || status === 429 || status === 425 || status === 408;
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

export function taskSubscriptions(ctx: Pick<DemosCtx, "svc.agent" | "clock" | "random" | "city">) {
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
        let held: RemoteAgentGetPayload | undefined;
        let resting = false;
        const rest = () => {
          if (!ctx.clock.pause) return;
          resting = true;
          const wake = () => {
            resting = false;
            const latest = held;
            held = undefined;
            if (latest) void receive(latest);
          };
          void ctx.clock.pause(DRAFT_INTERVAL_MS).then(wake, wake);
        };
        const receive = async (snapshot: RemoteAgentGetPayload) => {
          if (generation !== attempt) return;
          const city = ctx.city.source.getSnapshot();
          if (!me || city.me !== me || city.did !== did || snapshot.owner !== me || snapshot.job !== job)
            return finish(undefined, new Error("This conversation is unavailable."));
          const accepted = cursor();
          if (agent.watch && snapshot.events.length) {
            const events = eventBatch(snapshot.events, accepted);
            if (!events.length) return;
            if (eventCursor(events) !== accepted + events.length) {
              if (failures) end(new Error("This conversation is unavailable."));
              else {
                failures++;
                connect();
              }
              return;
            }
            if (events !== snapshot.events) snapshot = { ...snapshot, events };
          }
          const draftOnly = !!agent.watch && snapshot.state === "running" && !!snapshot.draftText && !snapshot.events.length;
          held = draftOnly && resting ? snapshot : undefined;
          if (held) return;
          if (draftOnly) rest();
          if (refresh === "queued" && snapshot.events.some((e) => Number(e.seq) > accepted && (e.kind === "user" || e.kind === "steer")))
            refresh = "resume";
          try {
            await apply(snapshot, accepted);
          } catch (error) {
            if (generation === attempt) finish(undefined, error);
            return;
          }
          if (generation !== attempt) return;
          failures = 0;
          if (!needsWatch(snapshot)) return refresh === "queued" ? connect() : finish(snapshot);
        };
        const end = (error?: unknown) => {
          if (generation !== attempt) return;
          if (error !== undefined && !isRetryableError(error)) return finish(undefined, error);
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
        try {
          if (!agent.watch) {
            void agent.call("get", { job, after }).then(receive).then(end, end);
            return;
          }
          const close = agent.watch("get", { job, after }, receive, end);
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

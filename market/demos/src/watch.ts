import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { Watch, type WatchCall, type WatchEnd, type WatchHandle } from "@earendil-works/chord/watch";
import type { DemosTaskDetail } from "./model.ts";

export type { WatchCall, WatchEnd };

const MAX_RETRY_AFTER_MS = 5 * 60_000;
const WATCH_BACKOFF_BASE_MS = 400;
const WATCH_BACKOFF_MAX_MS = 10_000;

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

export function randomFraction(randomBytes: (count: number) => Uint8Array): number {
  const b = randomBytes(4);
  const u32 = (((b[0] ?? 0) << 24) | ((b[1] ?? 0) << 16) | ((b[2] ?? 0) << 8) | (b[3] ?? 0)) >>> 0;
  return u32 / 0x1_0000_0000;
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
  return error === undefined ? backoffMs : jitterMs(backoffMs, random);
}

type TaskWatchStep =
  | { readonly kind: "stop" }
  | {
      readonly kind: "continue" | "done";
      readonly detail: DemosTaskDetail;
      readonly nextCursor: number;
      readonly delayMs: number;
      readonly changed: boolean;
    };

export interface TaskWatchHandle extends WatchHandle<DemosTaskDetail> {
  wake(): void;
}

interface OpenTaskWatchOptions {
  readonly initial: DemosTaskDetail;
  readonly startCursor: number;
  readonly pause: ((ms?: number) => Promise<void>) | undefined;
  readonly random: () => number;
  readonly fetchSnapshot: (cursor: number) => Promise<TaskWatchStep>;
  readonly onDetach?: () => void;
  readonly onListenerError?: (error: unknown) => void;
}

export function openTaskWatch(options: OpenTaskWatchOptions): TaskWatchHandle {
  let stopped = false;
  let started = false;
  let cursor = options.startCursor;
  let consecutiveErrors = 0;
  let forceFullSnapshot = false;
  let wakePending = false;
  let wakeEpoch = 0;
  let interruptSleep: (() => void) | undefined;

  const detach = (): void => {
    stopped = true;
    const wakeSleep = interruptSleep;
    interruptSleep = undefined;
    wakeSleep?.();
    options.onDetach?.();
  };

  const watch = new Watch<DemosTaskDetail>(options.initial, detach, options.onListenerError ?? (() => {}));

  const sleep = async (ms: number): Promise<void> => {
    if (stopped || wakePending) return;
    const pause = options.pause;
    if (!pause) {
      stopped = true;
      watch.endAfterDelivery();
      return;
    }
    let interrupted = false;
    const woken = new Promise<void>((resolve) => {
      interruptSleep = () => {
        interrupted = true;
        resolve();
      };
    });
    try {
      await Promise.race([pause(ms), woken]);
    } finally {
      if (!interrupted) interruptSleep = undefined;
    }
  };

  const pump = async (): Promise<void> => {
    while (!stopped) {
      const useFullSnapshot = forceFullSnapshot;
      forceFullSnapshot = false;
      wakePending = false;
      const epochAtFetch = wakeEpoch;
      const requestCursor = useFullSnapshot ? 0 : cursor;
      try {
        const step = await options.fetchSnapshot(requestCursor);
        if (stopped) return;
        consecutiveErrors = 0;
        if (step.kind === "stop") {
          stopped = true;
          watch.endAfterDelivery();
          return;
        }
        if (step.nextCursor > cursor) cursor = step.nextCursor;
        if (step.changed || useFullSnapshot) {
          watch.advance(
            {
              kind: "value",
              value: step.detail,
              ops: [["r", copyJson(step.detail, { omitUndefinedProperties: true })]],
              retired: false,
            },
            BACKGROUND_CONTEXT,
          );
        }
        if (step.kind === "done") {
          stopped = true;
          watch.endAfterDelivery();
          return;
        }
        if (!wakePending) {
          await sleep(step.delayMs);
        }
      } catch (error) {
        if (stopped) return;
        if (!isRetryableError(error)) {
          stopped = true;
          watch.end({ kind: "failed", error });
          return;
        }
        if (wakeEpoch !== epochAtFetch) {
          consecutiveErrors = 0;
          forceFullSnapshot = true;
          continue;
        }
        consecutiveErrors += 1;
        forceFullSnapshot = true;
        watch.fail(error, BACKGROUND_CONTEXT);
        if (!wakePending) {
          const delayMs = retryDelayMs(error, backoffBaseMs(consecutiveErrors), options.random);
          await sleep(delayMs);
        }
      }
    }
  };

  const wake = (): void => {
    if (stopped) return;
    wakeEpoch += 1;
    consecutiveErrors = 0;
    forceFullSnapshot = true;
    wakePending = true;
    const wakeSleep = interruptSleep;
    interruptSleep = undefined;
    wakeSleep?.();
  };

  return {
    get value() {
      return watch.value;
    },
    get closed() {
      return watch.closed;
    },
    start(listener: (call: WatchCall<DemosTaskDetail>, context: Context) => Promise<void>): void {
      watch.start(listener);
      if (!started && !stopped) {
        started = true;
        void pump();
      }
    },
    stop(): Promise<WatchEnd> {
      return watch.stop();
    },
    wake,
  };
}

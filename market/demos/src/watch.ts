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

export type TaskWatchEnd = { readonly kind: "ended" | "stopped" } | { readonly kind: "failed"; readonly error: unknown };

type TaskWatchStep =
  | { readonly kind: "stop" | "done" }
  | {
      readonly kind: "continue";
      readonly nextCursor: number;
      readonly delayMs: number;
    };

export interface TaskWatchHandle {
  readonly closed: Promise<TaskWatchEnd>;
  start(): void;
  stop(): Promise<TaskWatchEnd>;
  wake(): void;
}

interface OpenTaskWatchOptions {
  readonly startCursor: number;
  readonly pause: ((ms?: number) => Promise<void>) | undefined;
  readonly random: () => number;
  readonly fetchSnapshot: (cursor: number) => Promise<TaskWatchStep>;
  readonly onDetach?: () => void;
}

export function openTaskWatch(options: OpenTaskWatchOptions): TaskWatchHandle {
  let ended: TaskWatchEnd | undefined;
  let started = false;
  let cursor = options.startCursor;
  let consecutiveErrors = 0;
  let resetCursor = false;
  let wakeEpoch = 0;
  let interruptSleep: (() => void) | undefined;
  let resolveClosed: ((end: TaskWatchEnd) => void) | undefined;
  const closed = new Promise<TaskWatchEnd>((resolve) => {
    resolveClosed = resolve;
  });

  const clearSleep = (): void => {
    const fn = interruptSleep;
    interruptSleep = undefined;
    fn?.();
  };

  const terminate = (end: TaskWatchEnd): TaskWatchEnd => {
    if (ended !== undefined) return ended;
    ended = end;
    clearSleep();
    options.onDetach?.();
    resolveClosed?.(end);
    return end;
  };

  const sleep = async (ms: number, epoch: number): Promise<void> => {
    if (ended !== undefined || wakeEpoch !== epoch) return;
    const pause = options.pause;
    if (!pause) {
      terminate({ kind: "ended" });
      return;
    }
    let cancel: (() => void) | undefined;
    const woken = new Promise<void>((resolve) => {
      cancel = resolve;
      interruptSleep = resolve;
    });
    try {
      await Promise.race([pause(ms), woken]);
    } finally {
      if (interruptSleep === cancel) interruptSleep = undefined;
    }
  };

  const pump = async (): Promise<void> => {
    while (ended === undefined) {
      const epoch = wakeEpoch;
      const requestCursor = resetCursor ? 0 : cursor;
      resetCursor = false;
      try {
        const step = await options.fetchSnapshot(requestCursor);
        if (ended !== undefined) return;
        consecutiveErrors = 0;
        if (step.kind !== "continue") {
          terminate({ kind: "ended" });
          return;
        }
        if (step.nextCursor > cursor) cursor = step.nextCursor;
        await sleep(step.delayMs, epoch);
      } catch (error) {
        if (ended !== undefined) return;
        if (!isRetryableError(error)) {
          terminate({ kind: "failed", error });
          return;
        }
        resetCursor = true;
        if (wakeEpoch !== epoch) {
          consecutiveErrors = 0;
          continue;
        }
        consecutiveErrors += 1;
        await sleep(retryDelayMs(error, backoffBaseMs(consecutiveErrors), options.random), epoch);
      }
    }
  };

  const wake = (): void => {
    if (ended !== undefined) return;
    wakeEpoch += 1;
    consecutiveErrors = 0;
    clearSleep();
  };

  return {
    closed,
    start(): void {
      if (started || ended !== undefined) return;
      started = true;
      void pump();
    },
    stop(): Promise<TaskWatchEnd> {
      terminate({ kind: "stopped" });
      return closed;
    },
    wake,
  };
}

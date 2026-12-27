const REQUEST_MS = 60_000;
const LOCK_MS = 20_000;

const tooLate = (): DOMException => new DOMException("No answer in time.", "TimeoutError");
export const isLate = (e: unknown): boolean => e instanceof DOMException && e.name === "TimeoutError";

export async function inTime<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, no) => {
        timer = setTimeout(() => no(tooLate()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function untilStopped<T>(work: Promise<T>, signal: AbortSignal, graceMs: number, instead: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onStop = () => {};
  const stopped = new Promise<T>((ok) => {
    onStop = () => {
      timer = setTimeout(() => ok(instead()), graceMs);
    };
  });
  if (signal.aborted) onStop();
  signal.addEventListener("abort", onStop, { once: true });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", onStop);
  }
}

export type TimedInit = RequestInit & { limitMs?: number };

export function timedFetch(input: RequestInfo | URL, { limitMs = REQUEST_MS, signal, ...init }: TimedInit = {}): Promise<Response> {
  const stop = new AbortController();
  const passOn = () => stop.abort(signal?.reason);
  if (signal?.aborted) passOn();
  signal?.addEventListener("abort", passOn, { once: true });
  const timer = setTimeout(() => {
    signal?.removeEventListener("abort", passOn);
    stop.abort(tooLate());
  }, limitMs);
  return fetch(input, { ...init, signal: stop.signal }).catch((e) => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", passOn);
    throw e;
  });
}

export async function lockInTime<T>(locks: LockManager, name: string, fn: () => Promise<T>, ms = LOCK_MS): Promise<T> {
  const ask = new AbortController();
  const timer = setTimeout(() => ask.abort(tooLate()), ms);
  try {
    return await locks.request(name, { signal: ask.signal }, () => {
      clearTimeout(timer);
      return fn();
    });
  } finally {
    clearTimeout(timer);
  }
}

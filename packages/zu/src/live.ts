import { base64urlDecode } from "./base.ts";

export interface LiveEvent {
  cid: string;
  by: string;
  to?: string;
  type: string;
  /** The bytes of the record's header, when the host carried them; not yet checked against `cid`. */
  rec?: Uint8Array;
  /** The bytes of the record's body, when the host carried them with the header; not yet checked. */
  block?: Uint8Array;
}

export interface LiveFilterParams {
  by?: string;
  to?: string;
  type?: string;
}

/** The media type parameter that asks a host to carry each record in its event (a pol addition, not in specs/sync.md). */
export const LIVE_CARRY = "carry=record";

/** The `Accept` with which software asks for events that carry their records. CORS-safelisted, so no preflight. */
export const LIVE_CARRY_ACCEPT = `text/event-stream; ${LIVE_CARRY}`;

/** Whether an `Accept` asks for events that carry their records. */
export function asksToCarry(accept: string | null): boolean {
  if (accept === null) return false;
  for (const range of accept.split(",")) {
    const [type, ...params] = range.split(";").map((part) => part.trim().toLowerCase());
    if (type === "text/event-stream" && params.some((p) => p.replace(/\s*=\s*/, "=") === LIVE_CARRY)) return true;
  }
  return false;
}

export function liveUrl(host: string, filter: LiveFilterParams): string {
  const params = new URLSearchParams();
  for (const name of ["by", "to", "type"] as const) {
    const value = filter[name];
    if (value !== undefined) params.set(name, value);
  }
  return `${host.replace(/\/$/, "")}/.well-known/zu-live?${params}`;
}

function bytesOf(v: unknown): Uint8Array | undefined {
  if (typeof v !== "string" || v === "") return undefined;
  try {
    return base64urlDecode(v);
  } catch {
    return undefined;
  }
}

function parse(data: string): LiveEvent | undefined {
  try {
    const v = JSON.parse(data) as Record<string, unknown>;
    if (typeof v.cid !== "string" || typeof v.by !== "string" || typeof v.type !== "string") return undefined;
    if (v.to !== undefined && typeof v.to !== "string") return undefined;
    const event: LiveEvent = v.to === undefined ? { cid: v.cid, by: v.by, type: v.type } : { cid: v.cid, by: v.by, to: v.to, type: v.type };
    const rec = bytesOf(v.rec);
    if (rec) {
      event.rec = rec;
      const block = bytesOf(v.block);
      if (block) event.block = block;
    }
    return event;
  } catch {
    return undefined;
  }
}

export interface LiveEventsOptions {
  /** Ask the host to carry each record in its event (LIVE_CARRY_ACCEPT). */
  carry?: boolean;
}

/**
 * The events of one zu-live answer, as they arrive. Ends when the stream ends
 * or `signal` aborts. After it ends, software compares the sets it has a use
 * for before it watches again, since missed events are not sent again.
 */
export async function* liveEvents(
  url: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
  opts: LiveEventsOptions = {},
): AsyncGenerator<LiveEvent> {
  const accept = opts.carry ? LIVE_CARRY_ACCEPT : "text/event-stream";
  const res = await fetchFn(url, { headers: { accept }, ...(signal ? { signal } : {}) });
  if (!res.ok || !res.body) throw new Error(`zu-live answered ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  const stop = Symbol("aborted");
  let onAbort: (() => void) | undefined;
  let cancelWork: Promise<void> | undefined;
  const cancel = (): Promise<void> => {
    cancelWork ??= reader.cancel(signal?.reason).catch(() => undefined);
    return cancelWork;
  };
  const aborted = new Promise<typeof stop>((resolve) => {
    if (!signal) return;
    if (signal.aborted) return resolve(stop);
    onAbort = () => {
      resolve(stop);
      void cancel();
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
  let open = true;
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      if (signal?.aborted) return;
      const read = await Promise.race([reader.read(), aborted]);
      if (read === stop) return;
      if (read.done) {
        open = false;
        return;
      }
      buffer += read.value;
      let nl = buffer.search(/\r\n|\r|\n/);
      while (nl >= 0) {
        if (signal?.aborted) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(buffer[nl] === "\r" && buffer[nl + 1] === "\n" ? nl + 2 : nl + 1);
        if (line === "") {
          if (data.length > 0) {
            const event = parse(data.join("\n"));
            if (event) yield event;
          }
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line[5] === " " ? 6 : 5));
        }
        nl = buffer.search(/\r\n|\r|\n/);
      }
    }
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
    if (open || cancelWork !== undefined) await cancel();
    reader.releaseLock();
  }
}

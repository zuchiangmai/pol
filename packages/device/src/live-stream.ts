import { base64urlDecode, LIVE_CARRY_ACCEPT, type LiveEvent } from "@pol/zu";

const LIVE_CURSOR = /^[a-f0-9]{16}:(0|[1-9][0-9]*)$/;
const POL_LIVE_COMMENT = /^:\s*pol-live\s+([a-f0-9]{16}:(?:0|[1-9][0-9]*))\s+(ready|caught_up|reset)$/;

type PolLiveStatus = "ready" | "caught_up" | "reset";

type LiveStreamFrame =
  | { readonly kind: "pol-live"; readonly cursor: string; readonly status: PolLiveStatus }
  | { readonly kind: "plain-open" }
  | { readonly kind: "event"; readonly event: LiveEvent; readonly cursor?: string };

function bytesOf(v: unknown): Uint8Array | undefined {
  if (typeof v !== "string" || v === "") return undefined;
  try {
    return base64urlDecode(v);
  } catch {
    return undefined;
  }
}

function parseLiveEvent(data: string): LiveEvent | undefined {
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

interface ReadLiveStreamOptions {
  readonly carry?: boolean;
  readonly sentCursor?: string | undefined;
}

export async function* readLiveStream(
  url: string,
  signal: AbortSignal | undefined,
  fetchFn: typeof fetch,
  opts: ReadLiveStreamOptions = {},
): AsyncGenerator<LiveStreamFrame> {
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
  let lastId: string | undefined;
  let handshakeDone = false;
  let sawPolLive = false;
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
            const event = parseLiveEvent(data.join("\n"));
            const eventCursor = lastId !== undefined && LIVE_CURSOR.test(lastId) ? lastId : undefined;
            data = [];
            lastId = undefined;
            if (event) {
              if (!handshakeDone) {
                if (opts.sentCursor !== undefined && eventCursor !== undefined) {
                  yield { kind: "event", event, cursor: eventCursor };
                } else {
                  handshakeDone = true;
                  yield { kind: "plain-open" };
                  yield { kind: "event", event };
                }
              } else {
                yield sawPolLive && eventCursor !== undefined ? { kind: "event", event, cursor: eventCursor } : { kind: "event", event };
              }
            }
          } else {
            lastId = undefined;
          }
        } else if (line.startsWith(":")) {
          const match = !handshakeDone ? POL_LIVE_COMMENT.exec(line.trimEnd()) : null;
          if (match) {
            handshakeDone = true;
            sawPolLive = true;
            yield { kind: "pol-live", cursor: match[1] as string, status: match[2] as PolLiveStatus };
          } else if (!handshakeDone) {
            handshakeDone = true;
            yield { kind: "plain-open" };
          }
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line[5] === " " ? 6 : 5));
        } else if (line.startsWith("id:")) {
          const rawId = line.slice(line[3] === " " ? 4 : 3);
          if (!rawId.includes("\0")) lastId = rawId;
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

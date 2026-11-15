// Reading a host's zu-live stream (specs/sync.md "New Records") with fetch,
// so that it works where EventSource does not (Node) and can carry an
// AbortSignal. In a browser, EventSource reads the same stream.

export interface LiveEvent {
  cid: string;
  by: string;
  to?: string;
  type: string;
}

export interface LiveFilterParams {
  by?: string;
  to?: string;
  type?: string;
}

export function liveUrl(host: string, filter: LiveFilterParams): string {
  const params = new URLSearchParams();
  for (const name of ["by", "to", "type"] as const) {
    const value = filter[name];
    if (value !== undefined) params.set(name, value);
  }
  return `${host.replace(/\/$/, "")}/.well-known/zu-live?${params}`;
}

function parse(data: string): LiveEvent | undefined {
  try {
    const v = JSON.parse(data) as Record<string, unknown>;
    if (typeof v.cid !== "string" || typeof v.by !== "string" || typeof v.type !== "string") return undefined;
    if (v.to !== undefined && typeof v.to !== "string") return undefined;
    return v.to === undefined ? { cid: v.cid, by: v.by, type: v.type } : { cid: v.cid, by: v.by, to: v.to, type: v.type };
  } catch {
    return undefined; // an event this software cannot read is skipped; events are hints
  }
}

/**
 * The events of one zu-live answer, as they arrive. Ends when the stream ends
 * or `signal` aborts. After it ends, software compares the sets it has a use
 * for before it watches again, since missed events are not sent again.
 */
export async function* liveEvents(url: string, signal?: AbortSignal, fetchFn: typeof fetch = fetch): AsyncGenerator<LiveEvent> {
  const res = await fetchFn(url, { headers: { accept: "text/event-stream" }, ...(signal ? { signal } : {}) });
  if (!res.ok || !res.body) throw new Error(`zu-live answered ${res.status}`);
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  let data: string[] = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      buffer += value;
      let nl = buffer.search(/\r\n|\r|\n/);
      while (nl >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(buffer[nl] === "\r" && buffer[nl + 1] === "\n" ? nl + 2 : nl + 1);
        if (line === "") {
          // a blank line ends an event (HTML, server-sent events)
          if (data.length > 0) {
            const event = parse(data.join("\n"));
            if (event) yield event;
          }
          data = [];
        } else if (line.startsWith("data:")) {
          data.push(line.slice(line[5] === " " ? 6 : 5));
        }
        // comment lines (":") and other fields are ignored
        nl = buffer.search(/\r\n|\r|\n/);
      }
    }
  } finally {
    reader.releaseLock();
  }
}

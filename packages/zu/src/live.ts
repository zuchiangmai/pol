// Reading a host's zu-live stream (specs/sync.md "New Records") with fetch,
// so that it works where EventSource does not (Node) and can carry an
// AbortSignal. In a browser, EventSource reads the same stream.
//
// "An event carries no record" (specs/sync.md), so software that learns of a
// record fetches it, a header and then a body, for each record and each
// device that watches. A pol host does more for software that asks: with
// `Accept: text/event-stream; carry=record` (LIVE_CARRY_ACCEPT) the data of
// each event also has `rec`, the bytes of the record's header as RASL would
// serve them under its CID, and `block`, the bytes of its body when the body is
// small. Both are base64url. A host that does not know the parameter ignores
// it and sends the events sync.md describes; software that does not ask, or
// does not know the fields, reads the events it always read. Nothing carried is
// trusted because the host sent it: the header is checked against the CID, and
// the record and its body as any record from elsewhere.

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

/** Base64url bytes, or undefined when the field is absent or not base64url. */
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
    // What a host carried that cannot be read is left out: the event is still a hint.
    const rec = bytesOf(v.rec);
    if (rec) {
      event.rec = rec;
      const block = bytesOf(v.block);
      if (block) event.block = block;
    }
    return event;
  } catch {
    return undefined; // an event this software cannot read is skipped; events are hints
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

// GET /.well-known/zu-live: server-sent events that tell software a record
// has reached the host (specs/sync.md "New Records", zumind 0076). An event
// names the record and carries none of it; events are hints and may be missed.

import { type Cid, type Header, isDid, isType } from "@pol/zu";
import { BadRequest } from "./deliver.ts";
import { CORS, type Endpoint, type HandlerOptions } from "./respond.ts";

export interface LiveFilter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
}

type Listener = (event: string) => void;

/** The host's stream of new records, in memory. Delivery publishes; each open zu-live answer listens. */
export class LiveBus {
  private readonly listeners = new Map<Listener, LiveFilter>();

  get size(): number {
    return this.listeners.size;
  }

  listen(filter: LiveFilter, listener: Listener): () => void {
    this.listeners.set(listener, filter);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Called once for each record that newly reaches the host. */
  publish(cid: Cid, h: Header): void {
    // The fields sync.md lists, as strings taken from the record; `to` only when the record states a city.
    const event = JSON.stringify(
      h.to !== undefined ? { cid: cid.toString(), by: h.by, to: h.to, type: h.type } : { cid: cid.toString(), by: h.by, type: h.type },
    );
    for (const [listener, f] of this.listeners) {
      if (f.by !== undefined && f.by !== h.by) continue;
      if (f.to !== undefined && f.to !== h.to) continue;
      if (f.type !== undefined && (f.type.endsWith("/*") ? !h.type.startsWith(f.type.slice(0, -1)) : f.type !== h.type)) continue;
      listener(event);
    }
  }
}

const CLASS_STAR = /^[a-z][a-z0-9-]{0,31}\/\*$/;

export function parseLiveFilter(params: URLSearchParams): LiveFilter {
  const f: LiveFilter = {};
  for (const name of params.keys()) {
    if (name !== "by" && name !== "to" && name !== "type") throw new BadRequest(`zu-live takes by, to and type, not ${name}`);
    if (params.getAll(name).length > 1) throw new BadRequest(`${name} given more than once`);
  }
  const by = params.get("by");
  const to = params.get("to");
  const type = params.get("type");
  if (by !== null) {
    if (!isDid(by)) throw new BadRequest("by is not a DID");
    f.by = by;
  }
  if (to !== null) {
    if (!isDid(to)) throw new BadRequest("to is not a DID");
    f.to = to;
  }
  if (type !== null) {
    if (!isType(type) && !CLASS_STAR.test(type)) throw new BadRequest("type is neither a type nor a class with a star");
    f.type = type;
  }
  // "A host that declines to watch a filter answers with status 400": this host declines to watch everything.
  if (f.by === undefined && f.to === undefined && f.type === undefined) throw new BadRequest("give by, to or type");
  return f;
}

export const live: Endpoint<Pick<HandlerOptions, "live" | "liveHeartbeatMs">> = {
  path: "zu-live",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const bus = opts.live;
    if (!bus) throw new BadRequest("this host does not offer zu-live");
    const filter = parseLiveFilter(new URL(req.url).searchParams);
    const encoder = new TextEncoder();
    let stop = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (text: string) => {
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            stop();
          }
        };
        const unlisten = bus.listen(filter, (event) => send(`data: ${event}\n\n`));
        // "a comment line ... every 15 seconds or so, so that the connection is not closed for being idle"
        const beat = setInterval(() => send(":\n\n"), opts.liveHeartbeatMs ?? 15_000);
        stop = () => {
          clearInterval(beat);
          unlisten();
        };
        req.signal.addEventListener("abort", () => stop());
        send(":\n\n"); // a first comment, so that the headers and the stream reach the client at once
      },
      cancel() {
        stop();
      },
    });
    return new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache", ...CORS },
    });
  },
};

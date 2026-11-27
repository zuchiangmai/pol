// GET /.well-known/zu-live: server-sent events that tell software a record
// has reached the host (specs/sync.md "New Records", zumind 0076). An event
// names the record and carries none of it; events are hints and may be missed.
//
// Software that asks with `Accept: text/event-stream; carry=record` (a pol
// addition, @pol/zu live.ts) gets the same events with the record in them:
// `rec`, the header's bytes as this host holds them, and `block`, the body's
// bytes when the body is at most `liveCarryBytes`. So a device that watches
// needs no request for a record it hears of. Software that does not ask gets
// the events sync.md describes.

import { asksToCarry, base64urlEncode, type Cid, type Header, isDid, isType } from "@pol/zu";
import { BadRequest } from "./deliver.ts";
import { CORS, type Endpoint, type HandlerOptions } from "./respond.ts";
import type { Storage } from "./storage.ts";

export interface LiveFilter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
}

/** One record that has newly reached the host, as zu-live tells of it: each form of its event is written once, for every stream. */
export class LiveNews {
  readonly cid: Cid;
  readonly header: Header;
  private named: string | undefined;
  private full: { most: number; text: string } | undefined;

  constructor(cid: Cid, header: Header) {
    this.cid = cid;
    this.header = header;
  }

  private fields(): Record<string, string> {
    const h = this.header;
    // The fields sync.md lists, as strings taken from the record; `to` only when the record states a city.
    return h.to !== undefined
      ? { cid: this.cid.toString(), by: h.by, to: h.to, type: h.type }
      : { cid: this.cid.toString(), by: h.by, type: h.type };
  }

  /** The data of the event sync.md describes. */
  plain(): string {
    this.named ??= JSON.stringify(this.fields());
    return this.named;
  }

  /**
   * The data of the event with the record in it: its header as this host holds it, and its body when that is at
   * most `most` bytes. The plain event when the host does not hold the header (it is not announced then).
   */
  carried(storage: Storage, most: number): string {
    if (this.full?.most === most) return this.full.text;
    const h = this.header;
    const store = storage.existing(h.by);
    const rec = store?.headerBytes(this.cid);
    let text = this.plain();
    if (store && rec && this.cid.matches(rec)) {
      const out: Record<string, string> = { ...this.fields(), rec: base64urlEncode(rec) };
      const body = h.body === null ? undefined : store.getBody(h.body);
      if (body && body.length <= most) out.block = base64urlEncode(body);
      text = JSON.stringify(out);
    }
    this.full = { most, text };
    return text;
  }
}

type Listener = (news: LiveNews) => void;

/** The host's stream of new records, in memory. Delivery publishes; each open zu-live answer listens. */
export class LiveBus {
  private readonly listeners = new Map<Listener, LiveFilter>();
  private readonly queue: LiveNews[] = [];

  get size(): number {
    return this.listeners.size;
  }

  listen(filter: LiveFilter, listener: Listener): () => void {
    this.listeners.set(listener, filter);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Called once for each record that newly reaches the host. The events go out once the step that kept the record
   * is over (a microtask later): a delivery keeps a record's body right after its header, so a carried event finds
   * it.
   */
  publish(cid: Cid, h: Header): void {
    this.queue.push(new LiveNews(cid, h));
    if (this.queue.length === 1) queueMicrotask(() => this.flush());
  }

  private flush(): void {
    for (const news of this.queue.splice(0)) {
      const h = news.header;
      for (const [listener, f] of this.listeners) {
        if (f.by !== undefined && f.by !== h.by) continue;
        if (f.to !== undefined && f.to !== h.to) continue;
        if (f.type !== undefined && (f.type.endsWith("/*") ? !h.type.startsWith(f.type.slice(0, -1)) : f.type !== h.type)) continue;
        listener(news);
      }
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

export interface LiveOptions {
  /** The largest body, in bytes, that an event carries for software that asks; 0 carries headers only. Default 4 KiB. */
  liveCarryBytes?: number;
}

export const live: Endpoint<Pick<HandlerOptions, "live" | "liveHeartbeatMs" | "liveCarryBytes" | "storage">> = {
  path: "zu-live",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const bus = opts.live;
    if (!bus) throw new BadRequest("this host does not offer zu-live");
    const filter = parseLiveFilter(new URL(req.url).searchParams);
    const storage = asksToCarry(req.headers.get("accept")) ? opts.storage : undefined;
    const most = opts.liveCarryBytes ?? 4096;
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
        const unlisten = bus.listen(filter, (news) => send(`data: ${storage ? news.carried(storage, most) : news.plain()}\n\n`));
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

import { asksToCarry, base64urlEncode, type Cid, type Header, isDid, isHeldBack, isType } from "@pol/zu";
import { gatePrivateStream, isPrivateType } from "./auth.ts";
import { BadRequest } from "./deliver.ts";
import { CORS, type Endpoint, type HandlerOptions } from "./respond.ts";
import type { Storage } from "./storage.ts";

const LIVE_REPLAY_LIMIT = 500;
const NON_NEG_INTEGER = /^(0|[1-9][0-9]*)$/;

export interface LiveFilter {
  by?: string;
  to?: string;
  /** A type, or a class with a star such as `ev/*`. */
  type?: string;
  /** Optional `heads` `rowid` watermark after which missed records are replayed on open. */
  after?: number;
  /** Whether private `me/*` records are visible to an authenticated owner stream. */
  includePrivate?: boolean;
}

function matchesLiveFilter(f: LiveFilter, h: Header): boolean {
  if (!f.includePrivate && h.type.startsWith("me/")) return false;
  if (f.by !== undefined && f.by !== h.by) return false;
  if (f.to !== undefined && f.to !== h.to) return false;
  if (f.type !== undefined && (f.type.endsWith("/*") ? !h.type.startsWith(f.type.slice(0, -1)) : f.type !== h.type)) return false;
  return true;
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
type CellListener = (event: { readonly by: string; readonly slot: string; readonly seq: number }) => void;

/** The host's stream of new records and cell updates, in memory. Delivery publishes; each open zu-live answer listens. */
export class LiveBus {
  private readonly listeners = new Map<Listener, LiveFilter>();
  private readonly cellListeners = new Map<CellListener, LiveFilter>();
  private readonly queue: LiveNews[] = [];

  get size(): number {
    return this.listeners.size;
  }

  listen(filter: LiveFilter, listener: Listener, onCell?: CellListener): () => void {
    this.listeners.set(listener, filter);
    if (onCell) this.cellListeners.set(onCell, filter);
    return () => {
      this.listeners.delete(listener);
      if (onCell) this.cellListeners.delete(onCell);
    };
  }

  /** Publishes a non-log state cell change hint to authenticated private streams watching `by`. */
  publishCell(by: string, slot: string, seq: number): void {
    queueMicrotask(() => {
      for (const [listener, f] of this.cellListeners) {
        if (!f.includePrivate || f.by !== by) continue;
        listener({ by, slot, seq });
      }
    });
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
        if (!matchesLiveFilter(f, h)) continue;
        listener(news);
      }
    }
  }
}

const CLASS_STAR = /^[a-z][a-z0-9-]{0,31}\/\*$/;

export function parseLiveFilter(params: URLSearchParams): LiveFilter {
  const f: LiveFilter = {};
  for (const name of params.keys()) {
    if (name !== "by" && name !== "to" && name !== "type" && name !== "after") {
      throw new BadRequest(`zu-live takes by, to, type and after, not ${name}`);
    }
    if (params.getAll(name).length > 1) throw new BadRequest(`${name} given more than once`);
  }
  const by = params.get("by");
  const to = params.get("to");
  const type = params.get("type");
  const after = params.get("after");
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
  if (after !== null) {
    if (!NON_NEG_INTEGER.test(after)) throw new BadRequest("after must be a non-negative integer");
    const parsed = Number(after);
    if (!Number.isSafeInteger(parsed) || parsed < 0) throw new BadRequest("after is out of range");
    f.after = parsed;
  }
  if (f.by === undefined && f.to === undefined && f.type === undefined) throw new BadRequest("give by, to or type");
  return f;
}

export interface LiveOptions {
  /** The largest body, in bytes, that an event carries for software that asks; 0 carries headers only. Default 4 KiB. */
  liveCarryBytes?: number;
}

export const live: Endpoint<
  Pick<HandlerOptions, "live" | "liveHeartbeatMs" | "liveCarryBytes" | "storage" | "keys" | "nonces" | "origins" | "dev">
> = {
  path: "zu-live",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const bus = opts.live;
    if (!bus) throw new BadRequest("this host does not offer zu-live");
    const rawFilter = parseLiveFilter(new URL(req.url).searchParams);
    const gated = await gatePrivateStream(req, rawFilter, opts);
    const filter: LiveFilter = gated.includePrivate ? { ...rawFilter, includePrivate: true } : rawFilter;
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
        const unlisten = bus.listen(
          filter,
          (news) => {
            const line = `data: ${storage ? news.carried(storage, most) : news.plain()}\n\n`;
            if (isPrivateType(news.header.type)) {
              if (!opts.keys || !gated.pub) {
                stop();
                return;
              }
              void Promise.resolve(opts.keys.isCurrentKey(news.header.by, gated.pub))
                .then((ok) => {
                  if (ok) send(line);
                  else stop();
                })
                .catch(() => stop());
              return;
            }
            send(line);
          },
          filter.includePrivate
            ? (cellEvent) => {
                if (!opts.keys || !gated.pub) {
                  stop();
                  return;
                }
                const line = `event: cell\ndata: ${JSON.stringify(cellEvent)}\n\n`;
                void Promise.resolve(opts.keys.isCurrentKey(cellEvent.by, gated.pub))
                  .then((ok) => {
                    if (ok) send(line);
                    else stop();
                  })
                  .catch(() => stop());
              }
            : undefined,
        );
        const beat = setInterval(() => send(":\n\n"), opts.liveHeartbeatMs ?? 15_000);
        let closed = false;
        stop = () => {
          if (closed) return;
          closed = true;
          clearInterval(beat);
          unlisten();
          try {
            controller.close();
          } catch {}
        };
        req.signal.addEventListener("abort", () => stop());
        send(":\n\n");
        if (filter.after !== undefined && opts.storage) {
          const last = opts.storage.catalog.lastAdded();
          if (filter.after < last && last - filter.after <= LIVE_REPLAY_LIMIT) {
            const nowMs = opts.storage.now();
            for (const entry of opts.storage.catalog.addedRecordsAfter(filter.after, LIVE_REPLAY_LIMIT)) {
              if (isHeldBack(entry.header.at, nowMs)) continue;
              if (!matchesLiveFilter(filter, entry.header)) continue;
              const news = new LiveNews(entry.cid, entry.header);
              send(`id: ${entry.row}\ndata: ${storage ? news.carried(storage, most) : news.plain()}\n\n`);
            }
          }
        }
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

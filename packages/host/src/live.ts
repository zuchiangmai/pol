import { randomBytes } from "node:crypto";
import { type Live, readLive } from "@pol/boot/config";
import { asksToCarry, base64urlEncode, type Cid, type Header, isDid, isHeldBack, isType } from "@pol/zu";
import { gatePrivateStream, isPrivateType } from "./auth.ts";
import { BadRequest } from "./deliver.ts";
import { CORS, type Endpoint, type HandlerOptions } from "./respond.ts";
import type { Storage } from "./storage.ts";

const LIVE_REPLAY_LIMIT = 500;
export const LIVE_RING_LIMIT = 2_048;
const NON_NEG_INTEGER = /^(0|[1-9][0-9]*)$/;
const LIVE_CURSOR = /^([a-f0-9]{16}):(0|[1-9][0-9]*)$/;

export interface LiveCursor {
  readonly epoch: string;
  readonly seq: number;
}

export interface LiveFilter {
  by?: string;
  to?: string;
  type?: string;
  after?: number;
  cursor?: LiveCursor;
  includePrivate?: boolean;
}

function matchesLiveFilter(f: LiveFilter, h: Header): boolean {
  if (!f.includePrivate && h.type.startsWith("me/")) return false;
  if (f.by !== undefined && f.by !== h.by) return false;
  if (f.to !== undefined && f.to !== h.to) return false;
  if (f.type !== undefined && (f.type.endsWith("/*") ? !h.type.startsWith(f.type.slice(0, -1)) : f.type !== h.type)) return false;
  return true;
}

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

  plain(): string {
    this.named ??= JSON.stringify(this.fields());
    return this.named;
  }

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

type Listener = (news: LiveNews, cursor: string, seq: number) => void;

export interface LiveSnapshot {
  readonly epoch: string;
  readonly seq: number;
  readonly entries?: readonly { readonly seq: number; readonly news: LiveNews }[];
}

/** The host's stream of new records, in memory. Delivery publishes; each open zu-live answer listens. */
export class LiveBus {
  readonly epoch: string = randomBytes(8).toString("hex");
  private seq = 0;
  private readonly ring: { readonly seq: number; readonly news: LiveNews }[] = [];
  private readonly listeners = new Map<Listener, LiveFilter>();
  private readonly queue: LiveNews[] = [];

  get size(): number {
    return this.listeners.size;
  }

  get currentSeq(): number {
    return this.seq;
  }

  snapshot(afterSeq?: number): LiveSnapshot {
    const seq = this.seq;
    if (afterSeq === undefined) return { epoch: this.epoch, seq };
    if (afterSeq === seq) return { epoch: this.epoch, seq, entries: [] };
    const first = this.ring[0];
    if (afterSeq >= 0 && afterSeq < seq && first !== undefined && first.seq <= afterSeq + 1) {
      return { epoch: this.epoch, seq, entries: this.ring.slice(afterSeq + 1 - first.seq) };
    }
    return { epoch: this.epoch, seq };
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
      const seq = ++this.seq;
      this.ring.push({ seq, news });
      if (this.ring.length > LIVE_RING_LIMIT) this.ring.shift();
      const cursor = `${this.epoch}:${seq}`;
      const h = news.header;
      for (const [listener, f] of this.listeners) {
        if (!matchesLiveFilter(f, h)) continue;
        listener(news, cursor, seq);
      }
    }
  }
}

const CLASS_STAR = /^[a-z][a-z0-9-]{0,31}\/\*$/;

export function parseLiveFilter(params: URLSearchParams, lastEventId?: string | null): LiveFilter {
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
    if (NON_NEG_INTEGER.test(after)) {
      const parsed = Number(after);
      if (!Number.isSafeInteger(parsed) || parsed < 0) throw new BadRequest("after is out of range");
      f.after = parsed;
    } else {
      const match = LIVE_CURSOR.exec(after);
      if (!match) throw new BadRequest("after must be a non-negative integer or live cursor");
      const seq = Number(match[2]);
      if (!Number.isSafeInteger(seq) || seq < 0) throw new BadRequest("after is out of range");
      f.cursor = { epoch: match[1] as string, seq };
    }
  } else if (lastEventId !== undefined && lastEventId !== null) {
    const trimmed = lastEventId.trim();
    if (trimmed !== "") {
      const match = LIVE_CURSOR.exec(trimmed);
      if (match) {
        const seq = Number(match[2]);
        f.cursor = Number.isSafeInteger(seq) && seq >= 0 ? { epoch: match[1] as string, seq } : { epoch: "", seq: 0 };
      } else if (NON_NEG_INTEGER.test(trimmed)) {
        const parsed = Number(trimmed);
        if (Number.isSafeInteger(parsed) && parsed >= 0) f.after = parsed;
        else f.cursor = { epoch: "", seq: 0 };
      } else {
        f.cursor = { epoch: "", seq: 0 };
      }
    }
  }
  if (f.by === undefined && f.to === undefined && f.type === undefined) throw new BadRequest("give by, to or type");
  return f;
}

export interface LiveOptions {
  liveCarryBytes?: Live<number>;
}

export const live: Endpoint<
  Pick<HandlerOptions, "live" | "liveHeartbeatMs" | "liveCarryBytes" | "storage" | "keys" | "nonces" | "origins" | "dev">
> = {
  path: "zu-live",
  methods: ["GET"],
  async handle(req, _rest, opts) {
    const bus = opts.live;
    if (!bus) throw new BadRequest("this host does not offer zu-live");
    const rawFilter = parseLiveFilter(new URL(req.url).searchParams, req.headers.get("last-event-id"));
    const gated = await gatePrivateStream(req, rawFilter, opts);
    const filter: LiveFilter = gated.includePrivate ? { ...rawFilter, includePrivate: true } : rawFilter;
    const storage = asksToCarry(req.headers.get("accept")) ? opts.storage : undefined;
    const carryLimit = (): number => (opts.liveCarryBytes === undefined ? 4096 : readLive(opts.liveCarryBytes));
    const encoder = new TextEncoder();
    let stop = (): void => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let chain: Promise<void> | undefined;
        const send = (text: string): void => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(text));
          } catch {
            stop();
          }
        };
        const formatEvent = (news: LiveNews, idText: string): string =>
          `id: ${idText}\ndata: ${storage ? news.carried(storage, carryLimit()) : news.plain()}\n\n`;
        const checkAllowed = (news: LiveNews): boolean | Promise<boolean> => {
          if (!isPrivateType(news.header.type)) return true;
          if (!opts.keys || !gated.pub) return false;
          return opts.keys.isCurrentKey(news.header.by, gated.pub);
        };
        const emitChecked = (news: LiveNews, idText: string): void => {
          if (closed) return;
          const step = (): void | Promise<void> => {
            if (closed) return;
            let allowed: boolean | Promise<boolean>;
            try {
              allowed = checkAllowed(news);
            } catch {
              stop();
              return;
            }
            if (typeof allowed === "boolean") {
              if (allowed) send(formatEvent(news, idText));
              else stop();
              return;
            }
            return allowed.then(
              (ok) => {
                if (closed) return;
                if (ok) send(formatEvent(news, idText));
                else stop();
              },
              () => stop(),
            );
          };
          if (chain) {
            const p: Promise<void> = chain.then(step).finally(() => {
              if (chain === p) chain = undefined;
            });
            chain = p;
            return;
          }
          const pending = step();
          if (pending) {
            const p: Promise<void> = pending.finally(() => {
              if (chain === p) chain = undefined;
            });
            chain = p;
          }
        };
        const enqueueRaw = (text: string): void => {
          if (closed) return;
          if (chain) {
            const p: Promise<void> = chain
              .then(() => {
                if (!closed) send(text);
              })
              .finally(() => {
                if (chain === p) chain = undefined;
              });
            chain = p;
            return;
          }
          send(text);
        };
        const reqCursor = filter.cursor;
        const snap = reqCursor !== undefined && reqCursor.epoch === bus.epoch ? bus.snapshot(reqCursor.seq) : bus.snapshot();
        const snapshotSeq = snap.seq;
        const unlisten = bus.listen(filter, (news, cursor, seq) => {
          if (seq <= snapshotSeq) return;
          emitChecked(news, cursor);
        });
        const beat = setInterval(() => enqueueRaw(":\n\n"), opts.liveHeartbeatMs ?? 15_000);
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
        if (reqCursor !== undefined) {
          if (snap.entries !== undefined) {
            for (const entry of snap.entries) {
              if (!matchesLiveFilter(filter, entry.news.header)) continue;
              emitChecked(entry.news, `${bus.epoch}:${entry.seq}`);
            }
            enqueueRaw(`: pol-live ${bus.epoch}:${snapshotSeq} caught_up\n\n:\n\n`);
          } else {
            enqueueRaw(`: pol-live ${bus.epoch}:${snapshotSeq} reset\n\n:\n\n`);
          }
        } else {
          enqueueRaw(`: pol-live ${bus.epoch}:${snapshotSeq} ready\n\n:\n\n`);
          if (filter.after !== undefined && opts.storage) {
            const last = opts.storage.catalog.lastAdded();
            if (filter.after < last && last - filter.after <= LIVE_REPLAY_LIMIT) {
              const nowMs = opts.storage.now();
              for (const entry of opts.storage.catalog.addedRecordsAfter(filter.after, LIVE_REPLAY_LIMIT)) {
                if (isHeldBack(entry.header.at, nowMs)) continue;
                if (!matchesLiveFilter(filter, entry.header)) continue;
                const news = new LiveNews(entry.cid, entry.header);
                emitChecked(news, String(entry.row));
              }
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

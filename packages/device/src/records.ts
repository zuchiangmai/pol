// The device's reading and writing of records, `ctx.store` (ARCHITECTURE.md
// "内核": device-store). For now it keeps no copy: reads ask the
// city's host (zu-recs) and check every record and body here: the host's word
// does not count (specs/query.md). Writes are signed through ctx.keys as the
// calling app, so the app's own grant decides (zumind 0132), then delivered.
// The body goes with the record to ctx.keys, which shows the person what it
// says when the type is one that asks them (zumind 0137).

import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import { bodyCid, bodyMatches, type Cid, DidResolver, decode, encode, type Header, recordCid, type ValueMap, verifyRecord } from "@pol/zu";
import { type Context, Service } from "cordis";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    store: RecordClient;
  }
  interface Events {
    /** A record event (ARCHITECTURE.md "事件"): a record this device wrote reached the host. */
    "store/written"(header: Header): void;
  }
}

export interface RecordsConfig {
  /** The origin of the city's host. */
  readonly origin: string;
  /** The did:zu directory, for checking signatures. */
  readonly directory: string;
  readonly dev: boolean;
}

export interface RecordQuery {
  readonly by?: string;
  readonly to?: string;
  /** A type, or a class such as `app/*`. */
  readonly type?: string;
  readonly key?: string;
  /** Records replaced or removed too, not only what each path refers to now. */
  readonly all?: boolean;
}

/** A record as read: its header, checked, and its body when the host gave one that matches. */
export interface HeldRecord {
  readonly cid: Cid;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

export interface WriteInput {
  readonly type: string;
  readonly key: string;
  readonly body: ValueMap;
  readonly to?: string;
  readonly prev?: readonly Cid[];
  /** Defaults to now. A city's governance records need the host's clock (specs/city.md). */
  readonly at?: number;
}

export class RecordError extends Error {
  override name = "RecordError";
  /** The host's word for the record, such as "stale" or "deny". */
  readonly word: string;
  constructor(word: string, text: string) {
    super(text);
    this.word = word;
  }
}

/** At most this many pages of one query; a city's governance chain and its workshop fit well within. */
const MAX_PAGES = 50;

export class RecordClient extends Service implements AppFacing {
  static readonly about = { title: "记录", summary: "读写城里的记录，逐条核对签名", version: VERSION };

  static readonly Config = fields<RecordsConfig>({
    origin: field.string(),
    directory: field.string("https://plc.zuzalu.ink"),
    dev: field.boolean(false),
  });

  readonly [appSurface] = ["query", "write", "remove", "verify"];
  private readonly origin: string;
  private readonly dev: boolean;
  private readonly resolver: DidResolver;

  constructor(ctx: Context, config: RecordsConfig) {
    super(ctx, "store");
    this.origin = config.origin;
    this.dev = config.dev;
    this.resolver = new DidResolver({ directory: config.directory, dev: config.dev, refreshMs: 0 });
  }

  /** The records that answer a query, checked; those that do not check are left out. */
  async query(q: RecordQuery): Promise<HeldRecord[]> {
    const out: HeldRecord[] = [];
    let from: string | undefined;
    for (let page = 0; page < MAX_PAGES; page++) {
      const url = new URL("/.well-known/zu-recs", this.origin);
      for (const name of ["by", "to", "type", "key"] as const) {
        const value = q[name];
        if (value !== undefined) url.searchParams.set(name, value);
      }
      if (q.all) url.searchParams.set("all", "");
      if (from !== undefined) url.searchParams.set("from", from);
      const res = await fetch(url);
      if (!res.ok) throw new RecordError("busy", `the host answered ${res.status} to ${url.pathname}${url.search}`);
      const answer = decode(new Uint8Array(await res.arrayBuffer())) as {
        recs: Header[];
        blocks?: Record<string, ValueMap>;
        next?: string;
      };
      for (const header of answer.recs) {
        const held = await this.check(header, answer.blocks ?? {});
        if (held) out.push(held);
      }
      if (answer.next === undefined) return out;
      from = answer.next;
    }
    return out;
  }

  /** Signs a record as the calling app, with its grant, and delivers it to the host. */
  async write(input: WriteInput): Promise<Header> {
    // `this.ctx` is the caller's context: its keys service checks the caller's own grant.
    const keys = this.ctx.get("keys");
    const by = keys?.did();
    if (!keys || by === undefined) throw new RecordError("deny", "no identity is unlocked on this device");
    const header = await keys.sign(
      {
        by,
        type: input.type,
        key: input.key,
        at: input.at ?? Date.now(),
        body: bodyCid(input.body),
        ...(input.to === undefined ? {} : { to: input.to }),
        ...(input.prev === undefined ? {} : { prev: [...input.prev] }),
      },
      input.body,
    );
    await this.deliver(header, { [bodyCid(input.body).toString()]: input.body });
    return header;
  }

  /** Hands a signed record and its body to the host; throws the host's word when it does not keep it. */
  private async deliver(header: Header, blocks: Record<string, ValueMap>): Promise<void> {
    const res = await fetch(new URL("/.well-known/zu-recs", this.origin), {
      method: "POST",
      headers: { "content-type": "application/cbor" },
      body: encode({ recs: [header], blocks }).slice(),
    });
    if (!res.ok) throw new RecordError("busy", `the host answered ${res.status}`);
    const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
    const word = stat[recordCid(header).toString()] ?? "bad";
    if (word !== "ok") throw new RecordError(word, `the host did not keep the ${header.type} record: ${word}`);
    this.ctx.emit("store/written", header);
  }

  /** Removes the person's own record at a path: signs a header with no body (specs/record.md), as the calling app. */
  async remove(input: Pick<WriteInput, "type" | "key" | "to" | "at">): Promise<Header> {
    const keys = this.ctx.get("keys");
    const by = keys?.did();
    if (!keys || by === undefined) throw new RecordError("deny", "no identity is unlocked on this device");
    const header = await keys.sign({
      by,
      type: input.type,
      key: input.key,
      at: input.at ?? Date.now(),
      body: null,
      ...(input.to === undefined ? {} : { to: input.to }),
    });
    await this.deliver(header, {});
    return header;
  }

  /** Checks a header as anyone would: its signature against the signer's DID document. */
  async verify(header: Header): Promise<boolean> {
    const verdict = await verifyRecord(header, { isKeyOf: (by, pub, at) => this.resolver.isKeyOf(by, pub, at), dev: this.dev });
    return verdict.ok;
  }

  private async check(header: Header, blocks: Record<string, ValueMap>): Promise<HeldRecord | undefined> {
    if (!(await this.verify(header))) return undefined;
    const raw = header.body === null ? undefined : blocks[header.body.toString()];
    const body = raw !== undefined && bodyMatches(header, encode(raw)) ? raw : undefined;
    return { cid: recordCid(header), header, body };
  }
}

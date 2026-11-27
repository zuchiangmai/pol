// garden on the host: each resident's own space in the city this host runs.
//
// Names. Anyone takes a name by signing a garden/name record to the city
// (key: the name, body {}), a visitor as well as a resident, so a new
// identity is readable from its first moment (zumind 0161); removing it gives
// the name back. The host decides
// in `records/check`, in the order records reach it: a name is free, or it is
// the signer's already. One name per person: taking another lets the first
// go. The table is this host's word for who a name is, as its handle table is
// (specs/map.md); with `domain` set, the name is also issued as the handle
// <name>.<domain>.
//
// Space. Each person's records are in their own folder (zumind 0098). What a
// person keeps is counted there, and a record from someone over their quota
// is refused with "full". A resident has `quota`; everyone else, someone new
// or someone who left, has the smaller `guestQuota` (zumind 0140). A removal
// is always taken: it is how space comes back. Files (blobs/) are kept once
// per CID for the whole host and are not counted yet.
//
// Names from V0.2. The city's reading of V0.2 (packages/upgrade: entries the
// city signs, each of the type of the record it stands for, garden/name and
// site/index, its v02 naming the author; zumind 0165) holds each V0.2
// resident's name for them: until
// they upgrade, the name leads to their stand-in did:v02:<id>, whose site the
// city keeps; once the city says which DID continues them (v02/link), to that
// DID, whether or not their own garden/name has reached the host yet. Nobody
// else can take such a name. A name someone took in V0.3 before the reading
// was signed stays theirs. V0.2 gave someone with no name the address /@ and
// the first 16 hex digits of their identity (KEEP/sites/<id16>); that address
// leads to them in the same way, and is likewise theirs alone.
//
// Uploaded sites. A site/index of kind static lists a site's files by path,
// each with its blob; the host serves them under /site/<name>/, every answer
// sandboxed (no origin of its own: no storage, no cookies, nothing of the
// page that frames it), as V0.2 served them.
//
//   GET /.well-known/pol-garden/name/<name>   the DID that holds the name
//   GET /.well-known/pol-garden/of/<did>      { name, used, quota, resident }
//   GET /.well-known/pol-garden/site/<name>/<path>   a file of the uploaded site of the name's holder

import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { field, fields } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import type { PersonStore } from "@pol/host";
import { Cid, decode, type Header, isDid } from "@pol/zu";
import type { Context } from "cordis";

export const name = "garden";
export const inject = ["http", "records", "cities", "did"];

export const NAME_TYPE = "garden/name";
/** A name: 2 to 32 of a-z, 0-9 and "-", starting and ending with a letter or a digit, so it is one label of a handle. */
export const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
/** An uploaded site's list of files (market/garden records.ts). */
const SITE_TYPE = "site/index";
/**
 * The city's readings of V0.2 that this host reads, by the type each stands for, and its word on who continues whom
 * (packages/app-kit kinds/v02.ts). A reading's body names the type its own type stands for; one that names another
 * is not read.
 */
const LINK_TYPE = "v02/link";
const STAND_IN = "did:v02:";
const V02_ID = /^[0-9a-f]{64}$/;
/** V0.2's address of a person with no name: the first 16 hex digits of their identity. */
const V02_SHORT = /^[0-9a-f]{16}$/;
/** What every file of an uploaded site is answered with: a sandbox with no origin of its own (V0.2 server/sites.py). */
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

function bodyOf(store: PersonStore, header: Header): Record<string, unknown> | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return isMap(value) ? value : undefined;
}

/** Names that would be taken for the city itself. */
const RESERVED: ReadonlySet<string> = new Set(["admin", "city", "pol", "polis", "root", "www", "zu"]);

export interface Config {
  /** Bytes of records a resident may keep on this host. */
  readonly quota: number;
  /** Bytes of records someone who is not a resident may keep on this host. */
  readonly guestQuota: number;
  /** The host's own domain; with it a name is also the handle <name>.<domain>. Empty: names only. */
  readonly domain: string;
}

export const Config = fields<Config>({
  quota: field.integer(0, 1_000_000_000_000, 200_000_000),
  guestQuota: field.integer(0, 1_000_000_000_000, 10_000_000),
  domain: field.string(""),
});

/** A person's space, as the host answers for it. */
export interface Space {
  readonly did: string;
  readonly name: string | null;
  /** The handle the name is, <name>.<domain>, when this host issues handles (specs/map.md); absent when it does not. */
  readonly handle?: string;
  readonly used: number;
  readonly quota: number;
  readonly resident: boolean;
}

/** The bytes of every file under a folder. */
function sizeOf(dir: string): number {
  if (!existsSync(dir)) return 0;
  let total = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? sizeOf(path) : statSync(path).size;
  }
  return total;
}

export function apply(ctx: Context, config: Config): void {
  const root = ctx.records.storage.root;
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, "garden.sqlite"));
  db.exec("create table if not exists names (name text primary key, did text not null unique) strict");
  ctx.effect(() => () => db.close(), "garden names");

  const city = (): string | undefined => ctx.cities.city();
  const storage = ctx.records.storage;

  // ---- what the city keeps from V0.2: names held for their V0.2 owners, their sites, who continues whom
  interface Reading {
    /** name → the V0.2 identity it is held for */
    readonly names: Map<string, string>;
    /** V0.2 identity → the DID the city says continues it */
    readonly links: Map<string, string>;
    /** DID → the V0.2 identity it continues */
    readonly olds: Map<string, string>;
    /** V0.2 identity → the newest site/index the city keeps for it */
    readonly sites: Map<string, Record<string, unknown>>;
    /** V0.2's short address (the identity's first 16 hex digits) → the V0.2 identity; null when two identities share it */
    readonly shorts: Map<string, string | null>;
  }
  let reading: Reading | undefined;
  const read = (): Reading => {
    if (reading) return reading;
    const out: Reading = { names: new Map(), links: new Map(), olds: new Map(), sites: new Map(), shorts: new Map() };
    const c = city();
    const store = c === undefined ? undefined : storage.existing(c);
    if (c !== undefined && store) {
      const linkAt = new Map<string, number>();
      for (const { header } of store.select({ type: LINK_TYPE })) {
        if (header.by !== c || header.to !== c || !V02_ID.test(header.key)) continue;
        const b = bodyOf(store, header);
        if (!b || b.id !== header.key || typeof b.did !== "string" || !isDid(b.did) || b.did.startsWith(STAND_IN)) continue;
        const at = Number(header.at);
        if ((linkAt.get(header.key) ?? -1) >= at) continue;
        linkAt.set(header.key, at);
        out.links.set(header.key, b.did);
      }
      for (const [old, did] of out.links) if (!out.olds.has(did)) out.olds.set(did, old);
      const siteAt = new Map<string, number>();
      for (const type of [NAME_TYPE, SITE_TYPE]) {
        for (const { header } of store.select({ type })) {
          if (header.by !== c || header.to !== c) continue;
          const b = bodyOf(store, header);
          const v02 = b?.v02;
          if (!b || !isMap(v02) || typeof v02.by !== "string" || !V02_ID.test(v02.by)) continue;
          const author = v02.by;
          if (type === NAME_TYPE) {
            if (typeof v02.key === "string" && NAME.test(v02.key) && !RESERVED.has(v02.key)) out.names.set(v02.key, author);
          } else if (v02.key === "site") {
            const at = typeof v02.at === "number" ? v02.at : 0;
            if ((siteAt.get(author) ?? -1) >= at) continue;
            siteAt.set(author, at);
            out.sites.set(author, b);
          }
        }
      }
      for (const old of new Set([...out.names.values(), ...out.sites.keys(), ...out.links.keys()])) {
        const short = old.slice(0, 16);
        out.shorts.set(short, out.shorts.has(short) && out.shorts.get(short) !== old ? null : old);
      }
    }
    reading = out;
    return out;
  };
  /** The V0.2 identity a name stands for: the name V0.2 gave it, or V0.2's short address of it. */
  const v02Of = (n: string): string | undefined =>
    read().names.get(n) ?? (V02_SHORT.test(n) ? (read().shorts.get(n) ?? undefined) : undefined);
  const oldIdOf = (did: string): string | undefined => {
    const id = did.startsWith(STAND_IN) ? did.slice(STAND_IN.length) : undefined;
    return id !== undefined && V02_ID.test(id) ? id : read().olds.get(did);
  };
  /** Who a V0.2 identity is now: the DID the city says continues it, or its stand-in. */
  const nowOf = (old: string): string => read().links.get(old) ?? `${STAND_IN}${old}`;

  const taken = (n: string): string | undefined => {
    const row = db.prepare("select did from names where name = ?").get(n);
    return row ? String(row.did) : undefined;
  };
  const holder = (n: string): string | undefined => {
    const had = taken(n);
    if (had !== undefined) return had;
    const old = v02Of(n);
    return old === undefined ? undefined : nowOf(old);
  };
  const nameOf = (did: string): string | undefined => {
    const row = db.prepare("select name from names where did = ?").get(did);
    if (row) return String(row.name);
    const old = oldIdOf(did);
    if (old === undefined) return undefined;
    for (const [n, o] of read().names) if (o === old && taken(n) === undefined) return n;
    return undefined;
  };
  const handle = (n: string): string | undefined => (config.domain === "" ? undefined : `${n}.${config.domain}`);
  const release = (n: string): void => {
    db.prepare("delete from names where name = ?").run(n);
    const h = handle(n);
    if (h) ctx.did.handles.remove(h);
  };

  const resident = (did: string): boolean => {
    const c = city();
    return c !== undefined && ctx.cities.state(c).residents.has(did);
  };
  const used = (did: string): number => sizeOf(ctx.records.personDir(did));
  const quotaOf = (did: string): number => (resident(did) ? config.quota : config.guestQuota);

  // Decided here, in the step that keeps the record: what the page shows is not what holds.
  ctx.on("records/check", (header) => {
    if (header.body === null) return undefined;
    // The city's own records are the host's to keep, whatever their size.
    if (header.by === city()) return undefined;
    if (used(header.by) > quotaOf(header.by)) return "full";
    if (header.type !== NAME_TYPE) return undefined;
    if (header.to !== city()) return "deny";
    if (!NAME.test(header.key) || RESERVED.has(header.key)) return "bad";
    const held = holder(header.key);
    // The name (or the short address) V0.2 gave this person is theirs to sign as soon as the city knows them, admitted yet or not.
    const theirs = v02Of(header.key);
    if (taken(header.key) === undefined && theirs !== undefined && nowOf(theirs) === header.by) return undefined;
    // Anyone may take a free name, a visitor as well as a resident (zumind 0161); a V0.2 name stays its owner's.
    return held === undefined || held === header.by ? undefined : "deny";
  });

  ctx.on("records/kept", (header) => {
    if ((header.type === NAME_TYPE || header.type === SITE_TYPE || header.type === LINK_TYPE) && header.by === city()) reading = undefined;
    // A name's key is the name; the city's readings of V0.2's names have keys that are none (asKey) and hold nothing.
    if (header.type !== NAME_TYPE || header.to !== city() || !NAME.test(header.key)) return;
    if (header.body === null) {
      if (taken(header.key) === header.by) release(header.key);
      return;
    }
    const row = db.prepare("select name from names where did = ?").get(header.by);
    const before = row ? String(row.name) : undefined;
    if (before !== undefined && before !== header.key) release(before);
    db.prepare("insert into names (name, did) values (?, ?) on conflict (name) do update set did = excluded.did").run(
      header.key,
      header.by,
    );
    const h = handle(header.key);
    if (h) ctx.did.handles.set(h, header.by);
  });

  /** The newest site/index of a DID in the city: its own, or the one the city keeps from V0.2 for whom it continues. */
  const indexOf = (did: string): Record<string, unknown> | undefined => {
    const c = city();
    if (c === undefined) return undefined;
    if (!did.startsWith(STAND_IN)) {
      const store = storage.existing(did);
      const own = store?.atPath("site/index", "site").find((r) => r.header.to === c && r.header.by === did);
      if (store && own) return bodyOf(store, own.header) ?? {};
    }
    const old = oldIdOf(did);
    return old === undefined ? undefined : read().sites.get(old);
  };

  /** A file of an uploaded site: "" and a folder are its index.html; a page not there is the site's 404.html. */
  const site = async ([name = "", ...path]: string[]): Promise<Response> => {
    const did = holder(name.toLowerCase());
    const index = did === undefined ? undefined : indexOf(did);
    if (index?.kind !== "static" || index.off === true || !isMap(index.files)) return problem(404, "no uploaded site here");
    const files = index.files;
    const want = `/${path.join("/")}`;
    const tries = want.endsWith("/") ? [`${want}index.html`] : [want, `${want}.html`, `${want}/index.html`];
    let at = tries.find((p) => isMap(files[p]));
    let status = 200;
    if (at === undefined && isMap(files["/404.html"])) {
      at = "/404.html";
      status = 404;
    }
    const file = at === undefined ? undefined : (files[at] as Record<string, unknown>);
    const ref = isMap(file?.blob) ? file.blob.ref : undefined;
    const cid = ref instanceof Cid ? ref : typeof file?.hash === "string" && file.hash.startsWith("b") ? Cid.parse(file.hash) : undefined;
    const held = cid === undefined ? undefined : await ctx.records.openBlob(cid);
    // No file, no CID, so nothing was opened.
    if (!file || !held) return problem(404, "no such file in this site");
    // Streamed from the open file, which closes when the answer ends or the visitor goes; the open handle keeps the
    // bytes readable even if the blob is discarded meanwhile.
    const body = Readable.toWeb(held.file.createReadStream({ start: 0 })) as ReadableStream<Uint8Array>;
    return new Response(body, {
      status,
      headers: {
        "content-type": typeof file.mime === "string" && file.mime !== "" ? file.mime : "application/octet-stream",
        "content-length": String(held.size),
        "content-security-policy": SANDBOX,
        "x-content-type-options": "nosniff",
        "cache-control": "no-cache",
      },
    });
  };

  ctx.http.mount({
    path: "pol-garden/",
    methods: ["GET"],
    async handle(_req, rest) {
      const [what, arg = ""] = rest.split("/").map(decodeURIComponent);
      if (what === "name") {
        const did = holder(arg.toLowerCase());
        if (!did) return problem(404, "no one holds this name");
        return new Response(did, { status: 200, headers: { "content-type": "text/plain", ...CORS } });
      }
      if (what === "site") return site(rest.split("/").slice(1).map(decodeURIComponent));
      if (what === "of" && (isDid(arg) || oldIdOf(arg) !== undefined)) {
        const name = nameOf(arg) ?? null;
        const h = name === null ? undefined : handle(name);
        const space: Space = {
          did: arg,
          name,
          ...(h === undefined ? {} : { handle: h }),
          used: used(arg),
          quota: quotaOf(arg),
          resident: resident(arg),
        };
        return new Response(JSON.stringify(space), { status: 200, headers: { "content-type": "application/json", ...CORS } });
      }
      return problem(404, "nothing here");
    },
  });
}

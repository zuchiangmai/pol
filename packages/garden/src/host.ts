import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import {
  reservedNameOf,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  SEAT_STEP_TYPES,
  SEAT_WITHDRAW_TYPE,
  type Seat,
  type Seats,
  seatDid,
  seatKey,
  seatOfDid,
  seatPathOf,
  seatsOf,
  type V02Held,
} from "@pol/app-kit/kinds";
import { ConfigIssue, type Field, field, fields } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import type { PersonStore } from "@pol/host";
import type {} from "@pol/host/quota";
import { Cid, decode, type Header, hasRole, heldAt, INVITE_TYPE, isDid, ROLE_TYPE } from "@pol/zu";
import type { Context } from "cordis";

export const name = "garden";
export const inject = ["http", "records", "cities", "did", "quota"];

export const NAME_TYPE = "garden/name";
/** A name: 2 to 32 of a-z, 0-9 and "-", starting and ending with a letter or a digit, so it is one label of a handle. */
export const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
const SITE_TYPE = "site/index";
const LINK_TYPE = "v02/link";
const STAND_IN = "did:v02:";
const V02_ID = /^[0-9a-f]{64}$/;
const V02_SHORT = /^[0-9a-f]{16}$/;
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

function bodyOf(store: PersonStore, header: Header): Record<string, unknown> | undefined {
  if (header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return isMap(value) ? value : undefined;
}

const RESERVED: ReadonlySet<string> = new Set(["admin", "city", "pol", "polis", "root", "www", "zu"]);

export interface Config {
  /** Bytes of records a resident may keep on this host. */
  readonly quota: number;
  /** Bytes of records someone who is not a resident may keep on this host. */
  readonly guestQuota: number;
  /** The host's own domain; with it a name is also the handle <name>.<domain>. Empty: names only. */
  readonly domain: string;
  /**
   * Who may fill, assign and withdraw a reserved visa no one has taken yet: any coordinator of the city now
   * ("coordinators"), or only the coordinator who issued it ("issuer").
   */
  readonly seatEditors: "coordinators" | "issuer";
}

const seatEditors: Field<"coordinators" | "issuer"> = (value) => {
  const v = value ?? "coordinators";
  if (v !== "coordinators" && v !== "issuer") throw new ConfigIssue('must be "coordinators" or "issuer"');
  return v;
};

export const Config = fields<Config>({
  quota: field.integer(0, 1_000_000_000_000, 200_000_000),
  guestQuota: field.integer(0, 1_000_000_000_000, 10_000_000),
  domain: field.string(""),
  seatEditors,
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

export function apply(ctx: Context, config: Config): void {
  const root = ctx.records.storage.root;
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, "garden.sqlite"));
  db.exec("create table if not exists names (name text primary key, did text not null unique) strict");
  ctx.effect(() => () => db.close(), "garden names");

  const city = (): string | undefined => ctx.cities.city();
  const storage = ctx.records.storage;

  interface Reading {
    readonly names: Map<string, string>;
    readonly links: Map<string, string>;
    readonly olds: Map<string, string>;
    readonly sites: Map<string, Record<string, unknown>>;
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
  const v02Of = (n: string): string | undefined =>
    read().names.get(n) ?? (V02_SHORT.test(n) ? (read().shorts.get(n) ?? undefined) : undefined);
  const oldIdOf = (did: string): string | undefined => {
    const id = did.startsWith(STAND_IN) ? did.slice(STAND_IN.length) : undefined;
    return id !== undefined && V02_ID.test(id) ? id : read().olds.get(did);
  };
  const nowOf = (old: string): string => read().links.get(old) ?? `${STAND_IN}${old}`;

  const officeAt =
    (c: string) =>
    (did: string, at: number): boolean =>
      heldAt(ctx.cities.terms(c), did, "coordinator", at);
  const coordinatorNow = (c: string, did: string): boolean => hasRole(ctx.cities.state(c), did, "coordinator");
  const mayEdit = (c: string, s: Seat, did: string): boolean =>
    did === s.by || (config.seatEditors === "coordinators" && coordinatorNow(c, did));
  let seated: Seats | undefined;
  const seats = (): Seats => {
    if (seated) return seated;
    const c = city();
    const held: V02Held[] = [];
    if (c !== undefined) {
      for (const inv of ctx.cities.invitations(c)) {
        if (reservedNameOf(inv.header.key) === undefined) continue;
        const store = storage.existing(inv.header.by);
        held.push({ cid: inv.cid, header: inv.header, body: store && bodyOf(store, inv.header) });
      }
      for (const type of SEAT_STEP_TYPES)
        for (const store of storage.holders({ type, to: c }))
          for (const { cid, header } of store.select({ type, to: c })) held.push({ cid, header, body: bodyOf(store, header) });
    }
    seated = seatsOf(held, c ?? "", c === undefined ? undefined : officeAt(c));
    return seated;
  };

  const leftAt = (did: string): number | undefined => {
    const c = city();
    return c === undefined ? undefined : ctx.cities.state(c).left.get(did)?.at;
  };
  const before = (did: string, at: number): boolean => {
    const left = leftAt(did);
    return left !== undefined && at <= left;
  };
  const claimedAt = (did: string, n: string): number => {
    let at = Number.NEGATIVE_INFINITY;
    for (const r of storage.existing(did)?.atPath(NAME_TYPE, n) ?? []) if (r.header.to === city()) at = Math.max(at, Number(r.header.at));
    return at;
  };
  const lapsed = (did: string, n: string): boolean => before(did, claimedAt(did, n));
  const taken = (n: string): string | undefined => {
    const row = db.prepare("select did from names where name = ?").get(n);
    const did = row ? String(row.did) : undefined;
    return did === undefined || lapsed(did, n) ? undefined : did;
  };
  const tableName = (did: string): string | undefined => {
    const row = db.prepare("select name from names where did = ?").get(did);
    const n = row ? String(row.name) : undefined;
    return n === undefined || lapsed(did, n) ? undefined : n;
  };
  const reservedFor = (n: string): string | undefined => {
    const s = seats().named(n);
    if (!s) return undefined;
    if (s.claim && before(s.claim.by, s.claim.at)) return undefined;
    if (s.claim?.assigned !== undefined) return s.released ? undefined : s.claim.by;
    if (s.claim) return tableName(s.claim.by) === undefined ? s.claim.by : undefined;
    return storage.now() <= s.until ? seatDid(s.cid) : undefined;
  };
  const holder = (n: string): string | undefined => {
    const had = taken(n);
    if (had !== undefined) return had;
    const old = v02Of(n);
    if (old === undefined) return reservedFor(n);
    const did = nowOf(old);
    return leftAt(did) === undefined ? did : undefined;
  };
  const nameOf = (did: string): string | undefined => {
    const row = tableName(did);
    if (row !== undefined) return row;
    const old = oldIdOf(did);
    if (old !== undefined) {
      if (leftAt(did) !== undefined) return undefined;
      for (const [n, o] of read().names) if (o === old && taken(n) === undefined) return n;
      return undefined;
    }
    for (const s of seats().list) if (taken(s.name) === undefined && reservedFor(s.name) === did) return s.name;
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
  const used = (did: string): number => ctx.records.recordBytes(did);
  const quota = city() === undefined ? undefined : ctx.quota;
  const meter = quota?.meter({
    service: "garden",
    id: "records",
    label: "Garden storage",
    unit: "bytes",
    window: "total",
    perPerson: config.quota,
    source: {
      used: (did) => used(did),
      cityUsed: () => {
        const c = city();
        let n = 0;
        if (c !== undefined) for (const did of ctx.cities.state(c).residents) n += used(did);
        return n;
      },
      people: () => {
        const c = city();
        return c === undefined ? [] : [...ctx.cities.state(c).residents].filter((did) => used(did) > 0);
      },
      baseOf: (did) => (resident(did) ? undefined : config.guestQuota),
    },
  });
  const quotaOf = (did: string): number => meter?.limit(did) ?? (resident(did) ? config.quota : config.guestQuota);

  const seatCheck = (header: Header): "bad" | "deny" | undefined => {
    const c = city();
    if (c === undefined || header.to !== c) return undefined;
    if (header.type === INVITE_TYPE) {
      const n = reservedNameOf(header.key);
      if (n === undefined) return header.key.startsWith("seat:") ? "bad" : undefined;
      if (RESERVED.has(n)) return "bad";
      if (!hasRole(ctx.cities.state(c), header.by, "coordinator")) return "deny";
      return holder(n) === undefined ? undefined : "deny";
    }
    if (header.type === SEAT_CLAIM_TYPE) {
      const s = seats().seat(header.key);
      return s && !s.claim && Number(header.at) <= s.until ? undefined : "deny";
    }
    if (header.type === SEAT_ASSIGN_TYPE) {
      const s = seats().seat(header.key);
      return s && !s.claim && mayEdit(c, s, header.by) && coordinatorNow(c, header.by) && Number(header.at) <= s.until ? undefined : "deny";
    }
    if (header.type === SEAT_WITHDRAW_TYPE) {
      const s = seats().seat(header.key);
      return s && !s.claim && mayEdit(c, s, header.by) ? undefined : "deny";
    }
    if (header.type === SEAT_RELEASE_TYPE) {
      const s = seats().seat(header.key);
      return s?.claim?.by === header.by ? undefined : "deny";
    }
    const path = header.type.startsWith("site/") ? seatPathOf(header.key) : undefined;
    if (!path) return undefined;
    const s = seats().seat(path.seat);
    return s && mayEdit(c, s, header.by) && !s.claim && storage.now() <= s.until ? undefined : "deny";
  };

  ctx.on("records/check", (header) => {
    if (header.body === null) return undefined;
    if (header.by === city()) return undefined;
    if (used(header.by) > quotaOf(header.by)) return "full";
    if (header.type.startsWith("seat/") && header.to !== city()) return "deny";
    const seat = seatCheck(header);
    if (seat !== undefined) return seat;
    if (header.type !== NAME_TYPE) return undefined;
    if (header.to !== city()) return "deny";
    if (!NAME.test(header.key) || RESERVED.has(header.key)) return "bad";
    const held = holder(header.key);
    const theirs = v02Of(header.key);
    if (taken(header.key) === undefined && theirs !== undefined && nowOf(theirs) === header.by) return undefined;
    return held === undefined || held === header.by ? undefined : "deny";
  });

  ctx.on("records/kept", (header) => {
    if ((header.type === NAME_TYPE || header.type === SITE_TYPE || header.type === LINK_TYPE) && header.by === city()) reading = undefined;
    if ((header.type === INVITE_TYPE || header.type === ROLE_TYPE || header.type.startsWith("seat/")) && header.to === city())
      seated = undefined;
    if (header.type === ROLE_TYPE && header.to === city()) {
      const rows = db.prepare("select name, did from names").all();
      for (const row of rows) if (lapsed(String(row.did), String(row.name))) release(String(row.name));
    }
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

  const seatIndexOf = (cid: string, c: string): Record<string, unknown> | undefined => {
    const s = seats().seat(cid);
    if (!s) return undefined;
    const key = seatKey(cid, "site");
    const counts = officeAt(c);
    let best: { store: PersonStore; header: Header; cid: Cid } | undefined;
    for (const store of storage.holders({ type: SITE_TYPE, to: c, key })) {
      for (const r of store.atPath(SITE_TYPE, key)) {
        const at = Number(r.header.at);
        if (r.header.to !== c || (r.header.by !== s.by && !counts(r.header.by, at)) || (s.claim && at > s.claim.at)) continue;
        const was = best && Number(best.header.at);
        if (was === undefined || at > was || (at === was && r.cid.compare(best?.cid ?? r.cid) > 0))
          best = { store, header: r.header, cid: r.cid };
      }
    }
    return best ? (bodyOf(best.store, best.header) ?? {}) : undefined;
  };

  const indexOf = (did: string): Record<string, unknown> | undefined => {
    const c = city();
    if (c === undefined) return undefined;
    const seat = seatOfDid(did);
    if (seat !== undefined) return seatIndexOf(seat, c);
    if (!did.startsWith(STAND_IN)) {
      const store = storage.existing(did);
      const own = store?.atPath("site/index", "site").find((r) => r.header.to === c && r.header.by === did);
      if (store && own) return bodyOf(store, own.header) ?? {};
      for (const s of seats().list) {
        if (s.claim?.by !== did) continue;
        const got = seatIndexOf(s.cid, c);
        if (got) return got;
      }
    }
    const old = oldIdOf(did);
    return old === undefined ? undefined : read().sites.get(old);
  };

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
    if (!file || !held) return problem(404, "no such file in this site");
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

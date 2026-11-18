// garden on the host: each resident's own space in the city this host runs.
//
// Names. A resident takes a name by signing a garden/name record to the city
// (key: the name, body {}); removing it gives the name back. The host decides
// in `records/check`, in the order records reach it: a name is free, or it is
// the signer's already. One name per person: taking another lets the first
// go. The table is this host's word for who a name is, as its handle table is
// (specs/map.md); with `domain` set, the name is also issued as the handle
// <name>.<domain>.
//
// Space. The city keeps data for its residents only. From someone who is
// not a resident the host takes one thing, the record that asks to join
// (city/role, to this city; the city's own rules judge it); anything else is
// refused with "deny". Each resident's records are in their own folder
// (zumind 0098). What a resident keeps is counted there, and a record from
// one over their quota is refused with "full". A removal is always taken:
// it is how space comes back, and how someone who left takes theirs down. Files (blobs/) are kept once per CID for the whole host and are
// not counted yet.
//
//   GET /.well-known/pol-garden/name/<name>   the DID that holds the name
//   GET /.well-known/pol-garden/of/<did>      { name, used, quota, resident }

import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { field, fields } from "@pol/boot/config";
import { CORS, personDir, problem } from "@pol/host";
import { isDid, ROLE_TYPE } from "@pol/zu";
import type { Context } from "cordis";

export const name = "garden";
export const inject = ["http", "records", "cities", "did"];

export const NAME_TYPE = "garden/name";
/** A name: 2 to 32 of a-z, 0-9 and "-", starting and ending with a letter or a digit, so it is one label of a handle. */
export const NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;
/** Names that would be taken for the city itself. */
const RESERVED: ReadonlySet<string> = new Set(["admin", "city", "pol", "polis", "root", "www", "zu"]);

export interface Config {
  /** Bytes of records a resident may keep on this host. */
  readonly quota: number;
  /** The host's own domain; with it a name is also the handle <name>.<domain>. Empty: names only. */
  readonly domain: string;
}

export const Config = fields<Config>({
  quota: field.integer(0, 1_000_000_000_000, 200_000_000),
  domain: field.string(""),
});

/** A person's space, as the host answers for it. */
export interface Space {
  readonly did: string;
  readonly name: string | null;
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

  const holder = (n: string): string | undefined => {
    const row = db.prepare("select did from names where name = ?").get(n);
    return row ? String(row.did) : undefined;
  };
  const nameOf = (did: string): string | undefined => {
    const row = db.prepare("select name from names where did = ?").get(did);
    return row ? String(row.name) : undefined;
  };
  const handle = (n: string): string | undefined => (config.domain === "" ? undefined : `${n}.${config.domain}`);
  const release = (n: string): void => {
    db.prepare("delete from names where name = ?").run(n);
    const h = handle(n);
    if (h) ctx.did.handles.remove(h);
  };

  const city = (): string | undefined => ctx.cities.city();
  const resident = (did: string): boolean => {
    const c = city();
    return c !== undefined && ctx.cities.state(c).residents.has(did);
  };
  const used = (did: string): number => sizeOf(personDir(root, did));
  const quotaOf = (did: string): number => (resident(did) ? config.quota : 0);

  // Decided here, in the step that keeps the record: what the page shows is not what holds.
  ctx.on("records/check", (header) => {
    if (header.body === null) return undefined;
    // The city's own records are the host's to keep, whatever their size.
    if (header.by === city()) return undefined;
    // Not a resident: only the asking to join is kept.
    if (!resident(header.by)) return header.type === ROLE_TYPE && header.to === city() ? undefined : "deny";
    if (used(header.by) > config.quota) return "full";
    if (header.type !== NAME_TYPE) return undefined;
    if (header.to !== city()) return "deny";
    if (!NAME.test(header.key) || RESERVED.has(header.key)) return "bad";
    if (!resident(header.by)) return "deny";
    const held = holder(header.key);
    return held === undefined || held === header.by ? undefined : "deny";
  });

  ctx.on("records/kept", (header) => {
    if (header.type !== NAME_TYPE || header.to !== city()) return;
    if (header.body === null) {
      if (holder(header.key) === header.by) release(header.key);
      return;
    }
    const before = nameOf(header.by);
    if (before !== undefined && before !== header.key) release(before);
    db.prepare("insert into names (name, did) values (?, ?) on conflict (name) do update set did = excluded.did").run(
      header.key,
      header.by,
    );
    const h = handle(header.key);
    if (h) ctx.did.handles.set(h, header.by);
  });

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
      if (what === "of" && isDid(arg)) {
        const space: Space = { did: arg, name: nameOf(arg) ?? null, used: used(arg), quota: quotaOf(arg), resident: resident(arg) };
        return new Response(JSON.stringify(space), { status: 200, headers: { "content-type": "application/json", ...CORS } });
      }
      return problem(404, "nothing here");
    },
  });
}

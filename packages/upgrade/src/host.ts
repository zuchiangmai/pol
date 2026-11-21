// The upgrade on the host (README.md "主机一面"): reads what V0.2 kept, and
// signs as the city only what is the city's to say. Nothing runs unless the
// operator turns the row on and says where V0.2's data is.
//
// Before the passes, when the row names them (`keys`, `sola`): the city's own
// provider keys and Social Layer login V0.2 kept, carried into the host's
// stores where the host holds none for the city (carry.ts).
//
// Passes, each of which can run again and then signs nothing new:
//   1. read and verify KEEP/*.jsonl; nothing else in KEEP is opened, apart
//      from KEEP/files/<sha-256> for files a public record names,
//      KEEP/sites/<id16>/<sha-256> for the files of a person's site and card
//      the city's reading names (pass 5a), and the did:webvh witness proofs and logs V0.2's server kept in
//      KEEP/did/<scid>.witness.json and KEEP/did/<scid>.log.jsonl;
//   2. leave out what V0.2 did not give to everyone;
//   3. archive the rest: one v02/record each, signed by the city, the files
//      they name handed to the host's blobs;
//   4. the roster, as v02/roster;
//   5. the city's name, when the city has signed none;
//   5a. the city's reading of its archive in V0.3's shapes: one record each
//      for every record an author would sign on upgrading, of that record's
//      own type (ev/event; zumind 0165), its v02 naming the author, people
//      named by stand-ins, so apps show the city as V0.2 did until authors
//      sign. A city imported while readings had the types v02-<class>/<kind>
//      (zumind 0159) or v02/as is moved: each old entry is removed once its
//      reading is kept under its own type;
//   5b. the apps V0.2 installed without a record, as app/default, where no
//      one has signed one at that path;
//   5c. a sola/skip for each Social Layer event V0.2's reviewers deleted or
//      skipped, so the intake does not take it in again;
//   6. links and admissions: for each v02/from link that holds the city
//      says so in a v02/link, which apps read (they cannot verify the old
//      key's statement); when a person on the roster joins with such a
//      link, the city admits them and gives them their roles back, once
//      each (specs/city.md rule 2). One old identity is one did:zu: once a
//      link holds, a v02/from for the same old identity from another DID is
//      not kept ("deny" at delivery, in records/check);
//   7. the rest waits for its authors: GET /.well-known/pol-upgrade/v02/<id>
//      gives a person's public V0.2 records, those they refer to, and what
//      they sealed for themself (only their device opens it), for
//      their own device to verify, convert and sign.
//
//   GET /.well-known/pol-upgrade/report    what the last run did
//   GET /.well-known/pol-upgrade/v02/<id>  { recs: [{ raw: <V0.2 record text>, tags }…] }
//   GET /.well-known/pol-upgrade/prepared/<id> the garden V0.2's operator prepared for the person that V0.2 showed
//        (prepared.ts), for their device to sign as their own: { garden: { owner, title, site, revision, baseline,
//        at } | null }
//   GET /.well-known/pol-upgrade/items     V0.2's own verdict on each archive item, the events it had
//        deleted, and the Social Layer records it counted, from the roster:
//        { items: [{ id, state, private }…] | null, trashed: [<event id>…] | null, sola: [<record id>…] | null }
//   GET /.well-known/pol-upgrade/link/<id> whether the old identity is linked, to which DID, and the Zu key
//        the v02/from that holds was signed with:
//        { state: "linked", did, key } | { state: "refused", code, why } | { state: "none" }
//   GET /.well-known/pol-upgrade/person/<id> what the city knows of an old identity, for anyone who asks:
//        { id, name: <V0.2's profile name> | null, member, roles, records, waiting, office,
//          handle: { name, id, at } | null, link: <as above> }

import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { field, fields } from "@pol/boot/config";
import {
  CORS,
  type Credentials,
  cityKeys,
  deliver,
  type HostOptions,
  type PersonStore,
  problem,
  putBlob,
  type Stat,
  solaCredentials,
} from "@pol/host";
import type CitiesService from "@pol/host/cities";
import {
  bodyCid,
  type Cid,
  decode,
  fromHex,
  type Header,
  heldAt,
  isType,
  nextAt,
  ROLE_TYPE,
  recordCid,
  resolvePath,
  type Signer,
  secretKeySigner,
  sha256,
  signRecord,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import type { Context } from "cordis";
import { type Carried, carryKeys, carrySola, readOldKeys, readOldSola } from "./carry.ts";
import { authors, type Conversion, type ConvertContext, convert, type Left, type LeftOut, type Plan } from "./convert.ts";
import { blobRefsIn } from "./convert-site.ts";
import { type AtPath, BY_OFFICE, citySkips, settled } from "./convert-sola.ts";
import { inlinePictures } from "./convert-tape.ts";
import { bodyOf, type Corpus, collectSliced, type Kept, type Line, linkOf, ofType, type Withheld, withheld } from "./corpus.ts";
import { type Prepared, shownPrepared } from "./prepared.ts";
import { readPrepared } from "./prepared-folder.ts";
import {
  ARCHIVE_TYPE,
  AS_BEFORE,
  appIdOf,
  archiveBody,
  asBody,
  asBodyFromBefore,
  asKey,
  blobCidOf,
  DID_TYPE,
  type DidFiles,
  defaultApps,
  didLogs,
  FROM_TYPE,
  filesIn,
  INLINE_MAX,
  isAsTypeBefore,
  isReadingBody,
  type KeptFile,
  type KeyCheck,
  keyCheckOf,
  LINK_TYPE,
  LINK_WHY,
  type LinkRefusal,
  POL,
  parseRoster,
  ROSTER_TYPE,
  type Roster,
  readFrom,
  rosterBody,
  standIn,
} from "./records.ts";
import { isId } from "./v02.ts";

export const name = "upgrade";
export const inject = ["http", "records", "cities", "did"];

export interface Config {
  /** V0.2's KEEP folder, read only. */
  readonly from: string;
  /** The V0.2 city's id (64 hex digits). */
  readonly city: string;
  /** The roster snapshot V0.2's own code exported (README.md "名册快照"). */
  readonly roster: string;
  /** The city's key file: the one the cities row operates the city with. */
  readonly keyFile: string;
  /** V0.2's cities/<city id>.json, the city's own provider keys, to carry into the host's (carry.ts); empty: not carried. */
  readonly keys: string;
  /** V0.2's sola/<city id>.cred.json, the city's Social Layer login, to carry into the host's (carry.ts); empty: not carried. */
  readonly sola: string;
  /** The folder of V0.2's prepared gardens (its SIBIAN_PREPARED_GARDENS, prepared.ts); empty: there were none. */
  readonly prepared: string;
}

export const Config = fields<Config>({
  from: field.string(),
  city: field.string(),
  roster: field.string(),
  keyFile: field.string(),
  keys: field.string(""),
  sola: field.string(""),
  prepared: field.string(""),
});

/** The city's own record of its name (packages/host cities.ts). */
const CITY_CARD_TYPE = "pol/city";
const CITY_CARD_KEY = "card";
/** A logo the city's card takes (packages/host cities.ts): a PNG, JPEG or WebP data: URL. */
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
/**
 * The order the city's readings are signed in, first to last: recordings, the archive, the rest, names, the events'
 * other records, the events. The sort is stable, so within a kind the order of the conversion stays.
 */
function urgency(type: string): number {
  if (type.startsWith("tape/")) return 0;
  if (type.startsWith("arc/")) return 1;
  if (type === "site/card") return 3;
  if (type.startsWith("ev/")) return type === "ev/event" ? 5 : 4;
  return 2;
}

/** The record a person takes a name with (packages/garden host.ts NAME_TYPE): the reading holds V0.2's short names in its shape. */
const NAME_TYPE = "garden/name";
/** A default install in the city's workshop (packages/device market.ts DEFAULT_TYPE): by the city, at the path of the app's ID. */
const DEFAULT_TYPE = "app/default";
/** The host's word for a record, or "same": its path holds this body already. */
export type Word = Stat | "same";
/** Records delivered to the host in one go. */
const BATCH = 200;
/** How often, and after how long (times the attempt), a record the host was too busy to take is offered again in one run. */
const RETRIES = 3;
const RETRY_MS = 500;

/**
 * Keeps items with `keep`, then offers again those the host answered "busy"
 * for (the city's keys could not be read just then: a dropped connection to
 * the directory, say), a few times, before the run gives up on them; the next
 * start tries again in any case. Answers each item's last word.
 */
export async function whileBusy<T>(
  items: readonly T[],
  keep: (items: readonly T[]) => Promise<Word[]>,
  pause: (attempt: number) => Promise<void> = (n) => new Promise((r) => setTimeout(r, RETRY_MS * n)),
): Promise<Word[]> {
  const words = await keep(items);
  for (let attempt = 1; attempt <= RETRIES && words.includes("busy"); attempt++) {
    await pause(attempt);
    const again = words.flatMap((w, i) => (w === "busy" ? [i] : []));
    const got = await keep(again.map((i) => items[i] as T));
    again.forEach((i, n) => {
      words[i] = got[n] ?? "busy";
    });
  }
  return words;
}

/** What one run did, in counts; written to <data>/upgrade/report.json. */
export interface Report {
  at: number;
  records: number;
  refused: { tag: string; verdict: string; start: string }[];
  withheld: Record<Withheld, number>;
  /** Whether the roster carried V0.2's own verdict on each archive item; without it some items are undecided. */
  itemVerdicts: boolean;
  /** Archive items not signed again by their authors, by reason, and each of them. */
  leftOut: Record<LeftOut, number>;
  left: (Omit<Left, "from"> & { id: string })[];
  archived: { signed: number; same: number; failed: number };
  /** `missing`: a site's or a card's file V0.2's KEEP/sites does not hold (shown as no picture, no page). */
  files: { stored: number; held: number; failed: number; missing: number };
  roster: "signed" | "same" | "failed";
  name: "signed" | "kept" | "none";
  /**
   * The city's reading of its archive (v02-<class>/<kind>): entries signed
   * now, already there, not kept; held from an earlier run that this one did
   * not compute (left as they are); by the V0.3 type they stand for; how many
   * events V0.2's calendar showed, and whether the roster said (without it
   * every event is unlisted).
   */
  as: {
    signed: number;
    same: number;
    failed: number;
    stale: number;
    byType: Record<string, number>;
    listed: number;
    listedKnown: boolean;
    /**
     * The entries of the types readings had before zumind 0165 (v02-<class>/<kind>, and v02/as before zumind 0159),
     * for a city imported then: removed
     * in this run; removed before it; of those removed in this run, the ones it did not compute, signed again as
     * they were under their new type first (they count in `stale`); still standing, because their reading under its
     * new type or their removal was not kept (the next run tries again). All 0 for a city imported since.
     */
    old: { removed: number; gone: number; carried: number; failed: number };
    /** How long the pass took, in milliseconds. */
    ms: number;
  };
  /** The V0.2 apps signed (or already) as the city's default installs, by name; V0.2 defaults with no V0.3 app; whether the roster said. */
  defaults: string[];
  /** Of those, the ones at whose path someone else has set a default install: left to them. */
  defaultsSkipped: string[];
  defaultsNone: string[];
  defaultsKnown: boolean;
  /**
   * V0.2's prepared gardens (prepared.ts): published ones read, ones carried as the person's garden, the owners whose
   * own garden came after theirs (not carried, as V0.2 did not show them), manifests kept in the host's data
   * (upgrade/prepared/, published or not), files that did not read.
   */
  prepared: { read: number; carried: number; ownFirst: string[]; kept: number; refused: number };
  /**
   * The city's own provider keys from V0.2 (carry.ts), by the name the host keeps each under (ai, stt, and openrouter
   * and justoneapi, which no service reads yet): carried, kept (the host held another) or none (V0.2 had none). Null
   * when the row's `keys` is empty. Never a key.
   */
  serviceKeys: Record<string, Carried> | null;
  /** The city's Social Layer login from V0.2 (carry.ts): carried or kept; null when the row's `sola` is empty. Never the token. */
  solaLogin: Carried | null;
  /** What V0.2's city said about itself that V0.3 has no place for (pol/city carries a name, description and logo). */
  cityNotCarried: string[];
  /**
   * The city's own sola/skip for each Social Layer event V0.2's reviewers deleted or skipped (convert-sola.ts
   * citySkips): how many of each, how many stop a series, what became of them, and whether the roster said which
   * Social Layer records V0.2 counted (without it every V0.2 skip counts).
   */
  skips: { deleted: number; skipped: number; series: number; signed: number; same: number; failed: number; known: boolean };
  /** Each person on the roster or with public records; worked out again as people link, join and sign (records/kept). */
  people: {
    id: string;
    roles: readonly string[];
    did: string | null;
    /** Why the person's v02/from does not hold, when they sent one and none holds. */
    refused?: LinkRefusal;
    convert: number;
    waiting: number;
    /**
     * Of `convert`, the grants and follows (convert-sola.ts BY_OFFICE) not yet signed while the person was a curator
     * or coordinator, nor settled by a word made in V0.3: their device signs them once the city gives them such an
     * office back. Above 0 for good: they have not come back to that office.
     */
    office: number;
  }[];
}

/**
 * V0.2's list of what was deleted from the archive (KEEP/dropped.jsonl): one id a line, kept so that what was
 * deleted is not taken again from whoever posts it back. It is no tag file.
 */
const DROPPED_FILE = "dropped.jsonl";
/** What a person sealed for themself in V0.2: given to their own device (recordsOf), opened there (sealed-v02.ts). */
const SEALED_OWN: ReadonlySet<string> = new Set(["id/sealed"]);
const HEX64 = /^[0-9a-f]{64}$/;

/** Every line of V0.2's tag files, and nothing else in the folder. */
export function readKeep(dir: string): Line[] {
  const lines: Line[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".jsonl") || file === DROPPED_FILE) continue;
    const path = join(dir, file);
    if (!statSync(path).isFile()) continue;
    const tag = decodeURIComponent(file.slice(0, -".jsonl".length));
    for (const raw of readFileSync(path, "utf8").split("\n")) if (raw.trim() !== "") lines.push({ tag, raw });
  }
  return lines;
}

/** The ids of the records V0.2 deleted from the archive (DROPPED_FILE); empty when there is no such file. */
export function readDropped(dir: string): Set<string> {
  const path = join(dir, DROPPED_FILE);
  if (!existsSync(path) || !statSync(path).isFile()) return new Set();
  return new Set(
    readFileSync(path, "utf8")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => HEX64.test(line)),
  );
}

const SCID_FILE = /^([1-9A-HJ-NP-Za-km-z]{46})\.(witness\.json|log\.jsonl)$/;

/**
 * What V0.2's server kept for did:webvh beside the tag files: each SCID's
 * witness proofs and the logs a watcher stored. Only files named for a SCID
 * are opened (KEEP/did also holds the server's keys).
 */
export function readDidFiles(dir: string): DidFiles {
  const witness = new Map<string, unknown>();
  const logs: unknown[] = [];
  const did = join(dir, "did");
  let names: string[] = [];
  try {
    names = readdirSync(did).sort();
  } catch {
    return { witness, logs };
  }
  for (const name of names) {
    const m = SCID_FILE.exec(name);
    if (!m) continue;
    const path = join(did, name);
    try {
      if (!statSync(path).isFile()) continue;
      const text = readFileSync(path, "utf8");
      if (m[2] === "witness.json") witness.set(m[1] as string, JSON.parse(text) as unknown);
      else
        logs.push(
          text
            .split("\n")
            .filter((l) => l.trim() !== "")
            .map((l) => JSON.parse(l) as unknown),
        );
    } catch {
      // A file cut short or not JSON gives no evidence; the logs it would have backed are refused.
    }
  }
  return { witness, logs };
}

/** The size of KEEP/files/<hash>, when V0.2 kept such a file. */
function keptFile(dir: string, hash: string): number | undefined {
  if (!isId(hash)) return undefined;
  const path = join(dir, "files", hash);
  try {
    const st = statSync(path);
    return st.isFile() ? st.size : undefined;
  } catch {
    return undefined;
  }
}

const isMap = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === "object" && !Array.isArray(x);

/** The kinds of the city's reading whose files V0.2 kept under KEEP/sites: a site, a card, a podcast. */
const SITE_FILE_TYPES: ReadonlySet<string> = new Set(["site/index", "site/card", "pod/show", "pod/episode"]);

/** The size of KEEP/sites/<id16>/<hash>: a file of a person's site or card, where V0.2 kept it. */
function sitesFile(dir: string, author: string, hash: string): number | undefined {
  if (!/^[0-9a-f]{64}$/.test(hash) || !/^[0-9a-f]{64}$/.test(author)) return undefined;
  const path = join(dir, "sites", author.slice(0, 16), hash);
  try {
    const st = statSync(path);
    return st.isFile() ? st.size : undefined;
  } catch {
    return undefined;
  }
}

function bodyAt(store: PersonStore | undefined, header: Header): ValueMap | undefined {
  if (!store || header.body === null) return undefined;
  const bytes = store.getBody(header.body);
  if (!bytes) return undefined;
  const value = decode(bytes);
  return value !== null && typeof value === "object" && !Array.isArray(value) && !(value instanceof Uint8Array)
    ? (value as ValueMap)
    : undefined;
}

export function apply(ctx: Context, config: Config): void {
  const cities = ctx.cities as CitiesService;
  const log = ctx.logger("upgrade");
  // A wrong config fails here, as the row loads.
  if (!isId(config.city)) throw new Error(`upgrade: city is not a V0.2 city id: ${config.city}`);
  const from = resolve(config.from);
  if (!existsSync(from) || !statSync(from).isDirectory()) throw new Error(`upgrade: no V0.2 folder at ${from}`);
  const roster: Roster = parseRoster(JSON.parse(readFileSync(resolve(config.roster), "utf8")));
  if (roster.city !== config.city) throw new Error("upgrade: the roster is of another city");
  const keys = JSON.parse(readFileSync(resolve(config.keyFile), "utf8")) as { did?: unknown; secret?: unknown };
  if (typeof keys.did !== "string" || typeof keys.secret !== "string") throw new Error("upgrade: the key file has no did and secret");
  const cityDid = keys.did;
  const signer: Signer = secretKeySigner(fromHex(keys.secret));
  // What V0.2 kept for the city outside its records; read now, so a wrong path fails as the row loads.
  const oldKeys = config.keys === "" ? undefined : readOldKeys(resolve(config.keys));
  const oldSola: Credentials | undefined = config.sola === "" ? undefined : readOldSola(resolve(config.sola));
  if (oldKeys && oldKeys.unknown.length > 0)
    log.warn("the V0.2 city key file names what no service reads: %s; not carried", oldKeys.unknown.join(", "));

  const storage = ctx.records.storage;
  const out = join(storage.root, "upgrade");
  mkdirSync(out, { recursive: true });
  const stewards = new Set(roster.members.filter((m) => m.roles.includes("coordinator")).map((m) => m.id));
  const memberRoles = new Map(roster.members.map((m) => [m.id, m.roles]));

  let corpus: Corpus | undefined;
  let keyCheck: KeyCheck = keyCheckOf(new Map());
  let hidden: Map<string, Withheld> = new Map();
  let report: Report | undefined;
  let serviceKeys: Report["serviceKeys"] = null;
  let solaLogin: Report["solaLogin"] = null;
  let lastAt = 0;
  let work: Promise<void> = Promise.resolve();
  let closed = false;
  ctx.effect(
    () => () => {
      closed = true;
    },
    "upgrade",
  );

  /** Runs after what the city is already signing here; a failure is logged and the next task still runs. */
  const queue = (task: () => Promise<void>): Promise<void> => {
    work = work
      .then(async () => {
        if (!closed) await task();
      })
      .catch((err: unknown) => log.warn("the upgrade stopped: %s", err instanceof Error ? (err.stack ?? err.message) : String(err)));
    return work;
  };

  const hostOptions = (): HostOptions => ({
    storage,
    keys: ctx.did.resolver,
    live: ctx.records.live,
    ...(ctx.did.dev ? { dev: true } : {}),
    // The city's own archive: the operator's data, so no per-person allowance stops it.
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
    check: (h, c) => ctx.bail("records/check", h, c),
    kept: (h, c) => ctx.emit("records/kept", h, c),
  });

  /** Signs as the city and keeps; a path whose current body is this one already is left alone. */
  const keepAsCity = async (items: readonly { type: string; key: string; body: ValueMap }[]): Promise<Word[]> => {
    const words: Word[] = [];
    for (let i = 0; i < items.length; i += BATCH) {
      const recs: Header[] = [];
      const blocks: Record<string, ValueMap> = {};
      const slots: number[] = [];
      for (const [j, item] of items.slice(i, i + BATCH).entries()) {
        const body = bodyCid(item.body);
        const { current } = resolvePath(storage.existing(cityDid)?.atPath(item.type, item.key) ?? [], storage.lookup);
        if (current[0]?.header.body?.equals(body)) {
          words[i + j] = "same";
          continue;
        }
        const prev = current.map((r) => r.cid);
        const at = nextAt(
          Date.now(),
          current.map((r) => r.header.at),
          lastAt,
        );
        lastAt = at;
        const header = await signRecord({ by: cityDid, to: cityDid, type: item.type, key: item.key, at, prev, body }, signer);
        recs.push(header);
        blocks[body.toString()] = item.body;
        slots.push(i + j);
      }
      if (recs.length === 0) continue;
      const stat = await deliver(hostOptions(), { recs, blocks });
      recs.forEach((h, n) => {
        words[slots[n] as number] = stat[recordCid(h).toString()] ?? "bad";
      });
    }
    return words;
  };

  /**
   * Removes, as the city, what each of its paths refers to: a record with no body that follows the records current
   * there, so the host discards their bodies (specs/record.md "Updating and Removing"). A path that refers to
   * nothing is left alone ("same").
   */
  const removeAsCity = async (paths: readonly { type: string; key: string }[]): Promise<Word[]> => {
    const words: Word[] = [];
    for (let i = 0; i < paths.length; i += BATCH) {
      const recs: Header[] = [];
      const slots: number[] = [];
      for (const [j, path] of paths.slice(i, i + BATCH).entries()) {
        const { current, refersTo } = resolvePath(storage.existing(cityDid)?.atPath(path.type, path.key) ?? [], storage.lookup);
        if (!refersTo) {
          words[i + j] = "same";
          continue;
        }
        const at = nextAt(
          Date.now(),
          current.map((r) => r.header.at),
          lastAt,
        );
        lastAt = at;
        const prev = current.map((r) => r.cid);
        recs.push(await signRecord({ by: cityDid, to: cityDid, type: path.type, key: path.key, at, prev, body: null }, signer));
        slots.push(i + j);
      }
      if (recs.length === 0) continue;
      const stat = await deliver(hostOptions(), { recs, blocks: {} });
      recs.forEach((h, n) => {
        words[slots[n] as number] = stat[recordCid(h).toString()] ?? "bad";
      });
    }
    return words;
  };

  /**
   * The move from the types readings had before (zumind 0159's v02-<class>/<kind>, and v02/as before that) to the
   * record's own type (zumind 0165). An old reading's key is the key its reading has now (asKey names the author,
   * the type and the key), so `kept` says, for the readings this run computed, whether the new one is kept: then the
   * old one is removed. An old reading this run did not compute is first signed again as it is, under its own type,
   * so it stays as an earlier run left it. One whose body does not read as a reading stood for nothing an app could
   * read, and is removed. A second run finds nothing standing.
   */
  const moveOld = async (kept: ReadonlyMap<string, boolean>): Promise<Report["as"]["old"]> => {
    const old = { removed: 0, gone: 0, carried: 0, failed: 0 };
    const store = storage.existing(cityDid);
    const paths = new Map<string, { type: string; key: string }>();
    for (const { header } of store?.select({}) ?? []) {
      if (header.by !== cityDid || (header.type !== AS_BEFORE && !isAsTypeBefore(header.type))) continue;
      paths.set(`${header.type}\n${header.key}`, { type: header.type, key: header.key });
    }
    const remove: { type: string; key: string }[] = [];
    const carry: { type: string; key: string; body: ValueMap; was: { type: string; key: string } }[] = [];
    for (const path of paths.values()) {
      const { refersTo } = resolvePath(store?.atPath(path.type, path.key) ?? [], storage.lookup);
      if (!refersTo) {
        old.gone++;
        continue;
      }
      const computed = kept.get(path.key);
      if (computed !== undefined) {
        if (computed) remove.push(path);
        else old.failed++;
        continue;
      }
      const now = asBodyFromBefore(bodyAt(store, refersTo.header));
      if (now && isType(now.type)) carry.push({ type: now.type, key: path.key, body: now.body, was: path });
      else remove.push(path);
    }
    const carried = await whileBusy(carry, keepAsCity);
    carry.forEach((x, i) => {
      if (carried[i] === "ok" || carried[i] === "same") {
        old.carried++;
        remove.push(x.was);
      } else {
        old.failed++;
        log.warn("the old reading %s was not kept as %s: %s", x.key, x.type, carried[i]);
      }
    });
    const removed = await whileBusy(remove, removeAsCity);
    removed.forEach((w, i) => {
      if (w === "ok") old.removed++;
      else if (w !== "same") {
        old.failed++;
        log.warn("the old reading %s was not removed: %s", remove[i]?.key, w);
      }
    });
    return old;
  };

  /** Signs a governance record as the city, after the chain's latest (specs/city.md "The Chain"); again when someone's came first. */
  const signRole = async (body: ValueMap, key: string, acts: readonly Cid[] = []): Promise<Stat> => {
    for (let attempt = 0; ; attempt++) {
      const latest = cities.chain(cityDid).chain.at(-1);
      const prev = latest ? [latest.cid, ...acts.filter((c) => !c.equals(latest.cid))] : [...acts];
      const ats = prev.map((c) => storage.atOf(c)).filter((a): a is number | bigint => a !== undefined);
      const header = await signRecord(
        { by: cityDid, to: cityDid, type: ROLE_TYPE, key, at: nextAt(Date.now(), ats), prev, body: bodyCid(body) },
        signer,
      );
      const stat = await deliver(hostOptions(), { recs: [header], blocks: { [bodyCid(body).toString()]: body } });
      const word = stat[recordCid(header).toString()] ?? "bad";
      if (word !== "stale" || attempt >= 3) return word;
    }
  };

  /** Why each old identity's links do not hold: the latest refused link's code, for those with none that holds. */
  let refusals = new Map<string, LinkRefusal>();
  /** The Zu key each link that holds was signed with, by old identity: a device tells its own link from another's by it. */
  let linkKeys = new Map<string, string>();
  /** What V0.2 called each person, and the short name it gave them with the claim that holds it, from the city's reading. */
  let known = new Map<string, { name?: string; handle?: { name: string; id: string; at: number } }>();
  let preparedCount: Report["prepared"] = { read: 0, carried: 0, ownFirst: [], kept: 0, refused: 0 };
  /** The prepared gardens V0.2 showed, by owner (prepared.ts), once the run has read them. */
  let prepared = new Map<string, Prepared>();

  /** Each old identity's new DID, from the v02/from records written to the city that hold; the earliest when two claim one. */
  const successors = (): Map<string, string> => {
    const found = new Map<string, { did: string; at: bigint; cid: string; key: string }>();
    const refused = new Map<string, { code: LinkRefusal; at: bigint }>();
    for (const store of storage.holders({ type: FROM_TYPE, to: cityDid })) {
      for (const { cid, header } of store.select({ type: FROM_TYPE, to: cityDid })) {
        const body = bodyAt(store, header);
        if (!body) continue;
        const link = readFrom(header, body, keyCheck);
        if (!link.ok) {
          const was = refused.get(header.key);
          if (!was || BigInt(header.at) > was.at) refused.set(header.key, { code: link.code, at: BigInt(header.at) });
          continue;
        }
        const was = found.get(link.id);
        const at = BigInt(header.at);
        if (!was || at < was.at || (at === was.at && cid.toString() < was.cid))
          found.set(link.id, { did: link.did, at, cid: cid.toString(), key: header.pub });
      }
    }
    refusals = new Map([...refused].filter(([id]) => !found.has(id)).map(([id, x]) => [id, x.code]));
    linkKeys = new Map([...found].map(([id, x]) => [id, x.key]));
    return new Map([...found].map(([id, x]) => [id, x.did]));
  };

  /** The conversion as every old identity's device would run it, with the links that hold now. */
  const convertContext = (links: ReadonlyMap<string, string>): ConvertContext => ({
    city: config.city,
    cityDid,
    successor: (id) => links.get(id),
    withheld: hidden,
    members: new Set(memberRoles.keys()),
    kept: (hash) => keptFile(from, hash),
    coordinators: stewards,
    ...(roster.items ? { items: roster.items } : {}),
    ...(roster.trashed ? { trashed: roster.trashed } : {}),
    ...(roster.sola ? { sola: roster.sola } : {}),
    prepared,
  });

  /** What each signer's path of this type and key to the city refers to now. */
  const atPath = (type: string, key: string): AtPath[] => {
    const out: AtPath[] = [];
    for (const store of storage.holders({ type, to: cityDid })) {
      const top = resolvePath(store.atPath(type, key), storage.lookup).current[0];
      if (top && top.header.to === cityDid)
        out.push({ by: top.header.by, at: Number(top.header.at), v02: bodyAt(store, top.header)?.v02 !== undefined });
    }
    return out;
  };

  /** The report's row for each person, from the conversion `plan` and the links that hold now. */
  const peopleOf = (c: Corpus, plan: Plan, links: ReadonlyMap<string, string>): Report["people"] => {
    const terms = cities.terms(cityDid);
    const counts = (did: string, at: number): boolean => heldAt(terms, did, "curator", at) || heldAt(terms, did, "coordinator", at);
    return [...new Set([...authors(c, hidden), ...memberRoles.keys()])].sort().map((id) => {
      const did = links.get(id);
      const mine = plan.done.filter((x) => x.author === id);
      return {
        id,
        roles: memberRoles.get(id) ?? [],
        did: did ?? null,
        ...(refusals.has(id) ? { refused: refusals.get(id) as LinkRefusal } : {}),
        convert: mine.length,
        waiting: plan.waiting.filter((x) => x.author === id).length,
        office: mine.filter((x) => BY_OFFICE.has(x.type) && !settled(x.type, did ?? "", atPath(x.type, x.key), counts)).length,
      };
    });
  };

  /** The report's people worked out again, as someone links, joins, is given a role back or signs a grant or a follow. */
  const refreshPeople = (): void => {
    const c = corpus;
    if (!c || !report) return;
    const links = successors();
    report.people = peopleOf(c, convert(c, convertContext(links)), links);
    writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  };

  /**
   * Pass 6: says, as the city, which DID continues each old identity (v02/link, for apps, which cannot verify a
   * v02/from); admits each person on the roster who joined with a link that holds, then gives back their roles,
   * once each.
   */
  const admitAll = async (): Promise<void> => {
    const links = successors();
    const words = await whileBusy(
      [...links].map(([oldId, did]) => ({ type: LINK_TYPE, key: oldId, body: { id: oldId, did } })),
      keepAsCity,
    );
    words.forEach((w, i) => {
      if (w !== "ok" && w !== "same") log.warn("the city's word on who continues %s was not kept: %s", [...links.keys()][i], w);
    });
    for (const [oldId, did] of links) {
      const roles = memberRoles.get(oldId);
      if (!roles) continue;
      if (!cities.state(cityDid).residents.has(did)) {
        let join: { cid: Cid } | undefined;
        for (const r of cities.chain(cityDid).chain)
          if (r.header.by === did && r.body?.who === did && r.body.kind === "resident") join = r.body.ok ? r : undefined;
        if (!join) continue; // they have not asked to join yet
        const word = await signRole({ who: did, kind: "resident", ok: true }, `admit-${join.cid.toString().slice(-16)}`, [join.cid]);
        if (word !== "ok" && word !== "deny") log.warn("the admission of %s was not kept: %s", did, word);
        if (!cities.state(cityDid).residents.has(did)) continue;
      }
      for (const role of roles) {
        const key = `v02-${role}-${oldId}`;
        if ((storage.existing(cityDid)?.atPath(ROLE_TYPE, key).length ?? 0) > 0) continue;
        const word = await signRole({ who: did, kind: role, ok: true }, key);
        if (word === "ok") log.info("the city gave %s back the role %s", did, role);
        else log.warn("the role %s of %s was not kept: %s", role, did, word);
      }
    }
  };

  /** The name V0.2's city last had: the latest polis/edit by a coordinator on the roster, else the founding name. */
  const oldName = (c: Corpus): string | undefined => {
    const named = (r: Kept): string => (typeof bodyOf(r).name === "string" ? (bodyOf(r).name as string).trim().slice(0, 40) : "");
    const edits = ofType(c, "polis/edit").filter((r) => linkOf(r, 0) === config.city && stewards.has(r.author ?? "") && named(r) !== "");
    const last = edits.at(-1) ?? c.records.get(config.city);
    return last && named(last) !== "" ? named(last) : undefined;
  };

  /**
   * V0.2's city's description and logo, for its card: the latest polis/edit (or the founding) and polis/logo by a
   * coordinator on the roster. A description is cut to the card's 200 characters; a logo that is not a PNG, JPEG or
   * WebP data: URL within the card's size is left out.
   */
  const oldLook = (c: Corpus): { about: string; logo: string } => {
    const found = c.records.get(config.city);
    const ours = (r: Kept): boolean => linkOf(r, 0) === config.city && stewards.has(r.author ?? "");
    const said = [...(found ? [found] : []), ...ofType(c, "polis/edit").filter(ours)].filter((r) => typeof bodyOf(r).about === "string");
    const about = [...String(said.at(-1) ? bodyOf(said.at(-1) as Kept).about : "").trim()].slice(0, 200).join("");
    const last = ofType(c, "polis/logo").filter(ours).at(-1);
    const src = last ? bodyOf(last).src : undefined;
    const logo = typeof src === "string" && src.length <= 200_000 && LOGO.test(src) ? src : "";
    return { about, logo };
  };

  /** What V0.2's city said about itself that V0.3 has no place for: a logo it cannot take, its own server, its door listing. */
  const notCarried = (c: Corpus): string[] => {
    const said = (type: string): boolean => ofType(c, type).some((r) => linkOf(r, 0) === config.city);
    const lastLogo = ofType(c, "polis/logo")
      .filter((r) => linkOf(r, 0) === config.city)
      .at(-1);
    const lostLogo =
      lastLogo !== undefined && typeof bodyOf(lastLogo).src === "string" && bodyOf(lastLogo).src !== "" && oldLook(c).logo === "";
    return [...(lostLogo ? ["logo"] : []), ...(said("polis/home") ? ["home"] : []), ...(said("polis/open") ? ["open"] : [])];
  };

  /**
   * The city's keys and Social Layer login from V0.2, where the host holds none for the city yet; a service whose
   * key was written here follows it at once ("svc/key"). Says which way each went, never a key or the token.
   */
  const carryOver = (): void => {
    if (oldKeys) {
      const { words, written } = carryKeys(cityKeys(storage.root, cityDid), oldKeys.keys);
      serviceKeys = words;
      for (const service of written) ctx.emit("svc/key", service);
      log.info("the city's keys from V0.2: %s", JSON.stringify(words));
    }
    if (oldSola) {
      solaLogin = carrySola(solaCredentials(storage.root, cityDid), oldSola);
      log.info("the city's Social Layer login from V0.2: %s", solaLogin);
    }
  };

  const run = async (): Promise<void> => {
    const started = Date.now();
    // Passes 1 and 2, sliced: verifying every line takes seconds, and the host goes on answering meanwhile.
    const c = await collectSliced(readKeep(from));
    corpus = c;
    keyCheck = keyCheckOf(didLogs(c, readDidFiles(from)));
    hidden = withheld(c, roster.items, readDropped(from));
    // The gardens V0.2's operator prepared: those V0.2 showed are their people's gardens in every conversion below, and
    // every manifest is kept as it was beside the report, shown or not (prepared.ts).
    const folder = readPrepared(config.prepared);
    const decided = shownPrepared(folder.gardens, c, (owner, files) =>
      Object.values(isMap(files) ? files : {}).every(
        (f) => isMap(f) && typeof f.hash === "string" && sitesFile(from, owner, f.hash) !== undefined,
      ),
    );
    prepared = decided.shown;
    if (folder.files.size > 0) {
      mkdirSync(join(out, "prepared"), { recursive: true });
      for (const [owner, text] of folder.files) writeFileSync(join(out, "prepared", `${owner}.json`), text);
    }
    const counts: Record<Withheld, number> = { self: 0, held: 0, private: 0, dropped: 0, undecided: 0 };
    for (const why of hidden.values()) counts[why]++;

    // Pass 3: the archive, and the files it names.
    const items: { type: string; key: string; body: ValueMap }[] = [];
    const uploads = new Map<string, { file: KeptFile; bytes?: Uint8Array }>();
    for (const r of c.records.values()) {
      if (hidden.has(r.id)) continue;
      const files = filesIn(r.rec.e.body, (h) => keptFile(from, h));
      for (const f of files) uploads.set(f.hash, { file: f });
      const raw = utf8(r.raw);
      let rawFile: KeptFile | undefined;
      if (raw.length > INLINE_MAX) {
        rawFile = { hash: toHex(sha256(raw)), size: raw.length, mime: "application/json" };
        uploads.set(rawFile.hash, { file: rawFile, bytes: raw });
      }
      items.push({ type: ARCHIVE_TYPE, key: r.id, body: archiveBody(r, files, rawFile) });
    }
    const words = await whileBusy(items, keepAsCity);
    const archived = { signed: 0, same: 0, failed: 0 };
    words.forEach((w, i) => {
      if (w === "same") archived.same++;
      else if (w === "ok") archived.signed++;
      else {
        archived.failed++;
        log.warn("the V0.2 record %s was not archived: %s", items[i]?.key, w);
      }
    });
    const files = { stored: 0, held: 0, failed: 0, missing: 0 };
    for (const { file, bytes } of uploads.values()) {
      const stream = bytes
        ? new Blob([bytes.slice()]).stream()
        : (Readable.toWeb(createReadStream(join(from, "files", file.hash))) as ReadableStream<Uint8Array>);
      const got = await putBlob(hostOptions(), blobCidOf(file.hash), stream, file.size);
      if (got === "stored") files.stored++;
      else if (got === "held") files.held++;
      else {
        files.failed++;
        log.warn("the file %s was not kept: %s", file.hash, got);
      }
    }

    // Pass 4: the roster.
    const [rosterWord] = await keepAsCity([{ type: ROSTER_TYPE, key: config.city, body: rosterBody(roster) }]);

    // Pass 5: the city's name, when it has none.
    let named: Report["name"] = "kept";
    if ((storage.existing(cityDid)?.atPath(CITY_CARD_TYPE, CITY_CARD_KEY).length ?? 0) === 0) {
      const n = oldName(c);
      named = "none";
      const { about, logo } = oldLook(c);
      // With how the city admits joins on it, as a card the city signs itself has (packages/host cities.ts).
      const body =
        n === undefined
          ? undefined
          : { name: n, ...(about === "" ? {} : { about }), ...(logo === "" ? {} : { logo }), admit: cities.admission() };
      if (body && (await keepAsCity([{ type: CITY_CARD_TYPE, key: CITY_CARD_KEY, body }]))[0] === "ok") named = "signed";
    }

    // Pass 5a: the city's reading of its archive, every V0.2 identity standing in for its upgraded self.
    const asStarted = Date.now();
    const reading = convert(c, {
      city: config.city,
      cityDid,
      successor: standIn,
      withheld: hidden,
      reading: true,
      prepared,
      kept: (hash) => keptFile(from, hash),
      coordinators: stewards,
      ...(roster.items ? { items: roster.items } : {}),
      ...(roster.trashed ? { trashed: roster.trashed } : {}),
    });
    preparedCount = {
      read: folder.gardens.length,
      carried: new Set(reading.done.filter((x) => prepared.get(x.author)?.revision === x.from[0]).map((x) => x.author)).size,
      ownFirst: decided.ownFirst,
      kept: folder.files.size,
      refused: folder.refused,
    };
    // What V0.2 called each person and the short name it gave them, for whoever asks before upgrading (person/<id>).
    const said = new Map<string, { name?: string; handle?: { name: string; id: string; at: number } }>();
    for (const x of reading.done) {
      const v02 = x.body.v02 as { id?: unknown; at?: unknown } | undefined;
      if (x.type === "site/card" && typeof x.body.name === "string" && x.body.name !== "") {
        said.set(x.author, { ...said.get(x.author), name: x.body.name });
      } else if (x.type === NAME_TYPE && typeof v02?.id === "string" && typeof v02.at === "number") {
        said.set(x.author, { ...said.get(x.author), handle: { name: x.key, id: v02.id, at: v02.at } });
      }
    }
    known = said;
    // A device reads a set from the newest record back, and reads the readings by class or by kind (v02-ev/*):
    // within a class, what a first visit wants first is signed last, so the events come before their sign-ups.
    const ordered = [...reading.done].sort((x, y) => urgency(x.type) - urgency(y.type));
    const entries = ordered.map((x) => ({ type: x.type, key: asKey(x.author, x.type, x.key), body: asBody(x, roster.listed) }));
    const asWords = await whileBusy(entries, keepAsCity);
    const as: Report["as"] = {
      signed: 0,
      same: 0,
      failed: 0,
      stale: 0,
      byType: {},
      listed: entries.filter((x) => (x.body.v02 as ValueMap | undefined)?.listed === true).length,
      listedKnown: roster.listed !== undefined,
      old: { removed: 0, gone: 0, carried: 0, failed: 0 },
      ms: 0,
    };
    /** Whether each reading computed now is kept under its type, by its key (the key says the type: asKey). */
    const kept = new Map<string, boolean>();
    asWords.forEach((w, i) => {
      const x = ordered[i] as (typeof ordered)[number];
      as.byType[x.type] = (as.byType[x.type] ?? 0) + 1;
      kept.set((entries[i] as (typeof entries)[number]).key, w === "same" || w === "ok");
      if (w === "same") as.same++;
      else if (w === "ok") as.signed++;
      else {
        as.failed++;
        log.warn("the reading of %s as %s was not kept: %s", x.from[0], x.type, w);
      }
    });
    as.old = await moveOld(kept);
    if (as.old.removed > 0 || as.old.failed > 0)
      log.info(
        "the readings of the types they had before (v02-*, v02/as): %d removed, %d of them carried over, %d left",
        as.old.removed,
        as.old.carried,
        as.old.failed,
      );
    // The readings an earlier run signed that this one did not compute, those just carried over among them.
    const stale = new Set<string>();
    const cityStore = storage.existing(cityDid);
    for (const { header } of cityStore?.select({}) ?? []) {
      if (header.by !== cityDid || header.to !== cityDid || kept.has(header.key) || header.type.startsWith("v02")) continue;
      if (isReadingBody(bodyAt(cityStore, header))) stale.add(`${header.type}\n${header.key}`);
    }
    for (const path of stale) {
      const [type = "", key = ""] = path.split("\n");
      if (resolvePath(storage.existing(cityDid)?.atPath(type, key) ?? [], storage.lookup).refersTo) as.stale++;
    }
    // Pictures V0.2 wrote into a record itself: the reading names them by CID, so the host keeps their bytes now.
    for (const { file, bytes } of inlinePictures(c, hidden).values()) {
      const got = await putBlob(hostOptions(), blobCidOf(file.hash), new Blob([bytes.slice()]).stream(), file.size);
      if (got === "stored") files.stored++;
      else if (got === "held") files.held++;
      else if (got !== "unreferred") files.failed++;
    }
    // A take's transcript and translations, made of V0.2's records (convert-tape.ts): the reading names them by CID.
    for (const x of reading.done) {
      for (const { file, bytes } of x.files ?? []) {
        const got = await putBlob(hostOptions(), blobCidOf(file.hash), new Blob([bytes.slice()]).stream(), file.size);
        if (got === "stored") files.stored++;
        else if (got === "held") files.held++;
        else {
          files.failed++;
          log.warn("the file %s of the take %s was not kept: %s", file.hash, x.key, got);
        }
      }
    }
    // A site's files and a card's picture: V0.2 kept them under KEEP/sites/<id16>/<sha-256>; the reading names them by CID.
    for (const x of reading.done) {
      if (!SITE_FILE_TYPES.has(x.type)) continue;
      for (const file of blobRefsIn(x.body).values()) {
        const size = sitesFile(from, x.author, file.hash);
        if (size === undefined) {
          files.missing++;
          continue;
        }
        const stream = Readable.toWeb(
          createReadStream(join(from, "sites", x.author.slice(0, 16), file.hash)),
        ) as ReadableStream<Uint8Array>;
        const got = await putBlob(hostOptions(), blobCidOf(file.hash), stream, size);
        if (got === "stored") files.stored++;
        else if (got === "held") files.held++;
        else {
          files.failed++;
          log.warn("the site file %s of %s was not kept: %s", file.hash, x.author, got);
        }
      }
    }
    as.ms = Date.now() - asStarted;
    if (!roster.listed) log.warn("THE ROSTER HAS NO listed: V0.2's calendar is not known, so no event of the city's reading is listed");

    // Pass 5b: V0.2's default apps, where no one has set a default install at the app's path.
    const apps = roster.defaults ? defaultApps(roster.defaults) : { names: [], none: [] };
    const skipped: string[] = [];
    for (const name of apps.names) {
      const id = appIdOf(POL, name);
      const by = storage
        .holders({ type: DEFAULT_TYPE, to: cityDid })
        .flatMap((st) => st.select({ type: DEFAULT_TYPE, to: cityDid }).flatMap((r) => (r.header.key === id ? [r.header.by] : [])));
      if (by.length > 0) {
        if (!by.includes(cityDid)) skipped.push(name);
        continue;
      }
      const [word] = await whileBusy([{ type: DEFAULT_TYPE, key: id, body: { app: id, ok: true } }], keepAsCity);
      if (word !== "ok" && word !== "same") log.warn("the default install of %s was not kept: %s", name, word);
    }
    if (!roster.defaults) log.warn("the roster has no defaults: V0.2's default apps are not known, none is set");

    // Pass 5c: what V0.2's reviewers deleted or skipped on Social Layer is not taken in again: a sola/skip by the city each.
    const toSkip = citySkips(c, {
      city: config.city,
      ...(roster.trashed ? { trashed: roster.trashed } : {}),
      ...(roster.sola ? { sola: roster.sola } : {}),
    });
    const skipWords = await whileBusy(
      toSkip.map((x) => ({ type: "sola/skip", key: x.key, body: x.body })),
      keepAsCity,
    );
    const skips: Report["skips"] = { deleted: 0, skipped: 0, series: 0, signed: 0, same: 0, failed: 0, known: roster.sola !== undefined };
    toSkip.forEach((x, i) => {
      skips[x.why]++;
      if (x.body.series !== undefined) skips.series++;
      const w = skipWords[i];
      if (w === "ok") skips.signed++;
      else if (w === "same") skips.same++;
      else {
        skips.failed++;
        log.warn("the skip of the Social Layer event %s was not kept: %s", x.key, w);
      }
    });
    if (!roster.sola) log.warn("the roster has no sola: every V0.2 skip counts, and of Social Layer settings the newest of each");

    // Pass 6, and what waits for each person (pass 7).
    await admitAll();
    const links = successors();
    const plan = convert(c, convertContext(links));
    const leftOut: Record<LeftOut, number> = { hidden: 0, private: 0, dropped: 0, undecided: 0 };
    for (const l of plan.left ?? []) leftOut[l.why]++;
    const people = peopleOf(c, plan, links);

    report = {
      at: started,
      records: c.records.size,
      refused: [...c.refused],
      withheld: counts,
      itemVerdicts: roster.items !== undefined,
      leftOut,
      left: (plan.left ?? []).map((l) => ({ id: l.from[0] as string, type: l.type, author: l.author, why: l.why })),
      archived,
      files,
      roster: rosterWord === "ok" ? "signed" : rosterWord === "same" ? "same" : "failed",
      name: named,
      as,
      defaults: apps.names,
      defaultsSkipped: skipped,
      defaultsNone: apps.none,
      defaultsKnown: roster.defaults !== undefined,
      prepared: preparedCount,
      serviceKeys,
      solaLogin,
      cityNotCarried: notCarried(c),
      skips,
      people,
    };
    writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    log.info(
      "V0.2: %d records, %d archived now, %d already, %d left out, %d refused; archive items not carried: %s",
      c.records.size,
      archived.signed,
      archived.same,
      hidden.size,
      c.refused.length,
      JSON.stringify(leftOut),
    );
    if (!roster.items)
      log.warn("the roster has no items: V0.2's verdict on archive items marked by others is not known (%d undecided)", leftOut.undecided);
  };

  /**
   * A person's public V0.2 records, and the ones they refer to, for their own device to check and convert; and the
   * records they sealed for themself (id/sealed, id/index), which only their device opens.
   */
  const recordsOf = (oldId: string): { raw: string; tags: string[] }[] => {
    const c = corpus;
    if (!c) return [];
    const picked = new Set<string>();
    const pick = (id: string | undefined): void => {
      const r = id === undefined ? undefined : c.records.get(id);
      if (r && !hidden.has(r.id)) picked.add(r.id);
    };
    for (const r of c.records.values()) {
      if (r.author !== oldId) continue;
      // What they sealed for themself is theirs too: ciphertext only their device opens (sealed-v02.ts), as V0.2's
      // relays gave it to anyone who asked.
      if (hidden.has(r.id) && !(hidden.get(r.id) === "self" && SEALED_OWN.has(r.rec.e.type))) continue;
      picked.add(r.id);
      // One step out: the event a join names, the item a comment names; the event a review names.
      for (const link of r.rec.e.links) pick(link);
    }
    // The records of others that refer to theirs, so the device can tell what was taken down or hidden.
    for (const r of c.records.values()) if (r.rec.e.links.some((l) => picked.has(l) && c.records.get(l)?.author === oldId)) pick(r.id);
    // The did:webvh logs of everyone these records are by or name, so the device can check whose key is whose
    // (keyCheckOf) as the host does. V0.2 gave a person's log to anyone (/u/<id>/did.jsonl).
    const people = new Set<string>([oldId]);
    for (const id of picked) {
      const r = c.records.get(id) as Kept;
      if (r.author) people.add(r.author);
      for (const l of r.rec.e.links) if (isId(l)) people.add(l);
    }
    for (const r of c.records.values()) if (r.rec.e.type === DID_TYPE && r.author !== null && people.has(r.author)) picked.add(r.id);
    return [...picked].sort().map((id) => {
      const r = c.records.get(id) as Kept;
      return { raw: r.raw, tags: [...r.tags] };
    });
  };

  // One old identity, one did:zu. Decided here, in the step that keeps the record: once a link holds for an old
  // identity, a v02/from for it from another DID is not kept. The DID that holds the link may deliver its own again.
  // (Before, the second was kept and only the earliest linked; its DID had been made all the same.)
  ctx.on("records/check", (header) => {
    if (header.type !== FROM_TYPE || header.to !== cityDid || header.body === null) return undefined;
    const linked = successors().get(header.key);
    return linked !== undefined && linked !== header.by ? "deny" : undefined;
  });

  /** The city's word on an old identity's link. */
  const linkWord = (
    oldId: string,
  ): { state: "linked"; did: string; key?: string } | { state: "refused"; code: LinkRefusal; why: string } | { state: "none" } => {
    const did = successors().get(oldId);
    const key = linkKeys.get(oldId);
    if (did) return { state: "linked", did, ...(key === undefined ? {} : { key }) };
    const code = refusals.get(oldId);
    return code ? { state: "refused", code, why: LINK_WHY[code] } : { state: "none" };
  };

  ctx.on("records/kept", (header) => {
    if (header.to !== cityDid || header.by === cityDid) return;
    const admits = header.type === FROM_TYPE || header.type === ROLE_TYPE;
    if (!admits && !BY_OFFICE.has(header.type)) return;
    // Once the delivery that brought it has returned.
    setTimeout(
      () =>
        void queue(async () => {
          if (admits) await admitAll();
          refreshPeople();
        }),
      0,
    );
  });

  ctx.http.mount({
    path: "pol-upgrade/",
    methods: ["GET"],
    async handle(_req, rest) {
      const [what, arg = ""] = rest.split("/").map(decodeURIComponent);
      const json = (value: unknown): Response =>
        new Response(JSON.stringify(value), { status: 200, headers: { "content-type": "application/json", ...CORS } });
      if (what === "report") return report ? json(report) : problem(404, "the upgrade has not run yet");
      if (what === "v02" && isId(arg)) return corpus ? json({ recs: recordsOf(arg) }) : problem(503, "the upgrade is still reading");
      // The prepared garden V0.2 showed for this person, for their device to sign as their own (prepared.ts); null for none.
      if (what === "prepared" && isId(arg))
        return corpus ? json({ garden: prepared.get(arg) ?? null }) : problem(503, "the upgrade is still reading");
      if (what === "items")
        return json({
          items: roster.items ? [...roster.items].map(([id, v]) => ({ id, state: v.state, private: v.private })) : null,
          trashed: roster.trashed ? [...roster.trashed].sort() : null,
          sola: roster.sola ? [...roster.sola].sort() : null,
        });
      if (what === "link" && isId(arg)) {
        if (!corpus) return problem(503, "the upgrade is still reading");
        return json(linkWord(arg));
      }
      if (what === "person" && isId(arg)) {
        // The counts are the report's, which the first run makes.
        if (!corpus || !report) return problem(503, "the upgrade is still reading");
        const link = linkWord(arg);
        const row = report.people.find((p) => p.id === arg);
        const said = known.get(arg);
        return json({
          id: arg,
          name: said?.name ?? null,
          member: memberRoles.has(arg),
          roles: memberRoles.get(arg) ?? [],
          records: (row?.convert ?? 0) + (row?.waiting ?? 0),
          waiting: row?.waiting ?? 0,
          office: row?.office ?? 0,
          handle: said?.handle ?? null,
          link,
        });
      }
      return problem(404, "no such path");
    },
  });

  // After the cities row has started the city: its key must be the one given here.
  setTimeout(
    () =>
      void queue(async () => {
        await cities.settled();
        if (cities.city() !== cityDid)
          throw new Error(`the key file is of ${cityDid}, but this host operates ${cities.city() ?? "no city"}`);
        carryOver();
        await run();
      }),
    0,
  );
}

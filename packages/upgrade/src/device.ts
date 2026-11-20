// The upgrade on a person's device (README.md "设备一面"): continuing as the
// person V0.2 knew on this origin. Their new identity is made here, never by
// a host; their old key and their new DID name each other; and what they
// wrote in V0.2 is converted and signed by them, here.
//
//   1. findOld / readOld: V0.2's keyring and records in this browser
//      (IndexedDB "sibian-os-keys" and "sibian-os-<id16>"), only read.
//   2. continueAs: the did:zu, worked out from its genesis without a
//      network; the genesis goes to the directory when one can be reached.
//      Another device that finds a v02/from for this old identity, signed
//      with this same key, takes that DID instead of making a second.
//   3. the `upgrade` service, a boot-group row granted the types it writes:
//      `link` signs v02/from; `fromHost` reads what the city's host keeps
//      for the person; `carryOver` verifies the V0.2 records it is given
//      (from this browser, and from the host when it can be reached),
//      converts the person's own, and writes them through ctx.store, which
//      keeps them on the device and sends them when the host can be reached.
//      A grant or a follow of Social Layer counts only from a curator or
//      coordinator when signed (BY_OFFICE): those wait until ctx.city shows
//      the person holding such an office (the city gives it back once they
//      have joined), and are signed then.

import { field, fields } from "@pol/boot/config";
import type { CityService, HeldRecord, LinkService, RecordClient } from "@pol/device";
import {
  bodyCid,
  createGenesis,
  heldAt,
  type PlcOperation,
  ROLE_TYPE,
  randomRotationSecret,
  rotationKey,
  type Signer,
  secretKeySigner,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { type Conversion, type ConvertContext, convert, type Plan } from "./convert.ts";
import { SITE_WRITES } from "./convert-site.ts";
import { type AtPath, BY_OFFICE, SOLA_WRITES, settled } from "./convert-sola.ts";
import { collect, type Line, withheld } from "./corpus.ts";
import {
  didLogs,
  FROM_TYPE,
  fromBody,
  type ItemVerdict,
  keyCheckOf,
  type LinkRefusal,
  parseItems,
  parseSola,
  parseTrashed,
  ROSTER_TYPE,
  readFrom,
  readRoster,
  successorStatement,
} from "./records.ts";
import { identityOf } from "./v02.ts";

declare module "cordis" {
  interface Context {
    upgrade: UpgradeService;
  }
}

// ----------------------------------------------------------- V0.2's keys

/** One identity in V0.2's keyring (src/kernel/keyring.js), as far as the upgrade reads it. */
export interface OldIdentity {
  readonly id: string;
  readonly v?: number;
  /** Version 1: the key whose seed is the recovery secret S, the inception key K₀. */
  readonly privateKey?: unknown;
  /** Version 2: the signing key Kⱼ. */
  readonly sign?: { readonly privateKey?: unknown };
}

const enc = new TextEncoder();

/** The 32-byte seed of a V0.2 private key: a CryptoKey, or `{ type: "seed", seed }` where there was no WebCrypto Ed25519. */
export async function seedOf(key: unknown): Promise<Uint8Array> {
  if (key !== null && typeof key === "object" && "seed" in key && key.seed instanceof Uint8Array) return key.seed.slice();
  if (typeof CryptoKey !== "undefined" && key instanceof CryptoKey) {
    return new Uint8Array(await crypto.subtle.exportKey("pkcs8", key)).slice(-32);
  }
  throw new Error("not a V0.2 private key");
}

/** K₁ from the recovery secret: HKDF-SHA256(S, salt "sibian-did-1", info "sign/1"), V0.2's own derivation (src/lib/keyroot.js). */
async function firstSigningSeed(secret: Uint8Array): Promise<Uint8Array> {
  const base = await crypto.subtle.importKey("raw", secret.slice(), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("sibian-did-1"), info: enc.encode("sign/1") },
    base,
    256,
  );
  return new Uint8Array(bits);
}

/**
 * The keys an old identity gives: the one its statement is signed with
 * (K₀ for a keyring of version 1, whose identity number comes from it; Kⱼ for
 * version 2) and the seed its did:zu signs with (Kⱼ, or K₁ derived from S,
 * as the shell's upgrade.ts has always done, so S is never a Zu key).
 */
export async function keysOf(old: OldIdentity): Promise<{ statement: Signer; zuSeed: Uint8Array }> {
  if (old.v === 2) {
    const seed = await seedOf(old.sign?.privateKey);
    return { statement: secretKeySigner(seed), zuSeed: seed };
  }
  const s = await seedOf(old.privateKey);
  const statement = secretKeySigner(s);
  if (identityOf(`did:key:${statement.pub}`) !== old.id) throw new Error("the keyring's key is not this identity's");
  return { statement, zuSeed: await firstSigningSeed(s) };
}

// ------------------------------------------------- V0.2's data in this browser

const KEYRING = "sibian-os-keys";
const RECORDS = "sibian-os-";

/** Opens an existing database, never making one; undefined when this origin has none of that name. */
async function openExisting(idb: IDBFactory, name: string): Promise<IDBDatabase | undefined> {
  const names = (await idb.databases?.()) ?? [];
  if (!names.some((d) => d.name === name)) return undefined;
  return new Promise((resolve, reject) => {
    const req = idb.open(name);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function readAll<T>(db: IDBDatabase, store: string, key?: IDBValidKey): Promise<T[]> {
  return new Promise((resolve) => {
    if (!db.objectStoreNames.contains(store)) return resolve([]);
    const s = db.transaction(store, "readonly").objectStore(store);
    const req = key === undefined ? s.getAll() : s.get(key);
    req.onsuccess = () => resolve(key === undefined ? (req.result as T[]) : req.result === undefined ? [] : [req.result as T]);
    req.onerror = () => resolve([]);
  });
}

/** V0.2's current identity on this origin, if its keyring is here. */
export async function findOld(idb: IDBFactory = indexedDB): Promise<OldIdentity | undefined> {
  const db = await openExisting(idb, KEYRING);
  if (!db) return undefined;
  try {
    const [current] = await readAll<string>(db, "meta", "current");
    return current === undefined ? undefined : (await readAll<OldIdentity>(db, "keys", current))[0];
  } finally {
    db.close();
  }
}

/** The V0.2 records this browser kept for an identity (src/kernel/storage.js), as lines with no tag. */
export async function readOld(id: string, idb: IDBFactory = indexedDB): Promise<Line[]> {
  const db = await openExisting(idb, `${RECORDS}${id.slice(0, 16)}`);
  if (!db) return [];
  try {
    return (await readAll<unknown>(db, "records")).map((rec) => ({ tag: "", raw: JSON.stringify(rec) }));
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------- the identity

/** What continuing as an old identity makes on this device. */
export interface Continued {
  readonly did: string;
  /** The Zu signing key's seed: the person's key on this device. */
  readonly secret: Uint8Array;
  /** The new rotation key: the person saves it (zumind 0033). Undefined when an existing DID was taken. */
  readonly rotation?: { readonly curve: "p256"; readonly secret: Uint8Array };
  /** The genesis to give the directory, before any record goes out. Undefined when the DID existed. */
  readonly genesis?: PlcOperation;
}

/**
 * Continues as an old identity: the did:zu a v02/from already names for it
 * with this same key, or a new one from a genesis made here. Needs no network.
 */
export async function continueAs(old: OldIdentity, known: readonly HeldRecord[] = []): Promise<Continued> {
  const { zuSeed } = await keysOf(old);
  const pub = secretKeySigner(zuSeed).pub;
  const mine = known.filter((r) => r.header.type === FROM_TYPE && r.header.key === old.id && r.header.pub === pub);
  const earliest = mine.sort((a, b) => Number(BigInt(a.header.at) - BigInt(b.header.at)) || a.cid.compare(b.cid))[0];
  if (earliest) return { did: earliest.header.by, secret: zuSeed };
  const rotationSecret = randomRotationSecret("p256");
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", rotationSecret), zuKeys: [pub] });
  return { did, secret: zuSeed, rotation: { curve: "p256", secret: rotationSecret }, genesis: op };
}

// ----------------------------------------------------------- the service

/** What carrying over did. */
export interface Carried {
  readonly written: number;
  /** Paths that hold the same body already. */
  readonly same: number;
  readonly plan: Plan;
  /**
   * Of `plan.done`, the grants and follows (BY_OFFICE) that wait for the person to be a curator or coordinator in the
   * city: the service signs them as soon as ctx.city shows them holding such an office, and so does a later run. They
   * stay unsigned while the person holds neither.
   */
  readonly forOffice: readonly Conversion[];
  /**
   * Set when nothing was signed because this DID's own link to the old
   * identity does not hold by V0.2's evidence on this device (a code the page
   * shows in its own words; linkStatus gives the city's own word).
   */
  readonly refused?: LinkRefusal;
  /** Records the city's host turned down (its word, such as "deny"): the rest are written all the same. */
  readonly turnedDown?: readonly { readonly type: string; readonly key: string; readonly word: string }[];
}

/** The host's word when it turned a record down (the device's RecordError); undefined for any other failure. */
function hostWord(err: unknown): string | undefined {
  if (!(err instanceof Error) || err.name !== "RecordError") return undefined;
  const word = (err as Error & { word?: unknown }).word;
  return typeof word === "string" && word !== "offline" ? word : undefined;
}

export interface UpgradeConfig {
  /**
   * The V0.2 city this origin served. Empty (the device bundle's row): it is
   * read from the v02/roster the city signed, whose key is that number.
   */
  readonly v02City: string;
}

/** The V0.3 types the upgrade writes for a person: its grant (`intercept.keys.types`) lists them. */
export const WRITES = [
  FROM_TYPE,
  "notice/post",
  "ev/event",
  "ev/join",
  "ev/seen",
  "ev/review",
  "ev/hosts",
  "ev/ok",
  "ev/places",
  "arc/item",
  "arc/comment",
  "site/card",
  // A person's site and name (convert-site.ts).
  ...SITE_WRITES,
  // Recordings and the archive's files (convert-tape.ts): the recorder and the sharer sign theirs again.
  "tape/take",
  "tape/part",
  "tape/text",
  "tape/mark",
  "arc/file",
  ...SOLA_WRITES,
] as const;

/** Settings: a V0.2 one is not signed over a word already at its path (the person's own, or anyone's made in V0.3). */
const SETTINGS: ReadonlySet<string> = new Set(SOLA_WRITES);

/** How the city stands for the person now (ctx.city), for the records that count by office (BY_OFFICE). */
interface Office {
  /** Whether `did` was a curator or coordinator when the governance records signed by `at` were applied (officeTerms). */
  readonly counts: (did: string, at: number) => boolean;
  /** Since when the person has been a curator or coordinator without a break; undefined while they are neither. */
  readonly since: number | undefined;
}

const pathOf = (c: Conversion): string => `${c.type}\u0000${c.key}`;

export class UpgradeService extends Service {
  static readonly inject = ["store", "keys"];
  static readonly Config = fields<UpgradeConfig>({ v02City: field.string("") });

  private readonly config: UpgradeConfig;
  /**
   * The store and keys as this row's own. Cordis runs a method on an object
   * traced to its caller, and a context reached through `this` is the
   * caller's; the records are signed under this row's grant, so the calls
   * are made in closures over the context the row was made with.
   */
  private readonly own: {
    readonly query: RecordClient["query"];
    readonly write: RecordClient["write"];
    readonly did: () => string | undefined;
    /** GET a path of the city's host through ctx.link; undefined when there is no link row. */
    readonly get: (path: string) => Promise<Response> | undefined;
    /** The city this page is in (ctx.city); undefined when there is no city row. */
    readonly city: () => CityService | undefined;
    readonly debug: (err: unknown) => void;
  };
  /** What waits for an office, in one object of this row's own (a method called through Cordis sees `this` traced). */
  private readonly w: {
    /** The grants and follows (BY_OFFICE) waiting for their person to hold an office, by city, then by path. */
    readonly forOffice: Map<string, { readonly did: string; readonly list: Map<string, Conversion> }>;
    /** Counts the governance records that arrive: a run that read the city before one came looks again. */
    roleChanges: number;
    /** Signing what waited for an office, one city after another. */
    signing: Promise<void>;
    /** The cities whose signing is queued and not started. */
    readonly due: Set<string>;
  } = { forOffice: new Map(), roleChanges: 0, signing: Promise.resolve(), due: new Set() };

  constructor(ctx: Context, config: UpgradeConfig) {
    super(ctx, "upgrade");
    this.config = config;
    this.own = {
      query: (q) => (ctx.store as RecordClient).query(q),
      write: (input) => (ctx.store as RecordClient).write(input),
      did: () => ctx.keys.did(),
      get: (path) => (ctx.get("link") as LinkService | undefined)?.request(path),
      city: () => ctx.get("city") as CityService | undefined,
      debug: (err) => ctx.logger("upgrade").debug(err),
    };
    // A governance record that arrives may be the city giving the person an office back: what waited for it is signed.
    ctx.on("store/changed", (header) => {
      if (header.type !== ROLE_TYPE || header.to === undefined) return;
      this.w.roleChanges++;
      if (this.w.forOffice.has(header.to)) this.soon(header.to);
    });
  }

  private me(): string {
    const did = this.own.did();
    if (!did) throw new Error("the keys are locked");
    return did;
  }

  /** Writes a path unless its current record has this body already; true when written. */
  private async put(type: string, key: string, to: string, body: ValueMap): Promise<boolean> {
    const held = await this.own.query({ by: this.me(), type, key });
    if (held.some((r) => r.header.to === to && r.header.body?.equals(bodyCid(body)))) return false;
    await this.own.write({ type, key, to, body });
    return true;
  }

  /** What each signer's path of this type and key to the city refers to now. */
  private async atPath(type: string, key: string, to: string): Promise<AtPath[]> {
    const held = await this.own.query({ type, key });
    return held
      .filter((r) => r.header.to === to)
      .map((r) => ({ by: r.header.by, at: Number(r.header.at), v02: r.body?.v02 !== undefined }));
  }

  /**
   * How the city stands for the person now: ctx.city, brought in line with the host when it can be reached (with no
   * network, from what this device holds). Undefined when ctx.city is not this city's, or has not read its chain.
   */
  private async office(cityDid: string): Promise<Office | undefined> {
    const city = this.own.city();
    if (!city || city.now().did !== cityDid) return undefined;
    // Asked of the host now (`force`): what is signed next counts by the office the person holds.
    const view = await city.refresh({ force: true }).catch(() => city.now());
    const terms = view.terms;
    if (!view.loaded || terms === undefined) return undefined;
    const me = this.me();
    const held = terms.filter((t) => t.who === me && (t.role === "curator" || t.role === "coordinator") && t.until === undefined);
    return {
      counts: (did, at) => heldAt(terms, did, "curator", at) || heldAt(terms, did, "coordinator", at),
      since: held.length === 0 ? undefined : Math.min(...held.map((t) => t.from)),
    };
  }

  /**
   * A grant or a follow (BY_OFFICE): "same" when its path is settled, "wait" while the person is not a curator or
   * coordinator in the city, else signed now. It is signed at no earlier a time than the office began, as the city's
   * clock gave it, so a device whose clock is behind the host's does not sign it before the office by its own time.
   */
  private async byOffice(c: Conversion, office: Office | undefined): Promise<"written" | "same" | "wait"> {
    if (settled(c.type, this.me(), await this.atPath(c.type, c.key, c.to), office?.counts ?? (() => false))) return "same";
    if (office?.since === undefined) return "wait";
    await this.own.write({ type: c.type, key: c.key, to: c.to, body: c.body, at: Math.max(Date.now(), office.since) });
    return "written";
  }

  /** Notes which of a run's grants and follows (`gated`) wait for the person's office in the city (`waiting`). */
  private note(city: string, gated: readonly Conversion[], waiting: readonly Conversion[]): void {
    const did = this.me();
    const had = this.w.forOffice.get(city);
    const list = had?.did === did ? had.list : new Map<string, Conversion>();
    for (const c of gated) list.delete(pathOf(c));
    for (const c of waiting) list.set(pathOf(c), c);
    if (list.size === 0) this.w.forOffice.delete(city);
    else this.w.forOffice.set(city, { did, list });
  }

  /** Signs, after what is being signed now, what waits in `city` for the person's office, if they hold one by then. */
  private soon(city: string): void {
    const w = this.w;
    if (w.due.has(city)) return;
    w.due.add(city);
    w.signing = w.signing
      .then(async () => {
        w.due.delete(city);
        const waiting = w.forOffice.get(city);
        if (!waiting || waiting.did !== this.own.did()) return;
        const office = await this.office(city);
        if (office?.since === undefined) return;
        for (const [path, c] of waiting.list) if ((await this.byOffice(c, office)) !== "wait") waiting.list.delete(path);
        if (waiting.list.size === 0 && w.forOffice.get(city) === waiting) w.forOffice.delete(city);
      })
      .catch((err: unknown) => this.own.debug(err));
  }

  /**
   * The person's V0.2 records the city's host keeps for them (and those they
   * refer to), as lines to verify; none when the host cannot be reached now.
   */
  async fromHost(oldId: string): Promise<Line[]> {
    try {
      const res = await this.own.get(`/.well-known/pol-upgrade/v02/${oldId}`);
      if (!res) return [];
      const { recs } = (await res.json()) as { recs?: { raw?: unknown; tags?: unknown }[] };
      const lines: Line[] = [];
      for (const r of recs ?? []) {
        if (typeof r.raw !== "string") continue;
        const tags = Array.isArray(r.tags) ? r.tags.filter((t): t is string => typeof t === "string") : [];
        for (const tag of tags.length > 0 ? tags : [""]) lines.push({ tag, raw: r.raw });
      }
      return lines;
    } catch {
      return [];
    }
  }

  /**
   * V0.2's own verdicts, as the roster the city's host reads carries them:
   * on each archive item, and which of the city's events it had deleted.
   * Each is undefined when the host cannot be reached or has none. Without
   * them, items someone else marked wait (they are "undecided"), and an
   * event anyone deleted is left out.
   */
  async verdictsFromHost(): Promise<{ items?: Map<string, ItemVerdict>; trashed?: Set<string>; sola?: Set<string> }> {
    try {
      const res = await this.own.get("/.well-known/pol-upgrade/items");
      if (!res?.ok) return {};
      const { items, trashed, sola } = (await res.json()) as { items?: unknown; trashed?: unknown; sola?: unknown };
      return {
        ...(items === null || items === undefined ? {} : { items: parseItems(items) }),
        ...(trashed === null || trashed === undefined ? {} : { trashed: parseTrashed(trashed) }),
        ...(sola === null || sola === undefined ? {} : { sola: parseSola(sola) }),
      };
    } catch {
      return {};
    }
  }

  /** Signs the two-way link: the old key's statement naming this DID, inside a v02/from this DID signs. */
  async link(old: OldIdentity, cityDid: string): Promise<boolean> {
    const did = this.me();
    const held = await this.own.query({ by: did, type: FROM_TYPE, key: old.id });
    const { statement } = await keysOf(old);
    // A link this device signed before, with this same key, stands: whether the city takes it is the city's to say (linkStatus).
    const mine = `did:key:${statement.pub}`;
    const same = (_id: string, key: string) =>
      key === mine ? ({ ok: true, check: "did" } as const) : ({ ok: false, code: "key-not-current" } as const);
    if (held.some((r) => r.body && readFrom(r.header, r.body, same).ok)) return false;
    const text = await successorStatement(statement, old.id, did, Date.now());
    return this.put(FROM_TYPE, old.id, cityDid, fromBody(old.id, text));
  }

  /**
   * Whether the city's host holds this old identity as linked, and why not
   * when it refused the link (a LinkRefusal code the page shows in its own
   * words); undefined when the host cannot be reached now.
   */
  async linkStatus(
    oldId: string,
  ): Promise<{ state: "linked"; did: string } | { state: "refused"; code: LinkRefusal } | { state: "none" } | undefined> {
    try {
      const res = await this.own.get(`/.well-known/pol-upgrade/link/${oldId}`);
      if (!res?.ok) return undefined;
      const got = (await res.json()) as { state?: unknown; did?: unknown; code?: unknown };
      if (got.state === "linked" && typeof got.did === "string") return { state: "linked", did: got.did };
      if (got.state === "refused" && typeof got.code === "string") return { state: "refused", code: got.code as LinkRefusal };
      return got.state === "none" ? { state: "none" } : undefined;
    } catch {
      return undefined;
    }
  }

  /**
   * The V0.2 city: this row's config, else the key of the v02/roster the
   * city signed for itself. Undefined when there is neither, as for a city
   * that was not upgraded from V0.2 (or whose roster this device has not read).
   */
  async v02CityOf(cityDid: string): Promise<string | undefined> {
    if (this.config.v02City !== "") return this.config.v02City;
    const rosters = await this.own.query({ by: cityDid, type: ROSTER_TYPE });
    return rosters.find((r) => r.header.to === cityDid)?.header.key;
  }

  /**
   * Converts and signs the person's own V0.2 records among `lines`. Each line
   * is verified first; records of others are read only to know what the
   * person's refer to. Run again when more people have upgraded: what waited
   * for them is written then, and what was written before is left alone. A
   * grant or a follow waits for the person's office in the city (`forOffice`),
   * and one an earlier run signed while they held none is signed again.
   */
  async carryOver(oldId: string, cityDid: string, lines: readonly Line[]): Promise<Carried> {
    const corpus = collect(lines);
    const keyCheck = keyCheckOf(didLogs(corpus));
    const links = new Map<string, string>();
    let held = false;
    let why: LinkRefusal = "not-a-link";
    for (const r of await this.own.query({ to: cityDid, type: FROM_TYPE })) {
      if (!r.body) continue;
      const link = readFrom(r.header, r.body, keyCheck);
      if (link.ok && !links.has(link.id)) links.set(link.id, link.did);
      if (r.header.by === this.me() && r.header.key === oldId) {
        if (link.ok) held = true;
        else why = link.code;
      }
    }
    // Only an identity whose own link holds signs V0.2's records again: a key V0.2 no longer counts (a device
    // left behind when the person rotated their key) does not speak for them.
    if (!held) return { written: 0, same: 0, plan: { done: [], waiting: [] }, forOffice: [], refused: why };
    links.set(oldId, this.me());
    const city = await this.v02CityOf(cityDid);
    if (city === undefined) throw new Error("the city has signed no v02/roster: which V0.2 city it was is not known here");
    const { items, trashed, sola } = await this.verdictsFromHost();
    // The coordinators on the city's roster: V0.2 showed the transcripts they filled in of a take.
    const roster = (await this.own.query({ by: cityDid, type: ROSTER_TYPE })).find((r) => r.header.to === cityDid && r.body);
    const members = roster?.body ? readRoster(roster.body)?.members : undefined;
    const ctx: ConvertContext = {
      city,
      cityDid,
      successor: (id) => links.get(id),
      withheld: withheld(corpus, items),
      ...(items ? { items } : {}),
      ...(trashed ? { trashed } : {}),
      ...(sola ? { sola } : {}),
      ...(members ? { coordinators: new Set(members.filter((m) => m.roles.includes("coordinator")).map((m) => m.id)) } : {}),
    };
    const plan = convert(corpus, ctx, oldId);
    const me = this.me();
    let written = 0;
    let same = 0;
    const gated = plan.done.filter((c) => BY_OFFICE.has(c.type));
    const forOffice: Conversion[] = [];
    const seen = this.w.roleChanges;
    const office = gated.length > 0 ? await this.office(cityDid) : undefined;
    const turnedDown: { type: string; key: string; word: string }[] = [];
    for (const c of plan.done) {
      if (BY_OFFICE.has(c.type)) {
        const word = await this.byOffice(c, office);
        if (word === "wait") forOffice.push(c);
        else if (word === "written") written++;
        else same++;
        continue;
      }
      // A setting (Social Layer's) is the newest word at its path: one this person signed already, or anyone's made
      // in V0.3 (no v02 in its body), stands; the V0.2 one is not signed over it.
      if (SETTINGS.has(c.type) && settled(c.type, me, await this.atPath(c.type, c.key, c.to), () => true)) {
        same++;
        continue;
      }
      try {
        if (await this.put(c.type, c.key, c.to, c.body)) written++;
        else same++;
      } catch (err) {
        // One record the host will not keep (a name while the person is not admitted yet) does not stop the rest.
        const word = hostWord(err);
        if (word === undefined) throw err;
        turnedDown.push({ type: c.type, key: c.key, word });
      }
    }
    this.note(cityDid, gated, forOffice);
    // The city may have given the office back while this ran.
    if (forOffice.length > 0 && this.w.roleChanges !== seen) this.soon(cityDid);
    return { written, same, plan, forOffice, ...(turnedDown.length > 0 ? { turnedDown } : {}) };
  }
}

export { type OldApps, oldApps } from "./old-apps.ts";

export default UpgradeService;

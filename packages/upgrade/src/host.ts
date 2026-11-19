// The upgrade on the host (README.md "主机一面"): reads what V0.2 kept, and
// signs as the city only what is the city's to say. Nothing runs unless the
// operator turns the row on and says where V0.2's data is.
//
// Passes, each of which can run again and then signs nothing new:
//   1. read and verify KEEP/*.jsonl; nothing else in KEEP is opened, apart
//      from KEEP/files/<sha-256> for files a public record names;
//   2. leave out what V0.2 did not give to everyone;
//   3. archive the rest: one v02/record each, signed by the city, the files
//      they name handed to the host's blobs;
//   4. the roster, as v02/roster;
//   5. the city's name, when the city has signed none;
//   6. admissions: when a person on the roster joins with a v02/from link
//      that holds, the city admits them and gives them their roles back,
//      once each (specs/city.md rule 2);
//   7. the rest waits for its authors: GET /.well-known/pol-upgrade/v02/<id>
//      gives a person's public V0.2 records, and those they refer to, for
//      their own device to verify, convert and sign.
//
//   GET /.well-known/pol-upgrade/report    what the last run did
//   GET /.well-known/pol-upgrade/v02/<id>  { recs: [{ raw: <V0.2 record text>, tags }…] }

import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { field, fields } from "@pol/boot/config";
import { CORS, deliver, type HostOptions, type PersonStore, problem, putBlob, type Stat } from "@pol/host";
import type CitiesService from "@pol/host/cities";
import {
  bodyCid,
  type Cid,
  decode,
  fromHex,
  type Header,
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
import { authors, type ConvertContext, convert } from "./convert.ts";
import { bodyOf, type Corpus, collect, type Kept, type Line, linkOf, ofType, type Withheld, withheld } from "./corpus.ts";
import {
  ARCHIVE_TYPE,
  archiveBody,
  blobCidOf,
  FROM_TYPE,
  filesIn,
  INLINE_MAX,
  type KeptFile,
  parseRoster,
  ROSTER_TYPE,
  type Roster,
  readFrom,
  rosterBody,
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
}

export const Config = fields<Config>({
  from: field.string(),
  city: field.string(),
  roster: field.string(),
  keyFile: field.string(),
});

/** The city's own record of its name (packages/host cities.ts). */
const CITY_CARD_TYPE = "pol/city";
const CITY_CARD_KEY = "card";
/** The host's word for a record, or "same": its path holds this body already. */
type Word = Stat | "same";
/** Records delivered to the host in one go. */
const BATCH = 200;

/** What one run did, in counts; written to <data>/upgrade/report.json. */
export interface Report {
  at: number;
  records: number;
  refused: { tag: string; verdict: string; start: string }[];
  withheld: Record<Withheld, number>;
  archived: { signed: number; same: number; failed: number };
  files: { stored: number; held: number; failed: number };
  roster: "signed" | "same" | "failed";
  name: "signed" | "kept" | "none";
  people: { id: string; roles: readonly string[]; did: string | null; convert: number; waiting: number }[];
}

/** Every line of V0.2's tag files, and nothing else in the folder. */
export function readKeep(dir: string): Line[] {
  const lines: Line[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".jsonl")) continue;
    const path = join(dir, file);
    if (!statSync(path).isFile()) continue;
    const tag = decodeURIComponent(file.slice(0, -".jsonl".length));
    for (const raw of readFileSync(path, "utf8").split("\n")) if (raw.trim() !== "") lines.push({ tag, raw });
  }
  return lines;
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

  const storage = ctx.records.storage;
  const out = join(storage.root, "upgrade");
  mkdirSync(out, { recursive: true });
  const stewards = new Set(roster.members.filter((m) => m.roles.includes("coordinator")).map((m) => m.id));
  const memberRoles = new Map(roster.members.map((m) => [m.id, m.roles]));

  let corpus: Corpus | undefined;
  let hidden: Map<string, Withheld> = new Map();
  let report: Report | undefined;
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

  /** Each old identity's new DID, from the v02/from records written to the city that hold; the earliest when two claim one. */
  const successors = (): Map<string, string> => {
    const found = new Map<string, { did: string; at: bigint; cid: string }>();
    const keyKnown = (oldId: string, key: string): boolean =>
      [...(corpus?.records.values() ?? [])].some((r) => r.author === oldId && r.rec.e.key === key);
    for (const store of storage.stores()) {
      for (const { cid, header } of store.select({ type: FROM_TYPE, to: cityDid })) {
        const body = bodyAt(store, header);
        const link = body && readFrom(header, body, keyKnown);
        if (!link?.ok) continue;
        const was = found.get(link.id);
        const at = BigInt(header.at);
        if (!was || at < was.at || (at === was.at && cid.toString() < was.cid))
          found.set(link.id, { did: link.did, at, cid: cid.toString() });
      }
    }
    return new Map([...found].map(([id, x]) => [id, x.did]));
  };

  /** Pass 6: admits each person on the roster who joined with a link that holds, then gives back their roles, once each. */
  const admitAll = async (): Promise<void> => {
    for (const [oldId, did] of successors()) {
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

  const run = async (): Promise<void> => {
    const started = Date.now();
    // Passes 1 and 2.
    const c = collect(readKeep(from));
    corpus = c;
    hidden = withheld(c, stewards);
    const counts: Record<Withheld, number> = { self: 0, held: 0, private: 0, dropped: 0 };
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
    const words = await keepAsCity(items);
    const archived = { signed: 0, same: 0, failed: 0 };
    for (const w of words) {
      if (w === "same") archived.same++;
      else if (w === "ok") archived.signed++;
      else archived.failed++;
    }
    const files = { stored: 0, held: 0, failed: 0 };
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
      if (n !== undefined && (await keepAsCity([{ type: CITY_CARD_TYPE, key: CITY_CARD_KEY, body: { name: n } }]))[0] === "ok")
        named = "signed";
    }

    // Pass 6, and what waits for each person (pass 7).
    await admitAll();
    const links = successors();
    const ctxOf: ConvertContext = {
      city: config.city,
      cityDid,
      successor: (id) => links.get(id),
      withheld: hidden,
      members: new Set(memberRoles.keys()),
    };
    const plan = convert(c, ctxOf);
    const people = [...new Set([...authors(c, hidden), ...memberRoles.keys()])].sort().map((id) => ({
      id,
      roles: memberRoles.get(id) ?? [],
      did: links.get(id) ?? null,
      convert: plan.done.filter((x) => x.author === id).length,
      waiting: plan.waiting.filter((x) => x.author === id).length,
    }));

    report = {
      at: started,
      records: c.records.size,
      refused: [...c.refused],
      withheld: counts,
      archived,
      files,
      roster: rosterWord === "ok" ? "signed" : rosterWord === "same" ? "same" : "failed",
      name: named,
      people,
    };
    writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    log.info(
      "V0.2: %d records, %d archived now, %d already, %d left out, %d refused",
      c.records.size,
      archived.signed,
      archived.same,
      hidden.size,
      c.refused.length,
    );
  };

  /** A person's public V0.2 records, and the ones they refer to, for their own device to check and convert. */
  const recordsOf = (oldId: string): { raw: string; tags: string[] }[] => {
    const c = corpus;
    if (!c) return [];
    const picked = new Set<string>();
    const pick = (id: string | undefined): void => {
      const r = id === undefined ? undefined : c.records.get(id);
      if (r && !hidden.has(r.id)) picked.add(r.id);
    };
    for (const r of c.records.values()) {
      if (r.author !== oldId || hidden.has(r.id)) continue;
      pick(r.id);
      // One step out: the event a join names, the item a comment names; the event a review names.
      for (const link of r.rec.e.links) pick(link);
    }
    // The records of others that refer to theirs, so the device can tell what was taken down or hidden.
    for (const r of c.records.values()) if (r.rec.e.links.some((l) => picked.has(l) && c.records.get(l)?.author === oldId)) pick(r.id);
    return [...picked].sort().map((id) => {
      const r = c.records.get(id) as Kept;
      return { raw: r.raw, tags: [...r.tags] };
    });
  };

  ctx.on("records/kept", (header) => {
    if (header.to !== cityDid || header.by === cityDid) return;
    if (header.type !== FROM_TYPE && header.type !== ROLE_TYPE) return;
    // Once the delivery that brought it has returned.
    setTimeout(() => void queue(admitAll), 0);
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
        await run();
      }),
    0,
  );
}

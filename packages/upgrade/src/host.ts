import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { setImmediate as yieldToRequests } from "node:timers/promises";
import { type ClockLike, clockNow } from "@pol/app-kit";
import { field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { CORS, problem } from "@pol/boot/http";
import type { Credentials, HostOptions, Stat } from "@pol/host";
import type CitiesService from "@pol/host/cities";
import {
  bodyCid,
  type Cid,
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
import { carryKeys, carrySola, readOldKeys, readOldSola } from "./carry.ts";
import { authors, type ConvertContext, convert, type LeftOut, type Plan } from "./convert.ts";
import { blobRefsIn } from "./convert-site.ts";
import { type AtPath, BY_OFFICE, citySkips, settled } from "./convert-sola.ts";
import { inlinePictures } from "./convert-tape.ts";
import { bodyOf, type Corpus, collectSliced, type Kept, linkOf, ofType, type Withheld, withheld } from "./corpus.ts";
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
  readonly from: string;
  readonly city: string;
  readonly roster: string;
  readonly keyFile: string;
  readonly keys: string;
  readonly sola: string;
  readonly prepared: string;
  readonly settleMs: Volatile<number>;
}

export const Config = fields<Config>({
  from: field.string(),
  city: field.string(),
  roster: field.string(),
  keyFile: field.string(),
  keys: field.string(""),
  sola: field.string(""),
  prepared: field.string(""),
  settleMs: field.volatile(field.integer(0, 600_000, 500)),
});

const CITY_CARD_TYPE = "pol/city";
const CITY_CARD_KEY = "card";
const LOGO = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;

import {
  BATCH,
  bodyAt,
  DEFAULT_TYPE,
  isMap,
  keptFile,
  NAME_TYPE,
  type Report,
  readDidFiles,
  readDropped,
  readKeep,
  SEALED_OWN,
  SITE_FILE_TYPES,
  sitesFile,
  urgency,
  type Word,
  whileBusy,
} from "./host-read.ts";

export { type Report, readDidFiles, readDropped, readKeep, type Word, whileBusy };

export function apply(ctx: Context, config: LiveFields<Config>): void {
  const nowMs = (): number => clockNow(ctx.get("clock") as ClockLike | undefined);
  const cities = ctx.cities as CitiesService;
  const log = ctx.logger("upgrade");
  if (!isId(config.city)) throw new Error(`upgrade: city is not a V0.2 city id: ${config.city}`);
  const from = resolve(config.from);
  if (!existsSync(from) || !statSync(from).isDirectory()) throw new Error(`upgrade: no V0.2 folder at ${from}`);
  const roster: Roster = parseRoster(JSON.parse(readFileSync(resolve(config.roster), "utf8")));
  if (roster.city !== config.city) throw new Error("upgrade: the roster is of another city");
  const keys = JSON.parse(readFileSync(resolve(config.keyFile), "utf8")) as { did?: unknown; secret?: unknown };
  if (typeof keys.did !== "string" || typeof keys.secret !== "string") throw new Error("upgrade: the key file has no did and secret");
  const cityDid = keys.did;
  const signer: Signer = secretKeySigner(fromHex(keys.secret));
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

  const queue = (task: () => Promise<void>): Promise<void> => {
    work = work
      .then(async () => {
        if (!closed) await task();
      })
      .catch((err: unknown) => log.warn("the upgrade stopped: %s", err instanceof Error ? (err.stack ?? err.message) : String(err)));
    return work;
  };

  const archiveOpts: Partial<HostOptions> = { maxBlobTotalBytes: Number.MAX_SAFE_INTEGER };

  const keepAsCity = async (items: readonly { type: string; key: string; body: ValueMap }[]): Promise<Word[]> => {
    const words: Word[] = [];
    for (let i = 0; i < items.length; i += BATCH) {
      if (i) await yieldToRequests();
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
          nowMs(),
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
      const stat = await ctx.records.deliver({ recs, blocks }, archiveOpts);
      recs.forEach((h, n) => {
        words[slots[n] as number] = stat[recordCid(h).toString()] ?? "bad";
      });
    }
    return words;
  };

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
          nowMs(),
          current.map((r) => r.header.at),
          lastAt,
        );
        lastAt = at;
        const prev = current.map((r) => r.cid);
        recs.push(await signRecord({ by: cityDid, to: cityDid, type: path.type, key: path.key, at, prev, body: null }, signer));
        slots.push(i + j);
      }
      if (recs.length === 0) continue;
      const stat = await ctx.records.deliver({ recs, blocks: {} }, archiveOpts);
      recs.forEach((h, n) => {
        words[slots[n] as number] = stat[recordCid(h).toString()] ?? "bad";
      });
    }
    return words;
  };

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

  const signRole = async (body: ValueMap, key: string, acts: readonly Cid[] = []): Promise<Stat> => {
    for (let attempt = 0; ; attempt++) {
      const latest = cities.chain(cityDid).chain.at(-1);
      const prev = latest ? [latest.cid, ...acts.filter((c) => !c.equals(latest.cid))] : [...acts];
      const ats = prev.map((c) => storage.atOf(c)).filter((a): a is number | bigint => a !== undefined);
      const header = await signRecord(
        { by: cityDid, to: cityDid, type: ROLE_TYPE, key, at: nextAt(nowMs(), ats), prev, body: bodyCid(body) },
        signer,
      );
      const stat = await ctx.records.deliver({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }, archiveOpts);
      const word = stat[recordCid(header).toString()] ?? "bad";
      if (word !== "stale" || attempt >= 3) return word;
    }
  };

  let refusals = new Map<string, LinkRefusal>();
  let linkKeys = new Map<string, string>();
  let known = new Map<string, { name?: string; handle?: { name: string; id: string; at: number } }>();
  let preparedCount: Report["prepared"] = { read: 0, carried: 0, ownFirst: [], kept: 0, refused: 0 };
  let prepared = new Map<string, Prepared>();

  let links: Map<string, string> | undefined;

  const successors = (): Map<string, string> => {
    if (links) return links;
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
    links = new Map([...found].map(([id, x]) => [id, x.did]));
    return links;
  };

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

  const paths = new Map<string, AtPath[]>();

  const atPath = (type: string, key: string): AtPath[] => {
    const had = paths.get(`${type}\n${key}`);
    if (had) return had;
    const out: AtPath[] = [];
    for (const store of storage.holders({ type, to: cityDid })) {
      const top = resolvePath(store.atPath(type, key), storage.lookup).current[0];
      if (top && top.header.to === cityDid)
        out.push({ by: top.header.by, at: Number(top.header.at), v02: bodyAt(store, top.header)?.v02 !== undefined });
    }
    paths.set(`${type}\n${key}`, out);
    return out;
  };

  let planned: { links: string; plan: Plan; done: Map<string, Plan["done"][number][]>; waiting: Map<string, number> } | undefined;
  const planFor = (c: Corpus, now: ReadonlyMap<string, string>): NonNullable<typeof planned> => {
    const sig = JSON.stringify([...now].sort());
    if (planned?.links === sig) return planned;
    const plan = convert(c, convertContext(now));
    const done = new Map<string, Plan["done"][number][]>();
    for (const x of plan.done) {
      const mine = done.get(x.author);
      if (mine) mine.push(x);
      else done.set(x.author, [x]);
    }
    const waiting = new Map<string, number>();
    for (const x of plan.waiting) waiting.set(x.author, (waiting.get(x.author) ?? 0) + 1);
    planned = { links: sig, plan, done, waiting };
    return planned;
  };

  const peopleOf = (c: Corpus, now: ReadonlyMap<string, string>): Report["people"] => {
    const terms = cities.terms(cityDid);
    const counts = (did: string, at: number): boolean => heldAt(terms, did, "curator", at) || heldAt(terms, did, "coordinator", at);
    const { done, waiting } = planFor(c, now);
    return [...new Set([...authors(c, hidden), ...memberRoles.keys()])].sort().map((id) => {
      const did = now.get(id);
      const mine = done.get(id) ?? [];
      return {
        id,
        roles: memberRoles.get(id) ?? [],
        did: did ?? null,
        ...(refusals.has(id) ? { refused: refusals.get(id) as LinkRefusal } : {}),
        convert: mine.length,
        waiting: waiting.get(id) ?? 0,
        office: mine.filter((x) => BY_OFFICE.has(x.type) && !settled(x.type, did ?? "", atPath(x.type, x.key), counts)).length,
      };
    });
  };

  let written = "";
  const writeReport = (r: Report): void => {
    const text = `${JSON.stringify(r, null, 2)}\n`;
    if (text === written) return;
    writeFileSync(join(out, "report.json"), text);
    written = text;
  };

  const refreshPeople = (): void => {
    const c = corpus;
    if (!c || !report) return;
    report.people = peopleOf(c, successors());
    writeReport(report);
  };

  const said = new Map<string, string>();
  const admitted = new Map<string, string>();

  const admitAll = async (): Promise<void> => {
    const now = successors();
    const unsaid = [...now].filter(([oldId, did]) => said.get(oldId) !== did);
    const words = await whileBusy(
      unsaid.map(([oldId, did]) => ({ type: LINK_TYPE, key: oldId, body: { id: oldId, did } })),
      keepAsCity,
    );
    words.forEach((w, i) => {
      const [oldId, did] = unsaid[i] as [string, string];
      if (w === "ok" || w === "same") said.set(oldId, did);
      else log.warn("the city's word on who continues %s was not kept: %s", oldId, w);
    });
    const open = [...now].filter(([oldId, did]) => memberRoles.has(oldId) && admitted.get(oldId) !== did);
    if (open.length === 0) return;
    let joins: Map<string, { cid: Cid } | undefined> | undefined;
    for (const [oldId, did] of open) {
      const roles = memberRoles.get(oldId) as readonly string[];
      if (!cities.state(cityDid).residents.has(did)) {
        if (!joins) {
          joins = new Map();
          for (const r of cities.chain(cityDid).chain)
            if (r.header.by === r.body?.who && r.body.kind === "resident") joins.set(r.header.by, r.body.ok ? r : undefined);
        }
        const join = joins.get(did);
        if (!join) continue;
        const word = await signRole({ who: did, kind: "resident", ok: true }, `admit-${join.cid.toString().slice(-16)}`, [join.cid]);
        if (word !== "ok" && word !== "deny") log.warn("the admission of %s was not kept: %s", did, word);
        if (!cities.state(cityDid).residents.has(did)) continue;
      }
      let all = true;
      for (const role of roles) {
        const key = `v02-${role}-${oldId}`;
        if ((storage.existing(cityDid)?.atPath(ROLE_TYPE, key).length ?? 0) > 0) continue;
        const word = await signRole({ who: did, kind: role, ok: true }, key);
        if (word === "ok") log.info("the city gave %s back the role %s", did, role);
        else {
          all = false;
          log.warn("the role %s of %s was not kept: %s", role, did, word);
        }
      }
      if (all) admitted.set(oldId, did);
    }
  };

  const oldName = (c: Corpus): string | undefined => {
    const named = (r: Kept): string => (typeof bodyOf(r).name === "string" ? (bodyOf(r).name as string).trim().slice(0, 40) : "");
    const edits = ofType(c, "polis/edit").filter((r) => linkOf(r, 0) === config.city && stewards.has(r.author ?? "") && named(r) !== "");
    const last = edits.at(-1) ?? c.records.get(config.city);
    return last && named(last) !== "" ? named(last) : undefined;
  };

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

  const notCarried = (c: Corpus): string[] => {
    const said = (type: string): boolean => ofType(c, type).some((r) => linkOf(r, 0) === config.city);
    const lastLogo = ofType(c, "polis/logo")
      .filter((r) => linkOf(r, 0) === config.city)
      .at(-1);
    const lostLogo =
      lastLogo !== undefined && typeof bodyOf(lastLogo).src === "string" && bodyOf(lastLogo).src !== "" && oldLook(c).logo === "";
    return [...(lostLogo ? ["logo"] : []), ...(said("polis/home") ? ["home"] : []), ...(said("polis/open") ? ["open"] : [])];
  };

  const carryOver = (): void => {
    if (oldKeys) {
      const { words, written } = carryKeys(ctx.records.cityKeys(cityDid), oldKeys.keys);
      serviceKeys = words;
      for (const service of written) ctx.emit("svc/key", service);
      log.info("the city's keys from V0.2: %s", JSON.stringify(words));
    }
    if (oldSola) {
      solaLogin = carrySola(ctx.records.solaCredentials(cityDid), oldSola);
      log.info("the city's Social Layer login from V0.2: %s", solaLogin);
    }
  };

  const run = async (): Promise<void> => {
    const started = nowMs();
    const c = await collectSliced(readKeep(from));
    corpus = c;
    keyCheck = keyCheckOf(didLogs(c, readDidFiles(from)), started);
    const dropped = readDropped(from);
    hidden = withheld(c, roster.items, dropped);
    links = undefined;
    planned = undefined;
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

    const items: { type: string; key: string; body: ValueMap }[] = [];
    const uploads = new Map<string, { file: KeptFile; bytes?: Uint8Array }>();
    let since = performance.now();
    for (const r of c.records.values()) {
      if (performance.now() - since >= 50) {
        await yieldToRequests();
        since = performance.now();
      }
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
    if (dropped.size > 0) {
      const dropArchived = [...dropped].map((key) => ({ type: ARCHIVE_TYPE, key }));
      const removed = await whileBusy(dropArchived, removeAsCity);
      removed.forEach((w, i) => {
        if (w !== "ok" && w !== "same") log.warn("the dropped V0.2 record %s was not removed: %s", dropArchived[i]?.key, w);
      });
    }
    const files = { stored: 0, held: 0, failed: 0, missing: 0 };
    for (const { file, bytes } of uploads.values()) {
      if (performance.now() - since >= 50) {
        await yieldToRequests();
        since = performance.now();
      }
      const stream = bytes
        ? new Blob([bytes.slice()]).stream()
        : (Readable.toWeb(createReadStream(join(from, "files", file.hash))) as ReadableStream<Uint8Array>);
      const got = await ctx.records.putBlob(blobCidOf(file.hash), stream, file.size, archiveOpts);
      if (got === "stored") files.stored++;
      else if (got === "held") files.held++;
      else {
        files.failed++;
        log.warn("the file %s was not kept: %s", file.hash, got);
      }
    }

    const [rosterWord] = await keepAsCity([{ type: ROSTER_TYPE, key: config.city, body: rosterBody(roster) }]);

    let named: Report["name"] = "kept";
    if ((storage.existing(cityDid)?.atPath(CITY_CARD_TYPE, CITY_CARD_KEY).length ?? 0) === 0) {
      const n = oldName(c);
      named = "none";
      const { about, logo } = oldLook(c);
      const body =
        n === undefined
          ? undefined
          : { name: n, ...(about === "" ? {} : { about }), ...(logo === "" ? {} : { logo }), admit: cities.admission() };
      if (body && (await keepAsCity([{ type: CITY_CARD_TYPE, key: CITY_CARD_KEY, body }]))[0] === "ok") named = "signed";
    }

    const asStarted = nowMs();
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
    const authorRemoved = (oldId: string, type: string, key: string, linked: ReadonlyMap<string, string>): boolean => {
      const did = linked.get(oldId);
      if (!did) return false;
      const held = storage.existing(did)?.atPath(type, key) ?? [];
      return held.length > 0 && resolvePath(held, storage.lookup).refersTo === null;
    };
    const linkedBeforeReadings = successors();
    const ordered = [...reading.done]
      .filter((x) => !authorRemoved(x.author, x.type, x.key, linkedBeforeReadings))
      .sort((x, y) => urgency(x.type) - urgency(y.type));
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
    const readingDropped = (body: ValueMap | undefined): boolean => {
      if (!isReadingBody(body)) return false;
      const v02 = body?.v02 as ValueMap;
      if (typeof v02.by === "string" && dropped.has(v02.by)) return true;
      if (typeof v02.id === "string" && dropped.has(v02.id)) return true;
      return Array.isArray(v02.from) && v02.from.some((id) => typeof id === "string" && dropped.has(id));
    };
    const readingAuthorRemoved = (type: string, body: ValueMap | undefined): boolean => {
      if (!isReadingBody(body)) return false;
      const v02 = body?.v02 as ValueMap;
      return typeof v02.by === "string" && typeof v02.key === "string" && authorRemoved(v02.by, type, v02.key, linkedBeforeReadings);
    };
    const stale = new Set<string>();
    const cityStore = storage.existing(cityDid);
    for (const { header } of cityStore?.select({}) ?? []) {
      if (header.by !== cityDid || header.to !== cityDid || kept.has(header.key) || header.type.startsWith("v02")) continue;
      if (isReadingBody(bodyAt(cityStore, header))) stale.add(`${header.type}\n${header.key}`);
    }
    const dropReadings: { type: string; key: string }[] = [];
    for (const path of stale) {
      const [type = "", key = ""] = path.split("\n");
      const { refersTo } = resolvePath(storage.existing(cityDid)?.atPath(type, key) ?? [], storage.lookup);
      if (!refersTo) continue;
      const readingBody = bodyAt(storage.existing(cityDid), refersTo.header);
      if ((dropped.size > 0 && readingDropped(readingBody)) || readingAuthorRemoved(type, readingBody)) {
        dropReadings.push({ type, key });
      } else {
        as.stale++;
      }
    }
    if (dropReadings.length > 0) {
      const removed = await whileBusy(dropReadings, removeAsCity);
      removed.forEach((w, i) => {
        if (w !== "ok" && w !== "same") {
          as.stale++;
          log.warn("the dropped reading %s (%s) was not removed: %s", dropReadings[i]?.key, dropReadings[i]?.type, w);
        }
      });
    }
    for (const { file, bytes } of inlinePictures(c, hidden).values()) {
      const got = await ctx.records.putBlob(blobCidOf(file.hash), new Blob([bytes.slice()]).stream(), file.size, archiveOpts);
      if (got === "stored") files.stored++;
      else if (got === "held") files.held++;
      else if (got !== "unreferred") files.failed++;
    }
    for (const x of reading.done) {
      for (const { file, bytes } of x.files ?? []) {
        const got = await ctx.records.putBlob(blobCidOf(file.hash), new Blob([bytes.slice()]).stream(), file.size, archiveOpts);
        if (got === "stored") files.stored++;
        else if (got === "held") files.held++;
        else {
          files.failed++;
          log.warn("the file %s of the take %s was not kept: %s", file.hash, x.key, got);
        }
      }
    }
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
        const got = await ctx.records.putBlob(blobCidOf(file.hash), stream, size, archiveOpts);
        if (got === "stored") files.stored++;
        else if (got === "held") files.held++;
        else {
          files.failed++;
          log.warn("the site file %s of %s was not kept: %s", file.hash, x.author, got);
        }
      }
    }
    as.ms = nowMs() - asStarted;
    if (!roster.listed) log.warn("THE ROSTER HAS NO listed: V0.2's calendar is not known, so no event of the city's reading is listed");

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

    await admitAll();
    const now = successors();
    const ours = reading.done.filter((x) => {
      const id = x.from[0];
      return x.type === "ev/event" && x.body.src === undefined && id !== undefined && roster.listed?.has(id) === true && !now.has(x.author);
    });
    const takenWords = await whileBusy(
      ours.map((x) => ({ type: x.type, key: x.key, body: x.body })),
      keepAsCity,
    );
    const takenOver: Report["takenOver"] = { signed: 0, same: 0, failed: 0 };
    takenWords.forEach((w, i) => {
      if (w === "ok") takenOver.signed++;
      else if (w === "same") takenOver.same++;
      else {
        takenOver.failed++;
        log.warn("the city did not take over the event %s: %s", ours[i]?.from[0], w);
      }
    });
    const { plan } = planFor(c, now);
    const leftOut: Record<LeftOut, number> = { hidden: 0, private: 0, dropped: 0, undecided: 0 };
    for (const l of plan.left ?? []) leftOut[l.why]++;
    const people = peopleOf(c, now);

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
      takenOver,
      people,
    };
    writeReport(report);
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
      if (hidden.has(r.id) && !(hidden.get(r.id) === "self" && SEALED_OWN.has(r.rec.e.type))) continue;
      picked.add(r.id);
      for (const link of r.rec.e.links) pick(link);
    }
    for (const r of c.records.values()) if (r.rec.e.links.some((l) => picked.has(l) && c.records.get(l)?.author === oldId)) pick(r.id);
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

  ctx.on("records/check", (header) => {
    if (header.type !== FROM_TYPE || header.to !== cityDid || header.body === null) return undefined;
    const linked = successors().get(header.key);
    return linked !== undefined && linked !== header.by ? "deny" : undefined;
  });

  const linkWord = (
    oldId: string,
  ): { state: "linked"; did: string; key?: string } | { state: "refused"; code: LinkRefusal; why: string } | { state: "none" } => {
    const did = successors().get(oldId);
    const key = linkKeys.get(oldId);
    if (did) return { state: "linked", did, ...(key === undefined ? {} : { key }) };
    const code = refusals.get(oldId);
    return code ? { state: "refused", code, why: LINK_WHY[code] } : { state: "none" };
  };

  let due: { admit: boolean } | undefined;
  const lookAgain = (admit: boolean): void => {
    if (due) {
      due.admit ||= admit;
      return;
    }
    due = { admit };
    setTimeout(
      () =>
        void queue(async () => {
          const asked = due;
          due = undefined;
          if (asked?.admit) await admitAll();
          refreshPeople();
        }),
      readLive(config.settleMs),
    );
  };

  ctx.on("records/kept", (header) => {
    if (header.to !== cityDid) return;
    if (header.type === FROM_TYPE) links = undefined;
    if (BY_OFFICE.has(header.type)) paths.delete(`${header.type}\n${header.key}`);
    if (header.by === cityDid) return;
    if (header.body === null) {
      void queue(async () => {
        const now = successors();
        const toDrop: { type: string; key: string }[] = [];
        for (const [oldId, did] of now) {
          if (did !== header.by) continue;
          const held = storage.existing(did)?.atPath(header.type, header.key) ?? [];
          if (held.length === 0 || resolvePath(held, storage.lookup).refersTo !== null) continue;
          const rKey = asKey(oldId, header.type, header.key);
          const { refersTo } = resolvePath(storage.existing(cityDid)?.atPath(header.type, rKey) ?? [], storage.lookup);
          if (refersTo && isReadingBody(bodyAt(storage.existing(cityDid), refersTo.header))) {
            toDrop.push({ type: header.type, key: rKey });
          }
        }
        if (toDrop.length > 0) await whileBusy(toDrop, removeAsCity);
      });
    }
    if (header.type === ROLE_TYPE) admitted.clear();
    const admits = header.type === FROM_TYPE || header.type === ROLE_TYPE;
    if (!admits && !BY_OFFICE.has(header.type)) return;
    lookAgain(admits);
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

  const releaseReady = ctx.http.holdReady("upgrade");
  setTimeout(
    () =>
      void queue(async () => {
        await cities.settled();
        if (cities.city() !== cityDid)
          throw new Error(`the key file is of ${cityDid}, but this host operates ${cities.city() ?? "no city"}`);
        carryOver();
        await run();
      }).finally(releaseReady),
    0,
  );
}

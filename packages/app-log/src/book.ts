// 日志's model (model.ts): every signed record this device holds, read into
// one source; every record checked again; the records written to a file the
// person keeps, and read back from one.
//
// What it reads: every record the store holds, replaced and removed ones
// included, and the ones written here that the host refused. What it keeps:
// records from a file, each checked first as a record from anywhere else is
// (specs/record.md "Verifying a Record"), through the store's own `accept`.
//
// It reads only while someone looks (a subscription to the source, or an
// action that needs the records): reading every record on every change while
// a new device takes in the city's thousands of records kept its page busy
// for minutes. While someone looks, records that arrive together are read
// once per READ_MS. A reading reads this device alone; it asks the host
// nothing.

import { cell, type Source } from "@pol/app-kit";
import type { PolLoader } from "@pol/boot";
import { compareCid, type ProjectionSource } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import {
  bodyMatches,
  type Cid,
  DidResolver,
  encode,
  type Header,
  type Invalid,
  ResolveError,
  toJson,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import type { Context } from "cordis";
import { type Incoming, readArchive, writeArchive } from "./archive.ts";
import type {
  LogBook,
  LogCheck,
  LogExportKind,
  LogFailure,
  LogImport,
  LogModel,
  LogRecord,
  LogRefusal,
  LogSigner,
  LogStats,
} from "./model.ts";
import { type LogFoldEntry, logRecordsUnit } from "./unit.ts";

/** The directory the store checks keys against when its row says nothing (packages/device records.ts). */
const DIRECTORY = "https://plc.zuzalu.ink";

/** Why a record does not check, in words for the person (the kinds of specs/record.md "Verifying a Record"). */
const WHY: Readonly<Record<Invalid | "body" | "gone", string>> = {
  shape: "不是一条记录。",
  did: "签名者或收件人不是认得的身份。",
  path: "类型或键写得不对。",
  prev: "它跟着的记录写得不对。",
  sig: "签名对不上。",
  pub: "签名的钥匙不是签名者的钥匙。",
  at: "时间不晚于它跟着的记录。",
  body: "正文和它的指纹对不上。",
  gone: "签名者的身份查不到。",
};
const UNREACHABLE = "现在读不到签名者的钥匙，联网后再试一次。";
/** Handing records over in person waits on a direct link between devices, which pol does not have yet (pol-said). */
const NO_TRANSPORT = "暂不支持当面传递，请使用导出和导入。";

/** While someone looks, records that arrive together are read once per this many milliseconds. */
const READ_MS = 250;

interface Held {
  readonly record: LogRecord;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

const EMPTY: LogBook = {
  records: [],
  byId: new Map(),
  stats: { authors: 0, mine: 0, pending: 0, refused: 0 },
  signers: {},
};

/** The record types a row's grants let it sign as the person (keys.types). */
function signs(grants: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = grants.keys;
  if (keys === null || typeof keys !== "object") return [];
  const types: unknown = (keys as Record<string, unknown>).types;
  return Array.isArray(types) ? types.filter((x): x is string => typeof x === "string") : [];
}

/** The list's row for a record; the one it had before when nothing of it changed. */
function recordOf(id: string, header: Header, pending: boolean, refused: string | undefined, was: LogRecord | undefined): LogRecord {
  if (was && was.pending === pending && was.refused === refused) return was;
  return {
    id,
    type: header.type,
    key: header.key,
    by: header.by,
    to: header.to,
    at: Number(header.at),
    prev: header.prev.map((c: Cid) => c.toString()),
    removal: header.body === null,
    pending,
    refused,
  };
}

const sameStats = (a: LogStats, b: LogStats): boolean =>
  a.authors === b.authors && a.mine === b.mine && a.pending === b.pending && a.refused === b.refused;

function sameSigners(a: Readonly<Record<string, LogSigner>>, b: Readonly<Record<string, LogSigner>>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => a[k]?.title === b[k]?.title && a[k]?.name === b[k]?.name);
}

const sameList = (a: readonly LogRecord[], b: readonly LogRecord[]): boolean => a.length === b.length && a.every((r, i) => r === b[i]);

export function logModel(ctx: Context): LogModel {
  const store: RecordClient = ctx.store;
  const m = {
    held: new Map<string, Held>(),
    book: cell<LogBook>(EMPTY),
    /** How many look at the records now. */
    looking: 0,
    reading: undefined as Promise<void> | undefined,
    again: false,
    /** The store changed since the last reading: read again when someone looks. */
    dirty: true,
    /** Active projection unit while at least one viewer looks; disposed as soon as nobody looks. */
    watch: undefined as ProjectionSource<readonly LogFoldEntry[]> | undefined,
    unsub: undefined as (() => void) | undefined,
  };

  const me = (): string => ctx.get("keys")?.did() ?? "";

  /**
   * The app on this device that signs `type`, as 设置's 数据 names it (packages/app-hall appFor): the installed apps,
   * then the rows that came with pol and have a page; of those that may, the one that signs most types of its prefix.
   */
  const signerOf = (): ((type: string) => LogSigner | undefined) => {
    const apps = ctx.get("apps");
    const rows = [
      ...(apps?.list() ?? []).map((a) => ({ title: a.title, name: a.publisher === "pol" ? a.name : undefined, signs: signs(a.grants) })),
      ...(apps?.shipped() ?? [])
        .filter((r) => r.home !== undefined)
        .map((r) => ({ title: r.title, name: r.id.replace(/^app-/, ""), signs: signs(r.grants) })),
    ];
    return (type) => {
      const prefix = `${type.split("/")[0]}/`;
      let best: { row: (typeof rows)[number]; n: number } | undefined;
      for (const row of rows) {
        if (!row.signs.includes(type)) continue;
        const n = row.signs.filter((x) => x.startsWith(prefix)).length;
        if (!best || n > best.n) best = { row, n };
      }
      if (!best) return undefined;
      return best.row.name === undefined ? { title: best.row.title } : { title: best.row.title, name: best.row.name };
    };
  };

  /** The book from what is held, who is here and the apps here; the parts that did not change keep their references. */
  const publish = (): void => {
    const was = m.book.getSnapshot();
    const order = [...m.held.values()].map((h) => h.record).sort((a, b) => a.at - b.at || compareCid(a.id, b.id));
    const records = sameList(order, was.records) ? was.records : order;
    const who = me();
    const authors = new Set<string>();
    let mine = 0;
    let pending = 0;
    let refused = 0;
    for (const r of records) {
      authors.add(r.by);
      if (r.by === who) mine += 1;
      if (r.pending) pending += 1;
      if (r.refused !== undefined) refused += 1;
    }
    const counted = { authors: authors.size, mine, pending, refused };
    const signer = signerOf();
    const named: Record<string, LogSigner> = {};
    for (const type of new Set(records.map((r) => r.type))) {
      const app = signer(type);
      if (app) named[type] = app;
    }
    const next: LogBook = {
      records,
      byId: records === was.records ? was.byId : new Map(records.map((r) => [r.id, r])),
      stats: sameStats(counted, was.stats) ? was.stats : counted,
      signers: sameSigners(named, was.signers) ? was.signers : named,
    };
    if (next.records === was.records && next.stats === was.stats && next.signers === was.signers) return;
    m.book.set(next);
  };

  // Everything the store holds, folded into memory.
  const applyFolded = async (entries: readonly LogFoldEntry[]): Promise<void> => {
    m.dirty = false;
    const before = m.book.getSnapshot().byId;
    const held = new Map<string, Held>();
    for (const entry of entries) {
      const was = before.get(entry.id);
      const record = was && was.pending === entry.record.pending && was.refused === undefined ? was : entry.record;
      held.set(entry.id, { record, header: entry.header, body: entry.body });
    }
    for (const { entry, word } of store.refused()) {
      const body = await store.bodyOf(entry);
      held.set(entry.id, { record: recordOf(entry.id, entry.header, false, word, before.get(entry.id)), header: entry.header, body });
    }
    m.held = held;
    publish();
  };
  const readAll = async (): Promise<void> => {
    if (m.watch) {
      await applyFolded(await m.watch.settled());
      return;
    }
    const unit = logRecordsUnit(READ_MS);
    let state = unit.init();
    for (const r of await store.query({ all: true })) state = unit.apply(state, r);
    await applyFolded(unit.view(state));
  };
  /** One reading at a time, and once more when records changed during it. */
  const reload = (): Promise<void> => {
    if (m.reading) {
      m.again = true;
      return m.reading;
    }
    m.reading = (async () => {
      try {
        do {
          m.again = false;
          await readAll();
        } while (m.again);
      } catch (err) {
        ctx.logger("app-log").warn(err);
      } finally {
        m.reading = undefined;
      }
    })();
    return m.reading;
  };
  /** Reads again when the store changed since the last reading; what is held answers meanwhile. */
  const fresh = (): Promise<void> => (m.dirty ? reload() : (m.reading ?? Promise.resolve()));

  const stopWatch = (): void => {
    m.unsub?.();
    m.unsub = undefined;
    m.watch?.dispose();
    m.watch = undefined;
    m.dirty = true;
  };
  const startWatch = (): void => {
    if (m.watch) return;
    const projections = ctx.get("projections");
    if (!projections) {
      void fresh();
      return;
    }
    const unit = projections.register(logRecordsUnit(READ_MS));
    m.watch = unit;
    m.unsub = unit.subscribe(() => {
      void applyFolded(unit.getSnapshot()).catch((err: unknown) => ctx.logger("app-log").warn(err));
    });
  };

  const book: Source<LogBook> = {
    getSnapshot: m.book.getSnapshot,
    subscribe(listener) {
      const stop = m.book.subscribe(listener);
      m.looking += 1;
      if (m.looking === 1) startWatch();
      else void fresh();
      let gone = false;
      return () => {
        if (gone) return;
        gone = true;
        m.looking -= 1;
        if (m.looking === 0) stopWatch();
        stop();
      };
    },
  };

  ctx.effect(() => () => stopWatch(), "app-log.book");
  // A person unlocked later counts the records that are theirs; an app installed later names its kinds.
  ctx.on("keys/loaded", () => publish());
  ctx.on("apps/changed", () => publish());

  // The store checks keys against the directory its own row names; a record is checked again the same way.
  const loader = ctx.get("loader") as PolLoader | undefined;
  const storeRow = Object.values(loader?.store ?? {}).find((entry) => entry.options.name === "@pol/device/store");
  const storeConfig = (storeRow?.options.config ?? {}) as { directory?: unknown; dev?: unknown };
  const dev = storeConfig.dev === true;
  const resolver = new DidResolver({
    directory: typeof storeConfig.directory === "string" ? storeConfig.directory : DIRECTORY,
    dev,
    refreshMs: 0,
  });

  /** Checks one record as one from elsewhere is checked: undefined when it passes, "unreachable" when the keys cannot be read now, else why not. */
  const verdictOf = async (header: Header, body: ValueMap | undefined): Promise<string | undefined> => {
    try {
      // The store keeps in memory only the records that were asked for: the ones this header follows are read first.
      await store.reach([header]);
      const verdict = await verifyRecord(header, {
        isKeyOf: (by, pub, at) => ctx.bail("store/is-key", by, pub, at) ?? resolver.isKeyOf(by, pub, at),
        atOf: (c) => store.lookup(c.toString())?.at,
        dev,
      });
      if (!verdict.ok) return WHY[verdict.invalid];
    } catch (err) {
      if (err instanceof ResolveError && err.failure === "unavailable") return "unreachable";
      if (err instanceof ResolveError) return WHY.gone;
      throw err;
    }
    if (body !== undefined && !bodyMatches(header, encode(body))) return WHY.body;
    return undefined;
  };

  const take = async (record: Incoming): Promise<"kept" | "held" | string> => {
    if (store.has(record.cid)) {
      if (record.body !== undefined) await store.keepBody(record.header, record.body);
      return "held";
    }
    const why = await verdictOf(record.header, record.body);
    if (why === "unreachable") return UNREACHABLE;
    if (why !== undefined) return why;
    try {
      const done = await store.accept(record.header, record.body);
      return done === "bad" ? WHY.sig : done;
    } catch (err) {
      if (err instanceof ResolveError) return UNREACHABLE;
      throw err;
    }
  };

  return {
    sources: { book },
    async json(id) {
      await fresh();
      const h = m.held.get(id);
      if (!h) return undefined;
      try {
        return { cid: id, header: toJson(h.header), body: h.body === undefined ? null : toJson(h.body) };
      } catch {
        return { cid: id };
      }
    },
    async check() {
      await fresh();
      await reload();
      let passed = 0;
      let unchecked = 0;
      const failed: LogFailure[] = [];
      for (const [id, { header, body }] of m.held) {
        const why = await verdictOf(header, body);
        if (why === undefined) passed += 1;
        else if (why === "unreachable") unchecked += 1;
        else failed.push({ id, type: header.type, why });
      }
      return { passed, failed, unchecked } satisfies LogCheck;
    },
    async exportText(kind: LogExportKind) {
      await fresh();
      await reload();
      const who = me();
      const chosen = [...m.held.values()].filter((h) => kind === "all" || h.header.by === who);
      return writeArchive(
        chosen.map(({ header, body }) => ({ header, body })),
        who,
        new Date(),
      );
    },
    async importText(text) {
      const { records, unreadable } = readArchive(text);
      const refused: LogRefusal[] = unreadable.map((u) => ({ index: u.index, id: u.id, why: u.why }));
      let added = 0;
      let held = 0;
      for (const record of records) {
        const done = await take(record);
        if (done === "kept") added += 1;
        else if (done === "held") held += 1;
        else refused.push({ index: record.index, id: record.cid, why: done });
      }
      await reload();
      return { kept: added, held, refused: refused.sort((a, b) => a.index - b.index) } satisfies LogImport;
    },
    give: async () => {
      throw new Error(NO_TRANSPORT);
    },
    take: async () => {
      throw new Error(NO_TRANSPORT);
    },
  };
}

// 日志 (V0.2's log app): every signed record this device holds, in a list a
// person can filter and open one by one; every record checked again; the
// records written to a file the person keeps, and read back from one. A
// plugin that came with pol, in the boot group, so it uses the kernel's
// store directly (zumind 0132); its page is V0.2's view, drawn by the React
// layer (packages/ui/src/views/log), which it hands an `api`
// (@pol/app-kit/views/log) with ctx.slots.show. The shell shows it at
// /settings/log.
//
// What it reads: every record the store holds, replaced and removed ones
// included, and the ones written here that the host refused. What it keeps:
// records from a file, each checked first as a record from anywhere else is
// (specs/record.md "Verifying a Record"), through the store's own `accept`.

import type {
  LogApi,
  LogCheck,
  LogExportKind,
  LogFailure,
  LogImport,
  LogKept,
  LogRecord,
  LogRefusal,
  LogSigner,
  LogStats,
} from "@pol/app-kit/views/log";
import type { PolLoader } from "@pol/boot";
import type { RecordClient } from "@pol/device";
import {
  bodyMatches,
  type Cid,
  DidResolver,
  encode,
  type Header,
  type Invalid,
  ResolveError,
  recordCid,
  toJson,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { type Incoming, readArchive, writeArchive } from "./archive.ts";

export const name = "app-log";
export const about = { title: "日志", summary: "全部已签名记录的查验、导出与导入", version: pkg.version, home: "/settings/log" };
export const inject = ["slots", "store"];

/** How many rows the list shows at first, and adds each time (V0.2's page.js). */
export const PAGE = 200;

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

interface Held {
  readonly record: LogRecord;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

const numberOf = (at: number | bigint): number => Number(at);

/** The record types a row's grants let it sign as the person (keys.types). */
function signs(grants: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = grants.keys;
  if (keys === null || typeof keys !== "object") return [];
  const types: unknown = (keys as Record<string, unknown>).types;
  return Array.isArray(types) ? types.filter((x): x is string => typeof x === "string") : [];
}

/** The type a v02/as entry stands for (kinds/v02.ts): what its body says it is. */
function standsFor(header: Header, body: ValueMap | undefined): string | undefined {
  const type = header.type === "v02/as" ? body?.type : undefined;
  return typeof type === "string" && type !== "" ? type : undefined;
}

function recordOf(header: Header, pending: boolean, refused: string | undefined, body?: ValueMap): LogRecord {
  const stands = standsFor(header, body);
  return {
    id: recordCid(header).toString(),
    type: header.type,
    key: header.key,
    by: header.by,
    to: header.to,
    at: numberOf(header.at),
    prev: header.prev.map((cid: Cid) => cid.toString()),
    removal: header.body === null,
    pending,
    refused,
    ...(stands === undefined ? {} : { stands }),
  };
}

/** While the log is looked at, records that arrive together are read once per this many milliseconds. */
const READ_MS = 250;

export function apply(ctx: Context): void {
  const store: RecordClient = ctx.store;
  const kept: LogKept = { type: "", limit: PAGE, list: 0, frame: 0 };
  const m = {
    held: new Map<string, Held>(),
    order: [] as LogRecord[],
    listeners: new Set<() => void>(),
    reading: undefined as Promise<void> | undefined,
    again: false,
    /** The store changed since the last reading: read again when someone looks. */
    dirty: true,
    /** A reading asked for while records keep arriving: one per READ_MS. */
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
  };

  const me = (): string => ctx.get("keys")?.did() ?? "";

  const tell = (): void => {
    for (const listener of [...m.listeners]) {
      try {
        listener();
      } catch (err) {
        ctx.logger("app-log").warn(err);
      }
    }
  };

  // Everything the store holds, read into memory; one read at a time, and once more when records changed during it.
  // Only while someone looks at it (the log's page, or a call that needs it): reading every record on every change
  // while a new device takes in the city's thousands of records kept its page busy for minutes.
  const readAll = async (): Promise<void> => {
    m.dirty = false;
    const held = new Map<string, Held>();
    for (const r of await store.query({ all: true })) {
      held.set(r.cid.toString(), { record: recordOf(r.header, r.pending === true, undefined, r.body), header: r.header, body: r.body });
    }
    for (const { entry, word } of store.refused()) {
      const body = await store.bodyOf(entry);
      held.set(entry.id, { record: recordOf(entry.header, false, word, body), header: entry.header, body });
    }
    m.held = held;
    m.order = [...held.values()].map((h) => h.record).sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
    tell();
  };
  /** Reads again when the store changed since the last reading; what is held answers meanwhile. */
  const fresh = (): Promise<void> => (m.dirty ? reload() : (m.reading ?? Promise.resolve()));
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
      const verdict = await verifyRecord(header, {
        isKeyOf: (by, pub, at) => ctx.bail("store/is-key", by, pub, at) ?? resolver.isKeyOf(by, pub, at),
        atOf: (cid) => store.lookup(cid.toString())?.at,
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

  const check = async (): Promise<LogCheck> => {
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
    return { passed, failed, unchecked };
  };

  const exportText = async (kind: LogExportKind): Promise<string> => {
    await fresh();
    await reload();
    const who = me();
    const chosen = [...m.held.values()].filter((h) => kind === "all" || h.header.by === who);
    return writeArchive(
      chosen.map(({ header, body }) => ({ header, body })),
      who,
      new Date(),
    );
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

  const importText = async (text: string): Promise<LogImport> => {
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
    return { kept: added, held, refused: refused.sort((a, b) => a.index - b.index) };
  };

  const stats = (): LogStats => {
    void fresh();
    const who = me();
    let mine = 0;
    let pending = 0;
    let refused = 0;
    const authors = new Set<string>();
    for (const r of m.order) {
      authors.add(r.by);
      if (r.by === who) mine += 1;
      if (r.pending) pending += 1;
      if (r.refused !== undefined) refused += 1;
    }
    return { authors: authors.size, mine, pending, refused };
  };

  /**
   * The app on this device that signs `type`, as 设置's 数据 names it (packages/app-hall appFor): the installed apps,
   * then the rows that came with pol and have a page; of those that may, the one that signs most types of its prefix.
   * Read at each ask: apps come and go without a record changing.
   */
  const signer = (type: string): LogSigner | undefined => {
    const apps = ctx.get("apps");
    const rows = [
      ...(apps?.list() ?? []).map((a) => ({ title: a.title, name: a.publisher === "pol" ? a.name : undefined, signs: signs(a.grants) })),
      ...(apps?.shipped() ?? [])
        .filter((r) => r.home !== undefined)
        .map((r) => ({ title: r.title, name: r.id.replace(/^app-/, ""), signs: signs(r.grants) })),
    ];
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

  const api: LogApi = {
    me,
    kept,
    list: () => {
      void fresh();
      return m.order;
    },
    get: (id) => m.held.get(id)?.record,
    json: (id) => {
      const h = m.held.get(id);
      if (!h) return undefined;
      try {
        return { cid: id, header: toJson(h.header), body: h.body === undefined ? null : toJson(h.body) };
      } catch {
        return { cid: id };
      }
    },
    stats,
    signer,
    check,
    exportText,
    importText,
    give: async () => {
      throw new Error(NO_TRANSPORT);
    },
    take: async () => {
      throw new Error(NO_TRANSPORT);
    },
    watch: (changed) => {
      m.listeners.add(changed);
      void fresh();
      return () => m.listeners.delete(changed);
    },
  };

  // Every record, so a watch with no filter; a person unlocked later sees the counts that are theirs. Nothing is
  // read while nobody looks; while someone does, a burst of changes is read once per READ_MS.
  store.watch({}, () => {
    m.dirty = true;
    if (m.listeners.size === 0 || m.timer !== undefined) return;
    m.timer = setTimeout(() => {
      m.timer = undefined;
      void reload();
    }, READ_MS);
  });
  ctx.effect(() => () => {
    if (m.timer !== undefined) clearTimeout(m.timer);
  });
  ctx.on("keys/loaded", () => tell());
  ctx.slots.show("log", api);
}

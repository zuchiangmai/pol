import { cell, derive, keepFields, keepSame, refusal, type Source } from "@pol/app-kit";
import type { PolLoader } from "@pol/boot";
import { compareCid, type ProjectionSource, type ProjectionState } from "@pol/contract/projection";
import type { RecordClient } from "@pol/device";
import {
  bodyMatches,
  type Cid,
  encode,
  type Header,
  type Invalid,
  isValueMap,
  ResolveError,
  toJson,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import type { Context } from "cordis";
import { type Incoming, readArchive, writeArchive } from "./archive.ts";
import { logCommands } from "./commands.ts";
import type { LogBook, LogCheck, LogExportKind, LogFailure, LogImport, LogModel, LogRecord, LogRefusal, LogSigner } from "./model.ts";
import { type LogFoldEntry, logRecordsUnit } from "./unit.ts";

const WHY: Readonly<Record<Invalid | "body" | "gone", string>> = {
  shape: "Not a valid record.",
  did: "Unrecognized signer or recipient identity.",
  path: "Invalid record type or key.",
  prev: "Invalid previous record reference.",
  sig: "Signature verification failed.",
  pub: "Signing key does not belong to the signer.",
  at: "Timestamp is not newer than the record it follows.",
  body: "Body does not match its digest.",
  gone: "Signer identity could not be resolved.",
};
const UNREACHABLE = "Cannot read the signer’s key right now. Connect to the internet and try again.";
const NO_TRANSPORT = "Transfer in person isn’t supported yet. Use export and import instead.";
const READ_MS = 250;

interface Held {
  readonly record: LogRecord;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

interface RefusedEntry {
  readonly id: string;
  readonly word: string;
  readonly header: Header;
  readonly body: ValueMap | undefined;
}

interface SignerRow {
  readonly title: string;
  readonly name?: string;
  readonly signs: readonly string[];
}

const EMPTY: LogBook = {
  records: [],
  byId: new Map(),
  stats: { authors: 0, mine: 0, pending: 0, refused: 0 },
  signers: {},
};

const EMPTY_REFUSED: readonly RefusedEntry[] = [];

function signs(grants: Readonly<Record<string, unknown>>): readonly string[] {
  const keys = grants.keys;
  if (!isValueMap(keys)) return [];
  const types = keys.types;
  return Array.isArray(types) ? types.filter((x): x is string => typeof x === "string") : [];
}

function buildRefusedRecord(id: string, header: Header, word: string): LogRecord {
  return {
    id,
    type: header.type,
    key: header.key,
    by: header.by,
    to: header.to,
    at: Number(header.at),
    prev: header.prev.map((c: Cid) => c.toString()),
    removal: header.body === null,
    pending: false,
    refused: word,
  };
}

function pickSigner(type: string, rows: readonly SignerRow[]): LogSigner | undefined {
  const prefix = `${type.split("/")[0]}/`;
  let best: { row: SignerRow; n: number } | undefined;
  for (const row of rows) {
    if (!row.signs.includes(type)) continue;
    const n = row.signs.filter((x) => x.startsWith(prefix)).length;
    if (!best || n > best.n) best = { row, n };
  }
  if (!best) return undefined;
  return best.row.name === undefined ? { title: best.row.title } : { title: best.row.title, name: best.row.name };
}

const sameList = (a: readonly LogRecord[], b: readonly LogRecord[]): boolean => a.length === b.length && a.every((r, i) => r === b[i]);

export function logModel(ctx: Context): LogModel {
  const store: RecordClient = ctx.store;
  const me = (): string => ctx.get("keys")?.did() ?? "";

  const readAppRows = (): readonly SignerRow[] => {
    const apps = ctx.get("apps");
    return [
      ...(apps?.list() ?? []).map(
        (a): SignerRow => ({
          title: a.title,
          ...(a.publisher === "pol" ? { name: a.name } : {}),
          signs: signs(a.grants),
        }),
      ),
      ...(apps?.shipped() ?? [])
        .filter((r) => r.home !== undefined)
        .map(
          (r): SignerRow => ({
            title: r.title,
            name: r.id.replace(/^app-/, ""),
            signs: signs(r.grants),
          }),
        ),
    ];
  };

  const foldedCell = cell<readonly LogFoldEntry[]>([]);
  const statusCell = cell<ProjectionState>({ ready: false });
  const refusedCell = cell<readonly RefusedEntry[]>(EMPTY_REFUSED);
  const meCell = cell<string>(me());
  const appsCell = cell<readonly SignerRow[]>(readAppRows());

  const refreshApps = (): void => {
    appsCell.set(keepSame(appsCell.getSnapshot(), readAppRows()));
  };

  let held: ReadonlyMap<string, Held> = new Map();
  let last: LogBook = EMPTY;
  let watchers = 0;
  let dirty = true;
  let reading: Promise<void> | undefined;
  let again = false;
  let slice: ProjectionSource<readonly LogFoldEntry[]> | undefined;
  let sliceStops: (() => void)[] = [];

  const readRefused = async (): Promise<readonly RefusedEntry[]> => {
    const raw = store.refused();
    if (raw.length === 0) return EMPTY_REFUSED;
    return Promise.all(
      raw.map(
        async ({ entry, word }): Promise<RefusedEntry> => ({
          id: entry.id,
          word,
          header: entry.header,
          body: await store.bodyOf(entry),
        }),
      ),
    );
  };

  const applySlice = async (entries: readonly LogFoldEntry[], status: ProjectionState): Promise<void> => {
    dirty = false;
    const refused = store.refused().length === 0 ? EMPTY_REFUSED : await readRefused();
    refusedCell.set(keepSame(refusedCell.getSnapshot(), refused));
    foldedCell.set(keepSame(foldedCell.getSnapshot(), entries));
    statusCell.set(keepFields(statusCell.getSnapshot(), status));
  };

  const foldFromStore = async (): Promise<void> => {
    const unit = logRecordsUnit(READ_MS);
    let state = unit.init();
    const recs = typeof store.localQuery === "function" ? await store.localQuery({ all: true }) : await store.query({ all: true });
    for (const r of recs) state = unit.apply(state, r);
    await applySlice(unit.view(state), { ready: true });
  };

  const reloadDirect = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      try {
        do {
          again = false;
          await foldFromStore();
        } while (again);
      } catch (err) {
        ctx.logger("app-log").warn(err);
      } finally {
        reading = undefined;
      }
    })();
    return reading;
  };

  const stopWatch = (): void => {
    for (const stop of sliceStops) stop();
    sliceStops = [];
    slice?.dispose();
    slice = undefined;
    dirty = true;
  };

  const startWatch = (): void => {
    if (slice) return;
    meCell.set(me());
    refreshApps();
    const projections = ctx.get("projections");
    if (!projections) {
      void reloadDirect();
      return;
    }
    const unitSrc = projections.register(logRecordsUnit(READ_MS));
    slice = unitSrc;
    const pushNow = (): void => {
      const st = unitSrc.status.getSnapshot();
      if (!st.ready) return;
      const entries = unitSrc.getSnapshot();
      if (store.refused().length === 0) {
        dirty = false;
        refusedCell.set(EMPTY_REFUSED);
        foldedCell.set(keepSame(foldedCell.getSnapshot(), entries));
        statusCell.set(keepFields(statusCell.getSnapshot(), st));
        return;
      }
      void applySlice(entries, st).catch((err: unknown) => ctx.logger("app-log").warn(err));
    };
    sliceStops = [unitSrc.subscribe(pushNow), unitSrc.status.subscribe(pushNow)];
    pushNow();
  };

  const foldedSource: Source<readonly LogFoldEntry[]> = {
    getSnapshot: foldedCell.getSnapshot,
    subscribe(listener) {
      const off = foldedCell.subscribe(listener);
      watchers += 1;
      if (watchers === 1) startWatch();
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        watchers -= 1;
        if (watchers === 0) stopWatch();
        off();
      };
    },
  };

  const book = derive([foldedSource, statusCell, refusedCell, meCell, appsCell], (entries, status, refused, who, appRows): LogBook => {
    if (!status.ready) return last;
    const nextHeld = new Map<string, Held>();
    for (const entry of entries) {
      const was = last.byId.get(entry.id);
      const record = was ? keepSame(was, entry.record) : entry.record;
      nextHeld.set(entry.id, { record, header: entry.header, body: entry.body });
    }
    for (const item of refused) {
      const candidate = buildRefusedRecord(item.id, item.header, item.word);
      const was = last.byId.get(item.id);
      const record = was ? keepSame(was, candidate) : candidate;
      nextHeld.set(item.id, { record, header: item.header, body: item.body });
    }
    held = nextHeld;
    const order = [...nextHeld.values()].map((h) => h.record).sort((a, b) => a.at - b.at || compareCid(a.id, b.id));
    const records = sameList(last.records, order) ? last.records : order;
    const authors = new Set<string>();
    let mine = 0;
    let pending = 0;
    let refusedCount = 0;
    for (const r of records) {
      authors.add(r.by);
      if (r.by === who) mine += 1;
      if (r.pending) pending += 1;
      if (r.refused !== undefined) refusedCount += 1;
    }
    const stats = { authors: authors.size, mine, pending, refused: refusedCount };
    const signers: Record<string, LogSigner> = {};
    for (const type of new Set(records.map((r) => r.type))) {
      const app = pickSigner(type, appRows);
      if (app) signers[type] = app;
    }
    const byId = records === last.records ? last.byId : new Map(records.map((r) => [r.id, r]));
    last = keepFields(last, { records, byId, stats, signers });
    return last;
  });

  const syncNow = async (force: boolean): Promise<void> => {
    meCell.set(me());
    refreshApps();
    if (slice) {
      const entries = await slice.settled();
      await applySlice(entries, slice.status.getSnapshot());
    } else if (force || dirty) {
      await reloadDirect();
    } else if (reading) {
      await reading;
    }
    book.getSnapshot();
  };

  ctx.effect(() => () => stopWatch(), "app-log.book");
  ctx.on("keys/loaded", () => meCell.set(me()));
  ctx.on("apps/changed", refreshApps);
  ctx.on("internal/service", (svc) => {
    if (svc === "apps") refreshApps();
  });
  ctx.on("store/refused", () => {
    if (watchers > 0 && slice) {
      void applySlice(slice.getSnapshot(), slice.status.getSnapshot()).catch((err: unknown) => ctx.logger("app-log").warn(err));
    } else {
      dirty = true;
    }
  });

  const loader = ctx.get("loader") as PolLoader | undefined;
  const storeRow = Object.values(loader?.store ?? {}).find((entry) => entry.options.name === "@pol/device/store");
  const rawConfig: unknown = storeRow?.options.config;
  const dev = isValueMap(rawConfig) && rawConfig.dev === true;
  const resolver = store.resolver;

  const verdictOf = async (header: Header, body: ValueMap | undefined): Promise<string | undefined> => {
    try {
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

  const json: LogModel["json"] = async (id) => {
    await syncNow(false);
    if (!held.has(id) && !slice) await syncNow(true);
    const h = held.get(id);
    if (!h) return undefined;
    try {
      return { cid: id, header: toJson(h.header), body: h.body === undefined ? null : toJson(h.body) };
    } catch {
      return { cid: id };
    }
  };
  const check: LogModel["check"] = async () => {
    await syncNow(true);
    let passed = 0;
    let unchecked = 0;
    const failed: LogFailure[] = [];
    for (const [id, { header, body }] of held) {
      const why = await verdictOf(header, body);
      if (why === undefined) passed += 1;
      else if (why === "unreachable") unchecked += 1;
      else failed.push({ id, type: header.type, why });
    }
    return { passed, failed, unchecked } satisfies LogCheck;
  };
  const exportText: LogModel["exportText"] = async (kind: LogExportKind) => {
    await syncNow(true);
    const who = me();
    const chosen = [...held.values()].filter((h) => kind === "all" || h.header.by === who);
    return writeArchive(
      chosen.map(({ header, body }) => ({ header, body })),
      who,
      new Date(),
    );
  };
  const importText: LogModel["importText"] = async (text) => {
    const { records, unreadable } = readArchive(text);
    const refused: LogRefusal[] = unreadable.map((u) => ({ index: u.index, id: u.id, why: u.why }));
    let added = 0;
    let heldCount = 0;
    for (const record of records) {
      const done = await take(record);
      if (done === "kept") added += 1;
      else if (done === "held") heldCount += 1;
      else refused.push({ index: record.index, id: record.cid, why: done });
    }
    await syncNow(true);
    return { kept: added, held: heldCount, refused: refused.sort((a, b) => a.index - b.index) } satisfies LogImport;
  };
  const give: LogModel["give"] = async () => {
    throw refusal(NO_TRANSPORT);
  };
  const takeInPerson: LogModel["take"] = async () => {
    throw refusal(NO_TRANSPORT);
  };

  const commands = logCommands({
    readBook: async () => {
      await syncNow(false);
      return book.getSnapshot();
    },
    json,
    check,
    exportText,
    importText,
    give,
    take: takeInPerson,
  });

  return {
    sources: { book },
    commands,
    json,
    check,
    exportText,
    importText,
    give,
    take: takeInPerson,
  };
}

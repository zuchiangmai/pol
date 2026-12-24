import { hashCommandInput } from "@pol/app-kit";
import type { CachedJobMeta, DemosTurnEntry, TurnCachePort } from "../model.ts";

export const MAX_CACHED_JOBS_PER_CITY = 50;
export const MAX_CACHED_ENTRIES_PER_CITY = 5_000;
const OPEN_DB_TIMEOUT_MS = 2_000;

type ConvKey = number | string;
type StoredRow = {
  readonly cityDid: string;
  readonly job: string;
  readonly conversationId: ConvKey;
  readonly entryId: number;
  readonly entry: DemosTurnEntry;
};
type Bucket = { readonly jobs: Map<string, CachedJobMeta>; readonly entries: Map<string, StoredRow> };

export const turnCacheDbName = (account: string): string => `pol-demos-cache:${hashCommandInput({ me: account })}`;
const convKey = (job: string, cid: number | undefined): ConvKey =>
  typeof cid === "number" && Number.isFinite(cid) && cid > 0 ? Math.trunc(cid) : job;
const jobRange = (cityDid: string, job: string) => IDBKeyRange.bound([cityDid, job, 0], [cityDid, job, Number.MAX_SAFE_INTEGER]);
const sortJobsDesc = (jobs: CachedJobMeta[]) =>
  jobs.sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt || a.job.localeCompare(b.job));
const jobKey = (cityDid: string, job: string) => `${cityDid}\0${job}`;
const entryKey = (cityDid: string, cid: ConvKey, entryId: number) => `${cityDid}\0${String(cid)}\0${entryId}`;

function sanitizeEntry(raw: DemosTurnEntry): DemosTurnEntry | undefined {
  const entryId = Math.trunc(Number(raw.entryId));
  if (!Number.isSafeInteger(entryId) || entryId <= 0) return undefined;
  return {
    entryId,
    kind: raw.kind,
    at: Number(raw.at ?? 0),
    ...(raw.text !== undefined ? { text: raw.text } : {}),
    ...(raw.mode !== undefined ? { mode: raw.mode } : {}),
    ...(raw.callId !== undefined ? { callId: raw.callId } : {}),
    ...(raw.tool !== undefined ? { tool: raw.tool } : {}),
    ...(raw.isError !== undefined ? { isError: raw.isError } : {}),
    ...(raw.requestId !== undefined ? { requestId: raw.requestId } : {}),
    ...(raw.data !== undefined ? { data: raw.data } : {}),
  };
}

function sanitizeJobMeta(meta: CachedJobMeta): CachedJobMeta {
  return {
    cityDid: meta.cityDid,
    job: meta.job,
    bot: meta.bot,
    owner: meta.owner,
    scope: meta.scope,
    role: meta.role,
    state: meta.state,
    ask: meta.ask,
    steps: meta.steps,
    tokens: meta.tokens,
    plan: [...meta.plan],
    checkpoints: [...meta.checkpoints],
    deliverables: [...meta.deliverables],
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    ...(meta.conversationId !== undefined ? { conversationId: meta.conversationId } : {}),
    ...(meta.text !== undefined ? { text: meta.text } : {}),
    ...(meta.stopReason !== undefined ? { stopReason: meta.stopReason } : {}),
    ...(meta.error !== undefined ? { error: meta.error } : {}),
    ...(meta.errorKind !== undefined ? { errorKind: meta.errorKind } : {}),
    ...(meta.unread !== undefined ? { unread: meta.unread } : {}),
    ...(meta.profile !== undefined ? { profile: meta.profile } : {}),
    ...(meta.roomId !== undefined ? { roomId: meta.roomId } : {}),
    ...(meta.postDraftId !== undefined ? { postDraftId: meta.postDraftId } : {}),
    ...(meta.replyMode !== undefined ? { replyMode: meta.replyMode } : {}),
    ...(meta.pending !== undefined ? { pending: meta.pending } : {}),
    ...(meta.question !== undefined ? { question: meta.question } : {}),
    ...(meta.recapProvenance !== undefined ? { recapProvenance: meta.recapProvenance } : {}),
    ...(meta.inChat !== undefined ? { inChat: meta.inChat } : {}),
    ...(meta.hasBackgroundOrigin !== undefined ? { hasBackgroundOrigin: meta.hasBackgroundOrigin } : {}),
    ...(meta.hasMoreBefore ? { hasMoreBefore: true } : {}),
    ...(meta.delegatedChildren !== undefined ? { delegatedChildren: [...meta.delegatedChildren] } : {}),
  };
}

const reqP = <T>(r: IDBRequest<T>) =>
  new Promise<T>((ok, err) => {
    r.onsuccess = () => ok(r.result);
    r.onerror = () => err(r.error ?? new Error("IDB error"));
  });
const txP = (tx: IDBTransaction) =>
  new Promise<void>((ok, err) => {
    tx.oncomplete = () => ok();
    tx.onerror = tx.onabort = () => err(tx.error ?? new Error("IDB tx error"));
  });
const delDb = (f: IDBFactory, name: string) =>
  new Promise<void>((ok) => {
    try {
      const r = f.deleteDatabase(name);
      r.onsuccess = r.onerror = r.onblocked = () => ok();
    } catch {
      ok();
    }
  });

function evictEntries(rows: readonly StoredRow[], jobs: readonly CachedJobMeta[], keepJob: string): StoredRow[] {
  const excess = rows.length - MAX_CACHED_ENTRIES_PER_CITY;
  if (excess <= 0) return [];
  const u = new Map(jobs.map((j) => [j.job, j.updatedAt]));
  return [...rows]
    .sort(
      (a, b) => Number(a.job === keepJob) - Number(b.job === keepJob) || (u.get(a.job) ?? 0) - (u.get(b.job) ?? 0) || a.entryId - b.entryId,
    )
    .slice(0, excess);
}

async function deleteIdbJobEntries(store: IDBObjectStore, cityDid: string, job: string) {
  const rows = (await reqP(store.index("byJob").getAll(jobRange(cityDid, job)))) as StoredRow[];
  for (const r of rows) store.delete([r.cityDid, r.conversationId, r.entryId]);
}

export function createTurnCache(getAccount: () => string, idbFactory?: IDBFactory): TurnCachePort {
  const getIdb = () => {
    if (idbFactory) return idbFactory;
    try {
      return globalThis.indexedDB;
    } catch {
      return undefined;
    }
  };
  let openedName: string | undefined;
  let openedDb: Promise<IDBDatabase> | undefined;
  const mem = new Map<string, Bucket>();
  const bucket = (name: string) => {
    let b = mem.get(name);
    if (!b) {
      b = { jobs: new Map(), entries: new Map() };
      mem.set(name, b);
    }
    return b;
  };
  const closeDb = async () => {
    const p = openedDb;
    openedDb = undefined;
    if (p)
      try {
        (await p).close();
      } catch {}
  };
  const openDb = async (f: IDBFactory, name: string): Promise<IDBDatabase | undefined> => {
    if (openedName && openedName !== name) await closeDb();
    openedName = name;
    if (!openedDb) {
      openedDb = new Promise<IDBDatabase>((ok, err) => {
        let settled = false;
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          err(new Error("IDB open timed out"));
        }, OPEN_DB_TIMEOUT_MS);
        try {
          const req = f.open(name, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains("jobs"))
              db.createObjectStore("jobs", { keyPath: ["cityDid", "job"] }).createIndex("byCity", "cityDid", { unique: false });
            if (!db.objectStoreNames.contains("entries")) {
              const st = db.createObjectStore("entries", { keyPath: ["cityDid", "conversationId", "entryId"] });
              st.createIndex("byJob", ["cityDid", "job", "entryId"], { unique: false });
              st.createIndex("byCity", "cityDid", { unique: false });
            }
          };
          req.onsuccess = () => {
            clearTimeout(timer);
            if (settled) {
              try {
                req.result.close();
              } catch {}
              return;
            }
            settled = true;
            ok(req.result);
          };
          req.onerror = () => {
            clearTimeout(timer);
            if (settled) return;
            settled = true;
            err(req.error ?? new Error("IDB open failed"));
          };
        } catch (error) {
          clearTimeout(timer);
          if (!settled) {
            settled = true;
            err(error);
          }
        }
      });
    }
    try {
      return await openedDb;
    } catch {
      openedDb = undefined;
      return undefined;
    }
  };
  const dropMemEntries = (b: Bucket, cityDid: string, job: string) => {
    for (const [k, row] of b.entries) if (row.cityDid === cityDid && row.job === job) b.entries.delete(k);
  };
  const connect = async () => {
    const me = getAccount().trim();
    if (!me) return undefined;
    const name = turnCacheDbName(me);
    const f = getIdb();
    return { name, db: f ? await openDb(f, name) : undefined };
  };

  return {
    async loadJobs(cityDid) {
      const c = cityDid ? await connect() : undefined;
      if (!c) return [];
      if (!c.db) return sortJobsDesc([...bucket(c.name).jobs.values()].filter((j) => j.cityDid === cityDid));
      return sortJobsDesc(
        (await reqP(c.db.transaction("jobs", "readonly").objectStore("jobs").index("byCity").getAll(cityDid))) as CachedJobMeta[],
      );
    },
    async loadLatestEntries(cityDid, job, conversationId, limit) {
      const cap = Math.max(0, Math.trunc(limit));
      const c = cityDid && job && cap ? await connect() : undefined;
      if (!c) return [];
      const cid = convKey(job, conversationId);
      if (c.db) {
        const idx = c.db.transaction("entries", "readonly").objectStore("entries").index("byJob");
        if (typeof idx.openCursor === "function") {
          const collected: DemosTurnEntry[] = [];
          await new Promise<void>((ok, err) => {
            const req = idx.openCursor(jobRange(cityDid, job), "prev");
            req.onsuccess = () => {
              const cursor = req.result;
              if (!cursor || collected.length >= cap) {
                ok();
                return;
              }
              const row = cursor.value as StoredRow;
              if (row.cityDid === cityDid && row.job === job && row.conversationId === cid) {
                collected.push(row.entry);
                if (collected.length >= cap) {
                  ok();
                  return;
                }
              }
              cursor.continue();
            };
            req.onerror = () => err(req.error ?? new Error("IDB error"));
          });
          return collected.reverse();
        }
        const all = (await reqP(idx.getAll(jobRange(cityDid, job)))) as StoredRow[];
        return all
          .filter((r) => r.cityDid === cityDid && r.job === job && r.conversationId === cid)
          .sort((a, b) => a.entryId - b.entryId)
          .slice(-cap)
          .map((r) => r.entry);
      }
      return [...bucket(c.name).entries.values()]
        .filter((r) => r.cityDid === cityDid && r.job === job && r.conversationId === cid)
        .sort((a, b) => a.entryId - b.entryId)
        .slice(-cap)
        .map((r) => r.entry);
    },
    async appendEntries(cityDid, job, conversationId, entries) {
      const clean = entries.map(sanitizeEntry).filter((e): e is DemosTurnEntry => e !== undefined);
      const c = cityDid && job && clean.length ? await connect() : undefined;
      if (!c) return;
      const cid = convKey(job, conversationId);
      if (!c.db) {
        const b = bucket(c.name);
        for (const entry of clean)
          b.entries.set(entryKey(cityDid, cid, entry.entryId), { cityDid, job, conversationId: cid, entryId: entry.entryId, entry });
        const rows = [...b.entries.values()].filter((r) => r.cityDid === cityDid);
        const jobs = [...b.jobs.values()].filter((j) => j.cityDid === cityDid);
        for (const v of evictEntries(rows, jobs, job)) b.entries.delete(entryKey(v.cityDid, v.conversationId, v.entryId));
        return;
      }
      const tx = c.db.transaction(["entries", "jobs"], "readwrite");
      const st = tx.objectStore("entries");
      for (const entry of clean) st.put({ cityDid, job, conversationId: cid, entryId: entry.entryId, entry } satisfies StoredRow);
      const byCity = st.index("byCity");
      const needsEviction = typeof byCity.count === "function" ? (await reqP(byCity.count(cityDid))) > MAX_CACHED_ENTRIES_PER_CITY : true;
      if (needsEviction) {
        const rows = (await reqP(byCity.getAll(cityDid))) as StoredRow[];
        if (rows.length > MAX_CACHED_ENTRIES_PER_CITY) {
          const jobs = (await reqP(tx.objectStore("jobs").index("byCity").getAll(cityDid))) as CachedJobMeta[];
          for (const v of evictEntries(rows, jobs, job)) st.delete([v.cityDid, v.conversationId, v.entryId]);
        }
      }
      await txP(tx);
    },
    async putJob(meta) {
      const c = meta.cityDid && meta.job ? await connect() : undefined;
      if (!c) return;
      const clean = sanitizeJobMeta(meta);
      if (!c.db) {
        const b = bucket(c.name);
        b.jobs.set(jobKey(clean.cityDid, clean.job), clean);
        for (const ev of sortJobsDesc([...b.jobs.values()].filter((j) => j.cityDid === clean.cityDid)).slice(MAX_CACHED_JOBS_PER_CITY)) {
          b.jobs.delete(jobKey(ev.cityDid, ev.job));
          dropMemEntries(b, ev.cityDid, ev.job);
        }
        return;
      }
      const tx = c.db.transaction(["jobs", "entries"], "readwrite");
      const jSt = tx.objectStore("jobs");
      const eSt = tx.objectStore("entries");
      jSt.put(clean);
      const byCity = jSt.index("byCity");
      const needsEviction =
        typeof byCity.count === "function" ? (await reqP(byCity.count(clean.cityDid))) > MAX_CACHED_JOBS_PER_CITY : true;
      if (needsEviction) {
        const jobs = sortJobsDesc((await reqP(byCity.getAll(clean.cityDid))) as CachedJobMeta[]);
        for (const ev of jobs.slice(MAX_CACHED_JOBS_PER_CITY)) {
          jSt.delete([ev.cityDid, ev.job]);
          await deleteIdbJobEntries(eSt, ev.cityDid, ev.job);
        }
      }
      await txP(tx);
    },
    async deleteJob(cityDid, job) {
      const c = cityDid && job ? await connect() : undefined;
      if (!c) return;
      if (!c.db) {
        const b = bucket(c.name);
        b.jobs.delete(jobKey(cityDid, job));
        dropMemEntries(b, cityDid, job);
        return;
      }
      const tx = c.db.transaction(["jobs", "entries"], "readwrite");
      tx.objectStore("jobs").delete([cityDid, job]);
      await deleteIdbJobEntries(tx.objectStore("entries"), cityDid, job);
      await txP(tx);
    },
    async clearAccount(account) {
      const target = account?.trim() || getAccount().trim();
      const targets = new Set<string>([...(openedName ? [openedName] : []), ...(target ? [turnCacheDbName(target)] : [])]);
      await closeDb();
      openedName = undefined;
      const f = getIdb();
      for (const name of targets) {
        mem.delete(name);
        if (f) await delDb(f, name);
      }
    },
  };
}

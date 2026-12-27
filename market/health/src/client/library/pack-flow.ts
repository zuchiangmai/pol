import type { LibSub } from "../lib/health/db/lib-sub.ts";
import type { LibPack } from "../lib/health/db/library.ts";
import {
  type Catalog,
  type CatPack,
  isPackId,
  type Manifest,
  openBundle,
  type PackStep,
  parseCatalog,
  parseManifest,
  planCatalog,
  sha256Hex,
} from "../lib/health/packs.ts";
import type { Net } from "../lib/health/proto/request.ts";
import { DAY_MS } from "../lib/health/time.ts";

export const LIB_PATH = "/h/1/lib";
const MARK = "X-Zu-Lib";
const MAX_BLOB = 64 * 1024 * 1024;

export interface PackRpc {
  libPacks(): Promise<LibPack[]>;
  libCatalog(): Promise<{ body: string; fetched: number } | null>;
  libSaveCatalog(a: { body: string }): Promise<void>;
  libPackBegin(a: { id: string; kind: "public" | "expert"; version: number; manifest: string }): Promise<void>;
  libPackFile(a: { pack: string; topic: string; sha: string; name: string; raw: Uint8Array }): Promise<number>;
  libPackMembers(a: { pack: string }): Promise<{ sha: string; topic: string }[]>;
  libPackDone(a: { id: string; version: number; manifest: string }): Promise<boolean>;
  libPackState(a: { id: string; state: "active" | "withdrawn"; missing: number | null }): Promise<void>;
  libPackDrop(a: { pack: string; topics?: string[]; shas?: string[]; members?: { topic: string; sha: string }[] }): Promise<number>;
  libPackRemove(a: { id: string }): Promise<void>;
  libSubs(): Promise<LibSub[]>;
}

const BLOB_MS = 5 * 60_000;

type PackFail = "offline" | "busy" | "format" | "bad" | "gone" | "save";

type Picked = "all" | readonly string[];

const get = async (net: Pick<Net, "fetch" | "base">, path: string, limitMs?: number): Promise<Response | null> => {
  try {
    return await net.fetch(`${net.base}${LIB_PATH}${path}`, { credentials: "omit", ...(limitMs ? { limitMs } : {}) });
  } catch {
    return null;
  }
};

const failOf = (r: Response | null): PackFail => (!r ? "offline" : r.status === 429 ? "busy" : r.status === 410 ? "gone" : "offline");

export async function fetchCatalog(
  net: Pick<Net, "fetch" | "base">,
): Promise<{ ok: true; body: string; catalog: Catalog } | { ok: false; why: PackFail }> {
  const r = await get(net, "/index");
  if (r?.status !== 200 || r.headers.get(MARK) !== "1") return { ok: false, why: failOf(r) };
  const body = await r.text().catch(() => "");
  const c = parseCatalog(body);
  return c.ok ? { ok: true, body, catalog: c.value } : { ok: false, why: c.why };
}

export async function storedCatalog(rpc: Pick<PackRpc, "libCatalog">): Promise<{ catalog: Catalog; fetched: number } | null> {
  const s = await rpc.libCatalog().catch(() => null);
  if (!s) return null;
  const c = parseCatalog(s.body);
  return c.ok ? { catalog: c.value, fetched: s.fetched } : null;
}

export async function applyCatalog(rpc: PackRpc, body: string, catalog: Catalog, now: number): Promise<PackStep[]> {
  await rpc.libSaveCatalog({ body });
  const held = await rpc.libPacks();
  const steps = planCatalog(held, catalog, now);
  for (const s of steps) {
    await rpc.libPackState({ id: s.id, state: s.state, missing: s.missing });
    if (s.withdraw.length) await rpc.libPackDrop({ pack: s.id, shas: s.withdraw });
  }
  return steps;
}

async function blob(net: Pick<Net, "fetch" | "base">, sha: string, bytes: number): Promise<Uint8Array | PackFail> {
  if (bytes > MAX_BLOB) return "bad";
  const r = await get(net, `/b/${sha}`, BLOB_MS);
  if (r?.status !== 200) return failOf(r);
  const got = new Uint8Array(await r.arrayBuffer().catch(() => new ArrayBuffer(0)));
  if (got.length !== bytes || (await sha256Hex(got)) !== sha) return "bad";
  return got;
}

function heldManifest(h: LibPack): { text: string; manifest: Manifest } | PackFail {
  const m = parseManifest(h.manifest, { id: h.id, version: h.version });
  return m.ok ? { text: h.manifest, manifest: m.value } : m.why;
}

async function fetchManifest(net: Pick<Net, "fetch" | "base">, p: CatPack): Promise<{ text: string; manifest: Manifest } | PackFail> {
  if (!p.manifest || p.status !== "active") return "gone";
  const got = await blob(net, p.manifest.sha256, p.manifest.bytes);
  if (typeof got === "string") return got;
  const text = new TextDecoder().decode(got);
  const m = parseManifest(text, { id: p.id, version: p.version });
  return m.ok ? { text, manifest: m.value } : m.why;
}

export async function installPack(
  rpc: PackRpc,
  net: Pick<Net, "fetch" | "base">,
  p: CatPack,
  picked: Picked,
  progress: (done: number, total: number) => void = () => {},
  pinned?: LibPack,
): Promise<{ ok: true; files: number } | { ok: false; why: PackFail }> {
  if (!isPackId(p.id)) return { ok: false, why: "bad" };
  const got = pinned ? heldManifest(pinned) : await fetchManifest(net, p);
  if (typeof got === "string") return { ok: false, why: got };
  const m = got.manifest;
  await rpc.libPackBegin({ id: p.id, kind: m.kind, version: m.version, manifest: got.text });
  const bytes = await blob(net, m.bundle.sha256, m.bundle.bytes);
  if (typeof bytes === "string") return { ok: false, why: bytes };
  const files = await openBundle(bytes, m);
  if (!files) return { ok: false, why: "bad" };
  const want = (topic: string) => picked === "all" || picked.includes(topic);
  const gone = new Set(p.withdrawnFiles);
  const keep = files.filter((f) => want(f.topic) && !gone.has(f.sha256));
  const held = await rpc.libPackMembers({ pack: p.id });
  const key = (topic: string, sha: string) => `${topic}\n${sha}`;
  const had = new Set(held.map((x) => key(x.topic, x.sha)));
  for (const [i, f] of keep.entries()) {
    if (!had.has(key(f.topic, f.sha256))) await rpc.libPackFile({ pack: p.id, topic: f.topic, sha: f.sha256, name: f.path, raw: f.raw });
    progress(i + 1, keep.length);
  }
  const live = new Set(keep.map((f) => key(f.topic, f.sha256)));
  const members = held.filter((x) => !live.has(key(x.topic, x.sha)));
  if (members.length) await rpc.libPackDrop({ pack: p.id, members });
  await rpc.libPackDone({ id: p.id, version: m.version, manifest: got.text });
  return { ok: true, files: keep.length };
}

export interface SyncReport {
  fetched: boolean;
  installed: string[];
  removed: string[];
  failed: { id: string; why: PackFail }[];
}

const sameTopics = (held: readonly { topic: string }[], want: readonly string[]): boolean => {
  const have = new Set(held.map((m) => m.topic));
  return have.size === want.length && want.every((t) => have.has(t));
};

async function pickedHeld(
  rpc: Pick<PackRpc, "libPackMembers">,
  h: LibPack,
  picked: Picked,
  withdrawn: readonly string[],
): Promise<boolean> {
  const m = parseManifest(h.manifest, { id: h.id, version: h.version });
  if (!m.ok) return false;
  const gone = new Set(withdrawn);
  const filed = [...new Set(m.value.files.filter((f) => !gone.has(f.sha256)).map((f) => f.topic))];
  const want = picked === "all" ? filed : filed.filter((t) => picked.includes(t));
  return sameTopics(await rpc.libPackMembers({ pack: h.id }), want);
}

export async function syncLibrary(
  rpc: PackRpc,
  net: Pick<Net, "fetch" | "base">,
  now: number,
  opts: { force?: boolean; autoOff?: ReadonlySet<string>; hold?: ReadonlySet<string> } = {},
): Promise<SyncReport> {
  const report: SyncReport = { fetched: false, installed: [], removed: [], failed: [] };
  const stored = await storedCatalog(rpc);
  let catalog = stored?.catalog ?? null;
  if (opts.force || !stored || now - stored.fetched >= DAY_MS) {
    const got = await fetchCatalog(net);
    if (got.ok) {
      await applyCatalog(rpc, got.body, got.catalog, now);
      catalog = got.catalog;
      report.fetched = true;
    }
  }
  const subs = new Map((await rpc.libSubs()).map((s) => [s.pack, s.picked]));
  const held = await rpc.libPacks();
  for (const h of held) {
    if (subs.get(h.id) != null) continue;
    try {
      await rpc.libPackRemove({ id: h.id });
      report.removed.push(h.id);
    } catch {
      report.failed.push({ id: h.id, why: "save" });
    }
  }
  if (!catalog) return report;
  const byId = new Map(held.map((h) => [h.id, h]));
  for (const p of catalog.packs) {
    const picked = subs.get(p.id);
    if (picked == null || p.status !== "active") continue;
    const h = byId.get(p.id);
    if (h?.state === "withdrawn" || opts.hold?.has(p.id)) continue;
    const pin = h?.state === "active" && opts.autoOff?.has(p.id) ? h : undefined;
    try {
      const stale =
        !h || h.state === "installing" || (!pin && p.version > h.version) || !(await pickedHeld(rpc, h, picked, p.withdrawnFiles));
      if (!stale) continue;
      const r = await installPack(rpc, net, p, picked, undefined, pin);
      if (r.ok) report.installed.push(p.id);
      else report.failed.push({ id: p.id, why: r.why });
    } catch {
      report.failed.push({ id: p.id, why: "save" });
    }
  }
  return report;
}

export function withdrawnLookup(
  rpc: { libWithdrawn(): Promise<Record<string, string>> },
  now: () => number,
): (sha: string) => Promise<string | null> {
  let held: { at: number; map: Promise<Record<string, string>> } | null = null;
  let known: Record<string, string> = {};
  return (sha) => {
    if (!held || now() - held.at > 300_000)
      held = {
        at: now(),
        map: rpc.libWithdrawn().then(
          (m) => {
            known = m;
            return m;
          },
          () => {
            held = null;
            return known;
          },
        ),
      };
    return held.map.then((m) => (sha in m ? (m[sha] ?? "") : null));
  };
}

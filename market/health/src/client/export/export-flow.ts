import type { DbClient } from "../db/client.ts";
import type { MergeReport } from "../lib/health/db/merge.ts";
import { readSettings, type Settings } from "../lib/health/db/sync.ts";
import { collect, PackError, type PackOptions, packExport, unpackExport } from "../lib/health/export/pack.ts";
import { sha256Hex } from "../lib/health/packs.ts";
import { inTime } from "../lib/limits.ts";

type Db = { rpc: Pick<DbClient["rpc"], "exportPlain" | "libMine" | "libAdd" | "mergeBackup">; longOp: DbClient["longOp"] };

const BACKUP_EXT = "zuhealth";
const MIN_PASSWORD = 8;
const READ = 1 << 20;
const MINE_CAP = 64 * 1024 * 1024;
const MINE = /^lib\/([0-9a-f]{64})\.md$/;

const pad = (n: number) => String(n).padStart(2, "0");
export function backupName(now: number): string {
  const d = new Date(now);
  return `health-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.${BACKUP_EXT}`;
}

export function passwordProblem(a: string, b: string): "short" | "mismatch" | null {
  if ([...a].length < MIN_PASSWORD) return "short";
  return a === b ? null : "mismatch";
}

type BackupFail = "auth" | "format" | "truncated" | "container" | "nodb" | "merge";

export async function makeBackup(
  db: Db,
  password: string,
  now: number,
  opts: PackOptions & { profile?: Settings["profile"] } = {},
): Promise<{ blob: Blob; left: number; missed: boolean }> {
  const { profile, ...pack } = opts;
  return db.longOp(async () => {
    const { bytes } = await db.rpc.exportPlain();
    const mine = await db.rpc.libMine({ cap: MINE_CAP }).catch(() => null);
    const lib = (mine?.files ?? []).map((f) => ({ sha: f.sha, name: f.name, added: f.added }));
    const manifest = new TextEncoder().encode(
      JSON.stringify({ fmt: "zu-health-backup", v: 1, at: now, lib, ...(profile ? { profile } : {}) }),
    );
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for await (const c of packExport(
      [
        { name: "db.sqlite", data: bytes },
        { name: "manifest.json", data: manifest },
        ...(mine?.files ?? []).map((f) => ({ name: `lib/${f.sha}.md`, data: f.raw })),
      ],
      password,
      pack,
    ))
      parts.push(c as Uint8Array<ArrayBuffer>);
    return { blob: new Blob(parts, { type: "application/octet-stream" }), left: mine?.left ?? 0, missed: !mine };
  });
}

const namesOf = (manifest: Uint8Array | undefined): Map<string, string> => {
  const out = new Map<string, string>();
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(manifest));
    const lib = v && typeof v === "object" && "lib" in v && Array.isArray(v.lib) ? v.lib : [];
    for (const x of lib)
      if (x && typeof x === "object" && "sha" in x && "name" in x && typeof x.sha === "string" && typeof x.name === "string")
        out.set(x.sha, x.name);
  } catch {}
  return out;
};

function profileOf(manifest: Uint8Array | undefined): Settings["profile"] {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(manifest));
    return v && typeof v === "object" && "profile" in v ? readSettings({ profile: v.profile }).profile : undefined;
  } catch {
    return undefined;
  }
}

async function restoreMine(db: Db, files: Map<string, Uint8Array>): Promise<{ added: number; failed: number }> {
  const names = namesOf(files.get("manifest.json"));
  let added = 0;
  let failed = 0;
  for (const [name, raw] of files) {
    const sha = MINE.exec(name)?.[1];
    if (!sha) continue;
    if ((await sha256Hex(raw)) !== sha) {
      failed++;
      continue;
    }
    try {
      const r = await db.rpc.libAdd({ sha, name: names.get(sha) ?? sha.slice(0, 12), raw });
      if (r.fresh) added++;
      else if (!r.parts) failed++;
    } catch {
      failed++;
    }
  }
  return { added, failed };
}

async function* chunksOf(b: Blob): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < b.size; i += READ) yield new Uint8Array(await inTime(b.slice(i, i + READ).arrayBuffer(), 60_000));
}

type RestoreResult =
  | { ok: true; report: MergeReport; lib: { added: number; failed: number }; profile?: Settings["profile"] }
  | { ok: false; code: BackupFail };

export async function restoreBackup(db: Db, file: Blob, password: string): Promise<RestoreResult> {
  return db.longOp(async () => {
    let files: Map<string, Uint8Array>;
    try {
      files = await collect(unpackExport(chunksOf(file), password));
    } catch (e) {
      return { ok: false, code: e instanceof PackError ? e.code : "format" };
    }
    const bytes = files.get("db.sqlite");
    if (!bytes) return { ok: false, code: "nodb" };
    let report: MergeReport;
    try {
      report = await db.rpc.mergeBackup({ bytes });
    } catch {
      return { ok: false, code: "merge" };
    }
    const profile = profileOf(files.get("manifest.json"));
    return { ok: true, report, lib: await restoreMine(db, files), ...(profile ? { profile } : {}) };
  });
}

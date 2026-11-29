import type { DbClient } from "./db/client.ts";
import type { MergeReport } from "./lib/health/db/merge.ts";
import { collect, PackError, type PackOptions, packExport, unpackExport } from "./lib/health/export/pack.ts";

type Db = Pick<DbClient, "rpc" | "longOp">;

const BACKUP_EXT = "zuhealth";
const MIN_PASSWORD = 8;
const READ = 1 << 20;

const pad = (n: number) => String(n).padStart(2, "0");
export function backupName(now: number): string {
  const d = new Date(now);
  return `health-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}.${BACKUP_EXT}`;
}

/** 设置密码：至少 8 个字符，两次输入一致 */
export function passwordProblem(a: string, b: string): "short" | "mismatch" | null {
  if ([...a].length < MIN_PASSWORD) return "short";
  return a === b ? null : "mismatch";
}

type BackupFail = "auth" | "format" | "truncated" | "container" | "nodb" | "merge";

export async function makeBackup(db: Db, password: string, now: number, opts: PackOptions = {}): Promise<Blob> {
  return db.longOp(async () => {
    const { bytes } = await db.rpc.exportPlain();
    const manifest = new TextEncoder().encode(JSON.stringify({ fmt: "zu-health-backup", v: 1, at: now }));
    const parts: Uint8Array<ArrayBuffer>[] = [];
    for await (const c of packExport(
      [
        { name: "db.sqlite", data: bytes, store: true },
        { name: "manifest.json", data: manifest },
      ],
      password,
      opts,
    ))
      parts.push(c as Uint8Array<ArrayBuffer>);
    return new Blob(parts, { type: "application/octet-stream" });
  });
}

async function* chunksOf(b: Blob): AsyncGenerator<Uint8Array> {
  for (let i = 0; i < b.size; i += READ) yield new Uint8Array(await b.slice(i, i + READ).arrayBuffer());
}

type RestoreResult = { ok: true; report: MergeReport } | { ok: false; code: BackupFail };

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
    try {
      return { ok: true, report: await db.rpc.mergeBackup({ bytes }) };
    } catch {
      return { ok: false, code: "merge" };
    }
  });
}

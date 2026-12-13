import { existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { selfKey } from "@pol/contract/identity";
import { SvcFailure } from "@pol/svc-kit";
import { decode, encode, fromHex, isValueMap, sha256, toHex, type Value } from "@pol/zu";
import { SONIOX_CREATE_TIMEOUT_MS, type ZutalkToken } from "./upstreams.ts";

export function uploadIntent(city: string, asker: string, key: Value | undefined) {
  if (key === undefined) return;
  if (typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key)) throw new SvcFailure("bad", "Invalid transcription key");
  const secret = fromHex(key);
  const scope = toHex(sha256(encode(["zutalk/upload", city, asker, secret])));
  return { scope, cipher: selfKey(secret) };
}

type Intent = NonNullable<ReturnType<typeof uploadIntent>>;

function isToken(value: Value): value is ZutalkToken {
  return (
    isValueMap(value) &&
    typeof value.text === "string" &&
    typeof value.startMs === "number" &&
    Number.isSafeInteger(value.startMs) &&
    typeof value.endMs === "number" &&
    Number.isSafeInteger(value.endMs) &&
    (value.language === undefined || typeof value.language === "string") &&
    (value.speaker === undefined || typeof value.speaker === "string")
  );
}

export class Transcriptions {
  private readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  private use<T>(work: (db: DatabaseSync) => T): T {
    let db: DatabaseSync | undefined;
    try {
      mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
      db = new DatabaseSync(this.path);
      db.exec(`PRAGMA busy_timeout=2000;
        CREATE TABLE IF NOT EXISTS submissions (
          scope TEXT PRIMARY KEY, job TEXT UNIQUE NOT NULL, updated INTEGER NOT NULL,
          phase TEXT NOT NULL DEFAULT 'uploading',
          file TEXT, remote TEXT, model TEXT, result BLOB
        ) STRICT;
        CREATE INDEX IF NOT EXISTS preparing ON submissions(updated) WHERE phase IN ('uploading','cancelled');
        CREATE INDEX IF NOT EXISTS results ON submissions(updated) WHERE result IS NOT NULL;
        CREATE INDEX IF NOT EXISTS uploads ON submissions(updated) WHERE file IS NOT NULL;`);
      return work(db);
    } catch {
      throw new SvcFailure("busy", "Transcription history is unavailable.");
    } finally {
      db?.close();
    }
  }

  find(scope: string) {
    const id = this.use((db) => db.prepare("SELECT job FROM submissions WHERE scope=?").get(scope)?.job);
    return typeof id === "string" ? id : undefined;
  }

  claim(scope: string, job: string, now: number) {
    return this.use(
      (db) =>
        db.prepare("INSERT INTO submissions(scope, job, updated) VALUES (?, ?, ?) ON CONFLICT(scope) DO NOTHING").run(scope, job, now)
          .changes === 1,
    );
  }

  release(job: string) {
    this.use((db) => db.prepare("DELETE FROM submissions WHERE job=? AND phase='cancelled'").run(job));
  }

  cancel(job: string) {
    return this.use(
      (db) => db.prepare("UPDATE submissions SET phase='cancelled' WHERE job=? AND phase='uploading'").run(job).changes === 1,
    );
  }

  cancelStale(before: number) {
    if (!existsSync(this.path)) return [];
    return this.use((db) => {
      db.prepare("UPDATE submissions SET phase='cancelled' WHERE phase='uploading' AND updated < ?").run(before);
      return db
        .prepare("SELECT job FROM submissions WHERE phase='cancelled' LIMIT 32")
        .all()
        .flatMap(({ job }) => (typeof job === "string" ? [job] : []));
    });
  }

  submitted(job: string, file: string, remote: string | null, model: string, now: number) {
    const updated = this.use(
      (db) =>
        db
          .prepare("UPDATE submissions SET phase='submitted', file=?, remote=?, model=?, updated=? WHERE job=? AND phase=?")
          .run(file, remote, model, now, job, remote === null ? "uploading" : "submitted").changes,
    );
    if (updated !== 1) throw new SvcFailure("gone");
  }

  removed(job: string) {
    this.use((db) =>
      db.prepare("UPDATE submissions SET phase='closed', file=NULL, remote=NULL, model=NULL WHERE job=? AND phase='submitted'").run(job),
    );
  }

  async complete(intent: Intent, job: string, model: string, tokens: ZutalkToken[], now: number) {
    const sealed = await intent.cipher.seal(encode({ model, tokens }), encode([intent.scope, job]));
    this.use((db) => db.prepare("UPDATE submissions SET result=?, model=NULL, updated=? WHERE job=?").run(sealed, now, job));
  }

  async recover(intent: Intent, job: string, now: number, keepMs: number) {
    const row = this.use((db) =>
      db
        .prepare(
          "SELECT phase, updated, file, remote, model, CASE WHEN updated >= ? THEN result END AS result FROM submissions WHERE scope=? AND job=?",
        )
        .get(now - keepMs, intent.scope, job),
    );
    if (!row) throw new SvcFailure("gone");
    if (
      row.phase === "uploading" ||
      (row.phase === "submitted" && row.remote === null && Number(row.updated) + SONIOX_CREATE_TIMEOUT_MS > now)
    )
      return { done: false };
    if (row.result instanceof Uint8Array) {
      const plain = await intent.cipher.open(row.result, encode([intent.scope, job]));
      const answer = plain && decode(plain);
      if (isValueMap(answer) && typeof answer.model === "string" && Array.isArray(answer.tokens) && answer.tokens.every(isToken)) {
        return { done: true, model: answer.model, tokens: answer.tokens };
      }
    }
    if (typeof row.remote === "string" && typeof row.file === "string" && typeof row.model === "string") {
      return { remote: row.remote, file: row.file, model: row.model };
    }
    return { done: true, failed: "The original result is unavailable. The recording may already have been charged." };
  }

  expire(before: number, abandonedBefore: number) {
    if (!existsSync(this.path)) return [];
    return this.use((db) => {
      db.prepare("UPDATE submissions SET result=NULL WHERE updated < ? AND result IS NOT NULL").run(before);
      return db
        .prepare("SELECT job, file, remote FROM submissions WHERE file IS NOT NULL AND updated < ? ORDER BY updated LIMIT 32")
        .all(abandonedBefore)
        .flatMap(({ job, file, remote }) =>
          typeof file === "string" && typeof job === "string" ? [{ job, file, remote: typeof remote === "string" ? remote : "" }] : [],
        );
    });
  }
}

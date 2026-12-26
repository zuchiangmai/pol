import type { AppleRow } from "../import/apple.ts";
import { AppleFormatError, createAppleParser } from "../import/apple.ts";
import { entryChunks, listEntries, mainXml, ZipError } from "../import/zip.ts";
import type { Db } from "./engine.ts";
import { begin, finish, HealthDbError, type ObsRow, write } from "./write.ts";

export interface AppleImportResult {
  written: number;
  added: number;
  rejected: Partial<Record<string, number>>;
  records: number;
  skipped: number;
  broken: number;
  own: number;
  sources: number;
}

export async function importApple(
  db: Db,
  a: { file: Blob },
  env: { now: () => number; progress?: (done: number, total: number) => void },
): Promise<AppleImportResult> {
  const read = async (pos: number, len: number) => new Uint8Array(await a.file.slice(pos, pos + len).arrayBuffer());
  let entries: Awaited<ReturnType<typeof listEntries>>;
  try {
    entries = await listEntries(read, a.file.size);
  } catch (e) {
    if (e instanceof ZipError) {
      const [p, k, three, four] = await read(0, 4);
      const zip = p === 0x50 && k === 0x4b && three === 3 && four === 4;
      throw new HealthDbError(zip ? "damaged" : "not_apple");
    }
    throw new HealthDbError("import_failed", e instanceof Error ? e.message : String(e));
  }
  const main = mainXml(entries);
  if (!main) throw new HealthDbError("not_apple");
  const imports = new Map<string, number>();
  const result: AppleImportResult = { written: 0, added: 0, rejected: {}, records: 0, skipped: 0, broken: 0, own: 0, sources: 0 };
  const rows = () => Number((db.all<{ n: number }>("SELECT count(*) AS n FROM observation")[0] as { n: number }).n);
  const before = rows();
  const put = (rows: AppleRow[]) => {
    const by = new Map<string, ObsRow[]>();
    for (const { source, ...row } of rows) {
      const list = by.get(source);
      if (list) list.push(row);
      else by.set(source, [row]);
    }
    for (const [source, list] of by) {
      let id = imports.get(source);
      if (id === undefined) {
        id = begin(db, { connector: "apple_health", externalId: source, name: source }, "apple-export-1").importId;
        imports.set(source, id);
      }
      const w = write(db, id, list);
      result.written += w.written;
      for (const [k, n] of Object.entries(w.rejected)) result.rejected[k] = (result.rejected[k] ?? 0) + (n ?? 0);
    }
  };
  const parser = createAppleParser({ onRows: put });
  const dec = new TextDecoder();
  try {
    await db.txAsync(async () => {
      for await (const chunk of entryChunks(read, main, 64 * 1024, (done) => env.progress?.(done, main.csize)))
        parser.push(dec.decode(chunk, { stream: true }));
      parser.push(dec.decode());
      parser.end();
      if (!parser.stats().records) throw new HealthDbError("not_apple");
      for (const id of imports.values()) finish(db, id, { now: env.now() });
    });
    result.added = rows() - before;
  } catch (e) {
    if (e instanceof HealthDbError) throw e;
    if (e instanceof AppleFormatError) throw new HealthDbError("not_apple");
    throw new HealthDbError(
      e instanceof ZipError ? (e.code === "not_zip" ? "not_apple" : "damaged") : "import_failed",
      e instanceof Error ? e.message : String(e),
    );
  }
  const st = parser.stats();
  result.records = st.records;
  result.skipped = Object.values(st.skippedTypes).reduce((x, y) => x + y, 0);
  result.broken = st.broken;
  result.own = st.own;
  result.sources = imports.size;
  return result;
}

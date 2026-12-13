import { lstatSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { PodScope } from "@pol/contract/pod";
import { bodyMatches, checkSignature, decode, decodeHeader, findBlobRefs, recordCid } from "@pol/zu";
import type { StoredFile } from "./file-db.ts";
import { columnsOf, type StoredRecord } from "./record-db.ts";
import { normalizeStoredFile } from "./sqlite-aux.ts";
import type { SqliteCore } from "./sqlite-core.ts";

function legacyDb(path: string): DatabaseSync | undefined {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size === 0) return;
  for (const suffix of ["-shm", "-wal"]) {
    const aux = lstatSync(path + suffix, { throwIfNoEntry: false });
    if (aux && !aux.isFile()) return;
  }
  const db = new DatabaseSync(path, { readOnly: true });
  db.exec("pragma busy_timeout = 5000; begin");
  return db;
}

type RestoreFile = (file: StoredFile, bytes: Uint8Array) => void;

function restoreFiles(source: DatabaseSync, body: Uint8Array, restore: RestoreFile) {
  const get = source.prepare("select json, bytes from files where cid = ?");
  for (const ref of findBlobRefs(decode(body))) {
    const cid = ref.ref.toString();
    const row = get.get(cid);
    if (typeof row?.json !== "string" || !(row.bytes instanceof Uint8Array) || !ref.ref.matches(row.bytes)) continue;
    const file = normalizeStoredFile(JSON.parse(row.json));
    if (file?.cid === cid && file.size === row.bytes.length) restore(file, row.bytes);
  }
}

export function restoreNodePod(dir: string, scope: PodScope, city: string, open: () => SqliteCore, restoreFile: RestoreFile): void {
  const source = legacyDb(join(dir, "records-pol-records.sqlite"));
  if (!source) return;
  let files: DatabaseSync | undefined;
  try {
    const stamp = source
      .prepare("select (select v from meta where k='db_epoch') || ':' || (select v from meta where k='local_seq') as stamp")
      .get()?.stamp;
    const key = `legacy-pod:${city}`;
    const target = open();
    if (typeof stamp === "string" && stamp === target.getMeta(key)) return;
    if (scope.did) files = legacyDb(join(dir, "files-pol-files.sqlite"));
    const query = source.prepare(`select cid, header, delivery, queued, body, by_did, type, to_did
      from records where by_did = ? or (
        to_did != '' and (? = '' or to_did = ?) and (delivery is null or delivery = 'synced')
        and type in ('city/role', 'garden/name', 'app/listing', 'app/withdrawal', 'app/default', 'app/takedown')
      )`);
    const bodyOf = source.prepare("select bytes from bodies where cid = ?");
    const records: StoredRecord[] = [];
    const bodies: [string, Uint8Array][] = [];
    const flush = () => {
      if (!records.length) return;
      target.putAll({ records, bodies, dropped: [] }, undefined, true);
      records.length = 0;
      bodies.length = 0;
    };
    for (const row of query.iterate(scope.did ?? "", city, city)) {
      if (typeof row.cid !== "string" || !(row.header instanceof Uint8Array) || target.hasSync(row.cid)) continue;
      const header = decodeHeader(row.header);
      if (typeof header === "string" || header.by !== row.by_did || (header.to ?? "") !== row.to_did || header.type !== row.type) continue;
      if (recordCid(header).toString() !== row.cid || !checkSignature(header, header.pub)) continue;
      const columns = columnsOf(header);
      if (columns.body !== row.body) continue;
      const bytes = columns.body && bodyOf.get(columns.body)?.bytes;
      if (bytes instanceof Uint8Array) {
        if (!bodyMatches(header, bytes)) continue;
        if (files && header.by === scope.did) restoreFiles(files, bytes, restoreFile);
        bodies.push([columns.body, bytes]);
      }
      records.push({
        ...columns,
        cid: row.cid,
        header: row.header,
        ...(typeof row.delivery === "string" ? { delivery: row.delivery } : {}),
        ...(typeof row.queued === "number" ? { queued: row.queued } : {}),
      });
      if (records.length === 128) flush();
    }
    flush();
    if (typeof stamp === "string") target.setMeta(key, stamp);
  } finally {
    files?.close();
    source.close();
  }
}

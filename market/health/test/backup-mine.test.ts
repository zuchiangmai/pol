import { describe, expect, it } from "vitest";
import { makeBackup, restoreBackup } from "../src/client/export/export-flow.ts";
import { addDoc, exportMine, initLibrary, listDocs, packBegin, packDone } from "../src/client/lib/health/db/library.ts";
import type { MergeReport } from "../src/client/lib/health/db/merge.ts";
import { collect, unpackExport } from "../src/client/lib/health/export/pack.ts";
import { sha256Hex } from "../src/client/lib/health/packs.ts";
import { type NodeDb, nodeDb } from "./sqlite.ts";

const NOW = Date.UTC(2026, 11, 9, 4);
const PW = "correct horse";
const utf8 = (s: string) => new TextEncoder().encode(s);
const REPORT: MergeReport = {
  addedMetrics: 0,
  addedSources: 0,
  addedImports: 0,
  erasedImports: 0,
  skippedMetrics: [],
  droppedBlobs: 0,
  neededBlobs: [],
  orphanBlobs: [],
  refusedImports: 0,
  refusedCorrections: 0,
  confirmedReviews: 0,
  refusedRows: 0,
};

const libDb = (): NodeDb => {
  const db = nodeDb();
  initLibrary(db);
  return db;
};

const client = (lib: NodeDb) => ({
  rpc: {
    exportPlain: async () => ({ bytes: utf8("plain") }),
    mergeBackup: async () => REPORT,
    libMine: async (a: { cap: number }) => exportMine(lib, a.cap),
    libAdd: async (a: { sha: string; name: string; raw: Uint8Array }) => addDoc(lib, { ...a, now: NOW }),
  },
  longOp: <T>(fn: () => Promise<T>) => fn(),
});

const doc = async (db: NodeDb, name: string, text: string, at: number, pack?: string) => {
  const raw = utf8(text);
  const sha = await sha256Hex(raw);
  addDoc(db, { sha, name, raw, now: at, ...(pack ? { pack, topic: "gout" } : {}) });
  return sha;
};

describe("imported library files in the encrypted backup", () => {
  it("carries only the person's own files, and restores them as their own on another device", async () => {
    const a = libDb();
    const mine = await doc(a, "Liver notes", "# Liver\n\nALT and AST notes.", NOW - 10);
    await doc(a, "Gout", "# Gout\n\nUrate notes.", NOW - 5, "public.en");
    packBegin(a, { id: "public.en", kind: "public", version: 1, manifest: "{}", now: NOW });
    packDone(a, { id: "public.en", version: 1, manifest: "{}", now: NOW });
    const { blob, left } = await makeBackup(client(a), PW, NOW, { iter: 1 });
    expect(left).toBe(0);
    const files = await collect(unpackExport([new Uint8Array(await blob.arrayBuffer())], PW));
    expect([...files.keys()].filter((k) => k.startsWith("lib/"))).toEqual([`lib/${mine}.md`]);
    const b = libDb();
    const r = await restoreBackup(client(b), blob, PW);
    expect(r.ok && r.lib).toEqual({ added: 1, failed: 0 });
    expect(listDocs(b).map((d) => d.name)).toEqual(["Liver notes"]);
    expect(b.all("SELECT sha FROM lib_doc")).toEqual([{ sha: mine }]);
    const again = await restoreBackup(client(b), blob, PW);
    expect(again.ok && again.lib).toEqual({ added: 0, failed: 0 });
    expect(listDocs(b)).toHaveLength(1);
  });

  it("carries birth month and sex, and drops a profile it can't read", async () => {
    const profile = { birth: "1986-05", gender: "Female", set_at: "7", set_by: "d1" };
    const { blob } = await makeBackup(client(libDb()), PW, NOW, { iter: 1, profile });
    const r = await restoreBackup(client(libDb()), blob, PW);
    expect(r.ok && r.profile).toEqual(profile);
    const bad = await makeBackup(client(libDb()), PW, NOW, { iter: 1, profile: { ...profile, extra: 1 } as typeof profile });
    const back = await restoreBackup(client(libDb()), bad.blob, PW);
    expect(back.ok && back.profile).toBeFalsy();
  });

  it("keeps the newest files within the size cap and counts the ones left out", async () => {
    const db = libDb();
    await doc(db, "Old", `# Old\n\n${"a".repeat(400)}`, NOW - 30);
    const mid = await doc(db, "Mid", `# Mid\n\n${"b".repeat(400)}`, NOW - 20);
    const top = await doc(db, "New", `# New\n\n${"c".repeat(100)}`, NOW - 10);
    const r = exportMine(db, 600);
    expect(r.files.map((f) => f.sha)).toEqual([top, mid]);
    expect(r.left).toBe(1);
  });
});

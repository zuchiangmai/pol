// pol: the LAN sync vectors shared with the health desktop app (fixtures/sync/, made by its Rust code): the web's
// inventory, fingerprints and digest must match them byte for byte (the health repo's docs/lan-sync.md §6).

import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { mergeFrom } from "../src/client/lib/health/db/merge.ts";
import { type Cursor, exportPart, exportSubset } from "../src/client/lib/health/db/subset.ts";
import { digest, inventory, parseInventory, type Settings, settingLines, utf8Cmp, wants, wire } from "../src/client/lib/health/db/sync.ts";
import { freshDb, nodeDb } from "./sqlite.ts";

const HERE = join(import.meta.dirname, "fixtures", "sync");
const DESKTOP = join(import.meta.dirname, "..", "..", "..", "..", "health", "crates", "health-core", "tests", "fixtures", "sync");
const V = JSON.parse(readFileSync(join(HERE, "vectors.json"), "utf8")) as {
  profile: {
    db: string;
    files_present: string[];
    vault: Settings;
    wire: string;
    digest: string;
    fingerprints: Record<string, string>;
    running: string[];
  };
  subset: { db: string; wire: string; uids: string[]; corrections: boolean };
  parts: {
    uid: string;
    max_rows: number;
    first: { db: string; wire: string; next: Cursor | null };
    second: { db: string; wire: string; after: Cursor; next: Cursor | null };
  };
};

const tmp = mkdtempSync(join(tmpdir(), "pol-sync-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
/** A copy of a vector's database, so the fixture is never written */
const open = (name: string) => {
  const f = join(tmp, `${Math.random().toString(36).slice(2)}-${name}`);
  copyFileSync(join(HERE, name), f);
  return nodeDb(f);
};
const utf8 = new TextEncoder();

describe("LAN sync vectors shared with the desktop app", () => {
  it("profile: wire, digest, fingerprints and running imports match the desktop's bytes", () => {
    const db = open(V.profile.db);
    const files = new Set(V.profile.files_present);
    const inv = inventory(db, (s) => files.has(s), settingLines(V.profile.vault));
    expect(wire(inv)).toBe(V.profile.wire);
    expect(digest(inv)).toBe(V.profile.digest);
    const fps = Object.fromEntries([...inv.imports].filter(([, l]) => l.fp).map(([uid, l]) => [uid, l.fp]));
    expect(fps).toEqual(V.profile.fingerprints);
    expect([...inv.running]).toEqual(V.profile.running);
  });

  it("the wires of the desktop's subset and part databases match, every file present", () => {
    for (const v of [V.subset, V.parts.first, V.parts.second]) expect(wire(inventory(open(v.db), () => true))).toBe(v.wire);
  });

  it("subset: the web's export of the same imports has the desktop's wire", () => {
    const out = join(tmp, "subset-web.db");
    exportSubset(open(V.profile.db), V.subset.uids, V.subset.corrections, out);
    expect(wire(inventory(nodeDb(out), () => true))).toBe(V.subset.wire);
  });

  it("parts: the web splits an import where the desktop does, with the same cursors", () => {
    const db = open(V.profile.db);
    const a = join(tmp, "part1-web.db");
    const b = join(tmp, "part2-web.db");
    const next = exportPart(db, V.parts.uid, null, V.parts.max_rows, a);
    expect(next).toEqual(V.parts.first.next);
    expect(wire(inventory(nodeDb(a), () => true))).toBe(V.parts.first.wire);
    expect(exportPart(db, V.parts.uid, V.parts.second.after, V.parts.max_rows, b)).toEqual(V.parts.second.next);
    expect(wire(inventory(nodeDb(b), () => true))).toBe(V.parts.second.wire);
  });

  it("merging the desktop's subset, or its two parts, gives what merging the web's own gives", () => {
    const NOW = 1_795_176_000_000;
    const lines = (files: string[]) => {
      const db = freshDb(join(tmp, `m-${Math.random().toString(36).slice(2)}.db`));
      for (const f of files) mergeFrom(db, f, { now: NOW });
      return wire(inventory(db, () => true));
    };
    const web = join(tmp, "subset-web2.db");
    exportSubset(open(V.profile.db), V.subset.uids, V.subset.corrections, web);
    expect(lines([join(HERE, V.subset.db)])).toBe(lines([web]));
    const whole = join(tmp, "whole-web.db");
    exportSubset(open(V.profile.db), [V.parts.uid], false, whole);
    expect(lines([join(HERE, V.parts.first.db), join(HERE, V.parts.second.db)])).toBe(lines([whole]));
  });

  it("parses every vector's wire back to the same lines, and refuses one out of order or forged", () => {
    for (const w of [V.profile.wire, V.subset.wire, V.parts.first.wire, V.parts.second.wire]) {
      const inv = parseInventory(utf8.encode(w));
      expect(wire(inv)).toBe(w);
      expect(wants(inv, inv).imports).toEqual([]);
    }
    const a = "a 1:a 2:kg 3:x:a\n";
    const b = "a 1:b 2:kg 3:x:b\n";
    expect(() => parseInventory(utf8.encode(b + a))).toThrow(/order/);
    expect(() => parseInventory(utf8.encode(a + a))).toThrow(/order/);
    /* a section after a later one, and a repeated uid */
    expect(() => parseInventory(utf8.encode(`${a}i u1 erased - -\n`))).toThrow(/order/);
    expect(() => parseInventory(utf8.encode("i u1 erased - -\ni u1 erased - -\n"))).toThrow(/syntax/);
    /* a newline inside a text field is read by its length, so it can't forge a line */
    expect(parseInventory(utf8.encode("a 3:a\nb 2:kg 3:x:a\n")).aliases).toEqual(["a 3:a\nb 2:kg 3:x:a"]);
    expect(() => parseInventory(utf8.encode("s profile 0 0: 0: 0: 1:x\nx"))).toThrow(/tag|syntax/);
  });

  it("sorts in UTF-8 byte order, not by UTF-16 code units", () => {
    /* U+FF5E (3 bytes) sorts before U+1F9EA (4 bytes, a surrogate pair in UTF-16) */
    expect(["🧪", "～", "a"].sort(utf8Cmp)).toEqual(["a", "～", "🧪"]);
    expect(["🧪", "～"].sort()).toEqual(["🧪", "～"]);
  });

  it("matches the desktop's copy of the vectors when that repository is next to this one", () => {
    if (!existsSync(DESKTOP)) return;
    for (const f of readdirSync(DESKTOP)) expect(readFileSync(join(HERE, f)).equals(readFileSync(join(DESKTOP, f))), f).toBe(true);
  });
});

// What the check before opening says of a sound file, of a new one, and of one with a damaged page.
import { closeSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { quickCheck } from "../../../src/views/health/db/handlers.ts";
import { dbView } from "../../../src/views/health/model.ts";
import { freshDb, nodeDb } from "./sqlite.ts";

describe("quickCheck", () => {
  it("passes a new database and one with data in it", () => {
    const db = freshDb();
    expect(quickCheck(db)).toEqual([]);
    expect(quickCheck(nodeDb())).toEqual([]);
  });

  it("names the problem when a page of the file is overwritten", () => {
    const dir = mkdtempSync(join(tmpdir(), "health-qc-"));
    try {
      const file = join(dir, "health.db");
      const db = freshDb(file);
      db.exec("PRAGMA journal_mode = DELETE");
      db.close();
      const size = statSync(file).size;
      const pageSize = 4096;
      expect(size).toBeGreaterThan(pageSize * 2);
      // Zero a page after the first: the header still reads, the tree under it does not.
      const fd = openSync(file, "r+");
      writeSync(fd, Buffer.alloc(pageSize, 0xff), 0, pageSize, pageSize);
      readSync(fd, Buffer.alloc(1), 0, 1, 0);
      closeSync(fd);
      const bad = quickCheck(nodeDb(file));
      expect(bad.length).toBeGreaterThan(0);
      expect(bad).not.toEqual(["ok"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("is a view of its own, apart from the failures a retry can mend", () => {
    expect(dbView({ state: "fail", code: "damaged" })).toBe("damaged");
    expect(dbView({ state: "fail", code: "open" })).toBe("broken");
  });
});

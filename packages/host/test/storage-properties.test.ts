import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { Storage } from "../src/index.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const didArb = fc.stringMatching(/^[a-z2-7]{24}$/).map((id) => `did:zu:${id}`);
const strayArb = fc.constantFrom("stray.sqlite", ".DS_Store", "notes.txt", "lost+found", "store.sqlite");

const entryArb = fc.oneof(
  fc.record({ kind: fc.constant("file" as const), under: fc.constantFrom("", "ab", "zz"), name: fc.oneof(strayArb, didArb) }),
  fc.record({ kind: fc.constant("folder" as const), under: fc.constantFrom("", "ab", "zz"), name: fc.oneof(strayArb, didArb) }),
);

test("whatever stray files and folders lie under actors/, files named like a DID among them, the host opens and lists nobody who kept nothing (fix fd50394b3)", () => {
  fc.assert(
    fc.property(fc.array(entryArb, { minLength: 1, maxLength: 6 }), (entries) => {
      const root = mkdtempSync(join(tmpdir(), "pol-storage-prop-"));
      dirs.push(root);
      for (const entry of entries) {
        const parent = join(root, "actors", entry.under);
        try {
          mkdirSync(parent, { recursive: true });
          if (entry.kind === "file") writeFileSync(join(parent, entry.name), "");
          else mkdirSync(join(parent, entry.name), { recursive: true });
        } catch {}
      }
      const storage = new Storage(root);
      try {
        expect(storage.dids()).toEqual([]);
      } finally {
        storage.close();
      }
    }),
    { numRuns: 25 },
  );
});

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { addDoc, initLibrary, readSection } from "../src/client/lib/health/db/library.ts";
import { nodeDb } from "./sqlite.ts";

const utf8 = (s: string) => new TextEncoder().encode(s);

const arbPiece = fc.oneof(
  { weight: 6, arbitrary: fc.constant("word") },
  { weight: 2, arbitrary: fc.constant("\u75db\u98a8\u662f\u4e00\u7a2e\u75c5\u3002") },
  { weight: 2, arbitrary: fc.integer({ min: 150, max: 13000 }).map((n) => "Q".repeat(n)) },
  { weight: 1, arbitrary: fc.integer({ min: 40, max: 9000 }).map((n) => `![p](data:image/png;base64,${"A".repeat(n)})`) },
);
const arbGap = fc.constantFrom(" ", "\n", "\n\n", " \n", "\u3002");

describe("reading a library section in steps", () => {
  it("returns every word once, in order, moving forward and ending, whatever runs and images lie between", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(arbPiece, arbGap), { minLength: 1, maxLength: 400 }), (pieces) => {
        const db = nodeDb();
        initLibrary(db);
        let n = 0;
        const body = pieces.map(([p, gap]) => `${p === "word" ? `M${n++}x` : p}${gap}`).join("");
        const text = `# Doc\n\nIntro here.\n\n${body}`;
        const sha = "a".repeat(64);
        addDoc(db, { sha, name: "Doc", raw: utf8(text), now: 0 });
        let r = readSection(db, { sha, sec: 1, from: 0 });
        let all = r?.text ?? "";
        let calls = 1;
        const limit = 4 + Math.ceil(utf8(text).length / 1000) + pieces.length;
        while (r?.more && calls < limit) {
          const at = r.to;
          r = readSection(db, { sha, sec: 1, from: at });
          expect(r?.to ?? 0).toBeGreaterThan(at);
          all += `\n${r?.text ?? ""}`;
          calls++;
        }
        expect(r?.more).toBe(false);
        expect(all.match(/M\d+x/g) ?? []).toEqual(Array.from({ length: n }, (_, i) => `M${i}x`));
      }),
      { numRuns: 300 },
    );
  });
});

import { textMark } from "@pol/app-kit";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { firstLang, trLines } from "../src/client/lib/flip.ts";
import type { ArcTape } from "../src/model.ts";

const LANGS = ["zh-Hans", "zh-Hant", "en", "th", "ja"] as const;
const sentenceArb = fc.string({ unit: "grapheme", minLength: 1, maxLength: 12 });

const lineArb = fc.record({
  text: sentenceArb,
  kept: fc.constantFrom("none", "blank", "unmarked", "sentence", "fingerprint", "changed", "changed-fingerprint"),
  translated: fc.string({ minLength: 1, maxLength: 8 }).filter((text) => text.trim() !== ""),
  other: sentenceArb,
});

const tapeOf = (segs: ArcTape["segs"], langs: ArcTape["langs"]): ArcTape => ({
  id: "take",
  by: "did:zu:ada",
  event: "",
  at: 0,
  dur: 0,
  parts: [],
  marks: [],
  segs,
  names: new Map(),
  langs,
  tr: "",
  trText: [],
});

describe("a transcript read in another language", () => {
  test("a line shows its kept translation exactly when that was made from the sentence now said, by V0.3's sentence or V0.2's fingerprint; any other line is marked missing (fix d3a406f15, fix c6f5595fe)", () => {
    fc.assert(
      fc.property(fc.array(lineArb, { minLength: 1, maxLength: 8 }), fc.constantFrom(...LANGS), (lines, lang) => {
        const segs = lines.map(({ text }, i) => ({ t: i * 1000, d: 900, sp: "", text }));
        const kept = new Map<number, { text: string; of: string }>();
        const current: boolean[] = [];
        lines.forEach(({ text, kept: how, translated, other }, i) => {
          const changed = other === text ? `${text}!` : other;
          const of =
            how === "unmarked"
              ? ""
              : how === "sentence"
                ? text
                : how === "fingerprint"
                  ? textMark(text)
                  : how === "changed"
                    ? changed
                    : textMark(changed);
          if (how !== "none") kept.set(i * 1000, { text: how === "blank" ? "  " : translated, of });
          current.push(how === "unmarked" || how === "sentence" || how === "fingerprint");
        });
        const out = trLines(tapeOf(segs, new Map([[lang, kept]])), lang);
        expect(out.map((line) => [line.t, line.text])).toEqual(segs.map((s) => [s.t, s.text]));
        expect(out.map((line) => line.state)).toEqual(current.map((ok) => (ok ? "ok" : "none")));
        expect(out.map((line) => line.tr)).toEqual(lines.map(({ translated }, i) => (current[i] ? translated : "")));
        expect(trLines(tapeOf(segs, new Map([[lang, kept]])), "").map((line) => [line.tr, line.state])).toEqual(
          segs.map((s) => [s.text, "ok"]),
        );
      }),
      { numRuns: 200 },
    );
  });

  test("it opens on the language last chosen when this transcript keeps it, else on the reader's own, English, Chinese, or another available language (fix ff0fa50e2)", () => {
    const codeArb = fc.constantFrom(...LANGS, "zh", "fr");
    fc.assert(
      fc.property(
        fc.uniqueArray(fc.constantFrom(...LANGS), { maxLength: 4 }),
        fc.option(fc.oneof(fc.constant(""), codeArb), { nil: undefined }),
        codeArb,
        (keptCodes, chosen, mine) => {
          const kept = new Map<string, boolean>(keptCodes.map((code) => [code, true]));
          const same = (code: string): string => (code === "zh" ? "zh-Hans" : code);
          const opened = firstLang(kept, chosen, mine);
          expect(opened === "" ? kept.size === 0 : kept.has(opened)).toBe(true);
          if (chosen && kept.has(same(chosen))) expect(opened).toBe(same(chosen));
          else if (kept.has(same(mine))) expect(opened).toBe(same(mine));
          else if (mine.startsWith("zh") && (kept.has("zh-Hans") || kept.has("zh-Hant"))) expect(opened).toMatch(/^zh-/);
          else if (kept.has("en")) expect(opened).toBe("en");
        },
      ),
      { numRuns: 200 },
    );
  });
});

import { start } from "@pol/app-kit/testing";
import fc from "fast-check";
import { describe, expect, test } from "vitest";
import { sentenceBatches } from "../src/archive.ts";
import * as archive from "../src/index.ts";
import type { ArchiveModel, ArchivePref } from "../src/model.ts";
import { driveArchive } from "./cmd-driver.ts";

const ENDS = /[.!?。！？…;；][\s"'”’」』）)]*$/;
const pieceArb = fc.constantFrom(
  "so we",
  "went on",
  "and then",
  "it ended.",
  "好。",
  "really?",
  "wait…",
  'she said "no."',
  "half a wo",
  "；",
  "",
);

describe("transcript lines batched for translation", () => {
  test("no line is lost or moved, no batch is longer than the most allowed, and a batch stops only at the first sentence end from its size on or at the most (fix 091cd6370)", () => {
    fc.assert(
      fc.property(
        fc.array(pieceArb, { maxLength: 40 }),
        fc.integer({ min: 1, max: 5 }),
        fc.integer({ min: 0, max: 4 }),
        (texts, size, extra) => {
          const most = size + extra;
          const lines = texts.map((text, i) => ({ t: i, text }));
          const batches = sentenceBatches(lines, size, most);
          expect(batches.flat()).toEqual(lines);
          expect(batches.filter((batch) => batch.length === 0 || batch.length > most)).toEqual([]);
          const ends = (line: { readonly text: string } | undefined): boolean => line !== undefined && ENDS.test(line.text.trim());
          for (const batch of batches.slice(0, -1)) {
            expect(batch.length === most || (batch.length >= size && ends(batch.at(-1)))).toBe(true);
            expect(batch.slice(size - 1, -1).filter(ends)).toEqual([]);
          }
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("how the person looks at the archive, kept on this device", () => {
  test("after any run of choices each is kept as last validly chosen, the transcript language only as a code of at most 35 characters, and none disturbs the others (fix ff0fa50e2)", async () => {
    const choiceArb = fc.oneof(
      fc.record({ key: fc.constant("space" as const), value: fc.constantFrom("me", "city", "elsewhere") }),
      fc.record({ key: fc.constant("tidy" as const), value: fc.oneof(fc.boolean(), fc.constant("yes")) }),
      fc.record({
        key: fc.constant("tr" as const),
        value: fc.oneof(fc.constantFrom("", "en", "zh-Hans"), fc.string({ minLength: 30, maxLength: 40 }), fc.boolean()),
      }),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(choiceArb, { minLength: 1, maxLength: 6 }), async (choices) => {
        const device = start(archive, { me: "did:zu:ada", residents: ["did:zu:ada"], now: Date.UTC(2026, 10, 18, 12, 0) });
        const model = driveArchive(device.model<ArchiveModel>("archive"));
        await device.settle();
        const kept: { space?: "me" | "city"; tidy?: boolean; tr?: string } = {};
        for (const { key, value } of choices) {
          const valid =
            (key === "space" && (value === "me" || value === "city")) ||
            (key === "tidy" && typeof value === "boolean") ||
            (key === "tr" && typeof value === "string" && value.length <= 35);
          const res = await model.commands.setPref.run({ [key]: value } as Parameters<typeof model.commands.setPref.run>[0]);
          expect(res.ok).toBe(valid);
          if (valid) {
            if (key === "space") kept.space = value as "me" | "city";
            else if (key === "tidy") kept.tidy = value as boolean;
            else kept.tr = value as string;
          }
          const want: ArchivePref = { ...kept };
          expect(model.sources.pref.getSnapshot()).toEqual(want);
        }
      }),
      { numRuns: 40 },
    );
  });
});

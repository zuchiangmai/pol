import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { digestsToRecord, type FileOutcome, localCacheFile, outcomesOf, parseLocalArgs, planLocalRun } from "./test-local.ts";

const hex = (n: number): string => n.toString(16).padStart(64, "0");

const arbFiles = fc.uniqueArray(
  fc.constantFrom("a", "b", "c", "d", "e", "f").chain((dir) => fc.nat(40).map((i) => `${dir}/test/t${i}.test.ts`)),
  {
    maxLength: 30,
  },
);

const arbDigests = arbFiles.chain((files) =>
  fc.tuple(...files.map(() => fc.nat(60))).map((nums) => new Map(files.map((file, i) => [file, hex(nums[i] ?? 0)] as const))),
);

describe("parseLocalArgs", () => {
  it("separates its own flags, path filters and vitest flags", () => {
    expect(parseLocalArgs(["--all", "./packages/zu", "--bail=1", "market/clock", "--dry-run"])).toEqual({
      all: true,
      dryRun: true,
      filters: ["packages/zu", "market/clock"],
      vitestFlags: ["--bail=1"],
    });
    expect(parseLocalArgs([])).toEqual({ all: false, dryRun: false, filters: [], vitestFlags: [] });
  });
});

describe("localCacheFile", () => {
  it("keeps one cache per platform, CPU and Node major", () => {
    expect(localCacheFile("/r", "darwin", "arm64", "v24.23.0")).toBe("/r/node_modules/.cache/pol-test-pass/darwin-arm64-node24.json");
    expect(localCacheFile("/r", "linux", "x64", "v26.1.0")).not.toBe(localCacheFile("/r", "linux", "x64", "v24.1.0"));
  });
});

describe("planLocalRun", () => {
  it("runs exactly the selected files whose digest has not passed, and never drops or duplicates a file", () => {
    fc.assert(
      fc.property(
        arbDigests,
        fc.array(fc.nat(60).map(hex), { maxLength: 40 }),
        fc.boolean(),
        fc.array(fc.constantFrom("a/", "b/", "t1", "zz"), { maxLength: 2 }),
        (digests, passedList, all, filters) => {
          const passed = new Set(passedList);
          const plan = planLocalRun(digests, passed, { all, dryRun: false, filters, vitestFlags: [] });
          const matches = (p: string): boolean => filters.length === 0 || filters.some((f) => p.includes(f));
          expect([...plan.selected]).toEqual([...digests.keys()].filter(matches).sort());
          expect([...plan.cached, ...plan.run].sort()).toEqual([...plan.selected]);
          expect(new Set([...plan.cached, ...plan.run]).size).toBe(plan.selected.length);
          for (const p of plan.cached) expect(!all && passed.has(digests.get(p) ?? "")).toBe(true);
          for (const p of plan.run) expect(all || !passed.has(digests.get(p) ?? "")).toBe(true);
        },
      ),
      { numRuns: 200 },
    );
  });
});

describe("outcomesOf", () => {
  it("counts a file as passed only when a test passed and none failed", () => {
    const report = JSON.stringify({
      testResults: [
        { name: "/r/a/test/ok.test.ts", status: "passed", assertionResults: [{ status: "passed" }, { status: "skipped" }] },
        { name: "/r/a/test/bad.test.ts", status: "failed", assertionResults: [{ status: "passed" }, { status: "failed" }] },
        { name: "/r/a/test/skipped.test.ts", status: "passed", assertionResults: [{ status: "skipped" }] },
        { name: "/r/a/test/broken.test.ts", status: "failed", assertionResults: [] },
      ],
    });
    expect(outcomesOf("/r", report)).toEqual([
      { path: "a/test/ok.test.ts", passed: true },
      { path: "a/test/bad.test.ts", passed: false },
      { path: "a/test/skipped.test.ts", passed: false },
      { path: "a/test/broken.test.ts", passed: false },
    ]);
    expect(outcomesOf("/r", "{}")).toEqual([]);
  });
});

describe("digestsToRecord", () => {
  it("records a digest only for a file that ran, passed, and whose inputs did not change during the run", () => {
    fc.assert(
      fc.property(
        arbDigests,
        arbDigests,
        fc.array(fc.boolean(), { maxLength: 30 }),
        fc.array(fc.boolean(), { maxLength: 30 }),
        (before, changes, ranBits, passBits) => {
          const files = [...before.keys()];
          const after = new Map(before);
          for (const [file, digest] of changes) if (after.has(file)) after.set(file, digest);
          const ran = files.filter((_, i) => ranBits[i] === true);
          const outcomes: FileOutcome[] = files.map((path, i) => ({ path, passed: passBits[i] === true }));
          const recorded = digestsToRecord(before, after, ran, outcomes);
          const sound = new Set(
            files
              .filter((file, i) => ranBits[i] === true && passBits[i] === true && after.get(file) === before.get(file))
              .map((file) => before.get(file)),
          );
          for (const digest of recorded) expect(sound.has(digest)).toBe(true);
          expect(new Set(recorded)).toEqual(sound);
        },
      ),
      { numRuns: 200 },
    );
  });

  it("records nothing for a file the report names but the plan did not run", () => {
    const before = new Map([["a/test/x.test.ts", hex(1)]]);
    expect(digestsToRecord(before, before, [], [{ path: "a/test/x.test.ts", passed: true }])).toEqual([]);
    expect(digestsToRecord(before, before, ["a/test/x.test.ts"], [{ path: "a/test/unknown.test.ts", passed: true }])).toEqual([]);
  });
});

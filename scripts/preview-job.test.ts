import { expect, test } from "vitest";
import { forward, type History, latestVerified, manual } from "./preview-job.ts";

const base = "a".repeat(40);
const older = "b".repeat(40);
const newer = "c".repeat(40);
const branch = "d".repeat(40);
const main = [base, older, newer];
const history: History = {
  onMain: (sha) => main.includes(sha),
  contains: (next, prev) => main.indexOf(next) >= main.indexOf(prev),
  resolve: (name) => [...main, branch].find((sha) => sha.startsWith(name)) ?? null,
};

test("an older CI completion still takes the newer verified release from main", () => {
  const lastArrival = { id: 3, commit: older };
  const expected = { id: 2, commit: newer };
  expect(latestVerified(lastArrival, [expected, { id: 4, commit: branch }, { id: 1, commit: base }], history)).toEqual(expected);
});

test("automatic deployment skips ancestors, rechecks an interrupted live commit, and refuses unknown ancestry", () => {
  expect(forward(older, newer, history, true)).toBe("skip");
  expect(forward(newer, older, history, true)).toBe("deploy");
  expect(forward(newer, newer, history, false)).toBe("check");
  expect(() => forward(older, "unknown", history, true)).toThrow(/ancestry/);
});

test("manual dispatch reuses an old retained release or requests a build, and rejects non-main input", () => {
  expect(manual(base, [newer, base.slice(0, 8)], history)).toBe(base.slice(0, 8));
  expect(manual(base, [newer], history)).toBeNull();
  expect(() => manual(branch, [branch], history)).toThrow(/main/);
  expect(() => manual("HEAD", [], history)).toThrow(/full SHA/);
});

// Allowances counted on disk: a restart keeps what was used in the window,
// a new window starts with nothing, and a check takes nothing.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Allowance, SvcFailure, usageBook } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CITY = "did:zu:cccccccccccccccccccccccc";
const DAY = 86_400_000;

const word = (f: () => void): string => {
  try {
    f();
    return "ok";
  } catch (err) {
    return err instanceof SvcFailure ? err.word : String(err);
  }
};

test("what was used today is still used after the host starts again; tomorrow starts with nothing", () => {
  const root = mkdtempSync(join(tmpdir(), "pol-usage-"));
  dirs.push(root);
  let t = 20 * DAY + 3_600_000;
  const first = usageBook(root, CITY, "ai");
  const a = new Allowance(DAY, () => t, { book: first, name: "day" });
  const other = new Allowance(60_000, () => t, { book: first, name: "minute" });
  a.take(["p:ana", 2], ["city", 3]);
  a.take(["p:ana", 2], ["city", 3]);
  other.take(["p:ana", 1]);
  expect(word(() => a.take(["p:ana", 2], ["city", 3]))).toBe("full");
  first.close();

  const second = usageBook(root, CITY, "ai");
  const b = new Allowance(DAY, () => t, { book: second, name: "day" });
  expect(word(() => b.check(1, ["p:ana", 2]))).toBe("full");
  expect(word(() => b.take(["p:ben", 2], ["city", 3]))).toBe("ok");
  // The city's three are used now; a check took nothing.
  expect(word(() => b.take(["p:cat", 2], ["city", 3]))).toBe("full");
  // The other allowance of the service is counted apart.
  const minute = new Allowance(60_000, () => t, { book: second, name: "minute" });
  expect(word(() => minute.take(["p:ana", 1]))).toBe("full");
  t += DAY;
  expect(word(() => b.take(["p:ana", 2], ["city", 3]))).toBe("ok");
  second.close();

  // Restarted on the next day: only that day's use is read back.
  const third = usageBook(root, CITY, "ai");
  const c = new Allowance(DAY, () => t, { book: third, name: "day" });
  expect(word(() => c.take(["p:ana", 2]))).toBe("ok");
  expect(word(() => c.take(["p:ana", 2]))).toBe("full");
  third.close();
});

test("without a book an allowance counts in memory, as before", () => {
  let t = 0;
  const a = new Allowance(60_000, () => t);
  a.take(["x", 1]);
  expect(word(() => a.take(["x", 1]))).toBe("full");
  t += 60_000;
  expect(word(() => a.take(["x", 1]))).toBe("ok");
});

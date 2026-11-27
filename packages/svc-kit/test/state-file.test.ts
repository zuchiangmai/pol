// A state file written whole: read back after a restart, a crash that left a
// temporary file behind, a file that does not parse (its backup is read), and
// one with no good backup (nothing is written over it).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StateBroken, StateFile, SvcFailure } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-state-file-"));
  dirs.push(dir);
  return dir;
}

type State = { n: number };
const read = (v: unknown): State | undefined =>
  typeof v === "object" && v !== null && typeof (v as Record<string, unknown>).n === "number" ? { n: (v as State).n } : undefined;

function open(path: string, warned: string[] = []): StateFile<State> {
  return new StateFile<State>(path, { read, empty: () => ({ n: 0 }), warn: (m) => warned.push(m), now: () => 7 });
}

test("written whole, mode 0600, read back after a restart; the one before is kept as the backup", () => {
  const path = join(folder(), "deep", "state.json");
  const a = open(path);
  expect(a.load()).toEqual({ n: 0 });
  expect(existsSync(path)).toBe(false);
  a.save({ n: 1 });
  a.save({ n: 2 });
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(`${path}.bak`, "utf8"))).toEqual({ n: 1 });
  expect(open(path).load()).toEqual({ n: 2 });
  // No temporary file is left behind.
  expect(readdirSync(join(path, "..")).sort()).toEqual(["state.json", "state.json.bak"]);
});

test("a crash while writing leaves the last state as it was", () => {
  const path = join(folder(), "state.json");
  open(path).save({ n: 5 });
  // What a crash halfway through the next write leaves: a temporary file that never took the file's place.
  writeFileSync(`${path}.tmp-${process.pid}`, '{"n": 6');
  expect(open(path).load()).toEqual({ n: 5 });
  open(path).save({ n: 6 });
  expect(open(path).load()).toEqual({ n: 6 });
});

test("a file that does not parse is moved aside and its backup read; writing goes on", () => {
  const path = join(folder(), "state.json");
  const a = open(path);
  a.save({ n: 1 });
  a.save({ n: 2 });
  writeFileSync(path, '{"n": 2, "trunc');
  const warned: string[] = [];
  const b = open(path, warned);
  expect(b.load()).toEqual({ n: 1 });
  expect(readFileSync(`${path}.bad-7`, "utf8")).toBe('{"n": 2, "trunc');
  expect(warned.join("\n")).toMatch(/moved aside .*state\.json\.bad-7, read its backup/);
  b.save({ n: 3 });
  expect(open(path).load()).toEqual({ n: 3 });
  // Valid JSON that is not what the service keeps counts as unreadable too.
  writeFileSync(path, "[]");
  expect(open(path).load()).toEqual({ n: 1 });
});

test("with no good backup nothing is written over the file: every read and write is busy until the operator looks", () => {
  const path = join(folder(), "state.json");
  writeFileSync(path, "not json");
  const warned: string[] = [];
  const s = open(path, warned);
  expect(() => s.load()).toThrow(StateBroken);
  try {
    s.load();
  } catch (err) {
    expect(err).toBeInstanceOf(SvcFailure);
    expect((err as SvcFailure).word).toBe("busy");
    expect((err as SvcFailure).message).toContain(path);
  }
  expect(() => s.save({ n: 9 })).toThrow(StateBroken);
  expect(readFileSync(path, "utf8")).toBe("not json");
  expect(warned).toHaveLength(1);
  // A missing file whose backup does not parse is as broken.
  const other = join(folder(), "state.json");
  writeFileSync(`${other}.bak`, "{");
  expect(() => open(other).load()).toThrow(StateBroken);
  // A missing file with a good backup is read from it.
  const third = join(folder(), "state.json");
  writeFileSync(`${third}.bak`, '{"n":4}');
  expect(open(third).load()).toEqual({ n: 4 });
});

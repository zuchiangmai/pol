import type { SandboxBackend, SandboxExecRequest } from "@pol/svc-agent";
import { expect, test } from "vitest";
import { benchReport, benchTable, DRAFT_STEPS, localProcessSandbox, runBench } from "./sandbox-bench.ts";

function steppedBackend(name: string, coldMs: number, warmMs: number, clock: { now: number }, fail?: string) {
  const seen: SandboxExecRequest[] = [];
  const sessions = new Set<string>();
  const closed: string[] = [];
  const backend: SandboxBackend = {
    name,
    async ensureSession(sessionId) {
      clock.now += sessions.has(sessionId) ? 0 : coldMs;
      sessions.add(sessionId);
    },
    async exec(req) {
      seen.push(req);
      clock.now += warmMs;
      if (fail && req.code.includes(fail)) return { stdout: "", stderr: "no tar here", exitCode: 127 };
      return { stdout: "ok", stderr: "", exitCode: 0 };
    },
    async closeSession(sessionId) {
      closed.push(sessionId);
      sessions.delete(sessionId);
    },
  };
  return { backend, seen, closed };
}

test("the harness measures cold start, warm borrow, end to end and cost per draft for every backend in the same way", async () => {
  const clock = { now: 0 };
  const exe = steppedBackend("exe", 2_000, 100, clock);
  const sprites = steppedBackend("sprites", 800, 60, clock);
  const rows = await runBench(
    [
      { name: "exe.dev", backend: exe.backend, microsPerSecond: 30, note: "fake" },
      { name: "fly-sprites", backend: sprites.backend, microsPerSecond: 50, note: "fake" },
    ],
    2,
    () => clock.now,
  );
  const calls = 1 + 3 + DRAFT_STEPS.length;
  expect(rows).toEqual([
    expect.objectContaining({
      target: "exe.dev",
      ok: 2,
      ttftMs: 2_100,
      warmBorrowMs: 100,
      endToEndMs: 2_000 + calls * 100,
      costMicros: 81,
    }),
    expect.objectContaining({ target: "fly-sprites", ok: 2, ttftMs: 860, warmBorrowMs: 60, endToEndMs: 800 + calls * 60, costMicros: 61 }),
  ]);
  expect(exe.seen.map((req) => req.code)).toEqual(sprites.seen.map((req) => req.code));
  expect(exe.seen.every((req) => req.allowNet === false && req.sessionId)).toBe(true);
  expect(exe.closed).toHaveLength(2);
  const table = benchTable(rows);
  expect(table.split("\n")[0]).toBe(
    "| Backend | OK | First command (TTFT) | Warm borrow (median) | End to end per draft | Cost per draft | Rate |",
  );
  expect(table).toContain("| exe.dev | 2/2 | 2,100 ms | 100 ms | 2,700 ms | 81 µ$ | 30 µ$/s |");
});

test("a failing backend is reported with its error, and backends that were not measured are named, never filled in", async () => {
  const clock = { now: 0 };
  const broken = steppedBackend("broken", 10, 10, clock, "tar -czf");
  const rows = await runBench([{ name: "fly-sprites", backend: broken.backend, microsPerSecond: 30, note: "fake" }], 1, () => clock.now);
  expect(rows[0]).toMatchObject({ ok: 0, errors: ["package exited 127: no tar here"] });
  expect(rows[0]?.ttftMs).toBeUndefined();
  expect(broken.closed).toHaveLength(1);
  const report = benchReport(rows, ["exe.dev (set EXE_TOKEN to measure it)."], new Date(0));
  expect(report).toContain("| fly-sprites | 0/1 | — | — | — | — | 30 µ$/s |");
  expect(report).toContain("- Not measured: exe.dev (set EXE_TOKEN to measure it).");
  expect(report).toContain("not a provider invoice");
});

test("the local baseline runs the real draft workload in a throwaway directory", async () => {
  const [row] = await runBench([{ name: "local-process", backend: localProcessSandbox(), microsPerSecond: 0, note: "baseline" }], 1);
  expect(row).toMatchObject({ ok: 1, errors: [], costMicros: 0 });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { recoverSubagents, runSubagents } from "../src/subagents.ts";

function database() {
  const dir = mkdtempSync(join(tmpdir(), "pol-subagents-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, "graph.sqlite");
}

test("Pi runs independent briefs in parallel and reopens the same graph without paying twice", async () => {
  const db = database();
  const batch = { mode: "parallel" as const, tasks: ["first", "second"] };
  const started: string[] = [];
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const run = () =>
    runSubagents(db, batch, new AbortController().signal, async (brief) => {
      started.push(brief);
      if (started.length === 2) release();
      await barrier;
      return brief.toUpperCase();
    });
  const expected = [
    { status: "completed", result: "FIRST" },
    { status: "completed", result: "SECOND" },
  ];
  expect(await run()).toEqual(expected);
  expect(await run()).toEqual(expected);
  expect(await recoverSubagents(db, new AbortController().signal)).toEqual(expected);
  expect(started.sort()).toEqual(["first", "second"]);
});

test("Pi passes the previous result down a chain and stops it on failure", async () => {
  const starts: string[] = [];
  const rows = await runSubagents(
    database(),
    { mode: "chain", tasks: ["draft", "review {previous}", "publish"] },
    new AbortController().signal,
    async (brief) => {
      starts.push(brief);
      if (brief.startsWith("review")) throw new Error("private runtime detail");
      return "the draft";
    },
  );
  expect(starts).toEqual(["draft", "review the draft"]);
  expect(rows).toEqual([{ status: "completed", result: "the draft" }, { status: "failed" }]);
});

test("An interrupted invocation is abandoned after restart without repeating paid child work", async () => {
  const db = database();
  const controller = new AbortController();
  const batch = { mode: "parallel" as const, tasks: ["resume"] };
  let attempts = 0;
  await expect(
    runSubagents(db, batch, controller.signal, async (_, signal) => {
      attempts++;
      controller.abort();
      signal.throwIfAborted();
      return "too late";
    }),
  ).rejects.toThrow();
  expect(
    await runSubagents(db, batch, new AbortController().signal, async () => {
      attempts++;
      return "retry";
    }),
  ).toEqual([{ status: "aborted" }]);
  expect(attempts).toBe(1);
});

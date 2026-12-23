import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  type Check,
  clearFailedRelease,
  expectedOf,
  FAILED_RELEASES_FILE,
  type Machine,
  readFailedReleaseEntries,
  readFailedReleases,
  recordFailedRelease,
  rollbackTarget,
  switchTo,
  waitForHostReady,
} from "./preview-rollback.ts";

const old = "a".repeat(40);
const next = "b".repeat(40);
const third = "c".repeat(40);
const now = () => new Date(0);
const passed: Check = { ok: true, failed: null, problem: null };
const failed: Check = { ok: false, failed: "version", problem: "wrong commit" };

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function startServer(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  );
  const address = server.address();
  if (typeof address !== "object" || address === null) throw new Error("Expected TCP server address");
  return `http://127.0.0.1:${address.port}`;
}

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-preview-rollback-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function machine(live: string, bad: readonly string[]): Machine {
  return {
    releases: () => [old, next],
    live: () => live,
    expected: (name) => expectedOf(name, undefined),
    async activate(name) {
      live = name;
      return true;
    },
    async check({ name }) {
      expect(name).toBe(live);
      return bad.includes(name) ? failed : passed;
    },
  };
}

test("the way back is the retained release that was live before this switch", () => {
  expect(rollbackTarget({ release: next, live: old, releases: [old, next] })).toBe(old);
  expect(rollbackTarget({ release: next, live: old, releases: [next] })).toBeNull();
  expect(rollbackTarget({ release: next, live: next, releases: [old, next] })).toBeNull();
});

test("a healthy candidate stays live", async () => {
  const result = await switchTo(next, machine(old, []), now);
  expect(result).toMatchObject({ state: "live", live: { name: next }, rolledBack: false, check: passed });
});

test.each([
  { bad: [next], state: "rolled-back", check: passed },
  { bad: [old, next], state: "rolled-back-unhealthy", check: failed },
])("a version mismatch reports $state after checking the previous release", async ({ bad, state, check }) => {
  const result = await switchTo(next, machine(old, bad), now);
  expect(result).toMatchObject({ state, live: { name: old }, rolledBack: true, check: failed, rollback: { check } });
});

test("a reset or explicit redeploy of the same release never starts an earlier one", async () => {
  const reset = await switchTo(next, machine(old, [next]), now, { rollback: false });
  const redeploy = await switchTo(next, machine(next, [next]), now);
  for (const result of [reset, redeploy]) {
    expect(result).toMatchObject({ state: "no-way-back", live: { name: next }, rolledBack: false });
  }
});

test("rechecking an interrupted switch can still go back to its original release", async () => {
  const result = await switchTo(next, machine(next, [next]), now, { rollback: true, originalLive: old });
  expect(result).toMatchObject({ state: "rolled-back", live: { name: old }, replaced: { name: old } });
});

test("waitForHostReady waits through pol-ready 503 even if zu-svc is 200 and resolves on pol-ready 200", async () => {
  let readyCalls = 0;
  let svcCalls = 0;
  const origin = await startServer((req, res) => {
    if (req.url === "/.well-known/pol-ready") {
      readyCalls++;
      res.writeHead(readyCalls >= 3 ? 200 : 503).end(readyCalls >= 3 ? "ready" : "booting");
      return;
    }
    if (req.url === "/.well-known/zu-svc") {
      svcCalls++;
      res.writeHead(200).end("{}");
      return;
    }
    res.writeHead(404).end();
  });

  const outcome = await waitForHostReady(origin, 2_000, 20);
  expect(outcome).toEqual({ ok: true, url: `${origin}/.well-known/pol-ready` });
  expect(readyCalls).toBe(3);
  expect(svcCalls).toBe(0);
});

test("waitForHostReady falls back to zu-svc when an older release answers 404 on pol-ready", async () => {
  let svcCalls = 0;
  const origin = await startServer((req, res) => {
    if (req.url === "/.well-known/pol-ready") {
      res.writeHead(404).end("not found");
      return;
    }
    if (req.url === "/.well-known/zu-svc") {
      svcCalls++;
      res.writeHead(svcCalls >= 2 ? 200 : 503).end("{}");
      return;
    }
    res.writeHead(404).end();
  });

  const outcome = await waitForHostReady(origin, 2_000, 20);
  expect(outcome).toEqual({ ok: true, url: `${origin}/.well-known/zu-svc` });
  expect(svcCalls).toBe(2);
});

test("waitForHostReady reports a host timeout when pol-ready stays 503", async () => {
  const origin = await startServer((_req, res) => {
    res.writeHead(503).end("booting");
  });

  const outcome = await waitForHostReady(origin, 80, 20);
  expect(outcome.ok).toBe(false);
  if (!outcome.ok) {
    expect(outcome.problem).toContain(`${origin}/.well-known/pol-ready: 503`);
  }
});

test("failed releases are recorded durably, bounded, cleared on retry, and tolerate corrupt files", async () => {
  const dir = makeTempDir();
  expect(readFailedReleases(dir).size).toBe(0);

  const liveResult = await switchTo(next, machine(old, []), now);
  expect(recordFailedRelease(dir, liveResult)).toBe(false);
  expect(readFailedReleases(dir).size).toBe(0);

  const rolledBack = await switchTo(next, machine(old, [next]), now);
  expect(recordFailedRelease(dir, rolledBack, 2)).toBe(true);
  expect(readFailedReleases(dir)).toEqual(new Set([next]));
  expect(readFailedReleaseEntries(dir)).toEqual([
    { commit: next, at: new Date(0).toISOString(), state: "rolled-back", failed: "version", problem: "wrong commit" },
  ]);

  const olderFailed = await switchTo(old, machine(next, [old]), now);
  const thirdFailed = await switchTo(
    third,
    {
      releases: () => [old, third],
      live: () => old,
      expected: (name) => expectedOf(name, undefined),
      async activate() {
        return false;
      },
      async check() {
        return failed;
      },
    },
    now,
  );
  expect(recordFailedRelease(dir, olderFailed, 2)).toBe(true);
  expect(recordFailedRelease(dir, thirdFailed, 2)).toBe(true);
  expect(readFailedReleases(dir)).toEqual(new Set([old, third]));

  expect(clearFailedRelease(dir, old)).toBe(true);
  expect(clearFailedRelease(dir, old)).toBe(false);
  expect(readFailedReleases(dir)).toEqual(new Set([third]));

  writeFileSync(join(dir, FAILED_RELEASES_FILE), "{not-valid-json");
  expect(readFailedReleases(dir).size).toBe(0);
});

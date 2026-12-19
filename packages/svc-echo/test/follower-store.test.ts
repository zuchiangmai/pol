import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test } from "vitest";
import { fileEchoStateStore } from "../src/store.ts";

const start = Date.UTC(2026, 11, 31, 21);
const hour = 3_600_000;
const windowMs = 90 * 24 * hour;
const account = ["watch", "ins", "gallery"] as const;

function directory() {
  const root = mkdtempSync(join(tmpdir(), "pol-followers-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("follower snapshots cross month and year boundaries without synthetic baselines or duplicate observations", () => {
  const root = directory();
  const store = fileEchoStateStore(root, "city");
  expect(store.followerHistory(...account, start)).toEqual([]);
  const first = { at: start, count: 18 };
  const next = { at: start + 6 * hour, count: 0 };
  store.recordFollowers(...account, first);
  store.recordFollowers(...account, first);
  expect(store.followerHistory(...account, start)).toEqual([first]);
  store.recordFollowers("watch", "ins", "@Gallery", next);
  expect(store.followerHistory(...account, next.at - 1)).toEqual([first]);
  expect(fileEchoStateStore(root, "city").followerHistory(...account, next.at)).toEqual([first, next]);
  expect(store.followerHistory(...account, start + windowMs)).toEqual([first, next]);
  expect(store.followerHistory(...account, start + windowMs + 1)).toEqual([next]);
  const newest = { at: start + windowMs + 1, count: 8 };
  store.recordFollowers(...account, newest);
  expect(store.followerHistory(...account, newest.at)).toEqual([next, newest]);
  expect(store.followerHistory(...account, start)).toEqual([]);
});

test("a reassigned handle gets a new baseline, including after an observation without the provider ID", () => {
  const root = directory();
  const store = fileEchoStateStore(root, "city");
  const original = { at: start, count: 9, sourceId: "90071992547409925" };
  const replacement = { at: start + 12 * hour, count: 4, sourceId: "90071992547409926" };
  store.recordFollowers(...account, original);
  store.recordFollowers(...account, { at: start + 6 * hour, count: 12 });
  expect(store.followerHistory(...account, replacement.at)).toHaveLength(2);
  store.recordFollowers(...account, replacement);
  const again = fileEchoStateStore(root, "city");
  again.recordFollowers(...account, { ...original, at: start + hour });
  const after = { at: start + 18 * hour, count: 6 };
  again.recordFollowers(...account, after);
  expect(again.followerHistory(...account, after.at)).toEqual([{ at: replacement.at, count: 4 }, after]);
});

test("different watches share global per-account follower history while platforms, accounts and cities stay independent", () => {
  const root = directory();
  const store = fileEchoStateStore(root, "city");
  const one = { at: start, count: 1 };
  const two = { at: start + hour, count: 2 };
  const three = { at: start, count: 3 };
  const four = { at: start, count: 4 };
  store.recordFollowers(...account, one);
  store.recordFollowers("other", "ins", "gallery", two);
  store.recordFollowers("watch", "x", "gallery", three);
  store.recordFollowers("watch", "ins", "photo", four);
  expect(store.followerHistory(...account, start + hour)).toEqual([one, two]);
  expect(store.followerHistory("other", "ins", "gallery", start + hour)).toEqual([one, two]);
  expect(store.followerHistory("watch", "x", "gallery", start)).toEqual([three]);
  expect(store.followerHistory("watch", "ins", "photo", start)).toEqual([four]);
  expect(fileEchoStateStore(root, "other").followerHistory(...account, start + hour)).toEqual([]);
});

test("invalid clocks and absent or invalid counts cannot overwrite an observation", () => {
  const store = fileEchoStateStore(directory(), "city");
  const good = { at: start, count: 7, sourceId: "11" };
  store.recordFollowers(...account, good);
  store.recordFollowers(...account, { ...good, count: 0 });
  store.recordFollowers(...account, { at: start + 1, count: 0, sourceId: "unknown" });
  for (const count of [-1, 2.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    store.recordFollowers(...account, { at: start + 1, count, sourceId: "22" });
  }
  for (const at of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
    store.recordFollowers(...account, { at, count: 20, sourceId: "22" });
    expect(store.followerHistory(...account, at)).toEqual([]);
  }
  expect(store.followerHistory(...account, start + hour)).toEqual([{ at: start, count: 7 }]);
});

test("adding follower storage to an existing graph preserves its account sync progress", () => {
  const root = directory();
  mkdirSync(join(root, "echo"));
  const db = new DatabaseSync(join(root, "echo", "city-graph.sqlite"));
  db.exec(
    "CREATE TABLE x_sync (target TEXT, handle TEXT, attempted INTEGER, refreshed INTEGER, history_attempted INTEGER, until_ms INTEGER, cursor TEXT, PRIMARY KEY (target, handle)); INSERT INTO x_sync VALUES ('watch','gallery',1,2,3,4,'cursor')",
  );
  db.close();
  const store = fileEchoStateStore(root, "city");
  const point = { at: start, count: 10 };
  store.recordFollowers(...account, point);
  expect(store.followerHistory(...account, start)).toEqual([point]);
  expect(store.syncProgress("watch", "gallery")).toMatchObject({
    attempted: 1,
    refreshed: 2,
    historyAttempted: 3,
    untilMs: 4,
    cursor: "cursor",
  });
});

test("frequent manual observations cannot grow past the per-account history limit", () => {
  const root = directory();
  const store = fileEchoStateStore(root, "city");
  store.recordFollowers(...account, { at: start, count: 0 });
  const db = new DatabaseSync(join(root, "echo", "city-graph.sqlite"));
  db.exec("BEGIN");
  const insert = db.prepare("INSERT INTO account_followers (account_key,at,count) VALUES (?,?,?)");
  for (let i = 1; i < 540; i++) insert.run("ins:gallery", start + i * hour, i);
  db.exec("COMMIT");
  db.close();
  for (let i = 540; i < 543; i++) store.recordFollowers(...account, { at: start + i * hour, count: i });
  const rows = store.followerHistory(...account, start + 543 * hour);
  expect(rows).toHaveLength(540);
  expect(rows[0]).toEqual({ at: start + 3 * hour, count: 3 });
  expect(rows.at(-1)).toEqual({ at: start + 542 * hour, count: 542 });
});

test("legacy follower_samples rows migrate once into global account_followers", () => {
  const root = directory();
  mkdirSync(join(root, "echo"));
  const db = new DatabaseSync(join(root, "echo", "city-graph.sqlite"));
  db.exec(`
    CREATE TABLE follower_samples (
      target TEXT NOT NULL, platform TEXT NOT NULL, handle TEXT NOT NULL,
      at INTEGER NOT NULL, count INTEGER NOT NULL, source_id TEXT,
      PRIMARY KEY (target, platform, handle, at)
    ) WITHOUT ROWID;
    INSERT INTO follower_samples VALUES ('w1','ins','gallery',${start},10,NULL);
    INSERT INTO follower_samples VALUES ('w2','ins','gallery',${start + hour},15,NULL);
  `);
  db.close();
  const store = fileEchoStateStore(root, "city");
  expect(store.followerHistory("any-target", "ins", "gallery", start + hour)).toEqual([
    { at: start, count: 10 },
    { at: start + hour, count: 15 },
  ]);
});

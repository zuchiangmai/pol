// A sign-in started on the host waits for the platform's callback in `PendingAuthTable`. The host may restart in
// between (every merge restarts the preview's host): the table kept on disk still knows the sign-in afterwards.

import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { PendingAuthTable } from "../src/social.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fileIn(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-pending-"));
  dirs.push(dir);
  return join(dir, "social", "pending.json");
}

const ENTRY = { platform: "x", by: "did:zu:ada", verifier: "v", redirectUri: "https://h/cb", returnTo: "/post" } as const;

test("a sign-in started before a restart is found after it", () => {
  const file = fileIn();
  const clock = 1_000;
  new PendingAuthTable(() => clock, file).put("s1", ENTRY);

  const again = new PendingAuthTable(() => clock + 60_000, file);
  expect(again.take("s1", "x", "did:zu:ada")).toMatchObject({ returnTo: "/post", verifier: "v" });
  expect(new PendingAuthTable(() => clock + 60_000, file).take("s1", "x")).toBeUndefined();
});

test("the file holds verifiers, so only the host may read it", () => {
  const file = fileIn();
  new PendingAuthTable(() => 0, file).put("s1", ENTRY);
  expect(statSync(file).mode & 0o777).toBe(0o600);
});

test("an expired sign-in is not found after a restart either", () => {
  const file = fileIn();
  new PendingAuthTable(() => 0, file).put("s1", ENTRY);
  expect(new PendingAuthTable(() => 11 * 60_000, file).take("s1", "x")).toBeUndefined();
});

test("a file that is not JSON starts an empty table", () => {
  const file = fileIn();
  new PendingAuthTable(() => 0, file).put("s1", ENTRY);
  writeFileSync(file, "{not json");
  const table = new PendingAuthTable(() => 0, file);
  expect(table.take("s1", "x")).toBeUndefined();
  table.put("s2", ENTRY);
  expect(new PendingAuthTable(() => 0, file).take("s2", "x")?.verifier).toBe("v");
});

test("peek finds a sign-in without using it up", () => {
  const table = new PendingAuthTable(() => 0);
  table.put("s1", ENTRY);
  expect(table.peek("s1", "x")?.returnTo).toBe("/post");
  expect(table.take("s1", "x")?.returnTo).toBe("/post");
  expect(table.peek("s1", "x")).toBeUndefined();
});

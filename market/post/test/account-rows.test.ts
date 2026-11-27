// The person's own accounts as their rows (pol#122): what the page shows, and what a host's reading changes.

import { expect, test } from "vitest";
import { type AccountBody, accountKey, reconcileAccounts, withRecordedAccounts } from "../src/accounts.ts";
import type { PlatformStatus, SocialAccount } from "../src/model.ts";

const CITY = "did:zu:city";
const OTHER = "did:zu:other";

const row = (id: string, more: Partial<AccountBody> = {}): AccountBody => ({
  city: CITY,
  platform: "x",
  id,
  handle: `h_${id}`,
  name: `N ${id}`,
  at: 1,
  ...more,
});

const read = (id: string, more: Partial<SocialAccount> = {}): SocialAccount => ({
  platform: "x",
  id,
  handle: `h_${id}`,
  name: `N ${id}`,
  owner: "me",
  broken: false,
  ...more,
});

const status = (accounts: readonly SocialAccount[], known = true): PlatformStatus => ({
  platform: "x",
  available: true,
  known,
  connected: false,
  broken: false,
  authKind: "oauth",
  queued: 0,
  accounts,
});

test("with no reading from the host, the person's rows are their accounts", () => {
  const [x] = withRecordedAccounts([status([], false)], [row("a"), row("b", { at: 0 }), row("c", { city: OTHER })], CITY);
  expect(x?.accounts.map((a) => a.id)).toEqual(["b", "a"]);
  expect(x?.connected).toBe(true);
  expect(x?.handle).toBe("h_b");
});

test("a disconnected row is gone at once; a lost one shows as needing to be connected again", () => {
  const [x] = withRecordedAccounts([status([], false)], [row("a", { leaving: true }), row("b", { lost: true })], CITY);
  expect(x?.accounts.map((a) => [a.id, a.broken])).toEqual([["b", true]]);
  expect(x?.connected).toBe(false);
});

test("the host's reading adds a newer handle, broken, the city's accounts, and an account no row holds yet", () => {
  const host = [read("a", { handle: "new_a", broken: true }), read("z"), read("c", { owner: "city" })];
  const [x] = withRecordedAccounts([status(host)], [row("a")], CITY);
  expect(x?.accounts.map((a) => [a.id, a.handle, a.owner, a.broken])).toEqual([
    ["a", "new_a", "me", true],
    ["z", "h_z", "me", false],
    ["c", "h_c", "city", false],
  ]);
});

test("a reading writes the accounts the host has and no row holds, and refreshes changed ones", () => {
  const plan = reconcileAccounts([row("a"), row("b", { lost: true })], CITY, "x", [read("a", { handle: "new" }), read("b"), read("z")], 9);
  expect(plan.put.map((p) => [p.id, p.handle, p.lost, p.at])).toEqual([
    ["a", "new", undefined, 1],
    ["b", "h_b", undefined, 1],
    ["z", "h_z", undefined, 9],
  ]);
  expect(plan.remove).toEqual([]);
  expect(plan.logout).toEqual([]);
});

test("a row the host no longer holds is marked lost once, not dropped", () => {
  const first = reconcileAccounts([row("a")], CITY, "x", [], 9);
  expect(first.put).toEqual([row("a", { lost: true })]);
  expect(reconcileAccounts([row("a", { lost: true })], CITY, "x", [], 9).put).toEqual([]);
});

test("a disconnected row: the host still holding it is told; once the host has let it go, the row goes", () => {
  expect(reconcileAccounts([row("a", { leaving: true })], CITY, "x", [read("a")], 9)).toEqual({ put: [], remove: [], logout: ["a"] });
  expect(reconcileAccounts([row("a", { leaving: true })], CITY, "x", [], 9)).toEqual({
    put: [],
    remove: [accountKey(CITY, "x", "a")],
    logout: [],
  });
});

test("another city's rows and another platform's are left alone", () => {
  const rows = [row("a", { city: OTHER }), row("b", { platform: "bsky" })];
  expect(reconcileAccounts(rows, CITY, "x", [], 9)).toEqual({ put: [], remove: [], logout: [] });
});

test("the order rows arrive in does not change what the page shows", () => {
  const rows = [row("a", { at: 3 }), row("b", { at: 1 }), row("c", { at: 1 })];
  const shown = (list: readonly AccountBody[]) => withRecordedAccounts([status([], false)], list, CITY)[0]?.accounts.map((a) => a.id);
  expect(shown(rows)).toEqual(["b", "c", "a"]);
  expect(shown([...rows].reverse())).toEqual(["b", "c", "a"]);
});

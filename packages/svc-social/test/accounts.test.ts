// Accounts with holders in `@pol/svc-social`: a resident keeping several accounts on one platform, the city's
// accounts and who may use them, the credential file 0.1.2 kept, and what the scheduler records of a job
// (every post, a thread that stopped midway, another try when the platform could not be reached).

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Allowance, ProviderError, Running, SvcFailure, type Who } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import {
  type AdapterEnv,
  bskyAdapter,
  DONE_PER_ASKER,
  descriptions,
  fileAccountCreds,
  fileQueueStore,
  PendingAuthTable,
  QUEUED_PER_ASKER,
  retryDelayMs,
  socialPlatformProvider,
  startSocialScheduler,
} from "../src/social.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-social-accounts-"));
  dirs.push(dir);
  return dir;
}

const CITY = "did:zu:city";
const ADA = "did:zu:ada"; // a coordinator
const BOB = "did:zu:bob"; // a resident
const T0 = 1_764_000_000_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** A Bluesky that signs in whoever asks as `did:plc:<first label of the handle>` and can be told to fail. */
function fakeBluesky() {
  const state = { posts: 0, failFrom: Number.POSITIVE_INFINITY, down: false };
  const fetcher: typeof fetch = async (input, init) => {
    if (state.down) throw new TypeError("fetch failed");
    const url = String(input);
    if (url.endsWith("/xrpc/com.atproto.server.createSession")) {
      const handle = String((JSON.parse(String(init?.body)) as { identifier: string }).identifier);
      const short = handle.split(".")[0];
      return jsonResponse({ accessJwt: `jwt-${short}`, refreshJwt: `ref-${short}`, did: `did:plc:${short}`, handle });
    }
    if (url.includes("/xrpc/app.bsky.actor.getProfile")) return jsonResponse({ displayName: "Someone" });
    if (url.endsWith("/xrpc/com.atproto.repo.createRecord")) {
      state.posts += 1;
      if (state.posts >= state.failFrom) return jsonResponse({ error: "InternalServerError" }, 500);
      const repo = String((JSON.parse(String(init?.body)) as { repo: string }).repo);
      return jsonResponse({ uri: `at://${repo}/app.bsky.feed.post/rk${state.posts}`, cid: `bafy${state.posts}` });
    }
    return jsonResponse({}, 404);
  };
  return { state, fetcher };
}

function setup(cityWho: Who = "coordinator") {
  const root = makeRoot();
  const net = fakeBluesky();
  const clock = { t: T0 };
  const env: AdapterEnv = {
    fetcher: net.fetcher,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    pending: new PendingAuthTable(),
    now: () => clock.t,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const adapter = bskyAdapter(env);
  const allowance = new Allowance(86_400_000, () => clock.t);
  const is = (asker: string | undefined, who: Who): boolean =>
    who === "resident" ? asker === ADA || asker === BOB : who === "coordinator" ? asker === ADA : false;
  const bsky = socialPlatformProvider({
    city: CITY,
    description: descriptions.bsky,
    adapter,
    creds,
    queue,
    allowance,
    perDay: 50,
    cityPerDay: 500,
    running: new Running(4),
    is,
    who: "resident",
    cityWho,
    now: () => clock.t,
  });
  const as = (asker: string) => ({ asker, to: CITY });
  const login = (asker: string, handle: string, owner?: string) =>
    bsky.call("login", { kind: "password", handle, secret: "app-pw", ...(owner ? { owner } : {}) }, as(asker));
  return { root, net, clock, creds, queue, adapter, allowance, is, bsky, as, login };
}

test("a resident keeps two accounts on one platform, and a call names the one it means", async () => {
  const s = setup();
  await s.login(BOB, "bob.bsky.social");
  await s.login(BOB, "bobsapp.bsky.social");

  const state = await s.bsky.call("state", {}, s.as(BOB));
  expect(state).toMatchObject({ on: true, account: { handle: "bob.bsky.social" } });
  expect((state as { accounts: { handle: string; owner: string }[] }).accounts).toEqual([
    expect.objectContaining({ id: "did:plc:bob", handle: "bob.bsky.social", owner: "me", broken: false }),
    expect.objectContaining({ id: "did:plc:bobsapp", handle: "bobsapp.bsky.social", owner: "me", broken: false }),
  ]);

  // With two accounts, a call that names neither is refused instead of picking one.
  await expect(s.bsky.call("publish", { posts: [{ text: "hi" }] }, s.as(BOB))).rejects.toMatchObject({ word: "bad" });
  expect(s.net.state.posts).toBe(0);

  const out = await s.bsky.call("publish", { posts: [{ text: "hi" }], account: "did:plc:bobsapp" }, s.as(BOB));
  expect(out).toMatchObject({ items: [{ url: "https://bsky.app/profile/bobsapp.bsky.social/post/rk1" }] });

  // Connecting the same account again replaces it; it does not add a third.
  await s.login(BOB, "bob.bsky.social");
  expect(s.creds.list("bsky", BOB)).toHaveLength(2);

  // Disconnecting one account takes its own queue with it and leaves the other's alone.
  await s.bsky.call("schedule", { id: "d1", runAt: T0 + 60_000, posts: [{ text: "a" }], account: "did:plc:bob" }, s.as(BOB));
  await s.bsky.call("schedule", { id: "d1", runAt: T0 + 60_000, posts: [{ text: "a" }], account: "did:plc:bobsapp" }, s.as(BOB));
  await expect(s.bsky.call("logout", {}, s.as(BOB))).rejects.toMatchObject({ word: "bad" });
  await s.bsky.call("logout", { account: "did:plc:bob" }, s.as(BOB));
  expect(s.creds.list("bsky", BOB).map((c) => c.account.handle)).toEqual(["bobsapp.bsky.social"]);
  expect(s.queue.list("bsky", BOB).map((j) => j.account)).toEqual(["did:plc:bobsapp"]);
});

test("the city's accounts: coordinators connect them, and the call refuses anyone cityWho does not name", async () => {
  const s = setup("coordinator");
  await expect(s.login(BOB, "zuchiangmai.bsky.social", "city")).rejects.toMatchObject({ word: "deny" });
  await s.login(ADA, "zuchiangmai.bsky.social", "city");
  await s.login(ADA, "ada.bsky.social");

  // The city holds it, not the coordinator who connected it.
  expect(s.creds.list("bsky", CITY).map((c) => c.account.handle)).toEqual(["zuchiangmai.bsky.social"]);
  expect(s.creds.list("bsky", ADA).map((c) => c.account.handle)).toEqual(["ada.bsky.social"]);

  const adas = (await s.bsky.call("state", {}, s.as(ADA))) as { accounts: { handle: string; owner: string }[] };
  expect(adas.accounts.map((a) => [a.handle, a.owner])).toEqual([
    ["ada.bsky.social", "me"],
    ["zuchiangmai.bsky.social", "city"],
  ]);
  const bobs = (await s.bsky.call("state", {}, s.as(BOB))) as { on: boolean; accounts: unknown[] };
  expect(bobs).toMatchObject({ on: false, accounts: [] });

  await expect(s.bsky.call("publish", { posts: [{ text: "x" }], owner: "city" }, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  await expect(s.bsky.call("replies", { owner: "city" }, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  await expect(s.bsky.call("logout", { owner: "city" }, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  expect(s.net.state.posts).toBe(0);

  const out = await s.bsky.call("publish", { posts: [{ text: "from the city" }], owner: "city" }, s.as(ADA));
  expect(out).toMatchObject({ items: [{ url: "https://bsky.app/profile/zuchiangmai.bsky.social/post/rk1" }] });
});

test("a city that lets residents post still leaves connecting and disconnecting to coordinators", async () => {
  const s = setup("resident");
  await s.login(ADA, "zuchiangmai.bsky.social", "city");
  await s.bsky.call("publish", { posts: [{ text: "x" }], owner: "city" }, s.as(BOB));
  expect(s.net.state.posts).toBe(1);
  await expect(s.bsky.call("logout", { owner: "city" }, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  await expect(s.login(BOB, "other.bsky.social", "city")).rejects.toMatchObject({ word: "deny" });
  expect(s.creds.list("bsky", CITY)).toHaveLength(1);
});

test("the credential file 0.1.2 kept for a resident is moved under the holder and still used", async () => {
  const s = setup();
  const dir = join(s.root, "social", "did_zu_city", "bsky");
  mkdirSync(dir, { recursive: true });
  const old = join(dir, "did_zu_bob.json");
  writeFileSync(
    old,
    JSON.stringify({ token: "jwt-bob", account: { id: "did:plc:bob", handle: "bob.bsky.social", name: "Bob" }, at: 1, broken: false }),
  );

  // A call made the way 0.1.2's page makes it, naming no account.
  const out = await s.bsky.call("publish", { posts: [{ text: "still here" }] }, s.as(BOB));
  expect(out).toMatchObject({ items: [{ url: "https://bsky.app/profile/bob.bsky.social/post/rk1" }] });
  expect(existsSync(old)).toBe(false);
  expect(existsSync(join(dir, "did_zu_bob", "did_plc_bob.json"))).toBe(true);
});

test("a thread that stops midway answers with what went out, now and from the queue, and is not sent again", async () => {
  const s = setup();
  await s.login(BOB, "bob.bsky.social");

  s.net.state.failFrom = 2;
  const now = (await s.bsky.call("publish", { posts: [{ text: "1" }, { text: "2" }, { text: "3" }] }, s.as(BOB))) as {
    items: unknown[];
    error?: string;
  };
  expect(now.items).toHaveLength(1);
  expect(now.error).toContain("bsky");

  // The same from the queue: the first post goes out, the second fails.
  s.net.state.posts = 0;
  await s.bsky.call("schedule", { id: "t1", runAt: T0 + 1_000, posts: [{ text: "1" }, { text: "2" }, { text: "3" }] }, s.as(BOB));
  const scheduler = startSocialScheduler({
    city: CITY,
    queue: s.queue,
    creds: s.creds,
    adapters: { bsky: s.adapter, farcaster: s.adapter, x: s.adapter, ins: s.adapter },
    allowances: {
      bsky: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      farcaster: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      x: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      ins: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
    },
    retryDelayMs: () => 1_000,
    tickMs: 3_600_000,
    now: () => s.clock.t,
  });
  try {
    s.clock.t = T0 + 2_000;
    await scheduler.soon();
    s.net.state.failFrom = Number.POSITIVE_INFINITY;
    s.clock.t = T0 + 60_000;
    await scheduler.soon();
  } finally {
    scheduler.stop();
  }
  expect(s.net.state.posts).toBe(2);

  const { jobs } = (await s.bsky.call("queue", {}, s.as(BOB))) as { jobs: Record<string, unknown>[] };
  expect(jobs).toEqual([
    expect.objectContaining({
      id: "t1",
      status: "partial",
      owner: "me",
      account: "did:plc:bob",
      handle: "bob.bsky.social",
      attempts: 1,
      items: [expect.objectContaining({ url: "https://bsky.app/profile/bob.bsky.social/post/rk1" })],
      posts: [{ text: "1" }, { text: "2" }, { text: "3" }],
    }),
  ]);
});

test("a job waits and is tried again while the platform cannot be reached, then records every post", async () => {
  const s = setup();
  await s.login(BOB, "bob.bsky.social");
  await s.bsky.call("schedule", { id: "r1", runAt: T0 + 1_000, posts: [{ text: "1" }, { text: "2" }] }, s.as(BOB));

  const waits: number[] = [];
  const scheduler = startSocialScheduler({
    city: CITY,
    queue: s.queue,
    creds: s.creds,
    adapters: { bsky: s.adapter, farcaster: s.adapter, x: s.adapter, ins: s.adapter },
    allowances: {
      bsky: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      farcaster: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      x: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      ins: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
    },
    retryDelayMs: (_err, attempts) => {
      waits.push(attempts);
      return attempts < 3 ? 30_000 : undefined;
    },
    tickMs: 3_600_000,
    now: () => s.clock.t,
  });
  try {
    // The host has no network.
    s.net.state.down = true;
    s.clock.t = T0 + 2_000;
    await scheduler.soon();
    expect(s.queue.list("bsky", BOB)[0]).toMatchObject({ status: "queued", attempts: 1, retryAt: T0 + 32_000 });

    // Not yet due again: nothing is tried.
    s.clock.t = T0 + 10_000;
    await scheduler.soon();
    expect(waits).toEqual([1]);

    s.net.state.down = false;
    s.clock.t = T0 + 40_000;
    await scheduler.soon();
  } finally {
    scheduler.stop();
  }
  const job = s.queue.list("bsky", BOB)[0];
  expect(job).toMatchObject({ status: "sent", attempts: 2 });
  expect(job?.items).toHaveLength(2);
  expect(job?.retryAt).toBeUndefined();
  expect(job?.error).toBeUndefined();
});

test("a job for the city's account is not sent once the one who queued it may no longer post for the city", async () => {
  const s = setup();
  await s.login(ADA, "zuchiangmai.bsky.social", "city");
  await s.bsky.call("schedule", { id: "c1", runAt: T0 + 1_000, posts: [{ text: "x" }], owner: "city" }, s.as(ADA));
  expect(s.queue.list("bsky", ADA)[0]).toMatchObject({ holder: CITY, account: "did:plc:zuchiangmai" });

  let inOffice = false;
  const scheduler = startSocialScheduler({
    city: CITY,
    queue: s.queue,
    creds: s.creds,
    adapters: { bsky: s.adapter, farcaster: s.adapter, x: s.adapter, ins: s.adapter },
    allowances: {
      bsky: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      farcaster: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      x: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      ins: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
    },
    mayPost: (by, holder) => holder === by || inOffice,
    tickMs: 3_600_000,
    now: () => s.clock.t,
  });
  try {
    s.clock.t = T0 + 2_000;
    await scheduler.soon();
  } finally {
    scheduler.stop();
  }
  expect(s.net.state.posts).toBe(0);
  expect(s.queue.list("bsky", ADA)[0]).toMatchObject({ status: "failed", error: "no longer allowed to post from this account" });
  inOffice = true;
});

test("the host tries again only what another try can change, three times, each wait longer", () => {
  const unreachable = new ProviderError("bsky", 0, "");
  const theirFault = new ProviderError("bsky", 503, "");
  expect([1, 2, 3, 4].map((n) => retryDelayMs(unreachable, n))).toEqual([60_000, 300_000, 900_000, undefined]);
  expect(retryDelayMs(theirFault, 1)).toBe(60_000);

  // The same request would get the same answer, or go out hours late.
  expect(retryDelayMs(new ProviderError("bsky", 403, "refused"), 1)).toBeUndefined();
  expect(retryDelayMs(new ProviderError("bsky", 429, "slow down"), 1)).toBeUndefined();
  expect(retryDelayMs(new SvcFailure("full", "the allowance for this period is used up"), 1)).toBeUndefined();
  expect(retryDelayMs(new Error("anything else"), 1)).toBeUndefined();
});

// Each of the 700 changes is written whole and flushed to disk (svc-kit StateFile): a few seconds on a laptop's disk.
test("finished jobs are kept for each asker: a busy city does not push out what someone has not read back", { timeout: 60_000 }, () => {
  const queue = fileQueueStore(makeRoot(), CITY);
  const job = (by: string, n: number, status: "queued" | "sent") => ({
    id: `j${n}`,
    platform: "bsky" as const,
    by,
    runAt: T0 + n,
    posts: [{ text: "x" }],
    preview: "x",
    status,
    createdAt: T0,
  });

  // Bob is away: everything he may have waiting goes out, the oldest of all the city's jobs.
  for (let n = 0; n < QUEUED_PER_ASKER; n++) queue.upsert(job(BOB, n, "sent"));
  // Meanwhile Ada posts far more than the host keeps for one person, all of it newer than Bob's.
  for (let n = 0; n < 600; n++) queue.upsert(job(ADA, 1_000 + n, "sent"));

  expect(queue.list("bsky", BOB)).toHaveLength(QUEUED_PER_ASKER);
  const adas = queue.list("bsky", ADA);
  expect(adas).toHaveLength(DONE_PER_ASKER);
  // Ada's own oldest are the ones let go.
  expect(adas[0]?.id).toBe("j1400");

  // What still waits is never counted against the cap, and never dropped.
  for (let n = 0; n < 5; n++) queue.upsert(job(ADA, 5_000 + n, "queued"));
  expect(queue.countQueued("bsky", ADA)).toBe(5);
  expect(queue.list("bsky", ADA)).toHaveLength(DONE_PER_ASKER + 5);
});

test("the schedule survives a damaged queue file: its backup is read; with none, nothing is written over it", async () => {
  const root = makeRoot();
  const file = join(root, "social", "did_zu_city", "queue.json");
  const job = (n: number) => ({
    id: `j${n}`,
    platform: "bsky" as const,
    by: BOB,
    runAt: T0 + n,
    posts: [{ text: "x" }],
    preview: "x",
    status: "queued" as const,
    createdAt: T0,
  });
  const queue = fileQueueStore(root, CITY);
  queue.upsert(job(1));
  queue.upsert(job(2));
  // The host stops in the middle of writing the file, or the disk gives back something else: the backup is read.
  writeFileSync(file, '[{"id":"j1","platfo');
  const warned: string[] = [];
  const after = fileQueueStore(root, CITY, (m) => warned.push(m));
  expect(after.list("bsky", BOB).map((j) => j.id)).toEqual(["j1"]);
  expect(warned.join("\n")).toMatch(/moved aside/);

  // Both damaged: the queue is busy, nothing goes out, and the file stays as it was for the operator.
  writeFileSync(file, "{");
  writeFileSync(`${file}.bak`, "{");
  const broken = fileQueueStore(root, CITY, (m) => warned.push(m));
  expect(() => broken.list("bsky", BOB)).toThrow(SvcFailure);
  expect(() => broken.upsert(job(3))).toThrow(/cannot read/);
  const said: string[] = [];
  const s = setup();
  const scheduler = startSocialScheduler({
    city: CITY,
    queue: broken,
    creds: s.creds,
    adapters: { bsky: s.adapter, farcaster: s.adapter, x: s.adapter, ins: s.adapter },
    allowances: {
      bsky: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      farcaster: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      x: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
      ins: { allowance: s.allowance, perDay: 50, cityPerDay: 500 },
    },
    tickMs: 3_600_000,
    log: (m) => said.push(m),
  });
  try {
    await scheduler.soon();
    await scheduler.soon();
  } finally {
    scheduler.stop();
  }
  expect(said).toHaveLength(1);
  expect(readFileSync(file, "utf8")).toBe("{");
});

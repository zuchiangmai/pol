import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryQuota, Running, type Who } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import {
  type AdapterEnv,
  bskyAdapter,
  createReplySyncer,
  descriptions,
  farcasterAdapter,
  fbAdapter,
  fileAccountCreds,
  fileQueueStore,
  fileReplyInbox,
  insAdapter,
  PendingAuthTable,
  REPLY_POLL_INTERVALS_MS,
  socialPlatformProvider,
  startReplyPoller,
  threadsAdapter,
  xAdapter,
} from "../src/social.ts";
import { dayMeter } from "./meter.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-social-replies-"));
  dirs.push(dir);
  return dir;
}

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const T0 = 1_764_000_000_000;

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("host inbox caches replies, deduplicates concurrent fetches, tracks X since_id and hot window, and persists repliedText", async () => {
  const root = makeRoot();
  let clock = T0;
  const xMentionUrls: string[] = [];
  let xBatch = 1;
  let releaseSecondFetch: (() => void) | undefined;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return jsonResponse({ data: { id: "u-city", username: "zuchiangmai", name: "Zu Chiangmai" } });
    }
    if (url === "https://api.x.com/2/tweets") {
      return jsonResponse({ data: { id: "9001" } });
    }
    if (url.includes("/2/users/u-city/mentions")) {
      xMentionUrls.push(url);
      if (xBatch === 1) {
        return jsonResponse({
          data: [
            { id: "1001", conversation_id: "900", author_id: "a1", text: "First question", created_at: "2026-11-25T00:01:00Z" },
            { id: "1002", conversation_id: "900", author_id: "a2", text: "Second question", created_at: "2026-11-25T00:02:00Z" },
          ],
          includes: {
            users: [
              { id: "a1", name: "Alice", username: "alice" },
              { id: "a2", name: "Carl", username: "carl" },
            ],
          },
        });
      }
      if (xBatch === 2) {
        await new Promise<void>((resolve) => {
          releaseSecondFetch = resolve;
        });
        return jsonResponse({
          data: [{ id: "1005", conversation_id: "9001", author_id: "a3", text: "Hot reply!", created_at: "2026-11-25T00:05:00Z" }],
          includes: { users: [{ id: "a3", name: "Dora", username: "dora" }] },
        });
      }
      return jsonResponse({ data: [] });
    }
    return jsonResponse({}, 404);
  };

  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => undefined,
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    pollDelayMs: 0,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const inbox = fileReplyInbox(root, CITY);
  const adapters = {
    bsky: bskyAdapter(env),
    farcaster: farcasterAdapter(env),
    x: xAdapter(env),
    ins: insAdapter(env),
    fb: fbAdapter(env),
    threads: threadsAdapter(env),
  };
  const replySync = createReplySyncer({ inbox, creds, adapters, now: () => clock });

  const is = (asker: string | undefined, who: Who): boolean =>
    who === "resident" ? asker === ADA || asker === BOB : who === "coordinator" ? asker === ADA || asker === BOB : false;

  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter: adapters.x,
    creds,
    queue,
    replySync,
    meter: dayMeter(
      memoryQuota(() => clock),
      50,
      500,
    ),
    running: new Running(4),
    is,
    who: "resident",
    cityWho: "coordinator",
    now: () => clock,
  });

  await xProv.call("login", { kind: "password", handle: "zuchiangmai", secret: "x-tok", owner: "city" }, { asker: ADA, to: CITY });
  expect(creds.listAll("x")).toHaveLength(1);
  expect(creds.listAll("x")[0]?.holder).toBe(CITY);

  const first = (await xProv.call("replies", { owner: "city" }, { asker: ADA, to: CITY })) as {
    items: { id: string; text: string; repliedText?: string }[];
    syncedAt?: number;
  };
  expect(first.items.map((r) => r.id)).toEqual(["1002", "1001"]);
  expect(first.syncedAt).toBe(T0);
  expect(xMentionUrls).toHaveLength(1);
  expect(xMentionUrls[0]).not.toContain("since_id=");

  const cachedRead = (await xProv.call("replies", { owner: "city" }, { asker: BOB, to: CITY })) as {
    items: { id: string }[];
  };
  expect(cachedRead.items.map((r) => r.id)).toEqual(["1002", "1001"]);
  expect(xMentionUrls).toHaveLength(1);

  await xProv.call("reply", { owner: "city", replyToId: "1002", text: "Answered by Ada" }, { asker: ADA, to: CITY });
  const afterReply = (await xProv.call("replies", { owner: "city" }, { asker: BOB, to: CITY })) as {
    items: { id: string; repliedText?: string; repliedAt?: number }[];
  };
  expect(afterReply.items.find((r) => r.id === "1002")).toMatchObject({
    repliedText: "Answered by Ada",
    repliedAt: T0,
  });

  await xProv.call("publish", { owner: "city", posts: [{ text: "New announcement" }] }, { asker: ADA, to: CITY });
  xBatch = 2;
  clock += 95_000;

  const poller = startReplyPoller({ syncer: replySync, tickMs: 3_600_000 });
  try {
    const p1 = poller.soon();
    const p2 = xProv.call("replies", { owner: "city", force: true }, { asker: ADA, to: CITY });
    await new Promise((r) => setTimeout(r, 10));
    expect(xMentionUrls).toHaveLength(2);
    expect(xMentionUrls[1]).toContain("since_id=1002");
    releaseSecondFetch?.();
    await Promise.all([p1, p2]);
  } finally {
    poller.stop();
  }

  const merged = (await xProv.call("replies", { owner: "city" }, { asker: BOB, to: CITY })) as {
    items: { id: string; repliedText?: string }[];
  };
  expect(merged.items.map((r) => r.id)).toEqual(["1005", "1002", "1001"]);
  expect(merged.items.find((r) => r.id === "1002")?.repliedText).toBe("Answered by Ada");

  const sinceOnly = (await xProv.call(
    "replies",
    { owner: "city", since: Date.parse("2026-11-25T00:03:00Z") },
    { asker: BOB, to: CITY },
  )) as { items: { id: string }[] };
  expect(sinceOnly.items.map((r) => r.id)).toEqual(["1005"]);

  const inboxFile = join(root, "social", "did_zu_city", "replies", "x", "did_zu_city", "u-city.json");
  expect(existsSync(inboxFile)).toBe(true);
  await xProv.call("logout", { owner: "city", account: "u-city" }, { asker: ADA, to: CITY });
  expect(existsSync(inboxFile)).toBe(false);
});

test("429 rate-limit backoff and unreachable host preserve cached replies and surface stale error", async () => {
  const root = makeRoot();
  let clock = T0;
  let mode: "ok" | "rate-limit" | "offline" | "recovered" = "ok";
  let fetchCount = 0;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/xrpc/com.atproto.server.createSession")) {
      return jsonResponse({ accessJwt: "jwt-1", refreshJwt: "ref-1", did: "did:plc:ada", handle: "ada.bsky.social" });
    }
    if (url.includes("/xrpc/app.bsky.actor.getProfile")) return jsonResponse({ displayName: "Ada" });
    if (url.includes("/xrpc/app.bsky.notification.listNotifications")) {
      fetchCount += 1;
      if (mode === "rate-limit") {
        return jsonResponse({ error: "RateLimitExceeded", message: "slow down" }, 429, { "retry-after": "120" });
      }
      if (mode === "offline") {
        throw new TypeError("fetch failed");
      }
      return jsonResponse({
        notifications: [
          {
            reason: "reply",
            uri: mode === "recovered" ? "at://did:plc:bob/app.bsky.feed.post/r2" : "at://did:plc:bob/app.bsky.feed.post/r1",
            cid: mode === "recovered" ? "cid2" : "cid1",
            indexedAt: mode === "recovered" ? "2026-11-25T01:00:00Z" : "2026-11-25T00:00:00Z",
            author: { handle: "bob.bsky.social", displayName: "Bob" },
            record: { text: mode === "recovered" ? "Recovered reply" : "Initial reply" },
          },
        ],
      });
    }
    return jsonResponse({}, 404);
  };

  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => undefined,
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const inbox = fileReplyInbox(root, CITY);
  const adapters = {
    bsky: bskyAdapter(env),
    farcaster: farcasterAdapter(env),
    x: xAdapter(env),
    ins: insAdapter(env),
    fb: fbAdapter(env),
    threads: threadsAdapter(env),
  };
  const replySync = createReplySyncer({ inbox, creds, adapters, now: () => clock });
  const bsky = socialPlatformProvider({
    city: CITY,
    description: descriptions.bsky,
    adapter: adapters.bsky,
    creds,
    queue,
    replySync,
    meter: dayMeter(
      memoryQuota(() => clock),
      50,
      500,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  await bsky.call("login", { kind: "password", handle: "ada.bsky.social", secret: "pw" }, { asker: ADA, to: CITY });
  const init = (await bsky.call("replies", {}, { asker: ADA, to: CITY })) as { items: { text: string }[]; error?: string };
  expect(init.items.map((r) => r.text)).toEqual(["Initial reply"]);
  expect(init.error).toBeUndefined();
  expect(fetchCount).toBe(1);

  mode = "rate-limit";
  clock += 35_000;
  const limited = (await bsky.call("replies", { force: true }, { asker: ADA, to: CITY })) as {
    items: { text: string }[];
    error?: string;
  };
  expect(limited.items.map((r) => r.text)).toEqual(["Initial reply"]);
  expect(limited.error).toContain("429");
  expect(fetchCount).toBe(2);

  clock += 60_000;
  await replySync.pollDue();
  await bsky.call("replies", { force: true }, { asker: ADA, to: CITY });
  expect(fetchCount).toBe(2);

  mode = "offline";
  clock += 65_000;
  const offline = (await bsky.call("replies", { force: true }, { asker: ADA, to: CITY })) as {
    items: { text: string }[];
    error?: string;
  };
  expect(offline.items.map((r) => r.text)).toEqual(["Initial reply"]);
  expect(offline.error).toContain("cannot reach bsky");
  expect(fetchCount).toBe(3);

  mode = "recovered";
  clock += 65_000;
  await replySync.pollDue();
  expect(fetchCount).toBe(4);
  const after = (await bsky.call("replies", {}, { asker: ADA, to: CITY })) as { items: { text: string }[]; error?: string };
  expect(after.items.map((r) => r.text)).toEqual(["Recovered reply", "Initial reply"]);
  expect(after.error).toBeUndefined();
});

test("Instagram replies sort comments newest-first across media posts before applying limit", async () => {
  const env: AdapterEnv = {
    fetcher: async () =>
      jsonResponse({
        data: [
          {
            id: "media-new",
            permalink: "https://www.instagram.com/p/NEW/",
            comments: {
              data: [
                { id: "c1", text: "Old comment on new post", username: "u1", timestamp: "2026-11-20T00:00:00Z" },
                { id: "c2", text: "Second old comment", username: "u2", timestamp: "2026-11-21T00:00:00Z" },
              ],
            },
          },
          {
            id: "media-older",
            permalink: "https://www.instagram.com/p/OLD/",
            comments: {
              data: [{ id: "c3", text: "Brand new comment on older post", username: "u3", timestamp: "2026-11-28T12:00:00Z" }],
            },
          },
        ],
      }),
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => undefined,
    pending: new PendingAuthTable(),
    now: () => T0,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };

  const ins = insAdapter(env);
  const items = await ins.replies(
    { token: "ig-tok", account: { id: "ig1", handle: "ada", name: "Ada" }, at: T0, broken: false },
    { limit: 2 },
  );
  expect(items.map((i) => i.id)).toEqual(["c3", "c2"]);
});

test("inactive accounts stop background polling after the active window and resume when read again", async () => {
  const root = makeRoot();
  let clock = T0;
  let polls = 0;

  const env: AdapterEnv = {
    fetcher: async (input) => {
      const url = String(input);
      if (url.includes("listNotifications")) {
        polls += 1;
        return jsonResponse({ notifications: [] });
      }
      return jsonResponse({}, 404);
    },
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => undefined,
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const inbox = fileReplyInbox(root, CITY);
  creds.write("bsky", ADA, {
    token: "jwt",
    account: { id: "did:plc:ada", handle: "ada.bsky.social", name: "Ada" },
    at: T0,
    broken: false,
  });
  const syncer = createReplySyncer({
    inbox,
    creds,
    adapters: {
      bsky: bskyAdapter(env),
      farcaster: farcasterAdapter(env),
      x: xAdapter(env),
      ins: insAdapter(env),
      fb: fbAdapter(env),
      threads: threadsAdapter(env),
    },
    now: () => clock,
    activeWindowMs: 3_600_000,
  });

  await syncer.pollDue();
  expect(polls).toBe(1);

  clock += 4_000_000;
  await syncer.pollDue();
  expect(polls).toBe(1);

  syncer.touchRead("bsky", ADA, "did:plc:ada");
  await syncer.pollDue();
  expect(polls).toBe(2);
});

test("suspended X account returning 403 is marked broken and stops repeated background polling", async () => {
  const root = makeRoot();
  let clock = T0;
  let polls = 0;

  const env: AdapterEnv = {
    fetcher: async (input) => {
      const url = String(input);
      if (url.includes("/2/users/u-susp/mentions")) {
        polls += 1;
        return jsonResponse({ status: 403, detail: "The user used for authentication is suspended" }, 403);
      }
      return jsonResponse({}, 404);
    },
    timeoutMs: 5_000,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: () => undefined,
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const inbox = fileReplyInbox(root, CITY);
  creds.write("x", ADA, {
    token: "x-suspended-tok",
    account: { id: "u-susp", handle: "suspended_demo", name: "Suspended Demo" },
    at: T0,
    broken: false,
  });
  inbox.merge("x", ADA, "u-susp", [], { syncedAt: T0 - 600_000 });
  inbox.touchRead("x", ADA, "u-susp", T0);

  const syncer = createReplySyncer({
    inbox,
    creds,
    adapters: {
      bsky: bskyAdapter(env),
      farcaster: farcasterAdapter(env),
      x: xAdapter(env),
      ins: insAdapter(env),
      fb: fbAdapter(env),
      threads: threadsAdapter(env),
    },
    now: () => clock,
  });

  await syncer.pollDue();
  expect(polls).toBe(1);
  expect(creds.read("x", ADA, "u-susp")?.broken).toBe(true);

  clock += 30_000;
  await syncer.pollDue();
  expect(polls).toBe(1);
});

test("X OAuth2 400 invalid_request refresh failure marks credential broken on first failure and stops background polling", async () => {
  const root = makeRoot();
  let clock = T0;
  let tokenCalls = 0;

  const env: AdapterEnv = {
    fetcher: async (input) => {
      const url = String(input);
      if (url === "https://api.x.com/2/oauth2/token") {
        tokenCalls += 1;
        return jsonResponse({ error: "invalid_request", error_description: "Value passed for the token was invalid." }, 400);
      }
      if (url.includes("/2/users/u-rot/mentions")) {
        return jsonResponse({ detail: "expired" }, 401);
      }
      return jsonResponse({}, 404);
    },
    timeoutMs: 5_000,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: () => undefined,
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    xClientId: "x-client-id",
    xClientSecret: "x-client-secret",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const inbox = fileReplyInbox(root, CITY);
  creds.write("x", ADA, {
    token: "x-expired-tok",
    refreshToken: "x-rotated-ref",
    expiresAt: T0 - 1_000,
    account: { id: "u-rot", handle: "rotated_x", name: "Rotated X" },
    at: T0,
    broken: false,
  });
  inbox.merge("x", ADA, "u-rot", [], { syncedAt: T0 - 600_000 });
  inbox.touchRead("x", ADA, "u-rot", T0);

  const syncer = createReplySyncer({
    inbox,
    creds,
    adapters: {
      bsky: bskyAdapter(env),
      farcaster: farcasterAdapter(env),
      x: xAdapter(env),
      ins: insAdapter(env),
      fb: fbAdapter(env),
      threads: threadsAdapter(env),
    },
    now: () => clock,
  });

  await syncer.pollDue();
  expect(tokenCalls).toBe(1);
  expect(creds.read("x", ADA, "u-rot")?.broken).toBe(true);

  clock += 15_000;
  await syncer.pollDue();
  clock += 300_000;
  await syncer.pollDue();
  expect(tokenCalls).toBe(1);
});

test("non-auth 400 reply sync failure with an old syncedAt backs off by intervalFor instead of re-firing every 15s pollDue tick", async () => {
  const root = makeRoot();
  let clock = T0;
  let mentionCalls = 0;

  const env: AdapterEnv = {
    fetcher: async (input) => {
      const url = String(input);
      if (url.includes("/2/users/u-badq/mentions")) {
        mentionCalls += 1;
        return jsonResponse({ detail: "since_id is too old" }, 400);
      }
      return jsonResponse({}, 404);
    },
    timeoutMs: 5_000,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: () => undefined,
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const inbox = fileReplyInbox(root, CITY);
  creds.write("x", ADA, {
    token: "x-valid-tok",
    account: { id: "u-badq", handle: "valid_x", name: "Valid X" },
    at: T0,
    broken: false,
  });
  inbox.merge("x", ADA, "u-badq", [], { syncedAt: T0 - 600_000, cursor: "100" });
  inbox.touchRead("x", ADA, "u-badq", T0);

  const syncer = createReplySyncer({
    inbox,
    creds,
    adapters: {
      bsky: bskyAdapter(env),
      farcaster: farcasterAdapter(env),
      x: xAdapter(env),
      ins: insAdapter(env),
      fb: fbAdapter(env),
      threads: threadsAdapter(env),
    },
    now: () => clock,
  });

  await syncer.pollDue();
  expect(mentionCalls).toBe(1);
  expect(creds.read("x", ADA, "u-badq")?.broken).toBe(false);
  expect(inbox.read("x", ADA, "u-badq")?.backoffUntil).toBe(T0 + REPLY_POLL_INTERVALS_MS.x.idle);

  clock += 15_000;
  await syncer.pollDue();
  expect(mentionCalls).toBe(1);

  clock = T0 + REPLY_POLL_INTERVALS_MS.x.idle;
  await syncer.pollDue();
  expect(mentionCalls).toBe(2);
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { memoryQuota, Running, SvcFailure, type Who } from "@pol/svc-kit";
import { changeProblem, type Description } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import {
  type AdapterEnv,
  bskyAdapter,
  descriptions,
  failMissed,
  farcasterAdapter,
  fbAdapter,
  fileAccountCreds,
  fileQueueStore,
  fileSocialIdempotencyStore,
  fileSocialMedia,
  insAdapter,
  MISSED_WHILE_OFF,
  PendingAuthTable,
  socialPlatformProvider,
  startSocialScheduler,
  threadsAdapter,
  xAdapter,
} from "../src/social.ts";
import { dayMeter } from "./meter.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-social-"));
  dirs.push(dir);
  return dir;
}

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const OUTSIDER = "did:zu:outsider";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("Bluesky login, thread publishing, notifications, and replies stay isolated per resident", async () => {
  const root = makeRoot();
  const calls: [string, string][] = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    calls.push([init?.method ?? "GET", url]);
    if (url.endsWith("/xrpc/com.atproto.server.createSession")) {
      return jsonResponse({ accessJwt: "jwt-ada", refreshJwt: "ref-ada", did: "did:plc:ada", handle: "ada.bsky.social" });
    }
    if (url.includes("/xrpc/app.bsky.actor.getProfile")) {
      return jsonResponse({ displayName: "Ada", avatar: "https://cdn.bsky.app/ada.jpg" });
    }
    if (url.endsWith("/xrpc/com.atproto.repo.createRecord")) {
      const n = calls.filter(([, u]) => u.endsWith("createRecord")).length;
      return jsonResponse({ uri: `at://did:plc:ada/app.bsky.feed.post/rk${n}`, cid: `bafy${n}` });
    }
    if (url.includes("/xrpc/app.bsky.notification.listNotifications")) {
      return jsonResponse({
        notifications: [
          {
            reason: "reply",
            uri: "at://did:plc:bob/app.bsky.feed.post/r99",
            cid: "bafy99",
            indexedAt: "2026-11-25T00:00:00Z",
            author: { handle: "bob.bsky.social", displayName: "Bob" },
            record: { text: "Great thread!" },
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
    readBlob: () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    pending: new PendingAuthTable(),
    now: () => 1_764_000_000_000,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const bsky = socialPlatformProvider({
    city: CITY,
    description: descriptions.bsky,
    adapter: bskyAdapter(env),
    creds,
    queue,
    meter: dayMeter(memoryQuota(), 20, 200),
    running: new Running(4),
    is: (asker, who: Who) => asker === ADA && who === "resident",
    who: "resident",
  });

  await expect(bsky.call("state", {}, { asker: OUTSIDER, to: CITY })).rejects.toMatchObject({ word: "deny" });

  const loginOut = await bsky.call(
    "login",
    { kind: "password", handle: "ada.bsky.social", secret: "app-pw-1234" },
    { asker: ADA, to: CITY },
  );
  expect(loginOut.account).toMatchObject({ handle: "ada.bsky.social", name: "Ada" });

  const stateOut = await bsky.call("state", {}, { asker: ADA, to: CITY });
  expect(stateOut).toMatchObject({ on: true, broken: false });

  const pubOut = await bsky.call(
    "publish",
    { posts: [{ text: "First post" }, { text: "Second post in thread" }] },
    { asker: ADA, to: CITY },
  );
  expect((pubOut.items as unknown[]).length).toBe(2);

  const repliesOut = await bsky.call("replies", { limit: 10 }, { asker: ADA, to: CITY });
  expect(repliesOut.items).toMatchObject([{ authorHandle: "@bob.bsky.social", text: "Great thread!" }]);

  const replySent = await bsky.call(
    "reply",
    { replyToId: "at://did:plc:bob/app.bsky.feed.post/r99|bafy99", text: "Thank you!" },
    { asker: ADA, to: CITY },
  );
  expect(replySent.url).toContain("bsky.app/profile/ada.bsky.social/post/");
});

test("X OAuth PKCE exchange, daily resident quota cap, Instagram 4:5 carousel, and background scheduler", async () => {
  const root = makeRoot();
  let clock = 1_764_000_000_000;
  const igCalls: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.x.com/2/oauth2/token") {
      return jsonResponse({ access_token: "x-tok-1", refresh_token: "x-ref-1" });
    }
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return jsonResponse({ data: { id: "u1", username: "ada_x", name: "Ada X" } });
    }
    if (url === "https://api.x.com/2/tweets") {
      return jsonResponse({ data: { id: `tw-${clock}` } });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/me")) {
      return jsonResponse({ id: "ig99", username: "ada.studio", name: "Ada Studio" });
    }
    if (url === "https://graph.instagram.com/v21.0/ig99/media") {
      igCalls.push(String(init?.body ?? ""));
      return jsonResponse({ id: `cont-${igCalls.length}` });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/cont-")) {
      return jsonResponse({ status_code: "FINISHED" });
    }
    if (url === "https://graph.instagram.com/v21.0/ig99/media_publish") {
      return jsonResponse({ id: "pub-ig-1" });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/pub-ig-1")) {
      return jsonResponse({ permalink: "https://www.instagram.com/p/ABC123/" });
    }
    if (url.startsWith("https://api.neynar.com/v2/farcaster/cast")) {
      return jsonResponse({ cast: { hash: "0xabcdef123456" } });
    }
    return jsonResponse({}, 404);
  };

  const pending = new PendingAuthTable(() => clock);
  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    pending,
    now: () => clock,
    pollDelayMs: 0,
    xClientId: "x-client-id",
    xClientSecret: "x-secret",
    neynarApiKey: "neynar-key",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };

  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const xAllow = memoryQuota(() => clock);
  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter: xAdapter(env),
    creds,
    queue,
    meter: dayMeter(xAllow, 2, 50),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const authStart = await xProv.call("auth", {}, { asker: ADA, to: CITY });
  expect(authStart.kind).toBe("oauth");
  expect(String(authStart.url)).toContain("code_challenge_method=S256");

  await xProv.call("login", { kind: "oauth", code: "oauth-code", state: String(authStart.state) }, { asker: ADA, to: CITY });

  await xProv.call("publish", { posts: [{ text: "Tweet 1" }, { text: "Tweet 2" }] }, { asker: ADA, to: CITY });
  await expect(xProv.call("publish", { posts: [{ text: "Tweet 3 over daily quota" }] }, { asker: ADA, to: CITY })).rejects.toBeInstanceOf(
    SvcFailure,
  );

  const insProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.ins,
    adapter: insAdapter(env),
    creds,
    queue,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });
  await insProv.call("login", { kind: "password", handle: "ada.studio", secret: "ig-long-token" }, { asker: ADA, to: CITY });
  const igPub = await insProv.call(
    "publish",
    {
      posts: [
        { text: "Slide 1", media: [{ cid: "bafkreiaaa1", mime: "image/jpeg" }] },
        { text: "Slide 2", media: [{ cid: "bafkreiaaa2", mime: "image/jpeg" }] },
      ],
      caption: "Full carousel caption",
    },
    { asker: ADA, to: CITY },
  );
  expect(igPub.items).toEqual([{ id: "pub-ig-1", url: "https://www.instagram.com/p/ABC123/" }]);
  expect(igCalls.some((b) => b.includes("media_type=CAROUSEL"))).toBe(true);

  const fcAdapter = farcasterAdapter(env);
  const fcAllow = memoryQuota(() => clock);
  const fcProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.farcaster,
    adapter: fcAdapter,
    creds,
    queue,
    meter: dayMeter(fcAllow, 20, 200),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });
  await fcProv.call("login", { kind: "signer", handle: "ada.eth", secret: "signer-uuid-1", fid: "42" }, { asker: ADA, to: CITY });
  await fcProv.call(
    "schedule",
    { id: "job-1", runAt: clock + 60_000, posts: [{ text: "Scheduled cast" }], channel: "zuzalu" },
    { asker: ADA, to: CITY },
  );

  const scheduler = startSocialScheduler({
    city: CITY,
    queue,
    creds,
    adapters: {
      bsky: bskyAdapter(env),
      farcaster: fcAdapter,
      x: xAdapter(env),
      ins: insAdapter(env),
      fb: fbAdapter(env),
      threads: threadsAdapter(env),
    },
    meters: {
      bsky: dayMeter(memoryQuota(), 20, 200),
      farcaster: dayMeter(fcAllow, 20, 200),
      x: dayMeter(xAllow, 20, 200),
      ins: dayMeter(memoryQuota(), 20, 200),
      fb: dayMeter(memoryQuota(), 20, 200),
      threads: dayMeter(memoryQuota(), 20, 200),
    },
    tickMs: 60_000,
    now: () => clock,
  });
  clock += 120_000;
  await scheduler.soon();
  scheduler.stop();

  const qOut = await fcProv.call("queue", {}, { asker: ADA, to: CITY });
  expect(qOut.jobs).toMatchObject([{ id: "job-1", status: "sent", url: "https://warpcast.com/ada.eth/0xabcdef12" }]);
});

test("X v2 chunked media upload + refresh_token renewal and Instagram IN_PROGRESS -> FINISHED polling", async () => {
  const root = makeRoot();
  let clock = 1_764_000_000_000;
  const xMediaSteps: string[] = [];
  let tweetBodies: unknown[] = [];
  const igPollCounts = new Map<string, number>();

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.x.com/2/oauth2/token") {
      const bodyStr = String(init?.body ?? "");
      if (bodyStr.includes("grant_type=refresh_token")) {
        return jsonResponse({ access_token: "x-tok-refreshed", refresh_token: "x-ref-2", expires_in: 7200 });
      }
      return jsonResponse({ access_token: "x-tok-initial", refresh_token: "x-ref-1", expires_in: 7200 });
    }
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return jsonResponse({ data: { id: "u1", username: "ada_x", name: "Ada X" } });
    }
    if (url === "https://api.x.com/2/media/upload/initialize") {
      xMediaSteps.push("init");
      return jsonResponse({ data: { id: "media-9001" } });
    }
    if (url === "https://api.x.com/2/media/upload/media-9001/append") {
      xMediaSteps.push("append");
      return jsonResponse({});
    }
    if (url === "https://api.x.com/2/media/upload/media-9001/finalize") {
      xMediaSteps.push("finalize");
      return jsonResponse({ data: { id: "media-9001", processing_info: { state: "succeeded" } } });
    }
    if (url === "https://api.x.com/2/tweets") {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
      if (auth !== "Bearer x-tok-refreshed") {
        return jsonResponse({ detail: "expired" }, 401);
      }
      tweetBodies = [...tweetBodies, JSON.parse(String(init?.body ?? "{}"))];
      return jsonResponse({ data: { id: "tw-media-1" } });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/me")) {
      return jsonResponse({ id: "ig99", username: "ada.studio", name: "Ada Studio" });
    }
    if (url === "https://graph.instagram.com/v21.0/ig99/media") {
      const body = String(init?.body ?? "");
      const id = body.includes("CAROUSEL") ? "ig-parent" : `ig-child-${igPollCounts.size + 1}`;
      igPollCounts.set(id, 0);
      return jsonResponse({ id });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/ig-")) {
      const id = url.split("/v21.0/")[1]?.split("?")[0] ?? "";
      const seen = (igPollCounts.get(id) ?? 0) + 1;
      igPollCounts.set(id, seen);
      return jsonResponse({ status_code: seen < 2 ? "IN_PROGRESS" : "FINISHED" });
    }
    if (url === "https://graph.instagram.com/v21.0/ig99/media_publish") {
      return jsonResponse({ id: "pub-ig-polled" });
    }
    if (url.startsWith("https://graph.instagram.com/v21.0/pub-ig-polled")) {
      return jsonResponse({ permalink: "https://www.instagram.com/p/POLLED99/" });
    }
    return jsonResponse({}, 404);
  };

  const pending = new PendingAuthTable(() => clock);
  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    pending,
    now: () => clock,
    pollDelayMs: 0,
    xClientId: "x-client-id",
    xClientSecret: "x-secret",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);

  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter: xAdapter(env),
    creds,
    queue,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const auth = await xProv.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  expect(String(auth.url)).toContain("media.write");
  await xProv.call("login", { kind: "oauth", code: "c1", state: String(auth.state) }, { asker: ADA, to: CITY });

  clock += 7300 * 1000;
  const xOut = await xProv.call(
    "publish",
    { posts: [{ text: "With photo", media: [{ cid: "bafkreiximg", mime: "image/jpeg" }] }] },
    { asker: ADA, to: CITY },
  );
  expect(xMediaSteps).toEqual(["init", "append", "finalize"]);
  expect(tweetBodies).toEqual([{ text: "With photo", media: { media_ids: ["media-9001"] } }]);
  expect((xOut.items as { url: string }[])[0]?.url).toBe("https://x.com/ada_x/status/tw-media-1");
  expect(creds.list("x", ADA)[0]?.token).toBe("x-tok-refreshed");

  const insProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.ins,
    adapter: insAdapter(env),
    creds,
    queue,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });
  await insProv.call("login", { kind: "password", handle: "ada.studio", secret: "ig-tok" }, { asker: ADA, to: CITY });
  const igOut = await insProv.call(
    "publish",
    {
      posts: [
        { text: "Cover", media: [{ cid: "bafkrei1", mime: "image/jpeg" }] },
        { text: "Slide 2", media: [{ cid: "bafkrei2", mime: "image/jpeg" }] },
      ],
    },
    { asker: ADA, to: CITY },
  );
  expect((igOut.items as { url: string }[])[0]?.url).toBe("https://www.instagram.com/p/POLLED99/");
  expect(igPollCounts.get("ig-child-1")).toBe(2);
  expect(igPollCounts.get("ig-child-2")).toBe(2);
  expect(igPollCounts.get("ig-parent")).toBe(2);
});

test("a post that came due while the service was off is marked failed when it starts, not sent late (zumind 0182)", () => {
  const queue = fileQueueStore(makeRoot(), CITY);
  const now = 1_800_000_000_000;
  const job = { platform: "x", by: ADA, posts: [{ text: "hi" }], preview: "hi", status: "queued", createdAt: now - 86_400_000 } as const;
  queue.upsert({ ...job, id: "hours", runAt: now - 3 * 3_600_000 });
  queue.upsert({ ...job, id: "retry", runAt: now - 3_600_000, attempts: 1, retryAt: now - 3_000_000, error: "x failed (503)" });
  queue.upsert({ ...job, id: "restart", runAt: now - 30_000 });
  queue.upsert({ ...job, id: "later", runAt: now + 60_000 });

  expect(failMissed(queue, now, 120_000)).toBe(2);
  const seen = Object.fromEntries(queue.list("x", ADA).map((j) => [j.id, [j.status, j.error, j.retryAt]]));
  expect(seen).toEqual({
    hours: ["failed", MISSED_WHILE_OFF, undefined],
    retry: ["failed", MISSED_WHILE_OFF, undefined],
    restart: ["queued", undefined, undefined],
    later: ["queued", undefined, undefined],
  });
  expect(failMissed(queue, now, 120_000)).toBe(0);
});

test("staged upload serves unreferred media to X publish and scheduler, sweeps unqueued files, refunds quota on failure, and threads replyToId", async () => {
  const root = makeRoot();
  const clock = 1_764_500_000_000;
  const tokenCalls: { auth: string; body: string }[] = [];
  const uploadedFiles: string[] = [];
  const postedBodies: Record<string, unknown>[] = [];
  let failAtTweet = -1;

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers ?? {}) as Record<string, string>;
    if (url === "https://api.x.com/2/oauth2/token") {
      tokenCalls.push({ auth: headers.authorization ?? "", body: String(init?.body ?? "") });
      return jsonResponse({ access_token: "x-tok-ok", refresh_token: "x-ref-ok", expires_in: 7200 });
    }
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return jsonResponse({ data: { id: "u1", username: "ada_x", name: "Ada X" } });
    }
    if (url === "https://api.x.com/2/media/upload/initialize") {
      return jsonResponse({ data: { id: "media-png-1" } });
    }
    if (url === "https://api.x.com/2/media/upload/media-png-1/append") {
      const form = init?.body as FormData;
      const file = form.get("media") as File | null;
      if (file) uploadedFiles.push(file.name);
      return jsonResponse({});
    }
    if (url === "https://api.x.com/2/media/upload/media-png-1/finalize") {
      return jsonResponse({ data: { id: "media-png-1" } });
    }
    if (url === "https://api.x.com/2/tweets") {
      if (failAtTweet === postedBodies.length) {
        return jsonResponse({ detail: "upstream error" }, 502);
      }
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      postedBodies.push(parsed);
      return jsonResponse({ data: { id: `tw-${postedBodies.length}` } });
    }
    return jsonResponse({}, 404);
  };

  const media = fileSocialMedia(root, CITY);

  const pending = new PendingAuthTable(() => clock);
  const partialEnv: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: (cid) => media.read(cid),
    pending,
    now: () => clock,
    pollDelayMs: 0,
    xClientId: "id:with+chars",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  expect(xAdapter(partialEnv).authKind).toBe("password");

  const env: AdapterEnv = {
    ...partialEnv,
    xClientSecret: "sec:with/slash",
  };
  expect(xAdapter(env).authKind).toBe("oauth");

  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const xAllow = memoryQuota(() => clock);
  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter: xAdapter(env),
    creds,
    queue,
    media,
    meter: dayMeter(xAllow, 3, 50),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const auth = await xProv.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  await xProv.call("login", { kind: "oauth", code: "c1", state: String(auth.state) }, { asker: ADA, to: CITY });

  const expectedBasic = `Basic ${Buffer.from(`${encodeURIComponent("id:with+chars")}:${encodeURIComponent("sec:with/slash")}`).toString("base64")}`;
  expect(tokenCalls[0]?.auth).toBe(expectedBasic);
  expect(tokenCalls[0]?.body).not.toContain("client_id=");

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01]);
  await expect(
    xProv.call("upload", { bytes: new Uint8Array([1, 2, 3]), mime: "image/png" }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({
    word: "bad",
  });
  const up = await xProv.call("upload", { bytes: pngBytes, mime: "image/png" }, { asker: ADA, to: CITY });
  const pngCid = String(up.cid);
  expect(pngCid.startsWith("bafkrei")).toBe(true);

  failAtTweet = 0;
  await expect(
    xProv.call("publish", { posts: [{ text: "Will fail" }, { text: "Second" }] }, { asker: ADA, to: CITY }),
  ).rejects.toBeInstanceOf(SvcFailure);

  failAtTweet = 1;
  const partialRes = await xProv.call(
    "publish",
    {
      posts: [
        { text: "Part 1 with staged PNG", media: [{ cid: pngCid, mime: "image/png" }] },
        { text: "Part 2 stops" },
        { text: "Part 3 unsent" },
      ],
    },
    { asker: ADA, to: CITY },
  );
  expect(partialRes.items).toEqual([{ id: "tw-1", url: "https://x.com/ada_x/status/tw-1" }]);
  expect(partialRes.error).toContain("502");
  expect(uploadedFiles).toEqual(["slide-0.png"]);

  failAtTweet = -1;
  const resumedRes = await xProv.call(
    "publish",
    { replyToId: "tw-1", posts: [{ text: "Part 2 resumed" }, { text: "Part 3 resumed" }] },
    { asker: ADA, to: CITY },
  );
  expect((resumedRes.items as unknown[]).length).toBe(2);
  expect(postedBodies[1]).toEqual({ text: "Part 2 resumed", reply: { in_reply_to_tweet_id: "tw-1" } });
  expect(postedBodies[2]).toEqual({ text: "Part 3 resumed", reply: { in_reply_to_tweet_id: "tw-2" } });

  await expect(xProv.call("publish", { posts: [{ text: "4th tweet exceeds perDay=3" }] }, { asker: ADA, to: CITY })).rejects.toMatchObject({
    word: "full",
  });

  await xProv.call(
    "schedule",
    { id: "sched-media", runAt: clock + 60_000, posts: [{ text: "Queued", media: [{ cid: pngCid, mime: "image/png" }] }] },
    { asker: ADA, to: CITY },
  );
  media.sweep(new Set([pngCid]), clock + 7_200_000);
  expect(media.read(pngCid)).toBeDefined();
  media.sweep(new Set(), clock + 7_200_000);
  expect(media.read(pngCid)).toBeUndefined();
});

test("Facebook OAuth stores every authorized Page, stages multi-photo feed posts, deletes posts, and filters own Page comments", async () => {
  const root = makeRoot();
  const clock = 1_764_600_000_000;
  const uploadedPhotos: { pageId: string; published: string; fileName: string; token: string }[] = [];
  const feedBodies: Record<string, string>[] = [];
  const deletedIds: string[] = [];
  const repliedComments: { commentId: string; message: string; token: string }[] = [];
  let pagesReturned: unknown[] = [
    {
      id: "page-1",
      name: "Zu Chiang Mai",
      username: "zuchiangmai",
      access_token: "page-tok-1",
      picture: { data: { url: "https://fb.example/p1.jpg" } },
    },
    {
      id: "page-2",
      name: "ZuTalk Official",
      access_token: "page-tok-2",
    },
  ];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.pathname === "/v21.0/oauth/access_token") {
      if (url.searchParams.get("grant_type") === "fb_exchange_token") {
        return jsonResponse({ access_token: "fb-long-user-tok", expires_in: 5_184_000 });
      }
      return jsonResponse({ access_token: "fb-short-user-tok" });
    }
    if (url.pathname === "/v21.0/me/accounts") {
      expect(url.searchParams.get("access_token")).toBe("fb-long-user-tok");
      return jsonResponse({ data: pagesReturned });
    }
    if (url.pathname === "/v21.0/page-2/photos" && method === "POST") {
      const form = init?.body as FormData;
      const file = form.get("source") as File;
      uploadedPhotos.push({
        pageId: "page-2",
        published: String(form.get("published")),
        fileName: file.name,
        token: String(form.get("access_token")),
      });
      return jsonResponse({ id: `fb-photo-${uploadedPhotos.length}` });
    }
    if (url.pathname === "/v21.0/page-2/feed" && method === "POST") {
      const params = new URLSearchParams(String(init?.body ?? ""));
      feedBodies.push(Object.fromEntries(params.entries()));
      return jsonResponse({ id: "page-2_post-88" });
    }
    if (url.pathname === "/v21.0/page-2_post-88" && method === "GET") {
      return jsonResponse({ permalink_url: "https://www.facebook.com/zutalk/posts/88" });
    }
    if (url.pathname === "/v21.0/page-2_post-88" && method === "DELETE") {
      deletedIds.push("page-2_post-88");
      return jsonResponse({ success: true });
    }
    if (url.pathname === "/v21.0/page-2/posts" && method === "GET") {
      return jsonResponse({
        data: [
          {
            id: "page-2_post-88",
            permalink_url: "https://www.facebook.com/zutalk/posts/88",
            comments: {
              data: [
                {
                  id: "c-own",
                  message: "Pinned note from Page",
                  created_time: "2026-11-25T10:00:00+0000",
                  from: { id: "page-2", name: "ZuTalk Official" },
                },
                {
                  id: "c-visitor",
                  message: "Does ZuTalk work offline?",
                  created_time: "2026-11-25T10:05:00+0000",
                  permalink_url: "https://www.facebook.com/zutalk/posts/88?comment_id=c-visitor",
                  from: { id: "u-9", name: "Mina Chen" },
                },
              ],
            },
          },
        ],
      });
    }
    if (url.pathname === "/v21.0/c-visitor/comments" && method === "POST") {
      const params = new URLSearchParams(String(init?.body ?? ""));
      repliedComments.push({
        commentId: "c-visitor",
        message: params.get("message") ?? "",
        token: params.get("access_token") ?? "",
      });
      return jsonResponse({ id: "c-reply-1" });
    }
    if (url.pathname === "/v21.0/c-reply-1" && method === "GET") {
      return jsonResponse({ permalink_url: "https://www.facebook.com/zutalk/posts/88?comment_id=c-reply-1" });
    }
    return jsonResponse({}, 404);
  };

  const media = fileSocialMedia(root, CITY);
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x02]);
  const cid1 = media.put(jpegBytes, "image/jpeg", clock);
  const cid2 = media.put(pngBytes, "image/png", clock);

  const pending = new PendingAuthTable(() => clock);
  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: (cid) => media.read(cid),
    pending,
    now: () => clock,
    fbAppId: "fb-app-1",
    fbAppSecret: "fb-sec-1",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const fbProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.fb,
    adapter: fbAdapter(env),
    creds,
    queue,
    media,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const auth = await fbProv.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  expect(auth.kind).toBe("oauth");
  expect(new URL(String(auth.url)).searchParams.get("auth_type")).toBe("rerequest");
  await fbProv.call("login", { kind: "oauth", code: "fb-code-1", state: String(auth.state) }, { asker: ADA, to: CITY });

  const state = await fbProv.call("state", {}, { asker: ADA, to: CITY });
  expect(state.accounts).toEqual([
    { id: "page-1", handle: "zuchiangmai", name: "Zu Chiang Mai", avatar: "https://fb.example/p1.jpg", owner: "me", broken: false },
    { id: "page-2", handle: "ZuTalk Official", name: "ZuTalk Official", owner: "me", broken: false },
  ]);

  const pub = await fbProv.call(
    "publish",
    {
      account: "page-2",
      posts: [
        { text: "Opening note", media: [{ cid: cid1, mime: "image/jpeg" }] },
        { text: "Second paragraph", media: [{ cid: cid2, mime: "image/png" }] },
      ],
    },
    { asker: ADA, to: CITY },
  );
  expect(pub.items).toEqual([{ id: "page-2_post-88", url: "https://www.facebook.com/zutalk/posts/88" }]);
  expect(uploadedPhotos).toEqual([
    { pageId: "page-2", published: "false", fileName: "slide-0.jpg", token: "page-tok-2" },
    { pageId: "page-2", published: "false", fileName: "slide-1.png", token: "page-tok-2" },
  ]);
  expect(feedBodies).toEqual([
    {
      access_token: "page-tok-2",
      message: "Opening note\n\nSecond paragraph",
      "attached_media[0]": JSON.stringify({ media_fbid: "fb-photo-1" }),
      "attached_media[1]": JSON.stringify({ media_fbid: "fb-photo-2" }),
    },
  ]);

  const repliesOut = await fbProv.call("replies", { account: "page-2", limit: 10 }, { asker: ADA, to: CITY });
  expect(repliesOut.items).toEqual([
    {
      id: "c-visitor",
      postId: "page-2_post-88",
      authorName: "Mina Chen",
      authorHandle: "",
      text: "Does ZuTalk work offline?",
      at: Date.parse("2026-11-25T10:05:00+0000"),
      url: "https://www.facebook.com/zutalk/posts/88?comment_id=c-visitor",
    },
  ]);

  const sentReply = await fbProv.call(
    "reply",
    { account: "page-2", replyToId: "c-visitor", text: "Yes, local-first on device." },
    { asker: ADA, to: CITY },
  );
  expect(sentReply).toEqual({ id: "c-reply-1", url: "https://www.facebook.com/zutalk/posts/88?comment_id=c-reply-1" });
  expect(repliedComments).toEqual([{ commentId: "c-visitor", message: "Yes, local-first on device.", token: "page-tok-2" }]);

  await fbProv.call("remove", { account: "page-2", id: "page-2_post-88" }, { asker: ADA, to: CITY });
  expect(deletedIds).toEqual(["page-2_post-88"]);

  pagesReturned = [];
  const auth2 = await fbProv.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  await expect(
    fbProv.call("login", { kind: "oauth", code: "fb-code-empty", state: String(auth2.state) }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "refused" });
});

test("Threads OAuth swaps for a long-lived token, chains text and carousel posts as replies, filters own replies, and refuses video and long text", async () => {
  const root = makeRoot();
  const clock = 1_764_600_000_000;
  const containers: Record<string, string>[] = [];
  const published: string[] = [];
  const deleted: string[] = [];
  const exchanges: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const form = method === "POST" ? new URLSearchParams(String(init?.body ?? "")) : url.searchParams;
    if (url.pathname === "/oauth/access_token" && method === "POST") {
      exchanges.push(`code:${form.get("code")}:${form.get("client_id")}:${form.get("redirect_uri")}`);
      return jsonResponse({ access_token: "th-short", user_id: "th-1" });
    }
    if (url.pathname === "/access_token" && method === "GET") {
      exchanges.push(`${form.get("grant_type")}:${form.get("access_token")}`);
      return jsonResponse({ access_token: "th-long", token_type: "bearer", expires_in: 5_184_000 });
    }
    if (url.pathname === "/v1.0/me") {
      expect(form.get("access_token")).toBe("th-long");
      return jsonResponse({
        id: "th-1",
        username: "zuchiangmai",
        name: "ZuChiangMai",
        threads_profile_picture_url: "https://th.example/a.jpg",
      });
    }
    if (url.pathname === "/v1.0/th-1/threads" && method === "POST") {
      containers.push(Object.fromEntries(form.entries()));
      return jsonResponse({ id: `ct-${containers.length}` });
    }
    if (url.pathname.startsWith("/v1.0/ct-") && method === "GET") {
      return jsonResponse({ status: "FINISHED", id: url.pathname.slice(6) });
    }
    if (url.pathname === "/v1.0/th-1/threads_publish" && method === "POST") {
      published.push(String(form.get("creation_id")));
      return jsonResponse({ id: `tp-${published.length}` });
    }
    if (url.pathname.startsWith("/v1.0/tp-") && method === "GET" && form.get("fields") === "permalink") {
      return jsonResponse({ permalink: `https://www.threads.net/@zuchiangmai/post/${url.pathname.slice(6)}` });
    }
    if (url.pathname === "/v1.0/th-1/threads" && method === "GET") {
      return jsonResponse({ data: [{ id: "tp-1", permalink: "https://www.threads.net/@zuchiangmai/post/tp-1" }] });
    }
    if (url.pathname === "/v1.0/tp-1/replies" && method === "GET") {
      return jsonResponse({
        data: [
          { id: "r-own", text: "Thanks all", username: "zuchiangmai", timestamp: "2026-11-25T10:00:00+0000" },
          {
            id: "r-visitor",
            text: "See you at the meetup?",
            username: "mina",
            timestamp: "2026-11-25T10:05:00+0000",
            permalink: "https://www.threads.net/@mina/post/r-visitor",
          },
        ],
      });
    }
    if (url.pathname === "/v1.0/tp-1" && method === "DELETE") {
      deleted.push("tp-1");
      return jsonResponse({ success: true });
    }
    return jsonResponse({}, 404);
  };

  const media = fileSocialMedia(root, CITY);
  const cid1 = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), "image/jpeg", clock);
  const cid2 = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe1]), "image/jpeg", clock);
  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    pollDelayMs: 0,
    threadsAppId: "th-app-1",
    threadsAppSecret: "th-sec-1",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const prov = socialPlatformProvider({
    city: CITY,
    description: descriptions.threads,
    adapter: threadsAdapter(env),
    creds: fileAccountCreds(root, CITY),
    queue: fileQueueStore(root, CITY),
    media,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const auth = await prov.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  expect(auth.kind).toBe("oauth");
  const authUrl = new URL(String(auth.url));
  expect(authUrl.origin).toBe("https://threads.net");
  expect(authUrl.searchParams.get("client_id")).toBe("th-app-1");
  expect(authUrl.searchParams.get("scope")).toContain("threads_content_publish");
  await prov.call("login", { kind: "oauth", code: "th-code-1", state: String(auth.state) }, { asker: ADA, to: CITY });
  expect(exchanges).toEqual([`code:th-code-1:th-app-1:${authUrl.searchParams.get("redirect_uri")}`, "th_exchange_token:th-short"]);

  const state = await prov.call("state", {}, { asker: ADA, to: CITY });
  expect(state.accounts).toEqual([
    { id: "th-1", handle: "zuchiangmai", name: "ZuChiangMai", avatar: "https://th.example/a.jpg", owner: "me", broken: false },
  ]);

  const pub = await prov.call(
    "publish",
    {
      account: "th-1",
      posts: [
        { text: "Opening note" },
        {
          text: "Two photos",
          media: [
            { cid: cid1, mime: "image/jpeg" },
            { cid: cid2, mime: "image/jpeg" },
          ],
        },
      ],
    },
    { asker: ADA, to: CITY },
  );
  expect(pub.items).toEqual([
    { id: "tp-1", url: "https://www.threads.net/@zuchiangmai/post/tp-1" },
    { id: "tp-2", url: "https://www.threads.net/@zuchiangmai/post/tp-2" },
  ]);
  const mediaUrl = (cid: string) => `https://polis.exe.xyz/.well-known/pol-social/media/${encodeURIComponent(cid)}.jpg`;
  expect(containers).toEqual([
    { access_token: "th-long", media_type: "TEXT", text: "Opening note" },
    { media_type: "IMAGE", image_url: mediaUrl(cid1), is_carousel_item: "true", access_token: "th-long" },
    { media_type: "IMAGE", image_url: mediaUrl(cid2), is_carousel_item: "true", access_token: "th-long" },
    { access_token: "th-long", reply_to_id: "tp-1", media_type: "CAROUSEL", children: "ct-2,ct-3", text: "Two photos" },
  ]);
  expect(published).toEqual(["ct-1", "ct-4"]);

  const repliesOut = await prov.call("replies", { account: "th-1", limit: 10 }, { asker: ADA, to: CITY });
  expect(repliesOut.items).toEqual([
    {
      id: "r-visitor",
      postId: "tp-1",
      authorName: "mina",
      authorHandle: "@mina",
      text: "See you at the meetup?",
      at: Date.parse("2026-11-25T10:05:00+0000"),
      url: "https://www.threads.net/@mina/post/r-visitor",
    },
  ]);

  const sent = await prov.call("reply", { account: "th-1", replyToId: "r-visitor", text: "Yes, 7pm." }, { asker: ADA, to: CITY });
  expect(sent).toEqual({ id: "tp-3", url: "https://www.threads.net/@zuchiangmai/post/tp-3" });
  expect(containers.at(-1)).toEqual({ access_token: "th-long", reply_to_id: "r-visitor", media_type: "TEXT", text: "Yes, 7pm." });

  await prov.call("remove", { account: "th-1", id: "tp-1" }, { asker: ADA, to: CITY });
  expect(deleted).toEqual(["tp-1"]);

  await expect(
    prov.call("publish", { account: "th-1", posts: [{ text: "x".repeat(501) }] }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "bad" });
  await expect(
    prov.call(
      "publish",
      { account: "th-1", posts: [{ text: "Clip", media: [{ cid: cid1, mime: "video/mp4" }] }] },
      { asker: ADA, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "refused" });
});

test("publish and reply deduplicate concurrent, sequential, and restarted retries by idempotency key without double-charging allowance", async () => {
  const prevX = JSON.parse(JSON.stringify(descriptions.x)) as Description & {
    calls: {
      publish: { args: { fields: Record<string, unknown> } };
      reply: { args: { fields: Record<string, unknown> } };
    };
  };
  expect("id" in prevX.calls.publish.args.fields).toBe(true);
  expect("id" in prevX.calls.reply.args.fields).toBe(true);
  delete prevX.calls.publish.args.fields.id;
  delete prevX.calls.reply.args.fields.id;
  expect(changeProblem(prevX, descriptions.x)).toBeUndefined();

  const root = makeRoot();
  let createCalls = 0;
  let failUpstream = false;

  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith("/xrpc/com.atproto.server.createSession")) {
      return jsonResponse({ accessJwt: "jwt-ada", refreshJwt: "ref-ada", did: "did:plc:ada", handle: "ada.bsky.social" });
    }
    if (url.includes("/xrpc/app.bsky.actor.getProfile")) {
      return jsonResponse({ displayName: "Ada" });
    }
    if (url.endsWith("/xrpc/com.atproto.repo.createRecord")) {
      await new Promise((r) => setTimeout(r, 25));
      if (failUpstream) return jsonResponse({ error: "UpstreamDown", message: "PDS unavailable" }, 503);
      createCalls += 1;
      return jsonResponse({ uri: `at://did:plc:ada/app.bsky.feed.post/idem-${createCalls}`, cid: `bafyidem${createCalls}` });
    }
    if (url.includes("/xrpc/com.atproto.repo.getRecord")) {
      return jsonResponse({ uri: "at://did:plc:bob/app.bsky.feed.post/r99", cid: "bafy99", value: { text: "Root" } });
    }
    return jsonResponse({}, 404);
  };

  const clock = 1_764_000_000_000;
  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => undefined,
    pending: new PendingAuthTable(),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };

  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const allowance = memoryQuota(() => clock);

  const makeProvider = (perDay: number) =>
    socialPlatformProvider({
      city: CITY,
      description: descriptions.bsky,
      adapter: bskyAdapter(env),
      creds,
      queue,
      idempotency: fileSocialIdempotencyStore(root, CITY),
      meter: dayMeter(allowance, perDay, 100),
      running: new Running(4),
      is: (asker: string | undefined, w: Who) => w === "resident" && asker === ADA,
      who: "resident",
      now: () => clock,
    });

  const bsky = makeProvider(1);
  await bsky.call("login", { kind: "password", handle: "ada.bsky.social", secret: "app-pw" }, { asker: ADA, to: CITY });

  await expect(
    bsky.call("publish", { id: "k".repeat(129), posts: [{ text: "Too long key" }] }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "bad" });

  failUpstream = true;
  await expect(
    bsky.call("publish", { id: "pub-key-1", posts: [{ text: "Retry me safely" }] }, { asker: ADA, to: CITY }),
  ).rejects.toBeInstanceOf(SvcFailure);
  expect(createCalls).toBe(0);

  failUpstream = false;
  const [c1, c2] = await Promise.all([
    bsky.call("publish", { id: "pub-key-1", posts: [{ text: "Retry me safely" }] }, { asker: ADA, to: CITY }),
    bsky.call("publish", { id: "pub-key-1", posts: [{ text: "Retry me safely" }] }, { asker: ADA, to: CITY }),
  ]);
  expect(createCalls).toBe(1);
  expect(c1).toEqual({
    items: [{ id: "at://did:plc:ada/app.bsky.feed.post/idem-1|bafyidem1", url: "https://bsky.app/profile/ada.bsky.social/post/idem-1" }],
  });
  expect(c2).toEqual(c1);

  const c3 = await bsky.call("publish", { id: "pub-key-1", posts: [{ text: "Retry me safely" }] }, { asker: ADA, to: CITY });
  expect(c3).toEqual(c1);
  expect(createCalls).toBe(1);

  const restarted = makeProvider(1);
  const c4 = await restarted.call("publish", { id: "pub-key-1", posts: [{ text: "Retry me safely" }] }, { asker: ADA, to: CITY });
  expect(c4).toEqual(c1);
  expect(createCalls).toBe(1);

  await expect(
    restarted.call("publish", { id: "pub-key-2", posts: [{ text: "Distinct second post" }] }, { asker: ADA, to: CITY }),
  ).rejects.toMatchObject({ word: "full" });

  const withReplyQuota = makeProvider(2);
  const [r1, r2] = await Promise.all([
    withReplyQuota.call(
      "reply",
      { id: "rep-key-1", replyToId: "at://did:plc:bob/app.bsky.feed.post/r99", text: "Idempotent reply" },
      { asker: ADA, to: CITY },
    ),
    withReplyQuota.call(
      "reply",
      { id: "rep-key-1", replyToId: "at://did:plc:bob/app.bsky.feed.post/r99", text: "Idempotent reply" },
      { asker: ADA, to: CITY },
    ),
  ]);
  expect(createCalls).toBe(2);
  expect(r1).toEqual({
    id: "at://did:plc:ada/app.bsky.feed.post/idem-2|bafyidem2",
    url: "https://bsky.app/profile/ada.bsky.social/post/idem-2",
  });
  expect(r2).toEqual(r1);

  const restartedReply = makeProvider(2);
  const r3 = await restartedReply.call(
    "reply",
    { id: "rep-key-1", replyToId: "at://did:plc:bob/app.bsky.feed.post/r99", text: "Idempotent reply" },
    { asker: ADA, to: CITY },
  );
  expect(r3).toEqual(r1);
  expect(createCalls).toBe(2);
});

test("Instagram Unified login authorizes via Facebook Login for Business, discovers accounts, publishes, and manages comments on graph.facebook.com", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-social-ins-unified-"));
  dirs.push(root);
  const clock = 1_760_000_000_000;
  const seenHosts: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    seenHosts.push(url.hostname);
    if (url.hostname !== "graph.facebook.com") return jsonResponse({ error: { message: "wrong host" } }, 500);
    if (url.pathname === "/v21.0/oauth/access_token") {
      expect(url.searchParams.get("client_id")).toBe("meta-app-1");
      expect(url.searchParams.get("client_secret")).toBe("meta-sec-1");
      expect(url.searchParams.get("code")).toBe("ig-unified-code");
      return jsonResponse({ access_token: "suat-tok-1" });
    }
    if (url.pathname === "/v21.0/me/assigned_instagram_accounts") {
      expect(url.searchParams.get("access_token")).toBe("suat-tok-1");
      return jsonResponse({
        data: [
          { id: "17841400001", username: "zuchiangmai", name: "ZuChiangMai", profile_picture_url: "https://ig.example/a1.jpg" },
          { id: "17841400002", username: "zutalk_ig", name: "ZuTalk" },
        ],
      });
    }
    if (url.pathname === "/v21.0/17841400002/media" && method === "POST") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      expect(body.get("access_token")).toBe("suat-tok-1");
      if (body.get("is_carousel_item") === "true") return jsonResponse({ id: "ig-child-1" });
      return jsonResponse({ id: "ig-parent-1" });
    }
    if ((url.pathname === "/v21.0/ig-child-1" || url.pathname === "/v21.0/ig-parent-1") && method === "GET") {
      return jsonResponse({ status_code: "FINISHED" });
    }
    if (url.pathname === "/v21.0/17841400002/media_publish" && method === "POST") {
      return jsonResponse({ id: "ig-pub-77" });
    }
    if (url.pathname === "/v21.0/ig-pub-77" && method === "GET") {
      return jsonResponse({ permalink: "https://www.instagram.com/p/UNIFIED77/" });
    }
    if (url.pathname === "/v21.0/17841400002/media" && method === "GET") {
      return jsonResponse({
        data: [
          {
            id: "ig-pub-77",
            permalink: "https://www.instagram.com/p/UNIFIED77/",
            comments: {
              data: [{ id: "ig-c-1", text: "Great meetup!", username: "hana", timestamp: "2026-12-03T08:00:00+0000" }],
            },
          },
        ],
      });
    }
    if (url.pathname === "/v21.0/ig-c-1/replies" && method === "POST") {
      return jsonResponse({ id: "ig-r-1" });
    }
    return jsonResponse({}, 404);
  };

  const media = fileSocialMedia(root, CITY);
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  const cid1 = media.put(jpegBytes, "image/jpeg", clock);
  const cid2 = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x11]), "image/jpeg", clock);

  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    pollDelayMs: 0,
    insConfigId: "cfg-ig-1",
    fbAppId: "meta-app-1",
    fbAppSecret: "meta-sec-1",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const insProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.ins,
    adapter: insAdapter(env),
    creds,
    queue: fileQueueStore(root, CITY),
    media,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const auth = await insProv.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  expect(auth.kind).toBe("oauth");
  const authUrl = new URL(String(auth.url));
  expect(authUrl.origin + authUrl.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
  expect(authUrl.searchParams.get("config_id")).toBe("cfg-ig-1");
  expect(authUrl.searchParams.get("client_id")).toBe("meta-app-1");
  expect(authUrl.searchParams.get("prompt")).toBe("login");

  await insProv.call("login", { kind: "oauth", code: "ig-unified-code", state: String(auth.state) }, { asker: ADA, to: CITY });

  const state = await insProv.call("state", {}, { asker: ADA, to: CITY });
  expect(state.accounts).toEqual([
    { id: "17841400001", handle: "zuchiangmai", name: "ZuChiangMai", avatar: "https://ig.example/a1.jpg", owner: "me", broken: false },
    { id: "17841400002", handle: "zutalk_ig", name: "ZuTalk", owner: "me", broken: false },
  ]);
  expect(creds.read("ins", ADA, "17841400002")).toMatchObject({ graph: "facebook", token: "suat-tok-1" });
  expect(creds.read("ins", ADA, "17841400002")?.expiresAt).toBeUndefined();

  const pub = await insProv.call(
    "publish",
    {
      account: "17841400002",
      posts: [
        { text: "Slide 1", media: [{ cid: cid1, mime: "image/jpeg" }] },
        { text: "Slide 2", media: [{ cid: cid2, mime: "image/jpeg" }] },
      ],
    },
    { asker: ADA, to: CITY },
  );
  expect(pub.items).toEqual([{ id: "ig-pub-77", url: "https://www.instagram.com/p/UNIFIED77/" }]);

  const replies = await insProv.call("replies", { account: "17841400002" }, { asker: ADA, to: CITY });
  expect(replies.items).toEqual([
    {
      id: "ig-c-1",
      postId: "ig-pub-77",
      authorName: "hana",
      authorHandle: "@hana",
      text: "Great meetup!",
      at: Date.parse("2026-12-03T08:00:00+0000"),
      url: "https://www.instagram.com/p/UNIFIED77/",
    },
  ]);

  const rep = await insProv.call(
    "reply",
    { account: "17841400002", replyToId: "ig-c-1", text: "See you there!" },
    { asker: ADA, to: CITY },
  );
  expect(rep).toEqual({ id: "ig-r-1", url: "https://www.instagram.com/zutalk_ig/" });
  expect(seenHosts.every((h) => h === "graph.facebook.com")).toBe(true);
});

test("Instagram Unified login falls back across business owned accounts, debug_token granular_scopes, and page-linked accounts", async () => {
  const cases = [
    {
      name: "owned_instagram_accounts",
      fetch: (async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/v21.0/oauth/access_token") {
          if (url.searchParams.get("grant_type") === "fb_exchange_token") {
            return jsonResponse({ access_token: "long-user-tok", expires_in: 5_184_000 });
          }
          return jsonResponse({ access_token: "short-user-tok", expires_in: 3600 });
        }
        if (url.pathname === "/v21.0/me/assigned_instagram_accounts") return jsonResponse({ error: { message: "unsupported" } }, 400);
        if (url.pathname === "/v21.0/me") return jsonResponse({ id: "su-1", client_business_id: "biz-88" });
        if (url.pathname === "/v21.0/biz-88/owned_instagram_accounts") {
          return jsonResponse({ data: [{ id: "17841400010", username: "biz_ig", name: "Biz IG" }] });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch,
      expectedHandle: "biz_ig",
      expectedToken: "long-user-tok",
    },
    {
      name: "debug_token granular_scopes",
      fetch: (async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/v21.0/oauth/access_token") return jsonResponse({ access_token: "suat-2" });
        if (url.pathname === "/v21.0/me/assigned_instagram_accounts") return jsonResponse({ data: [] });
        if (url.pathname === "/v21.0/me") return jsonResponse({ id: "su-2" });
        if (url.pathname === "/v21.0/debug_token") {
          expect(url.searchParams.get("access_token")).toBe("meta-app-1|meta-sec-1");
          return jsonResponse({
            data: {
              granular_scopes: [{ scope: "instagram_content_publish", target_ids: ["17841400020"] }],
            },
          });
        }
        if (url.pathname === "/v21.0/17841400020") {
          return jsonResponse({ id: "17841400020", username: "scoped_creator", name: "Scoped Creator" });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch,
      expectedHandle: "scoped_creator",
      expectedToken: "suat-2",
    },
    {
      name: "page-linked instagram_business_account",
      fetch: (async (input) => {
        const url = new URL(String(input));
        if (url.pathname === "/v21.0/oauth/access_token") return jsonResponse({ access_token: "suat-3" });
        if (url.pathname === "/v21.0/me/assigned_instagram_accounts") return jsonResponse({ data: [] });
        if (url.pathname === "/v21.0/me") return jsonResponse({ id: "su-3" });
        if (url.pathname === "/v21.0/debug_token") return jsonResponse({ data: { granular_scopes: [] } });
        if (url.pathname === "/v21.0/me/accounts") {
          return jsonResponse({
            data: [{ id: "p-1", name: "Page", instagram_business_account: { id: "17841400030", username: "page_ig", name: "Page IG" } }],
          });
        }
        return jsonResponse({}, 404);
      }) as typeof fetch,
      expectedHandle: "page_ig",
      expectedToken: "suat-3",
    },
  ];

  for (const tc of cases) {
    const clock = 1_760_000_000_000;
    const adapter = insAdapter({
      fetcher: tc.fetch,
      timeoutMs: 5_000,
      publicOrigin: "https://zuchiangmai.com",
      readBlob: () => undefined,
      pending: new PendingAuthTable(() => clock),
      now: () => clock,
      insConfigId: "cfg-ig-1",
      fbAppId: "meta-app-1",
      fbAppSecret: "meta-sec-1",
      bskyDefaultPds: "https://bsky.social",
      farcasterHub: "https://api.neynar.com",
    });
    const auth = await adapter.startAuth(ADA);
    const list = (await adapter.completeLoginAll?.(ADA, { kind: "oauth", code: "c", state: String(auth.state) })) ?? [];
    expect(list[0]?.account.handle, tc.name).toBe(tc.expectedHandle);
    expect(list[0]?.token, tc.name).toBe(tc.expectedToken);
    expect(list[0]?.graph, tc.name).toBe("facebook");
  }
});

test("Instagram Unified login refreshes expiring Facebook-graph tokens via fb_exchange_token and marks Meta 190 revoked tokens broken", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-social-ins-refresh-"));
  dirs.push(root);
  const clock = 1_760_000_000_000;
  let refreshed = false;
  let revoked = false;

  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    if (url.hostname === "graph.facebook.com" && url.pathname === "/v21.0/oauth/access_token") {
      expect(url.searchParams.get("grant_type")).toBe("fb_exchange_token");
      refreshed = true;
      return jsonResponse({ access_token: "fresh-unified-tok", expires_in: 5_184_000 });
    }
    if (url.hostname === "graph.facebook.com" && url.pathname === "/v21.0/17841400099/media" && method === "GET") {
      if (revoked) {
        return jsonResponse({ error: { message: "Error validating access token: Session has expired", code: 190 } }, 400);
      }
      expect(url.searchParams.get("access_token")).toBe("fresh-unified-tok");
      return jsonResponse({ data: [] });
    }
    return jsonResponse({}, 404);
  };

  const creds = fileAccountCreds(root, CITY);
  creds.write("ins", ADA, {
    token: "expiring-unified-tok",
    expiresAt: clock + 2 * 86_400_000,
    graph: "facebook",
    account: { id: "17841400099", handle: "creator_ig", name: "Creator" },
    at: clock - 50 * 86_400_000,
    broken: false,
  });

  const insProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.ins,
    adapter: insAdapter({
      fetcher: fakeFetch,
      timeoutMs: 5_000,
      publicOrigin: "https://zuchiangmai.com",
      readBlob: () => undefined,
      pending: new PendingAuthTable(() => clock),
      now: () => clock,
      insConfigId: "cfg-ig-1",
      fbAppId: "meta-app-1",
      fbAppSecret: "meta-sec-1",
      bskyDefaultPds: "https://bsky.social",
      farcasterHub: "https://api.neynar.com",
    }),
    creds,
    queue: fileQueueStore(root, CITY),
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  await insProv.call("replies", { account: "17841400099" }, { asker: ADA, to: CITY });
  expect(refreshed).toBe(true);
  expect(creds.read("ins", ADA, "17841400099")?.token).toBe("fresh-unified-tok");

  revoked = true;
  await expect(insProv.call("replies", { account: "17841400099" }, { asker: ADA, to: CITY })).rejects.toMatchObject({ word: "refused" });
  expect(creds.read("ins", ADA, "17841400099")?.broken).toBe(true);
});

test("Instagram API with Facebook Login (without configId) discovers page-linked accounts and publishes on graph.facebook.com", async () => {
  const root = mkdtempSync(join(tmpdir(), "pol-ins-fb-login-"));
  dirs.push(root);
  const clock = 1_750_000_000_000;
  const media = fileSocialMedia(root, CITY);
  const cid = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]), "image/jpeg", clock);
  const calledPaths: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    calledPaths.push(`${init?.method ?? "GET"} ${u.hostname}${u.pathname}`);
    if (u.hostname === "graph.facebook.com" && u.pathname === "/v21.0/oauth/access_token") {
      if (u.searchParams.get("grant_type") === "fb_exchange_token") {
        return jsonResponse({ access_token: "long-fb-ig-tok", expires_in: 5_184_000 });
      }
      expect(u.searchParams.get("client_id")).toBe("fb-app-1");
      expect(u.searchParams.get("client_secret")).toBe("fb-sec-1");
      return jsonResponse({ access_token: "short-fb-ig-tok", expires_in: 3600 });
    }
    if (u.hostname === "graph.facebook.com" && u.pathname === "/v21.0/me/accounts") {
      return jsonResponse({
        data: [
          {
            id: "page-1",
            name: "Dev",
            instagram_business_account: {
              id: "17841455501",
              username: "dev_creator",
              name: "Dev Creator",
            },
          },
        ],
      });
    }
    if (u.hostname === "graph.facebook.com" && u.pathname === "/v21.0/17841455501/media") {
      return jsonResponse({ id: "c-fb-1" });
    }
    if (u.hostname === "graph.facebook.com" && u.pathname === "/v21.0/c-fb-1") {
      return jsonResponse({ status_code: "FINISHED" });
    }
    if (u.hostname === "graph.facebook.com" && u.pathname === "/v21.0/17841455501/media_publish") {
      return jsonResponse({ id: "ig-post-9" });
    }
    if (u.hostname === "graph.facebook.com" && u.pathname === "/v21.0/ig-post-9") {
      return jsonResponse({ permalink: "https://www.instagram.com/p/FBIG9/" });
    }
    throw new Error(`unexpected fetch ${u}`);
  };

  const creds = fileAccountCreds(root, CITY);
  const insProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.ins,
    adapter: insAdapter({
      fetcher: fakeFetch,
      timeoutMs: 5_000,
      pollDelayMs: 0,
      publicOrigin: "https://zuchiangmai.com",
      readBlob: () => undefined,
      pending: new PendingAuthTable(() => clock),
      now: () => clock,
      fbAppId: "fb-app-1",
      fbAppSecret: "fb-sec-1",
      bskyDefaultPds: "https://bsky.social",
      farcasterHub: "https://api.neynar.com",
    }),
    creds,
    queue: fileQueueStore(root, CITY),
    media,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  const auth = await insProv.call("auth", { returnTo: "/post" }, { asker: ADA, to: CITY });
  expect(auth.kind).toBe("oauth");
  const authUrl = new URL(String(auth.url));
  expect(authUrl.searchParams.get("config_id")).toBeNull();
  expect(authUrl.searchParams.get("scope")).toContain("instagram_content_publish");
  expect(authUrl.searchParams.get("auth_type")).toBe("rerequest");

  await insProv.call("login", { kind: "oauth", code: "fb-ig-code", state: String(auth.state) }, { asker: ADA, to: CITY });
  expect(creds.read("ins", ADA, "17841455501")).toMatchObject({
    graph: "facebook",
    token: "long-fb-ig-tok",
    account: { id: "17841455501", handle: "dev_creator", name: "Dev Creator" },
  });
  expect(calledPaths).not.toContain("GET graph.facebook.com/v21.0/me/assigned_instagram_accounts");

  const pub = await insProv.call(
    "publish",
    { account: "17841455501", posts: [{ text: "Hello IG", media: [{ cid, mime: "image/jpeg" }] }] },
    { asker: ADA, to: CITY },
  );
  expect(pub.items).toEqual([{ id: "ig-post-9", url: "https://www.instagram.com/p/FBIG9/" }]);
});

test("X Articles API v2 /2/articles/draft and /2/articles/{id}/publish upload all inline figures, promote cover slide, and support draftOnly + scheduled publishing", async () => {
  const root = makeRoot();
  let clock = 1_764_000_000_000;
  const media = fileSocialMedia(root, CITY);
  const coverCid = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0x01]), "image/jpeg", clock);
  const slide2Cid = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0x02]), "image/png", clock);
  const slide3Cid = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0x03]), "image/jpeg", clock);

  let uploadSeq = 0;
  const draftBodies: Record<string, unknown>[] = [];
  const publishCalls: { readonly path: string; readonly body: string | undefined }[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.pathname === "/2/users/me") {
      return jsonResponse({ data: { id: "x-ada-1", username: "ada_zu", name: "Ada" } });
    }
    if (u.pathname === "/2/media/upload/initialize") {
      uploadSeq += 1;
      return jsonResponse({ data: { id: `99000${uploadSeq}` } });
    }
    if (u.pathname.endsWith("/append")) {
      return jsonResponse({});
    }
    if (u.pathname.endsWith("/finalize")) {
      return jsonResponse({ data: { id: "done" } });
    }
    if (u.pathname === "/2/articles/draft") {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      draftBodies.push(parsed);
      return jsonResponse({ data: { id: `189000000000000000${draftBodies.length}`, title: String(parsed.title ?? "") } }, 201);
    }
    const pubMatch = /^\/2\/articles\/([0-9]+)\/publish$/.exec(u.pathname);
    if (pubMatch) {
      publishCalls.push({ path: u.pathname, body: init?.body === undefined ? undefined : String(init.body) });
      return jsonResponse({ data: { post_id: `191900000000000000${publishCalls.length}` } });
    }
    throw new Error(`unexpected X fetch ${u.pathname}`);
  };

  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const adapter = xAdapter({
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    pollDelayMs: 0,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  });
  const meter = dayMeter(
    memoryQuota(() => clock),
    20,
    200,
  );
  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter,
    creds,
    queue,
    media,
    meter,
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  await xProv.call("login", { kind: "password", handle: "ada_zu", secret: "x-user-oauth-tok" }, { asker: ADA, to: CITY });

  const longParagraph = `${"A".repeat(3200)}\n\n${"B".repeat(3200)}`;
  const articleBlocks = [
    { kind: "image", media: { cid: coverCid, mime: "image/jpeg" } },
    { kind: "paragraph", text: longParagraph },
    { kind: "heading", text: "Physical Stress on the Body" },
    { kind: "image", media: { cid: slide2Cid, mime: "image/png" }, caption: "Slide 2 diagram" },
    { kind: "quote", text: "「Posture shapes breathing mechanics.」" },
    { kind: "image", media: { cid: slide3Cid, mime: "image/jpeg" } },
  ];

  const draftOut = await xProv.call(
    "publish",
    {
      posts: [{ text: longParagraph }],
      article: {
        title: "Pain, Posture & the Nervous System",
        lead: "Editorial notes from Chiang Mai",
        blocks: articleBlocks,
        draftOnly: true,
      },
    },
    { asker: ADA, to: CITY },
  );
  expect(draftOut.items).toEqual([{ id: "1890000000000000001", url: "https://x.com/compose/articles" }]);
  expect(publishCalls).toHaveLength(0);
  expect(draftBodies).toHaveLength(1);
  expect(draftBodies[0]).toEqual({
    title: "Pain, Posture & the Nervous System",
    cover_media: { media_category: "tweet_image", media_id: "990001" },
    content_state: {
      blocks: [
        {
          text: "Editorial notes from Chiang Mai",
          type: "unstyled",
          inline_style_ranges: [{ offset: 0, length: "Editorial notes from Chiang Mai".length, style: "italic" }],
        },
        { text: "A".repeat(3200), type: "unstyled" },
        { text: "B".repeat(3200), type: "unstyled" },
        { text: "Physical Stress on the Body", type: "header-two" },
        { text: " ", type: "atomic", entity_ranges: [{ key: 0, offset: 0, length: 1 }] },
        { text: "Posture shapes breathing mechanics.", type: "blockquote" },
        { text: " ", type: "atomic", entity_ranges: [{ key: 1, offset: 0, length: 1 }] },
      ],
      entities: [
        {
          key: "0",
          value: {
            type: "image",
            mutability: "immutable",
            data: {
              media_items: [{ media_category: "tweet_image", media_id: "990002" }],
              caption: "Slide 2 diagram",
            },
          },
        },
        {
          key: "1",
          value: {
            type: "image",
            mutability: "immutable",
            data: {
              media_items: [{ media_category: "tweet_image", media_id: "990003" }],
            },
          },
        },
      ],
    },
  });

  const liveOut = await xProv.call(
    "publish",
    {
      posts: [{ text: longParagraph }],
      article: {
        title: "Pain, Posture & the Nervous System",
        blocks: articleBlocks,
      },
    },
    { asker: ADA, to: CITY },
  );
  expect(liveOut.items).toEqual([{ id: "1919000000000000001", url: "https://x.com/ada_zu/status/1919000000000000001" }]);
  expect(publishCalls).toEqual([{ path: "/2/articles/1890000000000000002/publish", body: undefined }]);

  await xProv.call(
    "schedule",
    {
      id: "sched-x-art-1",
      runAt: clock + 60_000,
      posts: [{ text: longParagraph }],
      article: {
        title: "Scheduled Illustrated Article",
        blocks: articleBlocks,
      },
    },
    { asker: ADA, to: CITY },
  );
  clock += 65_000;
  const sched = startSocialScheduler({
    city: CITY,
    queue,
    creds,
    media,
    adapters: {
      x: adapter,
      bsky: adapter,
      farcaster: adapter,
      ins: adapter,
      fb: adapter,
      threads: adapter,
    },
    meters: { x: meter, bsky: meter, farcaster: meter, ins: meter, fb: meter, threads: meter },
    tickMs: 60_000,
    now: () => clock,
  });
  await sched.soon();
  sched.stop();
  expect(publishCalls).toHaveLength(2);
  expect(queue.list("x", ADA)[0]).toMatchObject({
    id: "sched-x-art-1",
    status: "sent",
    url: "https://x.com/ada_zu/status/1919000000000000002",
  });

  const hugeTail = "C".repeat(32_000);
  const richDraftOut = await xProv.call(
    "publish",
    {
      posts: [{ text: "Short fallback preview" }],
      article: {
        title: "Substack Rich Essay to X Drafts",
        blocks: [
          {
            kind: "paragraph",
            text: "Read ZuChiangMai notes and posture trials.",
            html: 'Read <strong>ZuChiangMai</strong> <em>notes</em> and <a href="https://zuchiangmai.com/post">posture trials</a>.',
          },
          {
            kind: "paragraph",
            text: "• First takeaway\n• Second takeaway",
            html: "<ul><li><p><strong>First</strong> takeaway</p></li><li><p>Second takeaway</p></li></ul>",
          },
          {
            kind: "paragraph",
            text: hugeTail,
          },
        ],
        draftOnly: true,
      },
    },
    { asker: ADA, to: CITY },
  );
  expect(richDraftOut.items).toEqual([{ id: "1890000000000000004", url: "https://x.com/compose/articles" }]);
  expect(draftBodies[3]).toEqual({
    title: "Substack Rich Essay to X Drafts",
    content_state: {
      blocks: [
        {
          text: "Read ZuChiangMai notes and posture trials.",
          type: "unstyled",
          inline_style_ranges: [
            { offset: 5, length: 11, style: "bold" },
            { offset: 17, length: 5, style: "italic" },
          ],
          entity_ranges: [{ key: 0, offset: 27, length: 14 }],
        },
        {
          text: "First takeaway",
          type: "unordered-list-item",
          inline_style_ranges: [{ offset: 0, length: 5, style: "bold" }],
        },
        {
          text: "Second takeaway",
          type: "unordered-list-item",
        },
        {
          text: hugeTail,
          type: "unstyled",
        },
      ],
      entities: [
        {
          key: "0",
          value: {
            type: "link",
            mutability: "mutable",
            data: { url: "https://zuchiangmai.com/post" },
          },
        },
      ],
    },
  });
});

test("12-slide X Article draft uploads figures concurrently without finalize body and deduplicates terminal 4xx failures across late retries", async () => {
  const root = makeRoot();
  const clock = 1_764_000_000_000;
  const media = fileSocialMedia(root, CITY);
  const slideCids = Array.from({ length: 12 }, (_, idx) => media.put(new Uint8Array([0xff, 0xd8, 0xff, idx + 1]), "image/jpeg", clock));

  let activeInits = 0;
  let maxConcurrentUploads = 0;
  let totalInitCalls = 0;
  const finalizeBodies: (string | undefined)[] = [];
  let draftMode: "forbid" | "ok" = "forbid";

  const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const fakeFetch: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.pathname === "/2/users/me") {
      return jsonResponse({ data: { id: "x-ada-12", username: "ada_zu", name: "Ada" } });
    }
    if (u.pathname === "/2/media/upload/initialize") {
      totalInitCalls += 1;
      activeInits += 1;
      if (activeInits > maxConcurrentUploads) maxConcurrentUploads = activeInits;
      await delay(25);
      activeInits -= 1;
      return jsonResponse({ data: { id: `9910${totalInitCalls}` } });
    }
    if (u.pathname.endsWith("/append")) {
      await delay(10);
      return jsonResponse({});
    }
    if (u.pathname.endsWith("/finalize")) {
      finalizeBodies.push(init?.body === undefined ? undefined : String(init.body));
      return jsonResponse({ data: { id: "done" } });
    }
    if (u.pathname === "/2/articles/draft") {
      if (draftMode === "forbid") {
        return jsonResponse(
          {
            title: "Forbidden",
            detail: "One or more parameters to your request was invalid.",
            errors: [{ message: "X Premium subscription is required to create Articles." }],
          },
          403,
        );
      }
      return jsonResponse({ data: { id: "1890000000000099999", title: "12 Slides" } }, 201);
    }
    throw new Error(`unexpected X fetch ${u.pathname}`);
  };

  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const adapter = xAdapter({
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    pollDelayMs: 0,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  });
  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter,
    creds,
    queue,
    media,
    meter: dayMeter(
      memoryQuota(() => clock),
      20,
      200,
    ),
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  await xProv.call("login", { kind: "password", handle: "ada_zu", secret: "x-user-oauth-tok" }, { asker: ADA, to: CITY });

  const blocks = slideCids.flatMap((cid, i) => [
    { kind: "image", media: { cid, mime: "image/jpeg" } },
    { kind: "paragraph", text: `Slide ${i + 1} notes.` },
  ]);

  const err1 = await xProv
    .call(
      "publish",
      {
        id: "xdraft-same-key-1",
        posts: [{ text: "Fallback preview" }],
        article: { title: "12 Slides", blocks, draftOnly: true },
      },
      { asker: ADA, to: CITY },
    )
    .catch((e: unknown) => e);

  expect(err1).toBeInstanceOf(SvcFailure);
  expect((err1 as SvcFailure).message).toContain("X Premium subscription is required");
  expect(maxConcurrentUploads).toBeGreaterThanOrEqual(3);
  expect(maxConcurrentUploads).toBeLessThanOrEqual(4);
  expect(finalizeBodies.every((b) => b === undefined)).toBe(true);
  expect(totalInitCalls).toBe(12);

  const err2 = await xProv
    .call(
      "publish",
      {
        id: "xdraft-same-key-1",
        posts: [{ text: "Fallback preview" }],
        article: { title: "12 Slides", blocks, draftOnly: true },
      },
      { asker: ADA, to: CITY },
    )
    .catch((e: unknown) => e);

  expect(err2).toBeInstanceOf(SvcFailure);
  expect((err2 as SvcFailure).message).toContain("X Premium subscription is required");
  expect(totalInitCalls).toBe(12);

  draftMode = "ok";
  const okOut = await xProv.call(
    "publish",
    {
      id: "xdraft-fresh-key-2",
      posts: [{ text: "Fallback preview" }],
      article: { title: "12 Slides", blocks, draftOnly: true },
    },
    { asker: ADA, to: CITY },
  );
  expect(okOut.items).toEqual([{ id: "1890000000000099999", url: "https://x.com/compose/articles" }]);
  expect(totalInitCalls).toBe(24);
});

test("saveXDraft binds one remote article to each exact account, including on retry and after restart", async () => {
  const root = makeRoot();
  let clock = 1_764_000_000_000;
  const media = fileSocialMedia(root, CITY);
  const image = (n: number) => ({
    cid: media.put(new Uint8Array([0xff, 0xd8, 0xff, n]), "image/jpeg", clock),
    mime: "image/jpeg",
  });
  const first = image(1);
  const second = image(2);
  const article = {
    title: "Two diagrams",
    cover: image(3),
    blocks: [
      { kind: "image", media: first },
      { kind: "heading", text: "Section A" },
      { kind: "image", media: second, caption: "A second diagram" },
      { kind: "image", media: first, caption: "A detail" },
      { kind: "paragraph", text: "A complete ending." },
    ],
  };
  const bodies: unknown[] = [];
  const unexpected: string[] = [];
  let mediaCount = 0;
  let mode: "ready" | "wrong" | "timeout" | "partial" | "processing" | "missing" | "rejected" = "ready";
  const fetcher: typeof fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/2/users/me") {
      const id = new Headers(init?.headers).get("Authorization")?.split(" ")[1];
      return jsonResponse({ data: { id: mode === "wrong" ? "911" : id } });
    }
    if (path === "/2/media/upload/initialize") {
      return jsonResponse({ data: { id: String(++mediaCount), expires_after_secs: 60 } });
    }
    if (path.endsWith("/append")) return jsonResponse({});
    if (path.endsWith("/finalize") || path === "/2/media/upload") {
      const pending = mode === "processing" && (path.includes("/1/") || path === "/2/media/upload");
      return jsonResponse({ data: { processing_info: { state: pending ? "pending" : "succeeded" } } });
    }
    if (path === "/2/articles/draft") {
      bodies.push(JSON.parse(String(init?.body)));
      if (mode === "timeout") throw new Error("lost draft response");
      if (mode === "missing") return jsonResponse({ data: {} });
      if (mode === "rejected") return jsonResponse({ detail: "Rate limited" }, 429);
      const data = { id: String(500 + bodies.length) };
      return jsonResponse(mode === "partial" ? { data, errors: [{ detail: "Rejected cover" }] } : { data });
    }
    unexpected.push(path);
    throw new Error("Unexpected write");
  };
  const creds = fileAccountCreds(root, CITY);
  for (const id of ["110", "220", "330"]) {
    creds.write("x", ADA, { account: { id, handle: `reader${id}`, name: "Reader" }, token: id, at: clock, broken: false });
  }
  const create = () =>
    socialPlatformProvider({
      city: CITY,
      description: descriptions.x,
      adapter: xAdapter({
        fetcher,
        timeoutMs: 5_000,
        pollDelayMs: 0,
        publicOrigin: "https://example.org",
        readBlob: (cid) => media.read(cid),
        pending: new PendingAuthTable(() => clock),
        now: () => clock,
        bskyDefaultPds: "https://bsky.social",
        farcasterHub: "https://api.neynar.com",
      }),
      creds,
      queue: fileQueueStore(root, CITY),
      media,
      idempotency: fileSocialIdempotencyStore(root, CITY),
      meter: dayMeter(
        memoryQuota(() => clock),
        20,
        200,
      ),
      running: new Running(4),
      is: (asker) => asker === ADA,
      who: "resident",
      now: () => clock,
    });
  const ctx = { asker: ADA, to: CITY };
  const args = { account: "110", id: "run:1", article };
  const provider = create();
  const send = () => provider.call("savedraft", args, ctx);
  await expect(provider.call("savedraft", { ...args, account: "" }, ctx)).rejects.toThrow();
  await expect(provider.call("savedraft", { ...args, account: "404" }, ctx)).rejects.toThrow();
  await expect(provider.call("savedraft", { ...args, owner: "delegated", holder: OUTSIDER }, ctx)).rejects.toThrow();
  await expect(provider.call("savedraft", { ...args, article: { ...article, blocks: [{ kind: "image" }] } }, ctx)).rejects.toThrow();
  mode = "wrong";
  await expect(send()).rejects.toThrow(/account/i);
  expect(mediaCount).toBe(0);
  mode = "processing";
  await expect(send()).rejects.toThrow(/processing/i);
  expect(bodies).toHaveLength(0);
  mode = "ready";
  const recovered = create();
  const one = await Promise.all([recovered.call("savedraft", args, ctx), recovered.call("savedraft", args, ctx)]);
  expect(one[0]).toEqual({ items: [{ id: "501", url: "https://x.com/compose/articles/edit/501" }] });
  expect(one[1]).toEqual(one[0]);
  expect(bodies).toHaveLength(1);
  expect(mediaCount).toBe(3);
  expect(bodies[0]).toMatchObject({
    content_state: {
      blocks: [{ type: "atomic" }, { type: "header-two" }, { type: "atomic" }, { type: "atomic" }, { text: "A complete ending." }],
      entities: [
        { value: { data: { media_items: [{ media_id: "1" }] } } },
        { value: { data: { media_items: [{ media_id: "2" }], caption: "A second diagram" } } },
        { value: { data: { media_items: [{ media_id: "1" }], caption: "A detail" } } },
      ],
    },
    cover_media: { media_id: "3" },
  });
  await expect(create().call("savedraft", { ...args, article: { ...article, title: "Revised" } }, ctx)).rejects.toThrow();
  for (const account of ["220", "330"]) {
    await create().call("savedraft", { ...args, account, article: { ...article, draftOnly: false } }, ctx);
  }
  expect(bodies).toHaveLength(3);
  expect(mediaCount).toBe(9);
  for (const state of ["partial", "missing", "timeout"] as const) {
    mode = state;
    const attempt = { ...args, id: state };
    await expect(create().call("savedraft", attempt, ctx)).rejects.toThrow();
    mode = "ready";
    clock += 40 * 24 * 3600000;
    await expect(create().call("savedraft", attempt, ctx)).rejects.toThrow(/check/i);
  }
  expect(await create().call("savedraft", args, ctx)).toEqual(one[0]);
  expect(bodies).toHaveLength(6);
  const rejected = { ...args, id: "rejected" };
  mode = "rejected";
  await expect(create().call("savedraft", rejected, ctx)).rejects.toThrow();
  const uploaded = mediaCount;
  await expect(create().call("savedraft", rejected, ctx)).rejects.toThrow();
  expect(mediaCount).toBe(uploaded);
  clock += 61000;
  mode = "ready";
  await expect(create().call("savedraft", rejected, ctx)).resolves.toMatchObject({ items: [{ id: "509" }] });
  expect(mediaCount).toBe(uploaded + 3);
  const legacyReply = { ...args, posts: [{ text: "Preview" }], article: { ...article, draftOnly: true }, replyToId: "999" };
  await expect(provider.call("publish", legacyReply, ctx)).rejects.toThrow(/draft/i);
  expect(unexpected).toEqual([]);
});

test("a delayed media completion cannot replace the remote draft ID saved by another provider", async () => {
  const root = makeRoot();
  const draft = () => fileSocialIdempotencyStore(root, CITY).saveXDraft;
  const article = { title: "Original", blocks: [{ kind: "paragraph" as const, text: "Hello." }] };
  let creates = 0;
  const save = () => String(++creates);
  const delayed = draft()("110", "same-source", article, async (progress) => {
    const first = await draft()("110", "same-source", article, async (other) => {
      other.submit();
      return save();
    });
    expect(first).toBe("1");
    progress.remember("cid", { mediaId: "3", mediaCategory: "tweet_image", expiresAt: Date.now() + 1000 });
    progress.submit();
    return save();
  });
  await expect(delayed).rejects.toThrow(/check/i);
  await expect(draft()("110", "same-source", article, async () => save())).resolves.toBe("1");
  expect(creates).toBe(1);
});

test("X Article API live publish preserves cover, H2/H3 headings, lists, links, and bold/italic emphasis, protects scheduled media, and refuses publish errors", async () => {
  const root = makeRoot();
  const clock = 1_764_100_000_000;
  const media = fileSocialMedia(root, CITY);
  const coverCid = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0xaa]), "image/jpeg", clock);
  const figCid = media.put(new Uint8Array([0xff, 0xd8, 0xff, 0xbb]), "image/png", clock);
  let uploadSeq = 0;
  let publishErrorsOnly = false;
  const draftBodies: Record<string, unknown>[] = [];
  const publishedPaths: string[] = [];

  const fakeFetch: typeof fetch = async (input, init) => {
    const u = new URL(String(input));
    if (u.pathname === "/2/users/me") {
      return jsonResponse({ data: { id: "x-art-1", username: "zcm_art", name: "ZCM Art" } });
    }
    if (u.pathname === "/2/media/upload/initialize") {
      uploadSeq += 1;
      return jsonResponse({ data: { id: `77000${uploadSeq}` } });
    }
    if (u.pathname.endsWith("/append")) return jsonResponse({});
    if (u.pathname.endsWith("/finalize")) return jsonResponse({ data: { id: "done" } });
    if (u.pathname === "/2/articles/draft") {
      draftBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return jsonResponse({ data: { id: `289000000000000000${draftBodies.length}` } }, 201);
    }
    if (/^\/2\/articles\/[0-9]+\/publish$/.test(u.pathname)) {
      publishedPaths.push(u.pathname);
      if (publishErrorsOnly) {
        return jsonResponse({ errors: [{ message: "Article publish denied" }] });
      }
      return jsonResponse({ data: { post_id: `291900000000000000${publishedPaths.length}` } });
    }
    throw new Error(`unexpected X fetch ${u.pathname}`);
  };

  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const adapter = xAdapter({
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    pollDelayMs: 0,
    publicOrigin: "https://zuchiangmai.com",
    readBlob: (cid) => media.read(cid),
    pending: new PendingAuthTable(() => clock),
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  });
  const meter = dayMeter(
    memoryQuota(() => clock),
    20,
    200,
  );
  const xProv = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter,
    creds,
    queue,
    media,
    meter,
    running: new Running(4),
    is: (asker) => asker === ADA,
    who: "resident",
    now: () => clock,
  });

  await xProv.call("login", { kind: "password", handle: "zcm_art", secret: "x-tok" }, { asker: ADA, to: CITY });

  const articlePayload = {
    title: "Chiang Mai Field Notes",
    lead: "Empirical summary",
    cover: { cid: coverCid, mime: "image/jpeg", alt: "Hero cover" },
    blocks: [
      { kind: "heading", text: "Overview" },
      { kind: "heading", text: "Subtopic", html: "<h3>Subtopic</h3>" },
      {
        kind: "paragraph",
        text: "Bold and italic with link.",
        html: '<strong>Bold</strong> and <em>italic</em> with <a href="https://zuchiangmai.com/notes">link</a>.',
      },
      { kind: "image", media: { cid: figCid, mime: "image/png" }, caption: "Figure 1" },
      { kind: "quote", text: "Verify before shipping." },
      { kind: "paragraph", text: "1. First\n2. Second", html: "<ol><li>First</li><li>Second</li></ol>" },
    ],
  };

  const live = await xProv.call(
    "publish",
    {
      posts: [{ text: "Chiang Mai Field Notes" }],
      article: articlePayload,
    },
    { asker: ADA, to: CITY },
  );
  expect(live.items).toEqual([{ id: "2919000000000000001", url: "https://x.com/zcm_art/status/2919000000000000001" }]);
  expect(publishedPaths).toEqual(["/2/articles/2890000000000000001/publish"]);
  expect(draftBodies[0]).toEqual({
    title: "Chiang Mai Field Notes",
    cover_media: { media_category: "tweet_image", media_id: "770001" },
    content_state: {
      blocks: [
        {
          text: "Empirical summary",
          type: "unstyled",
          inline_style_ranges: [{ offset: 0, length: "Empirical summary".length, style: "italic" }],
        },
        { text: "Overview", type: "header-two" },
        { text: "Subtopic", type: "header-three" },
        {
          text: "Bold and italic with link.",
          type: "unstyled",
          inline_style_ranges: [
            { offset: 0, length: 4, style: "bold" },
            { offset: 9, length: 6, style: "italic" },
          ],
          entity_ranges: [{ key: 0, offset: 21, length: 4 }],
        },
        { text: " ", type: "atomic", entity_ranges: [{ key: 1, offset: 0, length: 1 }] },
        { text: "Verify before shipping.", type: "blockquote" },
        { text: "First", type: "ordered-list-item" },
        { text: "Second", type: "ordered-list-item" },
      ],
      entities: [
        {
          key: "0",
          value: { type: "link", mutability: "mutable", data: { url: "https://zuchiangmai.com/notes" } },
        },
        {
          key: "1",
          value: {
            type: "image",
            mutability: "immutable",
            data: {
              media_items: [{ media_category: "tweet_image", media_id: "770002" }],
              caption: "Figure 1",
            },
          },
        },
      ],
    },
  });

  await xProv.call(
    "schedule",
    {
      id: "sched-cover-keep",
      runAt: clock + 120_000,
      posts: [{ text: "Scheduled preview without media" }],
      article: articlePayload,
    },
    { asker: ADA, to: CITY },
  );
  const refs = queue.referencedMedia();
  expect(refs.has(coverCid)).toBe(true);
  expect(refs.has(figCid)).toBe(true);
  media.sweep(refs, clock + 7_200_000);
  expect(media.read(coverCid)).toBeDefined();
  expect(media.read(figCid)).toBeDefined();

  publishErrorsOnly = true;
  await expect(
    xProv.call(
      "publish",
      {
        posts: [{ text: "Should not silently succeed" }],
        article: articlePayload,
      },
      { asker: ADA, to: CITY },
    ),
  ).rejects.toThrow("Article publish denied");
});

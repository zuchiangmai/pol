import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SocialGrant } from "@pol/contract/svc/social";
import { Storage, SvcRegistry, staticKeys } from "@pol/host";
import CitiesService from "@pol/host/cities";
import QuotaService from "@pol/host/quota";
import { memoryQuota, Running, SvcFailure, type Who } from "@pol/svc-kit";
import {
  bodyCid,
  claimCode,
  createGenesis,
  encode,
  INVITE_TYPE,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  secretKeySigner,
  sha256,
  signRecord,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import {
  type AdapterEnv,
  apply as applySocial,
  bskyAdapter,
  descriptions,
  fileAccountCreds,
  fileQueueStore,
  fileSocialAuditLog,
  grantKey,
  PendingAuthTable,
  SOCIAL_GRANT_TYPE,
  type SocialAuditEntry,
  Config as SocialConfig,
  socialPlatformProvider,
  startSocialScheduler,
} from "../src/social.ts";
import { dayMeter } from "./meter.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-social-delegated-"));
  dirs.push(dir);
  return dir;
}

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const CAROL = "did:zu:carol";
const T0 = 1_764_000_000_000;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fakeBluesky() {
  const state = {
    posts: 0,
    deleted: [] as string[],
    repliesSent: [] as string[],
    authTokens: [] as string[],
    refreshNext: false,
  };
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const auth = new Headers(init?.headers).get("authorization") ?? "";
    if (url.endsWith("/xrpc/com.atproto.server.createSession")) {
      const handle = String((JSON.parse(String(init?.body)) as { identifier: string }).identifier);
      const short = handle.split(".")[0];
      return jsonResponse({ accessJwt: `jwt-${short}`, refreshJwt: `ref-${short}`, did: `did:plc:${short}`, handle });
    }
    if (url.includes("/xrpc/app.bsky.actor.getProfile")) return jsonResponse({ displayName: "Official" });
    if (url.endsWith("/xrpc/com.atproto.server.refreshSession")) {
      return jsonResponse({ accessJwt: "jwt-refreshed", refreshJwt: "ref-next" });
    }
    if (url.endsWith("/xrpc/com.atproto.repo.createRecord")) {
      if (state.refreshNext && auth === "Bearer jwt-longevity") {
        state.refreshNext = false;
        return jsonResponse({ error: "ExpiredToken" }, 401);
      }
      state.authTokens.push(auth);
      state.posts += 1;
      const body = JSON.parse(String(init?.body)) as { repo: string; record?: { text?: string; reply?: unknown } };
      if (body.record?.reply) state.repliesSent.push(body.record.text ?? "");
      return jsonResponse({ uri: `at://${body.repo}/app.bsky.feed.post/rk${state.posts}`, cid: `bafy${state.posts}` });
    }
    if (url.endsWith("/xrpc/com.atproto.repo.deleteRecord")) {
      state.authTokens.push(auth);
      const body = JSON.parse(String(init?.body)) as { repo: string; rkey: string };
      state.deleted.push(`at://${body.repo}/app.bsky.feed.post/${body.rkey}`);
      return jsonResponse({});
    }
    if (url.includes("/xrpc/app.bsky.notification.listNotifications")) {
      return jsonResponse({
        notifications: [
          {
            reason: "reply",
            uri: "at://did:plc:fan/app.bsky.feed.post/r1",
            cid: "cid-r1",
            indexedAt: "2026-11-25T00:05:00Z",
            author: { did: "did:plc:fan", handle: "fan.bsky.social", displayName: "Fan" },
            record: {
              text: "Nice post!",
              createdAt: "2026-11-25T00:05:00Z",
              reply: { root: { uri: "at://did:plc:longevity/app.bsky.feed.post/p1" } },
            },
          },
        ],
      });
    }
    return jsonResponse({}, 404);
  };
  return { state, fetcher };
}

function setup() {
  const root = makeRoot();
  const net = fakeBluesky();
  const clock = { t: T0 };
  const roles = new Map<string, Set<Who>>([
    [ADA, new Set(["resident", "coordinator"])],
    [BOB, new Set(["resident"])],
    [CAROL, new Set(["resident"])],
  ]);
  const is = (asker: string | undefined, who: Who): boolean => {
    if (!asker) return false;
    if (who === "anyone") return true;
    return roles.get(asker)?.has(who) ?? false;
  };
  let grants: SocialGrant[] = [];
  const audits: SocialAuditEntry[] = [];
  const auditLog = fileSocialAuditLog(root, CITY);
  const env: AdapterEnv = {
    fetcher: net.fetcher,
    timeoutMs: 5_000,
    publicOrigin: "https://polis.exe.xyz",
    readBlob: () => undefined,
    pending: new PendingAuthTable(),
    now: () => clock.t,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);
  const adapter = bskyAdapter(env);
  const allowance = memoryQuota(() => clock.t);
  const bsky = socialPlatformProvider({
    city: CITY,
    description: descriptions.bsky,
    adapter,
    creds,
    queue,
    meter: dayMeter(allowance, 2, 20),
    running: new Running(4),
    is,
    who: "resident",
    cityWho: "coordinator",
    now: () => clock.t,
    readGrants: () => grants,
    onAudit: (entry) => {
      audits.push(entry);
      auditLog.append(entry);
    },
  });

  const as = (asker: string) => ({ asker, to: CITY });
  const login = (asker: string, handle: string, owner?: "me" | "city") =>
    bsky.call("login", { kind: "password", handle, secret: "app-pw", ...(owner ? { owner } : {}) }, as(asker));
  const setGrants = (next: SocialGrant[]) => {
    grants = next;
  };
  return { root, net, clock, roles, is, creds, queue, adapter, allowance, bsky, audits, auditLog, as, login, setGrants };
}

test("delegated member sees grant in state, publishes using holder token with audit log, and preserves holder quota", async () => {
  const s = setup();
  await s.login(ADA, "longevity.bsky.social");
  s.setGrants([
    {
      platform: "bsky",
      holder: ADA,
      account: "did:plc:longevity",
      handle: "longevity.bsky.social",
      shared: true,
      members: [BOB],
      roles: [],
    },
  ]);

  const adaState = (await s.bsky.call("state", {}, s.as(ADA))) as { accounts: unknown[] };
  expect(adaState.accounts).toEqual([
    { id: "did:plc:longevity", handle: "longevity.bsky.social", name: "Official", owner: "me", broken: false },
  ]);

  const bobState = (await s.bsky.call("state", {}, s.as(BOB))) as { on: boolean; accounts: unknown[] };
  expect(bobState).toMatchObject({
    on: false,
    accounts: [
      {
        id: "did:plc:longevity",
        handle: "longevity.bsky.social",
        name: "Official",
        owner: "delegated",
        holder: ADA,
        broken: false,
      },
    ],
  });

  const carolState = (await s.bsky.call("state", {}, s.as(CAROL))) as { accounts: unknown[] };
  expect(carolState.accounts).toEqual([]);

  s.net.state.refreshNext = true;
  const pub = (await s.bsky.call(
    "publish",
    {
      posts: [{ text: "gm from longevity" }],
      owner: "delegated",
      holder: ADA,
      account: "did:plc:longevity",
    },
    s.as(BOB),
  )) as { items: { id: string }[] };
  expect(pub.items).toHaveLength(1);
  expect(s.net.state.authTokens.at(-1)).toBe("Bearer jwt-refreshed");
  expect(s.creds.read("bsky", ADA, "did:plc:longevity")?.token).toBe("jwt-refreshed");

  expect(s.audits).toHaveLength(1);
  const publishedId = pub.items[0]?.id ?? "";
  expect(s.audits[0]).toMatchObject({
    city: CITY,
    platform: "bsky",
    action: "publish",
    by: BOB,
    holder: ADA,
    account: "did:plc:longevity",
    handle: "longevity.bsky.social",
    postIds: [publishedId],
  });
  expect(s.auditLog.read()).toEqual(s.audits);
  const mode = statSync(join(s.root, "social", "did_zu_city", "audit.jsonl")).mode & 0o777;
  expect(mode).toBe(0o600);

  const replies = (await s.bsky.call("replies", { owner: "delegated", holder: ADA, account: "did:plc:longevity" }, s.as(BOB))) as {
    items: { id: string; text: string }[];
  };
  expect(replies.items).toHaveLength(1);
  const replyTargetId = replies.items[0]?.id ?? "";
  await s.bsky.call(
    "reply",
    {
      owner: "delegated",
      holder: ADA,
      account: "did:plc:longevity",
      postId: "at://did:plc:longevity/app.bsky.feed.post/p1",
      replyToId: replyTargetId,
      text: "thanks!",
    },
    s.as(BOB),
  );
  await s.bsky.call("remove", { owner: "delegated", holder: ADA, account: "did:plc:longevity", id: publishedId }, s.as(BOB));
  expect(s.audits.map((a) => a.action)).toEqual(["publish", "replies", "reply", "remove"]);

  await expect(s.bsky.call("publish", { posts: [{ text: "bob2" }] }, s.as(ADA))).resolves.toMatchObject({ items: [expect.any(Object)] });
  await expect(s.bsky.call("publish", { posts: [{ text: "bob3" }] }, s.as(ADA))).resolves.toMatchObject({ items: [expect.any(Object)] });
});

test("fail closed on unauthorized callers, non-holder management, unshared/empty grants, and mismatched holder", async () => {
  const s = setup();
  await s.login(ADA, "longevity.bsky.social");
  s.setGrants([
    {
      platform: "bsky",
      holder: ADA,
      account: "did:plc:longevity",
      shared: true,
      members: [BOB],
      roles: [],
    },
  ]);

  for (const call of ["publish", "schedule", "replies", "reply", "remove"] as const) {
    const input =
      call === "publish"
        ? { posts: [{ text: "x" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" }
        : call === "schedule"
          ? { id: "j1", runAt: T0 + 10_000, posts: [{ text: "x" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" }
          : call === "reply"
            ? { replyToId: "at://r/c/1", text: "hi", owner: "delegated", holder: ADA, account: "did:plc:longevity" }
            : call === "remove"
              ? { id: "at://did:plc:longevity/app.bsky.feed.post/1", owner: "delegated", holder: ADA, account: "did:plc:longevity" }
              : { owner: "delegated", holder: ADA, account: "did:plc:longevity" };
    await expect(s.bsky.call(call, input, s.as(CAROL))).rejects.toThrow(SvcFailure);
    await expect(s.bsky.call(call, input, s.as(CAROL))).rejects.toMatchObject({ word: "deny" });
  }

  await expect(s.bsky.call("auth", { owner: "delegated" }, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  await expect(
    s.bsky.call("login", { kind: "password", handle: "x.bsky.social", secret: "p", owner: "delegated" }, s.as(BOB)),
  ).rejects.toMatchObject({
    word: "deny",
  });
  await expect(s.bsky.call("logout", { owner: "delegated", account: "did:plc:longevity" }, s.as(BOB))).rejects.toMatchObject({
    word: "deny",
  });
  await expect(
    s.bsky.call("publish", { posts: [{ text: "x" }], owner: "me", holder: ADA, account: "did:plc:longevity" }, s.as(BOB)),
  ).rejects.toMatchObject({ word: "deny" });

  s.setGrants([{ platform: "bsky", holder: ADA, account: "did:plc:longevity", shared: false, members: [BOB], roles: ["curator"] }]);
  expect(((await s.bsky.call("state", {}, s.as(BOB))) as { accounts: unknown[] }).accounts).toEqual([]);
  await expect(
    s.bsky.call("publish", { posts: [{ text: "x" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" }, s.as(BOB)),
  ).rejects.toMatchObject({ word: "deny" });

  s.setGrants([{ platform: "bsky", holder: ADA, account: "did:plc:longevity", shared: true, members: [], roles: [] }]);
  expect(((await s.bsky.call("state", {}, s.as(BOB))) as { accounts: unknown[] }).accounts).toEqual([]);
  await expect(
    s.bsky.call("publish", { posts: [{ text: "x" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" }, s.as(BOB)),
  ).rejects.toMatchObject({ word: "deny" });
});

test("role-based delegation tracks active role and revokes both RPC and scheduled jobs", async () => {
  const s = setup();
  await s.login(ADA, "longevity.bsky.social");
  s.setGrants([{ platform: "bsky", holder: ADA, account: "did:plc:longevity", shared: true, members: [], roles: ["curator"] }]);

  await expect(
    s.bsky.call("publish", { posts: [{ text: "nope" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" }, s.as(CAROL)),
  ).rejects.toMatchObject({ word: "deny" });

  s.roles.get(CAROL)?.add("curator");
  const carolState = (await s.bsky.call("state", {}, s.as(CAROL))) as { accounts: unknown[] };
  expect(carolState.accounts).toHaveLength(1);

  await s.bsky.call(
    "schedule",
    {
      id: "sched-1",
      runAt: T0 + 5_000,
      posts: [{ text: "later" }],
      owner: "delegated",
      holder: ADA,
      account: "did:plc:longevity",
    },
    s.as(CAROL),
  );
  const listed = (await s.bsky.call("queue", {}, s.as(CAROL))) as { jobs: { owner: string; holder?: string; account?: string }[] };
  expect(listed.jobs).toEqual([
    expect.objectContaining({ id: "sched-1", owner: "delegated", holder: ADA, account: "did:plc:longevity", status: "queued" }),
  ]);

  let currentGrants: SocialGrant[] = [
    { platform: "bsky", holder: ADA, account: "did:plc:longevity", shared: true, members: [], roles: ["curator"] },
  ];
  const scheduler = startSocialScheduler({
    city: CITY,
    queue: s.queue,
    creds: s.creds,
    adapters: { bsky: s.adapter, farcaster: s.adapter, x: s.adapter, ins: s.adapter, fb: s.adapter, threads: s.adapter },
    meters: {
      bsky: dayMeter(s.allowance, 5, 20),
      farcaster: dayMeter(s.allowance, 5, 20),
      x: dayMeter(s.allowance, 5, 20),
      ins: dayMeter(s.allowance, 5, 20),
      fb: dayMeter(s.allowance, 5, 20),
      threads: dayMeter(s.allowance, 5, 20),
    },
    mayPost: (by, holder, platform, account) => {
      if (holder === by) return true;
      return currentGrants.some(
        (g) =>
          g.platform === platform &&
          g.holder === holder &&
          g.account === account &&
          s.is(by, "curator") &&
          g.shared &&
          g.roles.includes("curator"),
      );
    },
    tickMs: 60_000,
    now: () => s.clock.t,
  });

  s.roles.get(CAROL)?.delete("curator");
  currentGrants = [];
  s.clock.t = T0 + 6_000;
  await scheduler.soon();
  scheduler.stop();

  const afterRevoke = (await s.bsky.call("queue", {}, s.as(CAROL))) as { jobs: { status: string; error?: string }[] };
  expect(afterRevoke.jobs[0]).toMatchObject({ status: "failed", error: "no longer allowed to post from this account" });
});

test("city account can be granted to non-coordinator and revoked", async () => {
  const s = setup();
  await s.login(ADA, "cityofficial.bsky.social", "city");
  s.setGrants([{ platform: "bsky", holder: CITY, account: "did:plc:cityofficial", shared: true, members: [BOB], roles: [] }]);

  const bobState = (await s.bsky.call("state", {}, s.as(BOB))) as { accounts: unknown[] };
  expect(bobState.accounts).toEqual([
    { id: "did:plc:cityofficial", handle: "cityofficial.bsky.social", name: "Official", owner: "city", broken: false },
  ]);

  await expect(
    s.bsky.call("publish", { posts: [{ text: "city via bob" }], owner: "city", account: "did:plc:cityofficial" }, s.as(BOB)),
  ).resolves.toMatchObject({ items: [expect.any(Object)] });
  await expect(s.bsky.call("logout", { owner: "city", account: "did:plc:cityofficial" }, s.as(BOB))).rejects.toMatchObject({
    word: "deny",
  });

  s.setGrants([]);
  await expect(
    s.bsky.call("publish", { posts: [{ text: "city denied" }], owner: "city", account: "did:plc:cityofficial" }, s.as(BOB)),
  ).rejects.toMatchObject({ word: "deny" });
});

test("social/grant naming did:seat:<cid> authorizes claimer to view and publish after seat/claim", async () => {
  const root = makeRoot();
  const net = fakeBluesky();
  const citySecret = randomSecretKey();
  const citySigner = secretKeySigner(citySecret);
  const rotSecret = randomRotationSecret("p256");
  const { did: cityDid } = await createGenesis({
    rotation: rotationKey("p256", rotSecret),
    zuKeys: [citySigner.pub],
  });
  const keyFile = join(root, "city.json");
  writeFileSync(
    keyFile,
    JSON.stringify({ did: cityDid, secret: toHex(citySecret), rotation: { curve: "p256", secret: toHex(rotSecret) } }),
  );

  const adaSigner = secretKeySigner(randomSecretKey());
  const bobSigner = secretKeySigner(randomSecretKey());
  staticKeys({ [cityDid]: [citySigner.pub], [ADA]: [adaSigner.pub], [BOB]: [bobSigner.pub] });

  class Records extends Service {
    readonly storage: Storage;
    constructor(ctx: Context) {
      super(ctx, "records");
      this.storage = new Storage(root);
    }
  }
  class HttpStub extends Service {
    readonly origins: readonly string[] = [];
    readonly port = 4100;
    constructor(ctx: Context) {
      super(ctx, "http");
    }
    mount() {}
  }

  const ctx = new Context();
  await ctx.use(Records);
  await ctx.use(HttpStub);
  await ctx.use(SvcRegistry);
  await ctx.use(CitiesService, { keyFile });
  await ctx.use(QuotaService);

  const storage = ctx.get("records")?.storage as Storage;
  const nowMs = Date.now();
  const put = async (
    by: string,
    signer: ReturnType<typeof secretKeySigner>,
    type: string,
    key: string,
    body: ValueMap,
    prev: ReturnType<typeof recordCid>[] = [],
    at = nowMs,
  ) => {
    const header = await signRecord({ by, to: cityDid, type, key, at, prev, body: bodyCid(body) }, signer);
    const cid = recordCid(header);
    const store = storage.person(by);
    store.putBody(bodyCid(body), encode(body));
    store.put(cid, encode(header), header);
    return cid;
  };

  vi.stubGlobal("fetch", net.fetcher);
  try {
    const joinAda = await put(ADA, adaSigner, ROLE_TYPE, "r1", { who: ADA, kind: "resident", ok: true }, [], nowMs - 5_000);
    const admitAda = await put(cityDid, citySigner, ROLE_TYPE, "r2", { who: ADA, kind: "resident", ok: true }, [joinAda], nowMs - 4_000);
    await put(cityDid, citySigner, ROLE_TYPE, "r3", { who: ADA, kind: "coordinator", ok: true }, [admitAda], nowMs - 3_000);

    const secret = utf8("social-seat-secret-token-1234567");
    const inviteCid = await put(
      ADA,
      adaSigner,
      INVITE_TYPE,
      seatInviteKey("bob-social"),
      { hash: sha256(secret), seat: seatLock(secret), until: nowMs + 86_400_000 },
      [],
      nowMs - 2_000,
    );
    const standIn = seatDid(inviteCid.toString());

    const creds = fileAccountCreds(root, cityDid);
    creds.write("bsky", ADA, {
      account: { id: "did:plc:longevity", handle: "longevity.bsky.social", name: "Official" },
      token: "jwt-longevity",
      refreshToken: "ref-longevity",
      at: nowMs,
      broken: false,
    });

    await put(
      ADA,
      adaSigner,
      SOCIAL_GRANT_TYPE,
      grantKey("bsky", ADA, "did:plc:longevity"),
      {
        platform: "bsky",
        holder: ADA,
        account: "did:plc:longevity",
        handle: "longevity.bsky.social",
        shared: true,
        members: [standIn],
        roles: [],
      },
      [],
      nowMs - 1_000,
    );

    const cfgRes = SocialConfig["~standard"].validate({});
    if (cfgRes instanceof Promise || "issues" in cfgRes) throw new Error("invalid social config");
    applySocial(ctx, cfgRes.value);
    const svc = ctx.get("svc")?.services;
    const bsky = svc?.get(cityDid, "bsky");
    expect(bsky).toBeDefined();

    await expect(
      bsky?.call(
        "publish",
        { posts: [{ text: "before claim" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" },
        { asker: BOB, to: cityDid },
      ),
    ).rejects.toMatchObject({ word: "deny" });

    await put(BOB, bobSigner, SEAT_CLAIM_TYPE, inviteCid.toString(), { code: claimCode(secret) }, [], nowMs - 500);

    const bobState = (await bsky?.call("state", {}, { asker: BOB, to: cityDid })) as { accounts: unknown[] };
    expect(bobState.accounts).toEqual([
      {
        id: "did:plc:longevity",
        handle: "longevity.bsky.social",
        name: "Official",
        owner: "delegated",
        holder: ADA,
        broken: false,
      },
    ]);

    const pub = (await bsky?.call(
      "publish",
      { posts: [{ text: "after claim" }], owner: "delegated", holder: ADA, account: "did:plc:longevity" },
      { asker: BOB, to: cityDid },
    )) as { items: unknown[] };
    expect(pub.items).toHaveLength(1);
  } finally {
    vi.unstubAllGlobals();
    storage.close();
    await ctx.fiber.dispose();
  }
});

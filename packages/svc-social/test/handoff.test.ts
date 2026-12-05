import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { descriptions } from "@pol/contract/svc/social";
import { memoryQuota, Running } from "@pol/svc-kit";
import { afterEach, expect, test } from "vitest";
import {
  type AdapterEnv,
  bskyAdapter,
  fileAccountCreds,
  fileQueueStore,
  handleSocialHandoff,
  oauthReturn,
  PendingAuthTable,
  SOCIAL_HANDOFF_RETURN,
  socialConnectPath,
  socialPlatformProvider,
  xAdapter,
} from "../src/social.ts";
import { dayMeter } from "./meter.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const RESIDENT = "did:zu:resident";
const ORIGIN = "https://zuchiangmai.com";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function tempDir(): string {
  const d = mkdtempSync(join(tmpdir(), "pol-handoff-"));
  dirs.push(d);
  return d;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

test("coordinator generates a one-time X Connect Link, link previews do not burn it, and non-coordinator owner binds city account", async () => {
  const root = tempDir();
  let clock = 1_000;
  const pending = new PendingAuthTable(() => clock, join(root, "pending.json"));
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);

  const fakeFetch: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname === "/2/oauth2/token") {
      return jsonRes({ access_token: "x-org-access", refresh_token: "x-org-refresh", expires_in: 7200 });
    }
    if (u.pathname === "/2/users/me") {
      return jsonRes({ data: { id: "x-999", username: "zuchiangmai", name: "ZuChiangMai Official" } });
    }
    return jsonRes({}, 404);
  };

  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: ORIGIN,
    readBlob: () => undefined,
    pending,
    now: () => clock,
    xClientId: "x-cid",
    xClientSecret: "x-sec",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const x = xAdapter(env);
  const bsky = bskyAdapter(env);

  const prov = socialPlatformProvider({
    city: CITY,
    description: descriptions.x,
    adapter: x,
    creds,
    queue,
    meter: dayMeter(
      memoryQuota(() => clock),
      10,
      100,
    ),
    running: new Running(4),
    is: (asker, who) => (who === "coordinator" ? asker === COORD : asker === COORD || asker === RESIDENT),
    who: "resident",
    now: () => clock,
  });

  await expect(prov.call("auth", { owner: "city", returnTo: SOCIAL_HANDOFF_RETURN }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({
    word: "deny",
  });

  const started = await prov.call("auth", { owner: "city", returnTo: SOCIAL_HANDOFF_RETURN }, { asker: COORD, to: CITY });
  expect(started.kind).toBe("oauth");
  const state = String(started.state ?? "");
  expect(state.length).toBeGreaterThan(10);

  const path = socialConnectPath("x", state);
  expect(path).toBe(`/.well-known/pol-social/connect/x/${encodeURIComponent(state)}`);
  const rest = path.slice("/.well-known/pol-social/".length);

  const deps = {
    city: CITY,
    pending,
    completeForm: async () => {},
    log: () => {},
  };

  clock += 15 * 60_000;
  const preview1 = await handleSocialHandoff(new Request(`${ORIGIN}${path}`, { method: "GET" }), rest, deps);
  const preview2 = await handleSocialHandoff(new Request(`${ORIGIN}${path}`, { method: "GET" }), rest, deps);
  expect(preview1?.status).toBe(200);
  expect(preview2?.status).toBe(200);
  const html = await preview2?.text();
  expect(html).toContain("https://x.com/i/oauth2/authorize?");

  const redirectTo = await oauthReturn(
    { platform: "x", code: "oauth-code-1", state, error: "" },
    {
      origin: ORIGIN,
      pending,
      async complete(_p, by, code, st) {
        const saved = await x.completeLogin(by, { kind: "oauth", code, state: st });
        creds.write("x", by, saved);
      },
      log: () => {},
    },
  );
  expect(redirectTo).toBe(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?connected=x`);

  const doneRes = await handleSocialHandoff(new Request(redirectTo, { method: "GET" }), "handoff", deps);
  expect(doneRes?.status).toBe(200);
  expect(await doneRes?.text()).toContain("X");

  const reused = await handleSocialHandoff(new Request(`${ORIGIN}${path}`, { method: "GET" }), rest, deps);
  expect(reused?.status).toBe(410);

  const coordState = await prov.call("state", {}, { asker: COORD, to: CITY });
  expect(coordState.accounts).toEqual([
    {
      id: "x-999",
      handle: "zuchiangmai",
      name: "ZuChiangMai Official",
      owner: "city",
      broken: false,
    },
  ]);

  const personalAuth = await prov.call("auth", { returnTo: "/post" }, { asker: RESIDENT, to: CITY });
  const personalPath = socialConnectPath("x", String(personalAuth.state));
  const personalTry = await handleSocialHandoff(
    new Request(`${ORIGIN}${personalPath}`, { method: "GET" }),
    personalPath.slice("/.well-known/pol-social/".length),
    deps,
  );
  expect(personalTry?.status).toBe(410);
  expect(bsky.platform).toBe("bsky");
});

test("Bluesky one-time Connect Link accepts form POST once and binds under city holder", async () => {
  const root = tempDir();
  const clock = 1_000;
  const pending = new PendingAuthTable(() => clock, join(root, "pending.json"));
  const creds = fileAccountCreds(root, CITY);
  const queue = fileQueueStore(root, CITY);

  const fakeFetch: typeof fetch = async (input) => {
    const u = new URL(String(input));
    if (u.pathname === "/xrpc/com.atproto.server.createSession") {
      return jsonRes({ accessJwt: "bsky-jwt", refreshJwt: "bsky-ref", did: "did:plc:zuchiangmai", handle: "zuchiangmai.bsky.social" });
    }
    if (u.pathname === "/xrpc/app.bsky.actor.getProfile") {
      return jsonRes({ displayName: "ZuChiangMai" });
    }
    return jsonRes({}, 404);
  };

  const env: AdapterEnv = {
    fetcher: fakeFetch,
    timeoutMs: 5_000,
    publicOrigin: ORIGIN,
    readBlob: () => undefined,
    pending,
    now: () => clock,
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const bsky = bskyAdapter(env);
  const prov = socialPlatformProvider({
    city: CITY,
    description: descriptions.bsky,
    adapter: bsky,
    creds,
    queue,
    meter: dayMeter(
      memoryQuota(() => clock),
      10,
      100,
    ),
    running: new Running(4),
    is: (asker, who) => (who === "coordinator" ? asker === COORD : true),
    who: "resident",
    now: () => clock,
  });

  const started = await prov.call("auth", { owner: "city", returnTo: SOCIAL_HANDOFF_RETURN }, { asker: COORD, to: CITY });
  const state = String(started.state ?? "");
  expect(state.length).toBeGreaterThan(10);

  const path = socialConnectPath("bsky", state);
  const rest = path.slice("/.well-known/pol-social/".length);
  const deps = {
    city: CITY,
    pending,
    async completeForm(_p: "x" | "ins" | "fb" | "bsky" | "farcaster", by: string, input: { handle: string; secret: string; pds?: string }) {
      const saved = await bsky.completeLogin(by, {
        kind: "password",
        handle: input.handle,
        secret: input.secret,
        ...(input.pds ? { pds: input.pds } : {}),
      });
      creds.write("bsky", by, saved);
    },
    log: () => {},
  };

  const formGet = await handleSocialHandoff(new Request(`${ORIGIN}${path}`, { method: "GET" }), rest, deps);
  expect(formGet?.status).toBe(200);
  expect(await formGet?.text()).toContain("<form");

  const formBody = new URLSearchParams({ handle: "zuchiangmai.bsky.social", secret: "abcd-efgh-ijkl-mnop" }).toString();
  const postRes = await handleSocialHandoff(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: formBody,
    }),
    rest,
    deps,
  );
  expect(postRes?.status).toBe(303);
  expect(postRes?.headers.get("location")).toBe(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?connected=bsky`);

  const secondPost = await handleSocialHandoff(
    new Request(`${ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: formBody,
    }),
    rest,
    deps,
  );
  expect(secondPost?.status).toBe(303);
  expect(secondPost?.headers.get("location")).toBe(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?social_err=expired&platform=bsky`);

  const coordState = await prov.call("state", {}, { asker: COORD, to: CITY });
  expect(coordState.accounts).toEqual([
    {
      id: "did:plc:zuchiangmai",
      handle: "zuchiangmai.bsky.social",
      name: "ZuChiangMai",
      owner: "city",
      broken: false,
    },
  ]);
});

const HAN = /[\u3400-\u9fff\uf900-\ufaff]/;

test("handoff HTML negotiates Accept-Language and ?lang=, defaulting to English with zero Chinese characters", async () => {
  const root = tempDir();
  const clock = 1_000;
  const pending = new PendingAuthTable(() => clock, join(root, "pending.json"));
  pending.put("st-x", {
    platform: "x",
    by: CITY,
    verifier: "v",
    redirectUri: `${ORIGIN}/.well-known/pol-social/callback/x`,
    returnTo: SOCIAL_HANDOFF_RETURN,
    authUrl: "https://x.com/i/oauth2/authorize?state=st-x",
  });
  pending.put("st-bsky", {
    platform: "bsky",
    by: CITY,
    verifier: "",
    redirectUri: `${ORIGIN}/.well-known/pol-social/connect/bsky/st-bsky`,
    returnTo: SOCIAL_HANDOFF_RETURN,
  });
  pending.put("st-fc", {
    platform: "farcaster",
    by: CITY,
    verifier: "",
    redirectUri: `${ORIGIN}/.well-known/pol-social/connect/farcaster/st-fc`,
    returnTo: SOCIAL_HANDOFF_RETURN,
  });

  const deps = {
    city: CITY,
    pending,
    completeForm: async () => {},
    log: () => {},
  };

  const enHeaders = { "accept-language": "en-US,en;q=0.9" };
  const zhHeaders = { "accept-language": "zh-CN,zh;q=0.9,en;q=0.5" };

  const connectedDefault = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?connected=x`),
    "handoff",
    deps,
  ))!.text();
  expect(connectedDefault).toContain('<html lang="en">');
  expect(connectedDefault).toContain("Connected X");
  expect(HAN.test(connectedDefault)).toBe(false);

  const deniedEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?social_err=denied&platform=x`, { headers: enHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(deniedEn).toContain('<html lang="en">');
  expect(deniedEn).toContain("Authorization Canceled");
  expect(HAN.test(deniedEn)).toBe(false);

  const expiredEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?social_err=expired&platform=x`, { headers: enHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(expiredEn).toContain('<html lang="en">');
  expect(expiredEn).toContain("Link Expired");
  expect(HAN.test(expiredEn)).toBe(false);

  const failedEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?social_err=failed`, { headers: enHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(failedEn).toContain('<html lang="en">');
  expect(failedEn).toContain("Connection Incomplete");
  expect(HAN.test(failedEn)).toBe(false);

  const invalidEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/unknown/st`, { headers: enHeaders }),
    "connect/unknown/st",
    deps,
  ))!.text();
  expect(invalidEn).toContain('<html lang="en">');
  expect(invalidEn).toContain("Invalid Link");
  expect(HAN.test(invalidEn)).toBe(false);

  const goneEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/x/missing`, { headers: enHeaders }),
    "connect/x/missing",
    deps,
  ))!.text();
  expect(goneEn).toContain("Link Expired");
  expect(HAN.test(goneEn)).toBe(false);

  const oauthEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/x/st-x`, { headers: enHeaders }),
    "connect/x/st-x",
    deps,
  ))!.text();
  expect(oauthEn).toContain('<html lang="en">');
  expect(oauthEn).toContain("Connect X Account");
  expect(HAN.test(oauthEn)).toBe(false);

  const bskyFormEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/bsky/st-bsky`),
    "connect/bsky/st-bsky",
    deps,
  ))!.text();
  expect(bskyFormEn).toContain('<html lang="en">');
  expect(bskyFormEn).toContain("Bluesky Handle");
  expect(bskyFormEn).toContain("App Password");
  expect(bskyFormEn).toContain("PDS URL (Optional)");
  expect(bskyFormEn).toContain("Connect Account");
  expect(HAN.test(bskyFormEn)).toBe(false);

  const fcFormEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/farcaster/st-fc`, { headers: enHeaders }),
    "connect/farcaster/st-fc",
    deps,
  ))!.text();
  expect(fcFormEn).toContain('<html lang="en">');
  expect(fcFormEn).toContain("Farcaster Handle");
  expect(fcFormEn).toContain("Approved Signer UUID or Secret");
  expect(fcFormEn).toContain("FID (Optional)");
  expect(fcFormEn).toContain("Neynar API Key (Optional)");
  expect(HAN.test(fcFormEn)).toBe(false);

  const emptyPostEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/bsky/st-bsky`, {
      method: "POST",
      headers: { ...enHeaders, "content-type": "application/x-www-form-urlencoded" },
      body: "",
    }),
    "connect/bsky/st-bsky",
    deps,
  ))!.text();
  expect(emptyPostEn).toContain('<html lang="en">');
  expect(HAN.test(emptyPostEn)).toBe(false);

  const connectedZh = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?connected=x`, { headers: zhHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(connectedZh).toContain('<html lang="zh-CN">');
  expect(connectedZh).toContain("已完成 X 账号绑定");

  const bskyFormZh = await (await handleSocialHandoff(
    new Request(`${ORIGIN}/.well-known/pol-social/connect/bsky/st-bsky`, { headers: zhHeaders }),
    "connect/bsky/st-bsky",
    deps,
  ))!.text();
  expect(bskyFormZh).toContain('<html lang="zh-CN">');
  expect(bskyFormZh).toContain("应用专用密码");

  const langParamOverride = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?connected=bsky&lang=en`, { headers: zhHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(langParamOverride).toContain('<html lang="en">');
  expect(HAN.test(langParamOverride)).toBe(false);

  const noFbPageZh = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?social_err=no_fb_page&platform=fb`, { headers: zhHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(noFbPageZh).toContain("未选中 Facebook 公共主页");

  const noIgEn = await (await handleSocialHandoff(
    new Request(`${ORIGIN}${SOCIAL_HANDOFF_RETURN}?social_err=no_ig_account&platform=ins`, { headers: enHeaders }),
    "handoff",
    deps,
  ))!.text();
  expect(noIgEn).toContain("No Instagram Professional Account Selected");
  expect(HAN.test(noIgEn)).toBe(false);
});

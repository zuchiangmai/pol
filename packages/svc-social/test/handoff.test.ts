import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { descriptions } from "@pol/contract/svc/social";
import { Allowance, Running } from "@pol/svc-kit";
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
    allowance: new Allowance(86_400_000, () => clock),
    perDay: 10,
    cityPerDay: 100,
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
    allowance: new Allowance(86_400_000, () => clock),
    perDay: 10,
    cityPerDay: 100,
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

import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { descriptions as all } from "@pol/contract/svc/social";
import { cityKeys, memoryQuota, Running, type Who } from "@pol/svc-kit";
import { changeProblem, type Description } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import {
  descriptions,
  fbAdapter,
  fileAccountCreds,
  fileQueueStore,
  insAdapter,
  liveAdapterEnv,
  PendingAuthTable,
  type SocialAdapter,
  SocialAppKeys,
  type SocialPlatform,
  socialPlatformProvider,
  xAdapter,
} from "../src/social.ts";
import { dayMeter } from "./meter.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const BOB = "did:zu:bob";
const SECRETS = [
  "city-client-id",
  "city-client-secret",
  "host-client-id",
  "host-client-secret",
  "ins-app",
  "ins-secret",
  "fb-app",
  "fb-secret",
];

const noNetwork: typeof fetch = async () => {
  throw new Error("no network in this test");
};

function setup(o: { root?: string; env?: Readonly<Record<string, string>> } = {}) {
  const root = o.root ?? mkdtempSync(join(tmpdir(), "pol-social-keys-"));
  if (!o.root) dirs.push(root);
  const keys = new SocialAppKeys(cityKeys(root, CITY), (platform, name) => o.env?.[`${platform}.${name}`]);
  const env = liveAdapterEnv(
    {
      fetcher: noNetwork,
      timeoutMs: 5_000,
      publicOrigin: "https://polis.exe.xyz",
      readBlob: () => undefined,
      pending: new PendingAuthTable(),
      now: () => 0,
      bskyDefaultPds: "https://bsky.social",
      farcasterHub: "https://api.neynar.com",
    },
    keys,
  );
  const is = (asker: string | undefined, who: Who): boolean =>
    who === "resident" ? asker === ADA || asker === BOB : who === "coordinator" ? asker === ADA : false;
  const make = (platform: SocialPlatform, adapter: SocialAdapter) =>
    socialPlatformProvider({
      city: CITY,
      description: descriptions[platform],
      adapter,
      creds: fileAccountCreds(root, CITY),
      queue: fileQueueStore(root, CITY),
      meter: dayMeter(memoryQuota(), 10, 100),
      running: new Running(2),
      is,
      who: "resident",
      appKeys: keys,
    });
  const as = (asker: string) => ({ asker, to: CITY });
  return { root, keys, x: make("x", xAdapter(env)), ins: make("ins", insAdapter(env)), fb: make("fb", fbAdapter(env)), as };
}

const noSecret = (answer: unknown): void => {
  const text = JSON.stringify(answer);
  for (const s of SECRETS) expect(text).not.toContain(s);
};

test("a coordinator sets X's credentials and the service turns to OAuth with that client id, and back when cleared", async () => {
  const s = setup();
  expect(await s.x.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });
  expect(await s.x.call("keys", {}, s.as(ADA))).toEqual({
    keys: [
      { name: "clientId", key: "missing", from: "" },
      { name: "clientSecret", key: "missing", from: "" },
    ],
  });

  const set1 = await s.x.call("key", { name: "clientId", key: "city-client-id" }, s.as(ADA));
  const set2 = await s.x.call("key", { name: "clientSecret", key: "city-client-secret" }, s.as(ADA));
  noSecret(set1);
  noSecret(set2);
  expect(set2).toEqual({
    keys: [
      { name: "clientId", key: "unknown", from: "city" },
      { name: "clientSecret", key: "unknown", from: "city" },
    ],
  });

  expect(await s.x.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "oauth" });
  const auth = await s.x.call("auth", {}, s.as(BOB));
  expect(auth.kind).toBe("oauth");
  const url = new URL(String(auth.url));
  expect(url.origin + url.pathname).toBe("https://x.com/i/oauth2/authorize");
  expect(url.searchParams.get("client_id")).toBe("city-client-id");
  expect(String(auth.url)).not.toContain("city-client-secret");

  await s.x.call("key", { name: "clientId", key: "" }, s.as(ADA));
  await s.x.call("key", { name: "clientSecret", key: "" }, s.as(ADA));
  expect(await s.x.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });
  expect(await s.x.call("auth", {}, s.as(BOB))).toMatchObject({ kind: "password" });
  expect(await s.x.call("keys", {}, s.as(ADA))).toEqual({
    keys: [
      { name: "clientId", key: "missing", from: "" },
      { name: "clientSecret", key: "missing", from: "" },
    ],
  });
});

test("the host's environment is used when the city has none, and the city's own wins over it", async () => {
  const s = setup({ env: { "x.clientId": "host-client-id", "x.clientSecret": "host-client-secret" } });
  expect(await s.x.call("keys", {}, s.as(ADA))).toMatchObject({ keys: [{ from: "host" }, { from: "host" }] });
  const before = await s.x.call("auth", {}, s.as(BOB));
  expect(new URL(String(before.url)).searchParams.get("client_id")).toBe("host-client-id");

  await s.x.call("key", { name: "clientId", key: "city-client-id" }, s.as(ADA));
  const after = await s.x.call("auth", {}, s.as(BOB));
  expect(new URL(String(after.url)).searchParams.get("client_id")).toBe("city-client-id");
  expect(await s.x.call("keys", {}, s.as(ADA))).toMatchObject({ keys: [{ from: "city" }, { from: "host" }] });

  await s.x.call("key", { name: "clientId", key: "" }, s.as(ADA));
  const back = await s.x.call("auth", {}, s.as(BOB));
  expect(new URL(String(back.url)).searchParams.get("client_id")).toBe("host-client-id");
});

test("Instagram takes OAuth only once both of its credentials are set", async () => {
  const s = setup();
  await s.ins.call("key", { name: "appId", key: "ins-app" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });
  await s.ins.call("key", { name: "appSecret", key: "ins-secret" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "oauth" });
  const auth = await s.ins.call("auth", {}, s.as(BOB));
  const url = new URL(String(auth.url));
  expect(url.origin + url.pathname).toBe("https://www.instagram.com/oauth/authorize");
  expect(url.searchParams.get("client_id")).toBe("ins-app");
  expect(JSON.stringify(auth)).not.toContain("ins-secret");
  noSecret(await s.ins.call("keys", {}, s.as(ADA)));
});

test("Instagram Unified login reuses Facebook Meta app credentials when configId is set alone, or uses its own app pair", async () => {
  const s = setup();
  await s.ins.call("key", { name: "configId", key: "cfg-unified-1" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });

  await s.fb.call("key", { name: "appId", key: "fb-app" }, s.as(ADA));
  await s.fb.call("key", { name: "appSecret", key: "fb-secret" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "oauth" });

  const shared = await s.ins.call("auth", {}, s.as(BOB));
  const sharedUrl = new URL(String(shared.url));
  expect(sharedUrl.origin + sharedUrl.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
  expect(sharedUrl.searchParams.get("client_id")).toBe("fb-app");
  expect(sharedUrl.searchParams.get("config_id")).toBe("cfg-unified-1");
  expect(sharedUrl.searchParams.get("response_type")).toBe("code");
  expect(sharedUrl.searchParams.get("override_default_response_type")).toBe("true");
  expect(sharedUrl.searchParams.get("scope")).toBeNull();
  expect(JSON.stringify(shared)).not.toContain("fb-secret");

  await s.ins.call("key", { name: "appId", key: "ins-app" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });

  await s.ins.call("key", { name: "appSecret", key: "ins-secret" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "oauth" });
  const own = await s.ins.call("auth", {}, s.as(BOB));
  const ownUrl = new URL(String(own.url));
  expect(ownUrl.origin + ownUrl.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
  expect(ownUrl.searchParams.get("client_id")).toBe("ins-app");
  expect(ownUrl.searchParams.get("config_id")).toBe("cfg-unified-1");
  expect(JSON.stringify(own)).not.toContain("ins-secret");
  noSecret(await s.ins.call("keys", {}, s.as(ADA)));
});

test("Instagram falls back to Facebook Login with IG scopes (no config_id) when Facebook app keys are set and Instagram keys are empty", async () => {
  const s = setup();
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });

  await s.fb.call("key", { name: "appId", key: "fb-app" }, s.as(ADA));
  await s.fb.call("key", { name: "appSecret", key: "fb-secret" }, s.as(ADA));
  expect(await s.ins.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "oauth" });

  const auth = await s.ins.call("auth", {}, s.as(BOB));
  const url = new URL(String(auth.url));
  expect(url.origin + url.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
  expect(url.searchParams.get("client_id")).toBe("fb-app");
  expect(url.searchParams.get("config_id")).toBeNull();
  expect(url.searchParams.get("auth_type")).toBe("rerequest");
  expect(url.searchParams.get("scope")).toContain("instagram_content_publish");
  expect(url.searchParams.get("scope")).toContain("pages_show_list");
  expect(JSON.stringify(auth)).not.toContain("fb-secret");
});

test("Facebook takes OAuth only once both appId and appSecret are set and requests Page scopes without leaking secret", async () => {
  const s = setup();
  await s.fb.call("key", { name: "appId", key: "fb-app" }, s.as(ADA));
  expect(await s.fb.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });
  await s.fb.call("key", { name: "appSecret", key: "fb-secret" }, s.as(ADA));
  expect(await s.fb.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "oauth" });
  const auth = await s.fb.call("auth", {}, s.as(BOB));
  const url = new URL(String(auth.url));
  expect(url.origin + url.pathname).toBe("https://www.facebook.com/v21.0/dialog/oauth");
  expect(url.searchParams.get("client_id")).toBe("fb-app");
  expect(url.searchParams.get("scope")).toContain("pages_manage_posts");
  expect(JSON.stringify(auth)).not.toContain("fb-secret");
  noSecret(await s.fb.call("keys", {}, s.as(ADA)));
});

test("a resident who is not a coordinator can neither set the credentials nor read their state", async () => {
  const s = setup();
  await expect(s.x.call("key", { name: "clientId", key: "city-client-id" }, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  await expect(s.x.call("keys", {}, s.as(BOB))).rejects.toMatchObject({ word: "deny" });
  await expect(s.x.call("keys", {}, { to: CITY })).rejects.toMatchObject({ word: "deny" });
  expect(s.keys.key("x", "clientId")).toBeUndefined();
  expect(await s.x.call("state", {}, s.as(BOB))).toMatchObject({ authKind: "password" });
});

test("a name the platform does not take, or a key with spaces, is refused", async () => {
  const s = setup();
  await expect(s.x.call("key", { name: "appId", key: "a" }, s.as(ADA))).rejects.toMatchObject({ word: "bad" });
  await expect(s.x.call("key", { name: "clientId", key: "two words" }, s.as(ADA))).rejects.toMatchObject({ word: "bad" });
});

test("the credentials are on disk, mode 0600, and a new provider over the same root uses them", async () => {
  const s = setup();
  await s.x.call("key", { name: "clientId", key: "city-client-id" }, s.as(ADA));
  await s.x.call("key", { name: "clientSecret", key: "city-client-secret" }, s.as(ADA));
  const file = join(s.root, "svc-keys", "did_zu_city.json");
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ "x.clientId": "city-client-id" });

  const again = setup({ root: s.root });
  expect(await again.x.call("state", {}, again.as(BOB))).toMatchObject({ authKind: "oauth" });
  const auth = await again.x.call("auth", {}, again.as(BOB));
  expect(new URL(String(auth.url)).searchParams.get("client_id")).toBe("city-client-id");
});

test("the description only adds compatible calls and fields: a host and a device that know the earlier one still agree", () => {
  for (const d of Object.values(all)) {
    const { keys: _a, key: _b, upload: _c, ...calls } = d.calls;
    const earlier: Description = { ...d, calls };
    expect(changeProblem(earlier, d)).toBeUndefined();
  }
});

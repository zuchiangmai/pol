import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { type AdapterEnv, fileAccountCreds, markBroken, PendingAuthTable, type SocialCred, xAdapter } from "../src/social.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-social-creds-"));
  dirs.push(dir);
  return dir;
}

const CITY = "did:zu:city";
const ADA = "did:zu:ada";

const cred = (token: string, refreshToken: string): SocialCred => ({
  token,
  refreshToken,
  expiresAt: 1,
  account: { id: "u1", handle: "ada_x", name: "Ada X" },
  at: 1,
  broken: false,
});

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("a credential write that cannot finish, as on a full disk, leaves the account's last credential readable", () => {
  const root = makeRoot();
  const creds = fileAccountCreds(root, CITY);
  creds.write("x", ADA, cred("tok-1", "ref-1"));
  const dir = join(root, "social", "did_zu_city", "x", "did_zu_ada");
  mkdirSync(join(dir, `u1.json.tmp-${process.pid}`));

  expect(() => creds.write("x", ADA, cred("tok-2", "ref-2"))).toThrow();
  expect(creds.read("x", ADA, "u1")?.token).toBe("tok-1");
  expect(creds.list("x", ADA).map((c) => c.account.id)).toEqual(["u1"]);
  expect(readdirSync(dir).filter((n) => n.endsWith(".json"))).toEqual(["u1.json"]);
});

test("an account is marked broken only while it still holds the token that failed", () => {
  const creds = fileAccountCreds(makeRoot(), CITY);
  creds.write("x", ADA, cred("tok-1", "ref-1"));
  creds.write("x", ADA, cred("tok-2", "ref-2"));

  markBroken(creds, "x", ADA, cred("tok-1", "ref-1"));
  expect(creds.read("x", ADA, "u1")).toMatchObject({ token: "tok-2", refreshToken: "ref-2", broken: false });

  markBroken(creds, "x", ADA, cred("tok-2", "ref-2"));
  expect(creds.read("x", ADA, "u1")).toMatchObject({ token: "tok-2", refreshToken: "ref-2", broken: true });
});

test("X requests that meet an expired token at once refresh it once, so the rotated refresh token is never spent twice", async () => {
  const root = makeRoot();
  const clock = 1_764_000_000_000;
  const spent = new Set<string>();
  let refreshes = 0;
  let tweets = 0;
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url === "https://api.x.com/2/oauth2/token") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      const used = body.get("refresh_token") ?? "";
      if (spent.has(used)) {
        return jsonResponse({ error: "invalid_request", error_description: "Value passed for the token was invalid." }, 400);
      }
      spent.add(used);
      refreshes += 1;
      await new Promise((r) => setTimeout(r, 5));
      return jsonResponse({ access_token: `tok-${refreshes + 1}`, refresh_token: `ref-${refreshes + 1}`, expires_in: 7200 });
    }
    if (url === "https://api.x.com/2/tweets") {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
      if (auth !== "Bearer tok-2") return jsonResponse({ detail: "expired" }, 401);
      tweets += 1;
      return jsonResponse({ data: { id: `tw-${tweets}` } });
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
    xClientId: "x-client-id",
    xClientSecret: "x-secret",
    bskyDefaultPds: "https://bsky.social",
    farcasterHub: "https://api.neynar.com",
  };
  const creds = fileAccountCreds(root, CITY);
  const stale = { ...cred("tok-1", "ref-1"), expiresAt: clock - 1000, holder: ADA };
  creds.write("x", ADA, stale);
  const x = xAdapter(env);
  const save = (next: SocialCred): void => creds.write("x", ADA, next);

  const sent = await Promise.all(["one", "two", "three"].map((text) => x.publish(stale, { posts: [{ text }] }, save)));
  expect(sent.map((s) => s[0]?.id).sort()).toEqual(["tw-1", "tw-2", "tw-3"]);
  expect(refreshes).toBe(1);
  expect(creds.read("x", ADA, "u1")).toMatchObject({ token: "tok-2", refreshToken: "ref-2", broken: false });

  const late = await x.publish(stale, { posts: [{ text: "four" }] }, save);
  expect(late[0]?.id).toBe("tw-4");
  expect(refreshes).toBe(1);
});

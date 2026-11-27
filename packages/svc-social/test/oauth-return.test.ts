// A platform's OAuth callback always sends the browser back to the page that started the sign-in, says how it went,
// and logs why it failed.

import { expect, test } from "vitest";
import { type OAuthReturnDeps, oauthReturn, PendingAuthTable } from "../src/social.ts";

const ORIGIN = "https://polis.exe.xyz";

function setup(complete: OAuthReturnDeps["complete"] = async () => {}) {
  const pending = new PendingAuthTable(() => 0);
  const logged: string[] = [];
  const done: string[] = [];
  const deps: OAuthReturnDeps = {
    origin: ORIGIN,
    pending,
    complete: async (platform, by, code, state) => {
      done.push(`${platform} ${by} ${code}`);
      await complete(platform, by, code, state);
    },
    log: (platform, reason, detail) => logged.push(`${platform} ${reason} ${detail}`),
  };
  return { pending, logged, done, deps };
}

const START = { platform: "x", by: "did:zu:ada", verifier: "v", redirectUri: `${ORIGIN}/cb`, returnTo: "/post" } as const;

test("a completed sign-in returns to the page that started it", async () => {
  const { pending, done, deps } = setup();
  pending.put("s1", START);
  const to = await oauthReturn({ platform: "x", code: "c", state: "s1", error: "" }, deps);
  expect(to).toBe(`${ORIGIN}/post?connected=x`);
  expect(done).toEqual(["x did:zu:ada c"]);
});

test("a declined sign-in returns to its page, says so, and is forgotten", async () => {
  const { pending, logged, done, deps } = setup();
  pending.put("s1", START);
  const to = await oauthReturn({ platform: "x", code: "", state: "s1", error: "access_denied" }, deps);
  expect(to).toBe(`${ORIGIN}/post?social_err=denied&platform=x`);
  expect(done).toEqual([]);
  expect(logged).toEqual(["x denied access_denied"]);
  expect(pending.peek("s1", "x")).toBeUndefined();
});

test("a code the platform does not accept returns to its page, and the reason is logged", async () => {
  const { pending, logged, deps } = setup(async () => {
    throw new Error("X token exchange 400");
  });
  pending.put("s1", START);
  const to = await oauthReturn({ platform: "x", code: "c", state: "s1", error: "" }, deps);
  expect(to).toBe(`${ORIGIN}/post?social_err=failed&platform=x`);
  expect(logged).toEqual(["x failed X token exchange 400"]);
});

test("a callback without a code returns to its page", async () => {
  const { pending, deps } = setup();
  pending.put("s1", START);
  expect(await oauthReturn({ platform: "x", code: "", state: "s1", error: "" }, deps)).toBe(
    `${ORIGIN}/post?social_err=missing_code&platform=x`,
  );
});

test("an unknown sign-in goes to the post page, saying it expired", async () => {
  const { deps, logged } = setup();
  expect(await oauthReturn({ platform: "x", code: "c", state: "gone", error: "" }, deps)).toBe(
    `${ORIGIN}/post?social_err=expired&platform=x`,
  );
  expect(logged).toHaveLength(1);
});

test("a return path that leaves the site is not followed, while city-prefixed post paths are kept", async () => {
  const { pending, deps } = setup();
  pending.put("s1", { ...START, returnTo: "//evil.example/post" });
  expect(await oauthReturn({ platform: "x", code: "c", state: "s1", error: "" }, deps)).toBe(`${ORIGIN}/post?connected=x`);
  pending.put("s2", { ...START, returnTo: "/zuchiangmai.com/post" });
  expect(await oauthReturn({ platform: "x", code: "c", state: "s2", error: "" }, deps)).toBe(`${ORIGIN}/zuchiangmai.com/post?connected=x`);
});

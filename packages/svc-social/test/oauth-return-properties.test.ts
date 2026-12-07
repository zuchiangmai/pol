import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SOCIAL_PLATFORMS } from "@pol/contract/svc/social";
import fc from "fast-check";
import { afterAll, expect, test } from "vitest";
import { oauthReturn, PendingAuthTable } from "../src/social.ts";

const ORIGIN = "https://polis.exe.xyz";
const FALLBACK = "/post";
const BY = "did:zu:ada";
const root = mkdtempSync(join(tmpdir(), "pol-oauth-return-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const segment = fc.stringMatching(/^[A-Za-z0-9_-]{1,6}$/);
const pagePath = fc.array(segment, { maxLength: 3 }).map((parts) => `/${parts.join("/")}`);
const foreign = fc.constantFrom(
  "//evil.example/post",
  "https://evil.example/post",
  "/../admin",
  "/post/../../x",
  "/post?x=1",
  "/post#frag",
  "\\\\evil.example",
  " /post",
  "post",
  "/@evil.example",
  "",
);

let n = 0;
const mostly = (v: boolean) => fc.oneof({ arbitrary: fc.constant(v), weight: 4 }, { arbitrary: fc.constant(!v), weight: 1 });

test("after a host restart, the platform's callback sends the browser back to the page that started the sign-in when it is a plain path of this site, else to Publish, and the address says how it went (fix 25b02131e)", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...SOCIAL_PLATFORMS),
      mostly(false),
      fc.oneof(
        pagePath.map((path) => ({ path, plain: true })),
        foreign.map((path) => ({ path, plain: false })),
      ),
      fc.record({
        started: mostly(true),
        stale: mostly(false),
        code: fc.boolean(),
        state: mostly(true),
        declined: fc.boolean(),
        accepted: fc.boolean(),
      }),
      async (platform, elsewhere, returnTo, c) => {
        const started = elsewhere ? (SOCIAL_PLATFORMS.find((p) => p !== platform) ?? platform) : platform;
        const file = join(root, `p${n++}`, "pending.json");
        let clock = 1_000;
        if (c.started)
          new PendingAuthTable(() => clock, file).put("s1", {
            platform: started,
            by: BY,
            verifier: "v",
            redirectUri: `${ORIGIN}/cb`,
            returnTo: returnTo.path,
          });
        if (c.stale) clock += 3_600_000;
        const pending = new PendingAuthTable(() => clock, file);
        const completed: string[] = [];
        const to = await oauthReturn(
          { platform, code: c.code ? "code" : "", state: c.state ? "s1" : "", error: c.declined ? "access_denied" : "" },
          {
            origin: ORIGIN,
            pending,
            async complete(p, by, code) {
              completed.push(`${p} ${by} ${code}`);
              if (!c.accepted) throw new Error("token exchange 400");
            },
            log: () => {},
          },
        );
        const known = c.started && !c.stale && c.state && started === platform;
        const url = new URL(to);
        expect(url.origin).toBe(ORIGIN);
        expect(url.pathname).toBe(known && returnTo.plain ? returnTo.path : FALLBACK);
        expect(url.hash).toBe("");
        const reason = c.declined ? "denied" : !c.code || !c.state ? "missing_code" : !known ? "expired" : c.accepted ? "" : "failed";
        const query =
          reason === ""
            ? [["connected", platform]]
            : [
                ["social_err", reason],
                ["platform", platform],
              ];
        expect([...url.searchParams]).toEqual(query);
        expect(completed).toEqual(!c.declined && c.code && known ? [`${platform} ${BY} code`] : []);
        if (known && c.declined) expect(new PendingAuthTable(() => clock, file).peek("s1", platform)).toBeUndefined();
      },
    ),
    { numRuns: 200 },
  );
});

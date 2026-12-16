import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cityKeys } from "@pol/svc-kit";
import type { ValueMap } from "@pol/zu";
import { afterEach, describe, expect, test } from "vitest";
import { Config, echoProvider } from "../src/echo.ts";
import { assignCreatorReplies, evaluateCandidateEvidence, parseExternalUrl } from "../src/normalize.ts";
import { fileEchoStateStore } from "../src/store.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const COORD = "did:zu:dddddddddddddddddddddddd";
const OWNER = "did:zu:oooooooooooooooooooooooo";
const STEWARD = "did:zu:ssssssssssssssssssssssss";
const STRANGER = "did:zu:xxxxxxxxxxxxxxxxxxxxxxxx";

function validConfig(over: Record<string, unknown> = {}): Config {
  const res = Config["~standard"].validate(over) as { value?: Config; issues?: { message: string }[] };
  if (res.issues) throw new Error(res.issues[0]?.message);
  return res.value as Config;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("svc-echo standard normalization and anti-noise pipeline", () => {
  test("WeChat article links with different scene and chksm collapse to the same wx:sn key and canonical URL", () => {
    const shareA =
      "https://mp.weixin.qq.com/s?__biz=Mzg4MDkxMDAyNg==&mid=2247486204&idx=1&sn=7f0534bb0d7eb6ba909633d51bc3ca06&chksm=cef4fb6101&scene=7";
    const shareB =
      "https://mp.weixin.qq.com/s?__biz=Mzg4MDkxMDAyNg==&mid=2247486204&idx=1&sn=7f0534bb0d7eb6ba909633d51bc3ca06&chksm=9999999999&scene=126&sessionid=0";
    const a = parseExternalUrl(shareA);
    const b = parseExternalUrl(shareB);
    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(a?.pf).toBe("wx");
    expect(a?.key).toBe("wx:7f0534bb0d7eb6ba909633d5");
    expect(b?.key).toBe(a?.key);
    expect(a?.url).toBe("https://mp.weixin.qq.com/s?__biz=Mzg4MDkxMDAyNg==&mid=2247486204&idx=1&sn=7f0534bb0d7eb6ba909633d51bc3ca06");
    expect(b?.url).toBe(a?.url);
  });

  test("public platform hosts like instagram.com never auto-approve unrelated GitHub repos as ownDomain", () => {
    const unrelatedRepo = {
      key: "github:foo_ig_scraper",
      url: "https://github.com/foo/ig-scraper",
      pf: "github",
      author: "foo",
      title: "ig-scraper",
      text: "Scrape photos from instagram.com easily",
    };
    const judged = evaluateCandidateEvidence(unrelatedRepo, {
      kind: "creator",
      title: "ZuzaluLongevity Chiang Mai",
      start: 0,
      terms: ["ZuzaluLongevity"],
      accounts: ["acct:zuzalulongevitycnx@instagram.com"],
      domains: ["instagram.com"],
      links: ["https://www.instagram.com/zuzalulongevitycnx/"],
    });
    expect(judged.ai).toBe("n");
  });

  test("assignCreatorReplies links only explicit URL citations or same-platform native parent keys, never cross-platform timestamps", () => {
    const linked = assignCreatorReplies([
      {
        key: "wx:7f0534bb0d7eb6ba909633d5",
        url: "https://mp.weixin.qq.com/s?__biz=Mzg4MDkxMDAyNg==&mid=2247486204&idx=1&sn=7f0534bb0d7eb6ba909633d51bc3ca06",
        pf: "wx",
        at: 1_700_000_000_000,
        author: "ZuChiangMai",
        role: "own",
        title: "Exercise as Medicine",
      },
      {
        key: "x:100",
        url: "https://x.com/4seasDeSoc/status/100",
        pf: "x",
        at: 1_699_900_000_000,
        author: "4seasDeSoc",
        role: "own",
        text: "Welcome to Chiang Mai!",
      },
      {
        key: "x:201",
        url: "https://x.com/alice/status/201",
        pf: "x",
        at: 1_700_000_060_000,
        author: "alice",
        role: "person",
        text: "Shoutout to @4seasDeSoc for the great community!",
      },
      {
        key: "x:202",
        url: "https://x.com/bob/status/202",
        pf: "x",
        at: 1_700_000_070_000,
        author: "bob",
        role: "person",
        text: "Replying directly",
        replyTo: "x:100",
      },
      {
        key: "bsky:carol_1",
        url: "https://bsky.app/profile/carol/post/1",
        pf: "bsky",
        at: 1_700_000_080_000,
        author: "carol",
        role: "person",
        text: "Read https://x.com/4seasDeSoc/status/100",
      },
    ]);
    const byKey = new Map(linked.map((x) => [x.key, x]));
    expect(byKey.get("x:201")?.replyTo).toBeUndefined();
    expect(byKey.get("x:202")?.replyTo).toBe("x:100");
    expect(byKey.get("bsky:carol_1")?.replyTo).toBe("x:100");
  });

  test("X pure retweets (RT @...) are excluded from own posts, incremental cursors persist in SQLite, multi-watch mentions merge targets, and delegated stewards can sync", async () => {
    const root = mkdtempSync(join(tmpdir(), "pol-echo-graph-"));
    dirs.push(root);
    const stateStore = fileEchoStateStore(root, CITY);
    const keyStore = cityKeys(root, CITY);
    keyStore.write("echo.twitterapi", "tw-test-key");

    const mentions = new Map<string, ValueMap>();
    const watches = new Map<string, Record<string, unknown>>([
      [
        "w-team",
        {
          by: OWNER,
          body: {
            kind: "creator",
            title: "ZuChiangMai",
            handles: [{ pf: "x", handle: "4seasDeSoc", acct: "acct:4seasdesoc@x.com" }],
            stewards: [STEWARD],
            terms: ["ZuChiangMai"],
          },
        },
      ],
      [
        "w-other",
        {
          by: COORD,
          body: {
            kind: "creator",
            title: "4Seas Track",
            handles: [{ pf: "x", handle: "4seasDeSoc", acct: "acct:4seasdesoc@x.com" }],
            terms: ["ZuChiangMai"],
          },
        },
      ],
    ]);

    const fetcher: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.twitterapi.io/twitter/user/info")) {
        return Response.json({ status: "success", data: { userName: "4seasDeSoc", id: "8888" } });
      }
      if (url.includes("api.twitterapi.io/twitter/user/last_tweets")) {
        if (url.includes("cursor=page2")) {
          return new Response(
            JSON.stringify({
              has_next_page: false,
              tweets: [
                {
                  id: "902",
                  text: "Our new residency cohort opens today in ZuChiangMai.",
                  createdAt: new Date(1_700_000_020_000).toISOString(),
                  author: { userName: "4seasDeSoc", id: "8888" },
                  viewCount: 1200,
                  likeCount: 35,
                  replyCount: 2,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        return new Response(
          JSON.stringify({
            has_next_page: true,
            next_cursor: "page2",
            tweets: [
              {
                id: "901",
                text: "RT @ETHChiangmai: Join our hackathon!",
                createdAt: new Date(1_700_000_025_000).toISOString(),
                author: { userName: "4seasDeSoc", id: "8888" },
                isRetweet: true,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.twitterapi.io/twitter/tweet/replies")) {
        return new Response(
          JSON.stringify({
            tweets: [
              {
                id: "904",
                inReplyToId: "902",
                text: "Count me in! Just submitted my application.",
                createdAt: new Date(1_700_000_035_000).toISOString(),
                author: { userName: "builder_lee" },
                likeCount: 4,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      if (url.includes("api.twitterapi.io/twitter/tweet/advanced_search")) {
        return new Response(
          JSON.stringify({
            tweets: [
              {
                id: "903",
                text: "Congrats @4seasDeSoc on the ZuChiangMai residency!",
                createdAt: new Date(1_700_000_030_000).toISOString(),
                inReplyToId: "902",
                author: { userName: "vitalik_fan" },
                likeCount: 8,
              },
            ],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ tweets: [] }), { status: 200 });
    };

    const config = validConfig();
    const svc = echoProvider({
      city: CITY,
      config,
      keyStore,
      stateStore,
      fetcher,
      now: () => 1_700_000_100_000,
      is: (asker, who) => {
        if (who === "coordinator") return asker === COORD;
        if (who === "resident") return asker === COORD || asker === OWNER || asker === STEWARD || asker === STRANGER;
        return false;
      },
      canManageTarget: (asker, targetId) => {
        if (!asker) return false;
        if (asker === COORD) return true;
        const w = watches.get(targetId);
        if (!w) return false;
        if (w.by === asker) return true;
        const st = (w.body as { stewards?: readonly string[] }).stewards ?? [];
        return st.includes(asker);
      },
      signCityMention: async (key, body) => {
        mentions.set(key, body);
      },
      readCityMention: (key) => mentions.get(key) as Record<string, unknown> | undefined,
    });

    await expect(
      svc.call(
        "start",
        {
          event: "w-team",
          kind: "creator",
          title: "ZuChiangMai",
          start: 0,
          terms: ["ZuChiangMai"],
          accounts: ["acct:4seasdesoc@x.com"],
          links: [],
          queries: [],
          channels: ["x"],
          max: 10,
        },
        { asker: STRANGER, to: CITY },
      ),
    ).rejects.toThrow();

    await svc.call(
      "start",
      {
        event: "w-team",
        kind: "creator",
        title: "ZuChiangMai",
        start: 0,
        terms: ["ZuChiangMai"],
        accounts: ["acct:4seasdesoc@x.com"],
        links: [],
        queries: [],
        channels: ["x"],
        max: 10,
      },
      { asker: STEWARD, to: CITY },
    );

    for (let i = 0; i < 30; i++) {
      const st = (await svc.call("job", { event: "w-team" }, { asker: STEWARD, to: CITY })) as { job?: { state: string } };
      if (st.job?.state === "done" || st.job?.state === "failed") break;
      await new Promise((r) => setTimeout(r, 15));
    }

    expect(mentions.has("x:901")).toBe(false);
    expect(mentions.get("x:902")).toMatchObject({ role: "own", of: "w-team" });
    expect(mentions.get("x:903")).toMatchObject({ replyTo: "x:902" });
    expect(mentions.get("x:904")).toMatchObject({ replyTo: "x:902", author: "builder_lee" });
    expect(stateStore.getCursor?.("x:4seasdesoc")?.sinceAt).toBe(1_700_000_020_000);

    await svc.call(
      "start",
      {
        event: "w-other",
        kind: "creator",
        title: "4Seas Track",
        start: 0,
        terms: ["ZuChiangMai"],
        accounts: ["acct:4seasdesoc@x.com"],
        links: [],
        queries: [],
        channels: ["x"],
        max: 10,
      },
      { asker: COORD, to: CITY },
    );

    for (let i = 0; i < 30; i++) {
      const st = (await svc.call("job", { event: "w-other" }, { asker: COORD, to: CITY })) as { job?: { state: string } };
      if (st.job?.state === "done" || st.job?.state === "failed") break;
      await new Promise((r) => setTimeout(r, 15));
    }

    const shared = mentions.get("x:902") as { of?: string; targets?: readonly string[] } | undefined;
    expect(shared?.targets).toEqual(expect.arrayContaining(["w-team", "w-other"]));
  });
});

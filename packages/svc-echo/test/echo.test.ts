import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CityServiceHub, cityKeys, memoryLimits, Quota, QuotaLedger, type SvcFailure, type Who } from "@pol/svc-kit";
import { retOf, valueProblem } from "@pol/zu";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import {
  Config,
  deduplicateCandidates,
  description,
  echoProvider,
  evaluateCandidateEvidence,
  fetchAccountPosts,
  fileEchoStateStore,
  mergeSnapshots,
  parseExternalUrl,
  parseMetricCount,
  searchChannel,
  verifyVerbatimQuote,
} from "../src/index.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const COORD = "did:zu:dddddddddddddddddddddddd";
const RES = "did:zu:rrrrrrrrrrrrrrrrrrrrrrrr";
const OUTSIDER = "did:zu:oooooooooooooooooooooooo";

const ROLES: Record<string, Who[]> = {
  [COORD]: ["resident", "coordinator"],
  [RES]: ["resident"],
};
const is = (asker: string | undefined, who: Who): boolean =>
  who === "anyone" || (asker !== undefined && (ROLES[asker] ?? []).includes(who));

function validConfig(over: Record<string, unknown> = {}): Config {
  const res = Config["~standard"].validate(over) as { value?: Config; issues?: { message: string }[] };
  if (res.issues) throw new Error(res.issues[0]?.message);
  return res.value as Config;
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-svc-echo-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("parseExternalUrl canonicalizes tracking parameters, decodes embedded IDs/timestamps, and parseMetricCount preserves lower bounds", () => {
  const x = parseExternalUrl("https://twitter.com/vitalikbuterin/status/1850000000000000000?s=20&t=xyz&utm_source=share");
  expect(x).toMatchObject({
    pf: "x",
    key: "x:1850000000000000000",
    url: "https://x.com/vitalikbuterin/status/1850000000000000000",
  });
  expect(x?.inferredAt).toBeGreaterThan(1_700_000_000_000);

  const xhs = parseExternalUrl("https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d?xhsshare=WeixinSession");
  expect(xhs).toMatchObject({
    pf: "xhs",
    key: "xhs:67248000000000001a2b3c4d",
    url: "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d",
  });
  expect(xhs?.inferredAt).toBe(0x67248000 * 1000);

  expect(parseMetricCount("10万+")).toEqual({ count: 100_000, floor: true });
  expect(parseMetricCount("1.2w")).toEqual({ count: 12_000, floor: false });
  expect(parseMetricCount(42)).toEqual({ count: 42, floor: false });
});

test("deduplicateCandidates collapses SimHash near-duplicates and evaluateCandidateEvidence checks multi-token & verbatim quotes", () => {
  const items = deduplicateCandidates([
    {
      key: "web:1",
      url: "https://a.example.com/post",
      pf: "web",
      title: "清迈 Zuzalu 去中心化协议工作坊实录",
      text: "昨天在清迈 4Seas 参加了 Zuzalu 协议工作坊，讨论了本地优先与签名记录模型，非常扎实。",
    },
    {
      key: "web:2",
      url: "https://b.example.com/repost",
      pf: "web",
      title: "清迈 Zuzalu 去中心化协议工作坊实录",
      text: "昨天在清迈 4Seas 参加了 Zuzalu 协议工作坊，讨论了本地优先与签名记录模型，非常扎实！",
    },
  ]);
  expect(items).toHaveLength(1);

  const ev = {
    title: "协议工作坊",
    start: Date.parse("2026-11-10T10:00:00Z"),
    place: "清迈 4Seas",
    speakers: ["V神"],
    terms: ["V神 清迈"],
    accounts: ["4seas_org"],
    links: ["https://polis.exe.xyz/events/host~ev1"],
  };
  const judged = evaluateCandidateEvidence(
    {
      key: "xhs:1",
      url: "https://www.xiaohongshu.com/explore/1",
      pf: "xhs",
      at: Date.parse("2026-11-11T08:00:00Z"),
      text: "重生之我在清迈听V神讲课，现场氛围太棒了",
    },
    ev,
  );
  expect(judged.ai).toBe("y");
  expect(verifyVerbatimQuote("重生之我在清迈听V神讲课，现场氛围太棒了", judged.quote)).toBeTruthy();
  expect(verifyVerbatimQuote("重生之我在清迈听V神讲课", "一段原文根本没有的话")).toBeUndefined();
});

test("wards block non-coordinators from setKey, configure, start, and stop, and never leak raw keys in state", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY);
  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    env: { NEYNAR_API_KEY: "neynar-secret-host-key" },
  });

  await expect(svc.call("key", { provider: "bocha", key: "bocha-secret" }, { asker: RES, to: CITY })).rejects.toMatchObject({
    word: "deny",
  });
  await expect(
    svc.call(
      "start",
      {
        event: "did:zu:h~e1",
        title: "Salon",
        start: 1_700_000_000_000,
        terms: ["Salon"],
        accounts: [],
        links: [],
        queries: [],
        channels: ["bsky"],
        max: 5,
      },
      { asker: RES, to: CITY },
    ),
  ).rejects.toMatchObject({ word: "deny" });
  await expect(svc.call("inspect", { url: "https://example.com" }, { asker: OUTSIDER, to: CITY })).rejects.toMatchObject({
    word: "deny",
  });

  const updated = await svc.call("key", { provider: "bocha", key: "bocha-secret-city-key" }, { asker: COORD, to: CITY });
  expect(JSON.stringify(updated)).not.toContain("secret");

  const st = await svc.call("state", {}, { asker: RES, to: CITY });
  expect(valueProblem(retOf(description, "state"), st, "output")).toBeUndefined();
  expect(JSON.stringify(st)).not.toContain("secret");
});

test("inspect blocks private/local addresses (SSRF) and extracts platform metrics + revisit preserves append-only snapshots", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY);
  const fakeFetch = (async (url: string) => {
    if (url.includes("getPostThread")) {
      return new Response(
        JSON.stringify({
          thread: {
            post: {
              uri: "at://did:plc:abc/app.bsky.feed.post/3kxyz",
              author: { handle: "alice.bsky.social", displayName: "Alice" },
              record: { text: "Great salon at Zuzalu Chiang Mai today!", createdAt: "2026-11-20T12:00:00Z" },
              likeCount: 18,
              repostCount: 4,
              replyCount: 3,
              quoteCount: 1,
            },
          },
        }),
        { status: 200 },
      );
    }
    return new Response("<html><head><title>Test Post</title></head></html>", { status: 200 });
  }) as typeof fetch;

  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    fetcher: fakeFetch,
    checkHostPublic: async (host) => host !== "127.0.0.1" && host !== "localhost" && !host.startsWith("192.168."),
  });

  await expect(svc.call("inspect", { url: "http://127.0.0.1:4100/secret" }, { asker: RES, to: CITY })).rejects.toMatchObject({
    word: "blocked",
  } satisfies Partial<SvcFailure>);

  const got = await svc.call("inspect", { url: "https://bsky.app/profile/alice.bsky.social/post/3kxyz" }, { asker: RES, to: CITY });
  expect(valueProblem(retOf(description, "inspect"), got, "output")).toBeUndefined();
  expect(got).toMatchObject({
    item: {
      key: "bsky:alice.bsky.social_3kxyz",
      pf: "bsky",
      author: "Alice",
      metrics: [
        { kind: "like", count: 18 },
        { kind: "repost", count: 4 },
        { kind: "reply", count: 3 },
        { kind: "quote", count: 1 },
      ],
    },
  });

  const merged = mergeSnapshots([{ at: 1_000_000, n: [["like", 5]], views: 100 }], { at: 90_000_000, n: [["like", 25]], views: 500 });
  expect(merged).toHaveLength(2);
});

test("start executes discovery within hard maxCalls cap, verifies AI quotes, and stores matched mentions in host SQLite", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY);

  const fakeFetch = (async (url: string) => {
    if (url.includes("app.bsky.feed.searchPosts")) {
      return new Response(
        JSON.stringify({
          posts: [
            {
              uri: "at://did:plc:bob/app.bsky.feed.post/3k111",
              author: { handle: "bob.bsky.social", displayName: "Bob" },
              record: {
                text: "Loved the Zu Protocol Workshop in Chiang Mai with the 4Seas crew!",
                createdAt: "2026-11-20T15:00:00Z",
              },
              likeCount: 12,
              repostCount: 2,
              replyCount: 1,
              quoteCount: 0,
            },
            {
              uri: "at://did:plc:spam/app.bsky.feed.post/3k222",
              author: { handle: "spam.bsky.social", displayName: "Spam" },
              record: { text: "Unrelated crypto trading signal", createdAt: "2026-11-20T15:00:00Z" },
              likeCount: 0,
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("/chat/completions")) {
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  items: [{ key: "hn:999", ai: "y", role: "person", quote: "Fabricated quote not in original text" }],
                }),
              },
            },
          ],
        }),
        { status: 200 },
      );
    }
    if (url.includes("hn.algolia.com")) {
      return new Response(
        JSON.stringify({
          hits: [
            {
              objectID: "999",
              title: "Notes on Zu Protocol Workshop",
              comment_text: "Interesting ideas discussed.",
              author: "carol",
              points: 9,
              num_comments: 2,
              created_at_i: Math.floor(Date.parse("2026-11-21T10:00:00Z") / 1000),
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    env: { DEEPSEEK_API_KEY: "sk-test" },
    fetcher: fakeFetch,
  });

  await svc.call(
    "start",
    {
      event: "did:zu:host~ev1",
      title: "Zu Protocol Workshop",
      start: Date.parse("2026-11-20T10:00:00Z"),
      place: "Chiang Mai",
      terms: ["Zu Protocol Workshop"],
      accounts: [],
      links: [],
      queries: [],
      channels: ["bsky", "hn"],
      max: 4,
    },
    { asker: COORD, to: CITY },
  );

  await vi.waitFor(async () => {
    const res = (await svc.call("job", { event: "did:zu:host~ev1" }, { asker: COORD, to: CITY })) as {
      job?: { state: string; kept: number; unsure: number; excluded: number };
    };
    expect(res.job?.state).toBe("done");
    expect(res.job?.kept).toBe(1);
    expect(res.job?.unsure).toBe(1);
    expect(res.job?.excluded).toBe(1);
  });

  expect(stateStore.getMention("did:zu:host~ev1", "bsky:bob.bsky.social_3k111")).toMatchObject({
    target: "did:zu:host~ev1",
    pf: "bsky",
    ai: "y",
  });
  expect(stateStore.getMention("did:zu:host~ev1", "hn:999")).toMatchObject({
    target: "did:zu:host~ev1",
    pf: "hn",
    ai: "u",
  });
});

test("the month's count survives a restart and a damaged state file; with no good copy nothing is written over it", () => {
  const file = join(dir, "echo", "did_zu_cccccccccccccccccccccccc.json");
  const first = fileEchoStateStore(dir, CITY);
  first.addUsage("2026-11", 30);
  first.addUsage("2026-11", 5);
  expect(fileEchoStateStore(dir, CITY).usageOf("2026-11")).toBe(35);
  writeFileSync(file, '{"settings":');
  const warned: string[] = [];
  expect(fileEchoStateStore(dir, CITY, undefined, (m) => warned.push(m)).usageOf("2026-11")).toBe(30);
  expect(warned.join("\n")).toMatch(/moved aside/);
  writeFileSync(file, "{");
  writeFileSync(`${file}.bak`, "{");
  const broken = fileEchoStateStore(dir, CITY);
  expect(() => broken.usageOf("2026-11")).toThrow(/cannot read/);
  expect(() => broken.addUsage("2026-11", 1)).toThrow(/cannot read/);
  expect(readFileSync(file, "utf8")).toBe("{");
});

test("evaluateCandidateEvidence filters negative exclude terms and handles creator watches, while start signs auto-drafted event process steps and viewpoints", async () => {
  const evWithExclude = {
    kind: "event" as const,
    title: "Sandbox × 项飙",
    start: Date.parse("2026-11-24T12:00:00Z"),
    place: "新加坡 Sandbox",
    speakers: ["项飙"],
    terms: ["Sandbox 项飙", "Sandbox 附近"],
    exclude: ["docker", "codesandbox"],
    accounts: ["sandbox_sg"],
    links: [],
  };
  const noise = evaluateCandidateEvidence(
    {
      key: "x:noise1",
      url: "https://x.com/dev/status/1",
      pf: "x",
      at: Date.parse("2026-11-25T10:00:00Z"),
      text: "Sandbox 附近节点的 Docker 容器冷启动优化",
    },
    evWithExclude,
  );
  expect(noise.ai).toBe("n");

  const creatorCtx = {
    kind: "creator" as const,
    title: "ZuChiangMai",
    start: 0,
    terms: ["ZuChiangMai", "四海清迈"],
    accounts: ["zuchiangmai"],
    domains: ["zuchiangmai.com"],
    links: [],
  };
  const ownPost = evaluateCandidateEvidence(
    {
      key: "x:own1",
      url: "https://x.com/zuchiangmai/status/100",
      pf: "x",
      author: "zuchiangmai",
      at: Date.parse("2026-09-01T10:00:00Z"),
      text: "Autumn calendar is live!",
    },
    creatorCtx,
  );
  expect(ownPost).toMatchObject({ ai: "y", role: "own" });

  const extPost = evaluateCandidateEvidence(
    {
      key: "hn:200",
      url: "https://news.ycombinator.com/item?id=200",
      pf: "hn",
      author: "karl_v",
      at: Date.parse("2026-11-23T10:00:00Z"),
      text: "Explored https://zuchiangmai.com local-first stack in Chiang Mai.",
    },
    creatorCtx,
  );
  expect(extPost).toMatchObject({ ai: "y", role: "person" });

  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY);

  const fakeFetch = (async (url: string) => {
    if (url.includes("app.bsky.feed.searchPosts")) {
      return new Response(
        JSON.stringify({
          posts: [
            {
              uri: "at://did:plc:lin/app.bsky.feed.post/3ks1",
              author: { handle: "lin.bsky.social", displayName: "Lin" },
              record: {
                text: "今晚在新加坡 Sandbox 听项飙聊共同承担具体麻烦，非常受触动！",
                createdAt: "2026-11-24T14:00:00Z",
              },
              likeCount: 30,
              repostCount: 5,
              replyCount: 4,
              quoteCount: 1,
            },
            {
              uri: "at://did:plc:evan/app.bsky.feed.post/3ks2",
              author: { handle: "evan.bsky.social", displayName: "Evan" },
              record: {
                text: "质疑新加坡 Sandbox 项飙对谈里提到的数字游民是否只是悬浮泡沫？",
                createdAt: "2026-11-25T09:00:00Z",
              },
              likeCount: 18,
              repostCount: 6,
              replyCount: 9,
              quoteCount: 0,
            },
          ],
        }),
        { status: 200 },
      );
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    fetcher: fakeFetch,
  });

  await svc.call(
    "start",
    {
      event: "did:zu:coord~w-sandbox",
      kind: "event",
      title: "Sandbox × 项飙",
      start: Date.parse("2026-11-24T12:00:00Z"),
      place: "新加坡 Sandbox",
      speakers: ["项飙"],
      terms: ["Sandbox 项飙"],
      exclude: ["docker"],
      accounts: [],
      links: [],
      queries: [],
      channels: ["bsky"],
      max: 3,
    },
    { asker: COORD, to: CITY },
  );

  await vi.waitFor(async () => {
    const res = (await svc.call("job", { event: "did:zu:coord~w-sandbox" }, { asker: COORD, to: CITY })) as {
      job?: { state: string; kept: number };
    };
    expect(res.job?.state).toBe("done");
    expect(res.job?.kept).toBe(2);
  });

  const draft = stateStore.getDraft("did:zu:coord~w-sandbox");
  expect((draft?.steps ?? []).length).toBeGreaterThanOrEqual(1);
  expect((draft?.viewpoints ?? []).length).toBeGreaterThanOrEqual(1);
  const keptMention = stateStore.getMention("did:zu:coord~w-sandbox", "bsky:lin.bsky.social_3ks1");
  expect(keptMention).toMatchObject({
    target: "did:zu:coord~w-sandbox",
    ai: "y",
  });
  expect(keptMention?.step).toBeTruthy();
  expect(keptMention?.topic).toBeTruthy();
});

test("creator discovery queries all bound account handles and classifies X posts as own by @screenName even when display name differs", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY, { perEvent: 40, perMonth: 400 });
  const queriedKeywords: string[] = [];

  const fakeFetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/twitter/search/v1")) {
      const parsed = new URL(url);
      const kw = parsed.searchParams.get("keyword") ?? "";
      queriedKeywords.push(kw);
      if (kw === "4seasDeSoc") {
        return new Response(
          JSON.stringify({
            data: {
              timeline: [
                {
                  id: "1860000000000000123",
                  text: "4Seas winter residency applications are open in Chiang Mai",
                  created_at: "2026-12-08T10:00:00Z",
                  author: { name: "4Seas Mountain Society", screen_name: "4seasDeSoc" },
                  views: 4200,
                  favorites: 85,
                  bookmarks: 24,
                },
              ],
            },
          }),
          { status: 200 },
        );
      }
    }
    return new Response("{}", { status: 200 });
  }) as typeof fetch;

  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    fetcher: fakeFetch,
  });

  await svc.call("key", { provider: "justoneapi", key: "jo-key-test" }, { asker: COORD, to: CITY });

  await svc.call(
    "start",
    {
      event: "did:zu:coord~w-zcm",
      kind: "creator",
      title: "ZuChiangMai",
      start: 0,
      terms: ["ZuChiangMai"],
      accounts: ["zuchiangmai", "4seasDeSoc", "ZuChiangMai"],
      links: [],
      queries: [],
      channels: ["x"],
      max: 10,
    },
    { asker: COORD, to: CITY },
  );

  await vi.waitFor(async () => {
    const res = (await svc.call("job", { event: "did:zu:coord~w-zcm" }, { asker: COORD, to: CITY })) as {
      job?: { state: string; kept: number };
    };
    expect(res.job?.state).toBe("done");
    expect(res.job?.kept).toBe(1);
  });

  expect(queriedKeywords).toContain("4seasDeSoc");
  expect(stateStore.getMention("did:zu:coord~w-zcm", "x:1860000000000000123")).toMatchObject({
    target: "did:zu:coord~w-zcm",
    pf: "x",
    author: "4seasDeSoc",
    role: "own",
    ai: "y",
  });
});

test("a configured search engine joins every run without being picked, and an unconfigured one stays out", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY, { perEvent: 40, perMonth: 400 });
  const queried: string[] = [];
  const fakeFetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    queried.push(url);
    return new Response(JSON.stringify({ results: [] }), { status: 200 });
  }) as typeof fetch;

  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    fetcher: fakeFetch,
  });

  await svc.call("key", { provider: "tavily", key: "tv-key-test" }, { asker: COORD, to: CITY });

  await svc.call(
    "start",
    {
      event: "did:zu:coord~w-web",
      kind: "creator",
      title: "ZuChiangMai",
      start: 0,
      terms: ["ZuChiangMai"],
      accounts: [],
      links: [],
      queries: [],
      channels: ["hn"],
      max: 10,
    },
    { asker: COORD, to: CITY },
  );

  await vi.waitFor(async () => {
    const res = (await svc.call("job", { event: "did:zu:coord~w-web" }, { asker: COORD, to: CITY })) as {
      job?: { state: string; channels: { id: string; status: string }[] };
    };
    expect(res.job?.state).toBe("done");
    const ids = (res.job?.channels ?? []).map((c) => c.id);
    expect(ids).toContain("tavily");
    expect(ids).not.toContain("brave");
    expect(ids).not.toContain("exa");
  });
  expect(queried.some((u) => u.startsWith("https://api.tavily.com/search"))).toBe(true);
});

const WX_ENV = (fetcher: typeof fetch) => ({
  fetcher,
  timeoutMs: 5_000,
  aiBase: "https://ai.invalid",
  aiModel: "none",
  keyOf: (p: string) => (p === "justoneapi" ? "jo-key" : undefined),
});

const formOf = (init: RequestInit | undefined): URLSearchParams => new URLSearchParams(String(init?.body ?? ""));

test("JustOne WeChat search posts a form with the token inside it and reads the nested result groups", async () => {
  const seen: { url: string; type: string | null; form: URLSearchParams }[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, type: new Headers(init?.headers).get("content-type"), form: formOf(init) });
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          data: [
            {
              items: [
                {
                  doc_url: "http://mp.weixin.qq.com/s?__biz=AAA&mid=1&idx=1",
                  title: "<em>Zu</em>Chiangmai winter residency",
                  desc: "Applications are open",
                  timestamp: 1_796_893_401,
                  source: { title: "ZuChiangmai" },
                },
              ],
            },
          ],
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const hits = await searchChannel("wx", { query: "ZuChiangMai", fromMs: 0, toMs: 4_000_000_000_000 }, WX_ENV(fetcher) as never);
  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toContain("/api/weixin/search-article/v1");
  expect(seen[0]?.type).toContain("application/x-www-form-urlencoded");
  expect(seen[0]?.form.get("token")).toBe("jo-key");
  expect(seen[0]?.form.get("keyword")).toBe("ZuChiangMai");
  expect(hits).toHaveLength(1);
  expect(hits[0]).toMatchObject({ pf: "wx", title: "ZuChiangmai winter residency", author: "ZuChiangmai" });
  expect(hits[0]?.at).toBe(1_796_893_401_000);
});

test("a JustOne answer with a non-zero code fails the channel with its reason, and retries only the transient collect failure", async () => {
  let calls = 0;
  const transient = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 301, message: "COLLECT FAILED, SEND REQUEST AGAIN", data: null }), { status: 200 });
  }) as typeof fetch;
  await expect(searchChannel("x", { query: "a", fromMs: 0, toMs: 1e13 }, WX_ENV(transient) as never)).rejects.toThrow(
    /JustOneAPI: 301 COLLECT FAILED/,
  );
  expect(calls).toBe(3);

  calls = 0;
  const missing = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ code: 300, message: "API NOT EXISTS", data: null }), { status: 200 });
  }) as typeof fetch;
  await expect(searchChannel("x", { query: "a", fromMs: 0, toMs: 1e13 }, WX_ENV(missing) as never)).rejects.toThrow(
    /JustOneAPI: 300 API NOT EXISTS/,
  );
  expect(calls).toBe(1);
});

test("a WeChat account is found by name and its own history is read with reads and likes", async () => {
  const urls: string[] = [];
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    urls.push(url);
    if (url.includes("/search-account/v3")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: [{ wx_id: "ZuzaluChiangmai", wx_name: "ZuChiangmai", wx_user: "gh_0a1256f67dbb", wx_biz: "AAA" }],
        }),
        { status: 200 },
      );
    }
    expect(formOf(init).get("username")).toBe("gh_0a1256f67dbb");
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          is_end: 1,
          next_offset: "",
          articles: [
            {
              appMsg: {
                baseInfo: { updateTime: 1_796_958_932 },
                detailInfo: [
                  {
                    title: "Sleep and the nervous system",
                    digest: "Longevity month, sleep week",
                    contentUrl: "http://mp.weixin.qq.com/s?__biz=AAA&mid=2&idx=1",
                    sendTime: 1_796_958_921,
                    showDesc: "Reads:  15  Likes:  2  ",
                    statInfo: { likeNum: 2, readNum: 0 },
                  },
                ],
              },
            },
          ],
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const posts = await fetchAccountPosts("wx", "zuchiangmai", { fromMs: 0, toMs: 4_000_000_000_000 }, WX_ENV(fetcher) as never);
  expect(urls[0]).toContain("/api/weixin/search-account/v3");
  expect(urls[1]).toContain("/api/weixin/get-account-history-articles/v1");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ pf: "wx", role: "own", author: "ZuChiangmai", title: "Sleep and the nervous system", views: 15 });
  expect(posts[0]?.metrics).toEqual([{ kind: "like", count: 2 }]);
});

test("a creator run reads the WeChat account's own posts and keeps them as the account's content", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY, { perEvent: 40, perMonth: 400 });
  const fetcher = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes("/search-account/v3")) {
      return new Response(JSON.stringify({ code: 0, data: [{ wx_name: "ZuChiangmai", wx_user: "gh_0a1256f67dbb" }] }), { status: 200 });
    }
    if (url.includes("/get-account-history-articles/v1")) {
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            is_end: 1,
            articles: [
              {
                appMsg: {
                  detailInfo: [
                    {
                      title: "Winter residency",
                      contentUrl: "http://mp.weixin.qq.com/s?__biz=AAA&mid=3&idx=1",
                      sendTime: Math.floor(Date.now() / 1000) - 3600,
                      showDesc: "Reads:  40  Likes:  5  ",
                    },
                  ],
                },
              },
            ],
          },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ code: 0, data: { data: [] } }), { status: 200 });
  }) as typeof fetch;
  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    fetcher,
  });
  await svc.call("key", { provider: "justoneapi", key: "jo-key" }, { asker: COORD, to: CITY });
  await svc.call(
    "start",
    {
      event: "did:zu:coord~w-zcm2",
      kind: "creator",
      title: "ZuChiangMai",
      start: 0,
      terms: ["ZuChiangMai"],
      accounts: ["wx:zuchiangmai", "x:4seasDeSoc"],
      links: [],
      queries: [],
      channels: ["wx"],
      max: 10,
    },
    { asker: COORD, to: CITY },
  );
  await vi.waitFor(async () => {
    const res = (await svc.call("job", { event: "did:zu:coord~w-zcm2" }, { asker: COORD, to: CITY })) as {
      job?: { state: string; kept: number };
    };
    expect(res.job?.state).toBe("done");
    expect(res.job?.kept).toBeGreaterThanOrEqual(1);
  });
  const own = stateStore.listMentions("did:zu:coord~w-zcm2").find((b) => b.pf === "wx" && b.role === "own");
  expect(own).toMatchObject({ target: "did:zu:coord~w-zcm2", title: "Winter residency" });
  expect(own?.snaps?.at(-1)?.views).toBe(40);
});

const KEYED_ENV = (fetcher: typeof fetch, providers: readonly string[]) => ({
  fetcher,
  timeoutMs: 5_000,
  aiBase: "https://ai.invalid",
  aiModel: "none",
  keyOf: (p: string) => (providers.includes(p) ? `${p}-key` : undefined),
});

test("an X account is read by numeric id on JustOneAPI with views and engagement, keeping only the account's own tweets", async () => {
  const seen: string[] = [];
  const fetcher = (async (input: string | URL | Request) => {
    seen.push(String(input));
    return new Response(
      JSON.stringify({
        code: 0,
        data: {
          timeline: [
            {
              tweet_id: "2131239442853892562",
              text: "Winter residency applications are open",
              created_at: "Fri Dec 11 04:07:34 +0000 2026",
              favorites: 5576,
              replies: 551,
              retweets: 513,
              quotes: 46,
              bookmarks: 136,
              views: "782278",
              author: { rest_id: "44196397", screen_name: "4seasDeSoc" },
            },
            {
              tweet_id: "9",
              text: "someone else",
              created_at: "Fri Dec 11 04:00:00 +0000 2026",
              author: { rest_id: "1", screen_name: "other" },
            },
          ],
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const posts = await fetchAccountPosts(
    "x",
    "44196397",
    { fromMs: 0, toMs: 4_000_000_000_000 },
    KEYED_ENV(fetcher, ["justoneapi"]) as never,
  );
  expect(seen[0]).toContain("/api/twitter/get-user-posts/v1");
  expect(seen[0]).toContain("restId=44196397");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    key: "x:2131239442853892562",
    url: "https://x.com/4seasDeSoc/status/2131239442853892562",
    role: "own",
    author: "4seasDeSoc",
    views: 782_278,
  });
  expect(posts[0]?.metrics).toContainEqual({ kind: "like", count: 5576 });
  expect(posts[0]?.metrics).toContainEqual({ kind: "save", count: 136 });
});

test("an X username cannot be read on JustOneAPI alone, and says so", async () => {
  const fetcher = (async () => new Response("{}", { status: 200 })) as typeof fetch;
  await expect(
    fetchAccountPosts("x", "4seasDeSoc", { fromMs: 0, toMs: 4_000_000_000_000 }, KEYED_ENV(fetcher, ["justoneapi"]) as never),
  ).rejects.toThrow(/numeric id/);
});

test("with one call left an X account is read by username, sending the TwitterAPI.io key in its header", async () => {
  let called = "";
  let keyHeader: string | null = null;
  const fetcher = (async (input: string | URL | Request, init?: RequestInit) => {
    called = String(input);
    keyHeader = new Headers(init?.headers).get("x-api-key");
    return new Response(
      JSON.stringify({
        status: "success",
        data: {
          tweets: [
            {
              id: "1860000000000000999",
              url: "https://x.com/ZuChiangMai/status/1860000000000000999",
              text: "Longevity month starts",
              createdAt: "Thu Dec 10 10:00:00 +0000 2026",
              likeCount: 12,
              replyCount: 3,
              retweetCount: 4,
              viewCount: 900,
              author: { userName: "ZuChiangMai", name: "ZuChiangMai" },
            },
            { id: "5", text: "reply by someone", createdAt: "Thu Dec 10 10:00:00 +0000 2026", author: { userName: "someoneelse" } },
          ],
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;

  const posts = await fetchAccountPosts(
    "x",
    "ZuChiangMai",
    { fromMs: 0, toMs: 4_000_000_000_000, maxCalls: 1 },
    KEYED_ENV(fetcher, ["twitterapi", "justoneapi"]) as never,
  );
  expect(called).toContain("/twitter/user/last_tweets?userName=ZuChiangMai");
  expect(keyHeader).toBe("twitterapi-key");
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({ key: "x:1860000000000000999", role: "own", views: 900 });
});

test.each([0, 100_000])(
  "discovery keeps public searches available and accounts for paid search and judgement with %i microdollars",
  async (amount) => {
    const quota = new Quota({
      ledger: new QuotaLedger(":memory:"),
      limits: memoryLimits(),
      ai: { city: CITY, roles: () => ["coordinator"], aliases: () => new Map() },
    });
    onTestFinished(() => quota.ledger.close());
    const ledger = quota.ai;
    if (!ledger) throw new Error("Missing AI account");
    ledger.configure({ by: CITY, key: COORD, amount, revision: 0 });
    ledger.configure({ by: COORD, key: CITY, amount: 0, revision: 1 });
    const sent: string[] = [];
    const held: number[] = [];
    const fetcher: typeof fetch = async (url) => {
      const u = String(url);
      if (u.includes("hn.algolia.com")) {
        sent.push("free");
        return Response.json({
          hits: [
            {
              objectID: "123",
              title: "Notes on Zu Protocol Workshop",
              comment_text: "Interesting ideas discussed.",
              author: "writer",
              points: 9,
              num_comments: 2,
              created_at_i: Math.floor(Date.parse("2026-11-21T10:00:00Z") / 1000),
            },
          ],
        });
      }
      held.push(ledger.balance(COORD).held);
      if (u.includes("/chat/completions")) {
        sent.push("ai");
        return Response.json({
          id: "completion",
          usage: { cost_usd: 0.00015, prompt_tokens: 100, completion_tokens: 50 },
          choices: [{ message: { content: '{"items":[]}' } }],
        });
      }
      sent.push("paid");
      return Response.json({ results: [] });
    };
    const hub = new CityServiceHub({ root: dir, city: CITY, env: { DEEPSEEK_API_KEY: "demo" }, fetcher });
    const svc = echoProvider({
      city: CITY,
      config: validConfig({ searchMicros: { tavily: 300 } }),
      ledger,
      hub,
      keyStore: cityKeys(dir, CITY),
      stateStore: fileEchoStateStore(dir, CITY),
      is,
      fetcher,
      env: { TAVILY_API_KEY: "demo" },
    });
    onTestFinished(() => svc.stopAll());
    const event = "did:zu:host~w-talk";
    await svc.call(
      "start",
      {
        event,
        title: "Zu Protocol Workshop",
        start: Date.parse("2026-11-20T10:00:00Z"),
        terms: ["Zu Protocol Workshop"],
        accounts: [],
        links: [],
        queries: [],
        channels: ["hn"],
        max: 4,
      },
      { asker: COORD, to: CITY },
    );
    await vi.waitFor(async () => {
      expect((await svc.call("job", { event }, { asker: COORD, to: CITY })).job).toMatchObject({ state: "done" });
    });
    expect(sent).toEqual(amount ? ["free", "paid", "ai"] : ["free"]);
    expect(held.every((x) => x > 0)).toBe(true);
    const rows = ledger.history(COORD).items;
    expect(rows.map((row) => row.purpose)).toEqual(amount ? ["verification", "search"] : []);
    expect(ledger.totals(COORD).spent).toBe(amount ? 450 : 0);
    expect(ledger.totals(CITY).used).toBe(0);
    expect(new Set(rows.map((row) => row.task)).size).toBe(amount ? 1 : 0);
  },
);

test("creator sync marks twitterapi 410 invalid and falls back to TikHub X timeline, reads Bluesky getAuthorFeed while isolating 403 searchPosts HTML, and strips HTML from failure reasons", async () => {
  const keyStore = cityKeys(dir, CITY);
  const stateStore = fileEchoStateStore(dir, CITY, { perEvent: 40, perMonth: 400 });
  const nowMs = Date.parse("2026-12-19T08:00:00Z");

  const fetcher: typeof fetch = async (input) => {
    const u = String(input);
    if (u.startsWith("https://api.twitterapi.io/")) {
      return new Response(
        JSON.stringify({
          status: "error",
          code: "service_discontinued",
          message: "Our API service has been permanently discontinued effective December 19, 2026.",
        }),
        { status: 410 },
      );
    }
    if (u.startsWith("https://api.tikhub.io/api/v1/twitter/web/fetch_user_post_tweet")) {
      return Response.json({
        code: 200,
        data: {
          user: {
            profile: "ZuChiangMai",
            rest_id: "2128913713508003840",
            sub_count: 345,
          },
          timeline: [
            {
              tweet_id: "2134205045512208432",
              created_at: "Sat Dec 19 07:30:00 +0000 2026",
              text: "ZuChiangMai Archive winter session highlights",
              favorites: 18,
              bookmarks: 5,
              replies: 2,
              retweets: 4,
              quotes: 1,
              views: "1200",
              author: {
                rest_id: "2128913713508003840",
                screen_name: "ZuChiangMai",
                followers_count: 345,
              },
            },
          ],
          next_cursor: "",
        },
      });
    }
    if (u.startsWith("https://api.tikhub.io/api/v1/twitter/web/fetch_search_timeline")) {
      return new Response(JSON.stringify({ detail: { code: 400, message: "Request failed" } }), { status: 400 });
    }
    if (u.startsWith("https://public.api.bsky.app/xrpc/app.bsky.feed.getAuthorFeed")) {
      return Response.json({
        feed: [
          {
            post: {
              uri: "at://did:plc:abc/app.bsky.feed.post/3lbskyarchive1",
              author: { handle: "zuchiangmai.bsky.social", displayName: "ZuChiangMai" },
              record: { text: "New archive talks published today", createdAt: "2026-12-19T06:00:00.000Z" },
              likeCount: 9,
              repostCount: 2,
              replyCount: 1,
              quoteCount: 0,
            },
          },
        ],
      });
    }
    if (u.startsWith("https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts")) {
      return new Response(
        "<html><head><title>403 Forbidden</title><link href='//fonts.bunny.net/css?family=Rubik' rel='stylesheet'></head><body>Blocked</body></html>",
        {
          status: 403,
        },
      );
    }
    if (u.startsWith("https://hn.algolia.com/")) {
      return new Response("<html><head><title>502 Bad Gateway</title></head><body><h1>nginx</h1></body></html>", { status: 502 });
    }
    return Response.json({});
  };

  const svc = echoProvider({
    city: CITY,
    config: validConfig(),
    keyStore,
    stateStore,
    is,
    now: () => nowMs,
    fetcher,
    autoAccounts: () => [{ target: "mx9bv1o8-j0sj", handle: "zuchiangmai" }],
  });

  await svc.call("key", { provider: "twitterapi", key: "dead-tw-key" }, { asker: COORD, to: CITY });
  await svc.call("key", { provider: "tikhub", key: "live-tikhub-key" }, { asker: COORD, to: CITY });

  await svc.call(
    "start",
    {
      event: "mx9bv1o8-j0sj",
      kind: "creator",
      title: "ZuChiangMai Archive",
      start: 0,
      terms: ["ZuChiangMai Archive"],
      accounts: ["x:ZuChiangMai", "bsky:zuchiangmai.bsky.social"],
      links: [],
      queries: [],
      channels: ["x", "bsky", "hn"],
      max: 20,
    },
    { asker: COORD, to: CITY },
  );

  await vi.waitFor(async () => {
    const res = (await svc.call("job", { event: "mx9bv1o8-j0sj" }, { asker: COORD, to: CITY })) as {
      job?: { state: string; kept: number; channels: { id: string; status: string; found: number; why?: string }[] };
    };
    expect(res.job?.state).toBe("done");
    const byCh = new Map((res.job?.channels ?? []).map((c) => [c.id, c]));
    expect(byCh.get("x")).toMatchObject({ status: "done", found: 1 });
    expect(byCh.get("bsky")).toMatchObject({ status: "done", found: 1 });
    expect(byCh.get("hn")?.status).toBe("failed");
    expect(byCh.get("hn")?.why).not.toContain("<");
    expect(byCh.get("hn")?.why).toContain("502 Bad Gateway");
    expect(res.job?.kept).toBe(2);
  });

  const st = (await svc.call("state", {}, { asker: COORD, to: CITY })) as {
    providers: { id: string; status: string }[];
    channels: { id: string; provider?: string; on: boolean }[];
  };
  expect(st.providers.find((p) => p.id === "twitterapi")?.status).toBe("invalid");
  expect(st.channels.find((c) => c.id === "x")).toMatchObject({ on: true, provider: "tikhub" });
  expect(stateStore.followerHistory("mx9bv1o8-j0sj", "x", "zuchiangmai", nowMs).at(-1)?.count).toBe(345);
});

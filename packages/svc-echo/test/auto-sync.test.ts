import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { cityKeys } from "@pol/svc-kit";
import { bodyCid, encode, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { expect, onTestFinished, test, vi } from "vitest";
import { type Account, readWatches, watchedAccounts } from "../src/auto-sync.ts";
import { Config, type EchoStoredMention, echoProvider, fileEchoStateStore } from "../src/index.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const DAY = 86400000;
const START = Date.UTC(2026, 11, 16, 12);
const author = { userName: "Zuzalu", id: "12345788889999" };
const post = (id: string, at = START) => ({
  id,
  author,
  text: "Community update",
  createdAt: new Date(at).toISOString(),
  retweeted_tweet: null,
});

function fixture(settings: Record<string, number> = {}) {
  const root = mkdtempSync(join(tmpdir(), "echo-auto-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const accounts: Account[] = [{ target: "one", handle: "zuzalu" }];
  const keys = cityKeys(root, CITY);
  const wechat = vi.fn((_path: string, _form: URLSearchParams) => Response.json({ code: 0, data: [] }));
  let now = START;
  const urls: URL[] = [];
  const rows = new Map<string, EchoStoredMention>();
  const sign = vi.fn((mention: EchoStoredMention) => {
    rows.set(mention.key, mention);
  });
  const history = vi.fn((_url: URL) => Response.json({ tweets: [post("99", START - DAY * 8)] }));
  const replies = vi.fn((_url: URL) => Response.json({ tweets: [] }));
  const latest = vi.fn(() => Response.json({ tweets: [post("1"), post("2")] }));
  const timeline = vi.fn(() => Response.json({ data: { tweets: [post("1")] } }));
  const start = () => {
    const rawState = fileEchoStateStore(root, CITY);
    const state = {
      ...rawState,
      upsertMention(mention: EchoStoredMention) {
        sign(mention);
        const saved = rawState.upsertMention(mention);
        rows.set(saved.key, saved);
        return saved;
      },
    };
    const config = Config["~standard"].validate(settings) as { value: Config };
    const svc = echoProvider({
      city: CITY,
      config: config.value,
      keyStore: keys,
      stateStore: state,
      is: () => true,
      env: { TWITTERAPI_KEY: "test", BRAVE_API_KEY: "test" },
      now: () => now,
      autoAccounts: () => accounts,
      fetcher: async (input, init) => {
        const url = new URL(String(input));
        urls.push(url);
        if (url.hostname === "api.justoneapi.com") return wechat(url.pathname, new URLSearchParams(String(init?.body)));
        if (url.pathname.endsWith("/info")) {
          const requested = url.searchParams.get("userName") ?? "";
          return Response.json({
            data: requested.toLowerCase() === "partner" ? { userName: "partner", id: "66" } : author,
          });
        }
        if (url.pathname.endsWith("/last_tweets")) return timeline();
        if (url.pathname.includes("/tweet/replies")) return replies(url);
        if (url.searchParams.get("queryType") !== "Latest") throw Error("unexpected paid search");
        if ((url.searchParams.get("query") || "").includes("until_time:" + String(Math.floor(now / 1000) + 1))) return latest();
        return history(url);
      },
    });
    onTestFinished(() => svc.stopAll());
    return { svc, state };
  };
  return {
    ...start(),
    start,
    urls,
    rows,
    accounts,
    keys,
    wechat,
    sign,
    replies,
    history,
    latest,
    timeline,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function wxWatch() {
  return watchedAccounts(
    [
      {
        target: "one",
        by: CITY,
        body: {
          kind: "creator",
          handles: [
            { pf: "wx", handle: "@Zuzalu", mode: "auto" },
            { pf: "wx", handle: "zuzalu" },
            { pf: "wx", handle: "private", mode: "link_only" },
            { pf: "wx", handle: "biz-12345678" },
          ],
        },
      },
    ],
    (by) => by === CITY,
    () => false,
  );
}

const wxPage = (reads: number, next = "") =>
  Response.json({
    code: 0,
    data: {
      articles: [
        {
          appMsg: {
            detailInfo: [
              {
                title: "Community update",
                contentUrl: "https://mp.weixin.qq.com/s/AbCdEF12345",
                sendTime: (START - 8 * DAY) / 1000,
                statInfo: { readNum: reads },
              },
            ],
          },
        },
      ],
      next_offset: next,
      is_end: next ? 0 : 1,
    },
  });

test("WeChat daily refresh uses the city key, keeps article readings across restarts and never runs X history or profile calls", async () => {
  const h = fixture();
  h.accounts.splice(0, 1, ...wxWatch());
  expect(h.accounts).toEqual([{ target: "one", targets: ["one"], pf: "wx", handle: "zuzalu" }]);
  h.keys.write("justoneapi", "test-city");
  let views = 23;
  h.wechat.mockImplementation((path, form) => {
    expect(form.get("token")).toBe("test-city");
    if (path === "/api/weixin/search-account/v3")
      return Response.json({ code: 0, data: [{ wx_id: "Zuzalu", wx_name: "Community News", wx_user: "gh_abc123" }] });
    expect(path).toBe("/api/weixin/get-account-history-articles/v1");
    expect(form.get("username")).toBe("gh_abc123");
    return wxPage(views);
  });
  await h.svc.syncDue();
  expect(h.state.usageOf("2026-12")).toBe(2);
  expect(await h.svc.call("state", {}, { asker: CITY, to: CITY })).toMatchObject({
    sync: [{ pf: "wx", handle: "zuzalu", lastSuccess: START, count: 1, coverage: "recent" }],
    audiences: [],
  });
  h.svc.stopAll();
  const { svc, state } = h.start();
  h.advance(DAY / 2);
  await svc.syncDue();
  expect(h.urls).toHaveLength(2);
  views = 37;
  h.advance(DAY / 2);
  await svc.syncDue();
  expect([...h.rows.values()]).toMatchObject([
    {
      pf: "wx",
      role: "own",
      author: "zuzalu",
      snaps: [
        { at: START, views: 23 },
        { at: START + DAY, views: 37 },
      ],
    },
  ]);
  expect(state.syncProgress("one", "zuzalu").refreshed).toBe(0);
  expect(state.usageOf("2026-12")).toBe(h.urls.length);
});

test("WeChat respects the last allowed call and skips removed watches before writing", async () => {
  const h = fixture();
  h.accounts.splice(0, 1, { target: "one", pf: "wx", handle: "gh_abc123" });
  h.keys.write("justoneapi", "test");
  h.state.writeSettings({ perEvent: 40, perMonth: 10 });
  h.state.addUsage("2026-12", 7);
  h.wechat.mockReturnValueOnce(wxPage(31, "next"));
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(1);
  expect(h.state.usageOf("2026-12")).toBe(8);
  expect(h.rows.size).toBe(1);
  h.advance(DAY);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(1);
  h.state.writeSettings({ perEvent: 40, perMonth: 400 });
  h.wechat.mockImplementationOnce(() => {
    h.accounts.length = 0;
    return wxPage(45);
  });
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(2);
  expect(h.sign).toHaveBeenCalledTimes(1);
  expect(h.state.syncProgress("one", "wx:gh_abc123").refreshed).toBe(START);
});

test("WeChat pauses without a key or call allowance and isolates authentication errors from X", async () => {
  const h = fixture();
  h.accounts.splice(0, 1, { target: "one", pf: "wx", handle: "gh_abc123" });
  const status = () => h.svc.call("state", {}, { asker: CITY, to: CITY });
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(0);
  expect(await status()).toMatchObject({ sync: [{ pf: "wx", coverage: "paused" }] });
  h.keys.write("echo.justoneapi", "test");
  h.state.writeSettings({ perEvent: 40, perMonth: 10 });
  h.state.addUsage("2026-12", 8);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(0);
  expect(await status()).toMatchObject({ sync: [{ coverage: "paused" }] });
  h.state.writeSettings({ perEvent: 40, perMonth: 400 });
  h.wechat.mockReturnValueOnce(new Response(null, { status: 401 }));
  await expect(h.svc.syncDue()).rejects.toThrow();
  expect(h.state.isProviderInvalid("justoneapi")).toBe(true);
  expect(h.state.isProviderInvalid("twitterapi")).toBe(false);
  expect(await status()).toMatchObject({ sync: [{ coverage: "paused", lastSuccess: 0 }] });
  h.advance(DAY);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(1);
});

test("WeChat counts an overlapping article once and keeps provider messages out of job errors", async () => {
  const h = fixture();
  h.accounts.splice(0, 1, { target: "one", pf: "wx", handle: "gh_abc123" });
  h.keys.write("justoneapi", "test");
  h.wechat.mockReturnValueOnce(wxPage(25, "next")).mockReturnValueOnce(wxPage(25));
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(2);
  expect(h.sign).toHaveBeenCalledTimes(1);
  expect(h.state.syncProgress("one", "wx:gh_abc123").count).toBe(1);
  h.advance(DAY);
  h.wechat.mockReturnValueOnce(Response.json({ code: 403, message: "untrusted upstream detail" }));
  await expect(h.svc.syncDue()).rejects.toMatchObject({ status: 403, said: "" });
  expect(h.state.isProviderInvalid("justoneapi")).toBe(true);
});

test("WeChat never attributes a loose search result to a watched account", async () => {
  const h = fixture();
  h.accounts.splice(0, 1, { target: "one", pf: "wx", handle: "zuzalu" });
  h.keys.write("justoneapi", "test");
  h.wechat
    .mockReturnValueOnce(Response.json({ code: 0, data: [{ wx_id: "other", wx_name: "Other", wx_user: "gh_other" }] }))
    .mockReturnValue(wxPage(100));
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(1);
  expect(h.rows.size).toBe(0);
  expect(h.state.syncProgress("one", "wx:zuzalu")).toMatchObject({ coverage: "partial", refreshed: 0 });
});

test("one due job at a time, durable recent and historical progress, no web or reply searches", async () => {
  const h = fixture();
  await Promise.all([h.svc.syncDue(), h.svc.syncDue()]);
  expect([...h.rows.keys()]).toEqual(["x:1", "x:2"]);
  expect(h.urls).toHaveLength(3);
  expect(h.state.usageOf("2026-12")).toBe(3);
  expect(h.urls[1]?.searchParams.get("userId")).toBe(author.id);
  await h.svc.syncDue();
  expect(h.rows.has("x:99")).toBe(true);
  expect(h.urls).toHaveLength(4);
  h.svc.stopAll();
  const { svc } = h.start();
  await svc.syncDue();
  expect(h.urls).toHaveLength(4);
  h.advance(DAY / 2);
  await svc.syncDue();
  expect(h.urls).toHaveLength(6);
  expect(h.urls[4]?.searchParams.get("userId")).toBe(author.id);
});

test("history holds the original query for continuation and retries a rejected write", async () => {
  const h = fixture();
  await h.svc.syncDue();
  h.history.mockReturnValueOnce(Response.json({ tweets: [], has_next_page: true, next_cursor: "signed-page" }));
  await h.svc.syncDue();
  const first = h.urls.at(-1)?.searchParams.get("query");
  h.advance(DAY);
  await h.svc.syncDue();
  h.sign.mockImplementationOnce(() => {
    throw new Error("host busy");
  });
  await expect(h.svc.syncDue()).rejects.toThrow("host busy");
  expect(h.urls.at(-1)?.searchParams.get("cursor")).toBe("signed-page");
  h.advance(DAY);
  await h.svc.syncDue();
  await h.svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("cursor")).toBe("signed-page");
  expect(h.urls.at(-1)?.searchParams.get("query")).toBe(first);
  expect(h.rows.get("x:99")?.targets).toEqual(["one"]);
  h.advance(DAY);
  await h.svc.syncDue();
  await h.svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("query")).not.toBe(first);
});

test("background work deduplicates shared handles globally across targets in a single fetch", async () => {
  const h = fixture();
  h.accounts.push({ target: "two", handle: "zuzalu" });
  h.state.writeSettings({ perMonth: 7, perEvent: 4 });
  await h.svc.syncDue();
  expect(h.rows.get("x:1")?.targets).toEqual(["one", "two"]);
  expect(h.state.getMention("one", "x:1")?.targets).toEqual(["one", "two"]);
  expect(h.state.getMention("two", "x:1")?.targets).toEqual(["one", "two"]);
  expect(h.urls).toHaveLength(3);
  expect(h.state.usageOf("2026-12")).toBe(3);
});

test("unloading during a request stops subsequent requests and writes", async () => {
  const h = fixture();
  h.timeline.mockImplementationOnce(() => {
    h.svc.stopAll();
    return Response.json({ tweets: [post("4")] });
  });
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(2);
  expect(h.sign).not.toHaveBeenCalled();
  expect(h.state.getCursor?.("x:zuzalu")).toBeUndefined();
});

test("failure in one account does not starve the other or advance progress", async () => {
  const h = fixture();
  h.accounts.push({ target: "two", handle: "partner" });
  h.sign.mockImplementationOnce(() => {
    throw new Error("write failed");
  });
  await expect(h.svc.syncDue()).rejects.toThrow("write failed");
  expect(h.state.getCursor?.("x:zuzalu")).toBeUndefined();
  h.timeline.mockImplementationOnce(() =>
    Response.json({ data: { tweets: [{ ...post("1"), author: { userName: "partner", id: "66" } }] } }),
  );
  h.latest.mockImplementationOnce(() => Response.json({ tweets: [{ ...post("1"), author: { userName: "partner", id: "66" } }] }));
  await h.svc.syncDue();
  expect(h.rows.get("x:1")?.targets).toEqual(["two"]);
});

test("catalog sync finds a coordinator's signed creator watch and ignores another city, residents and link-only accounts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "echo-catalog-"));
  const storage = new Storage(dir, { now: () => START });
  onTestFinished(() => {
    storage.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const coordinator = "did:zu:dddddddddddddddddddddddd";
  const resident = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
  const accounts = {
    kind: "creator",
    handles: [
      { pf: "x", handle: "@ZuZalu" },
      { pf: "twitter", handle: "zuzalu" },
      { pf: "x", handle: "private", mode: "link_only" },
      { pf: "web", handle: "site" },
    ],
  };
  for (const [by, to, key] of [
    [coordinator, CITY, "one"],
    [resident, CITY, "own"],
    [coordinator, resident, "other"],
  ] as const) {
    const signer = secretKeySigner(new Uint8Array(32).fill(1));
    const body = bodyCid(accounts);
    const header = await signRecord({ by, to, type: "echo/watch", key, at: START - 100, prev: [], body }, signer);
    const store = storage.person(by);
    store.put(recordCid(header), encode(header), header);
    store.putBody(body, encode(accounts));
  }
  const list = readWatches(storage, CITY);
  expect(list).toHaveLength(2);
  const trusted = (by: string) => by === coordinator;
  expect(watchedAccounts(list, trusted, () => true)).toEqual([{ target: "one", targets: ["one"], handle: "zuzalu" }]);
  expect(watchedAccounts([...list, { by: coordinator, target: "one", body: { ...accounts, off: true } }], trusted, () => true)).toEqual([]);
  expect(
    watchedAccounts(
      list,
      () => false,
      () => true,
    ),
  ).toEqual([]);
});

test("disabled schedules and watches removed in flight cannot write posts", async () => {
  const disabled = fixture({ autoSyncMs: 0 });
  await disabled.svc.syncDue();
  expect(disabled.urls).toHaveLength(0);
  const h = fixture();
  h.timeline.mockImplementationOnce(() => {
    h.accounts.length = 0;
    return Response.json({ tweets: [post("1")] });
  });
  await h.svc.syncDue();
  expect(h.rows.size).toBe(0);
  expect(h.urls).toHaveLength(2);
  expect(h.state.syncProgress("one", "zuzalu").refreshed).toBe(0);
});

test("a stale history cursor restarts the same window rather than losing later pages", async () => {
  const h = fixture();
  await h.svc.syncDue();
  h.history.mockImplementation(() => Response.json({ tweets: [], has_next_page: true, next_cursor: "stuck" }));
  await h.svc.syncDue();
  const until = h.state.syncProgress("one", "zuzalu").untilMs;
  h.advance(DAY);
  await h.svc.syncDue();
  await expect(h.svc.syncDue()).rejects.toThrow("repeated history cursor");
  expect(h.state.syncProgress("one", "zuzalu")).toMatchObject({ untilMs: until, cursor: "" });
});

test("old historical windows roll forward after extended downtime", async () => {
  const h = fixture();
  await h.svc.syncDue();
  await h.svc.syncDue();
  h.advance(DAY * 110);
  await h.svc.syncDue();
  await h.svc.syncDue();
  const q = h.urls.at(-1)?.searchParams.get("query");
  expect(q).toContain("since_time:" + Math.floor((START + 96 * DAY) / 1000));
});

test("the first history tick continues the exact recent Latest query across restarts", async () => {
  const h = fixture();
  h.latest.mockReturnValueOnce(Response.json({ tweets: [post("2")], has_next_page: true, next_cursor: "resume" }));
  await h.svc.syncDue();
  const query = h.urls.at(-1)?.searchParams.get("query");
  h.svc.stopAll();
  h.advance(60000);
  const restarted = h.start();
  h.history.mockReturnValueOnce(Response.json({ tweets: [post("3", START - 5 * DAY)] }));
  await restarted.svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("cursor")).toBe("resume");
  expect(h.urls.at(-1)?.searchParams.get("query")).toBe(query);
  expect(h.rows.get("x:3")?.targets).toEqual(["one"]);
});

test("X refreshes at six hours with a separate daily history clock and read-only account totals", async () => {
  const h = fixture();
  await h.svc.syncDue();
  await h.svc.syncDue();
  h.advance(DAY / 4 - 1);
  await h.svc.syncDue();
  expect(h.urls.length).toBe(4);
  h.advance(1);
  await h.svc.syncDue();
  await h.svc.syncDue();
  expect(h.latest).toHaveBeenCalledTimes(2);
  expect(h.history).toHaveBeenCalledTimes(1);
  expect(await h.svc.call("state", {}, { asker: CITY, to: CITY })).toMatchObject({
    sync: [{ target: "one", pf: "x", handle: "zuzalu", lastSuccess: START + DAY / 4, count: 2, coverage: "backfilling" }],
  });
});

test("under pressure two accounts in one watch share Latest without crediting outsiders or reposts", async () => {
  const h = fixture();
  h.state.writeSettings({ perMonth: 200, perEvent: 40 });
  h.accounts.push({ target: "one", handle: "partner" });
  h.state.saveSyncProgress("one", "partner", {
    attempted: START - DAY / 4 + 30 * 60000,
    refreshed: START - DAY / 4,
    historyAttempted: 0,
    untilMs: 0,
    cursor: "",
  });
  h.latest.mockImplementation(() =>
    Response.json({
      tweets: [
        post("2"),
        { ...post("3"), author: { userName: "partner", id: "66" } },
        { ...post("4"), author: { userName: "outside", id: "7" } },
        { ...post("6"), retweeted_tweet: post("4") },
      ],
    }),
  );
  await h.svc.syncDue();
  expect(h.urls.some((u) => u.searchParams.get("query")?.includes("(from:zuzalu OR from:partner)"))).toBe(true);
  expect([...h.rows.keys()].sort()).toEqual(["x:1", "x:2", "x:3"]);
  expect(h.urls).toHaveLength(2);
  const state = await h.svc.call("state", {}, { asker: CITY, to: CITY });
  expect(state).toMatchObject({
    sync: [
      { lastSuccess: START, count: 2 },
      { lastSuccess: START, count: 1 },
    ],
  });
  h.advance(DAY / 4);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(3);
});

test("separate watches never share a grouped Latest result", async () => {
  const h = fixture();
  h.state.writeSettings({ perMonth: 200, perEvent: 40 });
  h.accounts.push({ target: "two", handle: "partner" });
  await h.svc.syncDue();
  expect(h.urls.every((u) => !u.searchParams.get("query")?.includes("partner"))).toBe(true);
});

test("an incomplete shared result preserves last success and gives each author an independent catch-up", async () => {
  const h = fixture();
  h.state.writeSettings({ perMonth: 200, perEvent: 40 });
  h.accounts.push({ target: "one", handle: "partner" });
  h.latest
    .mockReturnValueOnce(Response.json({ tweets: [post("1")], has_next_page: true, next_cursor: "first" }))
    .mockReturnValueOnce(Response.json({ tweets: [post("2")], has_next_page: true, next_cursor: "second" }));
  await h.svc.syncDue();
  expect(h.state.syncProgress("one", "zuzalu")).toMatchObject({ refreshed: 0, coverage: "partial" });
  h.advance(DAY / 4);
  await h.svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("query")).toMatch(/^from:zuzalu /);
});

test("automatic refresh and backfill store direct replies as people, keeping original history intact", async () => {
  const h = fixture();
  h.timeline.mockImplementationOnce(() => Response.json({ tweets: [{ ...post("1"), replyCount: 3 }] }));
  h.history.mockImplementationOnce(() => Response.json({ tweets: [{ ...post("99", START - DAY * 8), replyCount: 1 }] }));
  h.state.upsertMention({
    target: "one",
    key: "x:99",
    url: "https://x.com/Zuzalu/status/99",
    pf: "x",
    via: "search",
    by: CITY,
    updatedAt: START - DAY * 8,
    role: "own",
    ai: "y",
    title: "Known",
  });
  h.replies.mockImplementation((url) => {
    const parent = url.searchParams.get("tweetId");
    return Response.json({ tweets: [{ ...post(`7${parent}`), author: { userName: "reader" }, inReplyToId: parent }] });
  });
  await h.svc.syncDue();
  await h.svc.syncDue();
  expect(h.rows.get("x:71")).toMatchObject({ ai: "y", role: "person", kind: "reply", replyTo: "x:1" });
  expect(h.rows.get("x:799")).toMatchObject({ ai: "y", role: "person", kind: "reply", replyTo: "x:99" });
  expect(h.rows.get("x:99")?.title).toBe("Known");
  expect(h.state.syncProgress("one", "zuzalu").count).toBe(2);
  expect(h.state.usageOf("2026-12")).toBe(6);
});

test("reply sampling yields to the account budget", async () => {
  const h = fixture();
  h.state.writeSettings({ perEvent: 3, perMonth: 400 });
  h.timeline.mockImplementationOnce(() => Response.json({ tweets: [{ ...post("1"), replyCount: 3 }] }));
  await h.svc.syncDue();
  expect(h.replies).not.toHaveBeenCalled();
  expect(h.urls).toHaveLength(3);
});

test("the active watch sees one exact audience sample per refresh and a signed change only after a baseline", async () => {
  const h = fixture();
  const read = async () => ((await h.svc.call("state", {}, { asker: CITY, to: CITY })) as { audiences: unknown[] }).audiences;
  const tweets = (followers: number) => ({ tweets: ["1", "2"].map((id) => ({ ...post(id), author: { ...author, followers } })) });
  h.latest.mockImplementationOnce(() => Response.json(tweets(42)));
  await h.svc.syncDue();
  const first = { target: "one", pf: "x", handle: "zuzalu", at: START, followers: 42, history: [{ at: START, count: 42 }] };
  expect(await read()).toEqual([first]);
  expect(h.urls).toHaveLength(3);
  h.history.mockImplementationOnce(() => Response.json(tweets(234)));
  await h.svc.syncDue();
  expect(await read()).toEqual([first]);
  h.advance(DAY / 4);
  h.latest.mockImplementationOnce(() => Response.json(tweets(0)));
  await h.svc.syncDue();
  expect(await read()).toEqual([
    { ...first, at: START + DAY / 4, followers: 0, change: -42, history: [...first.history, { at: START + DAY / 4, count: 0 }] },
  ]);
  h.accounts.splice(0, 1, { target: "other", handle: "zuzalu" });
  expect(await read()).toEqual([
    {
      ...first,
      target: "other",
      at: START + DAY / 4,
      followers: 0,
      change: -42,
      history: [...first.history, { at: START + DAY / 4, count: 0 }],
    },
  ]);
});

test("a missing audience gets at most one idle profile check daily, across restarts, with quota reserved for posts", async () => {
  const h = fixture();
  h.state.putCursor?.("x:zuzalu", { sinceAt: 0, lastFetchedAt: 0, sourceId: author.id });
  await h.svc.syncDue();
  await h.svc.syncDue();
  h.advance(DAY / 24);
  const before = h.urls.length;
  h.state.writeSettings({ perEvent: 40, perMonth: 125 });
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(before);
  h.state.writeSettings({ perEvent: 40, perMonth: 400 });
  await h.svc.syncDue();
  expect(h.urls.at(-1)?.pathname).toBe("/twitter/user/info");
  expect(h.state.usageOf("2026-12")).toBe(before + 1);
  h.svc.stopAll();
  const restarted = h.start();
  await restarted.svc.syncDue();
  expect(h.urls).toHaveLength(before + 1);
});

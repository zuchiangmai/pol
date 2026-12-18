import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cityKeys } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { Config, type EchoStoredMention, echoProvider, fileEchoStateStore } from "../src/index.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const CTX = { asker: "did:zu:dddddddddddddddddddddddd", to: CITY };
const EVENT = "creator-1";
const ACCOUNT = "x:zuzalu";
const NOW = Date.UTC(2026, 11, 16, 12);
const DAY = 86_400_000;
const author = { userName: "Zuzalu", id: "987654321012345678" };

const secondAuthor = { userName: "ZuChiangMai", id: "987" };

function post(id: string, daysAgo: number) {
  return { id, text: `Update ${id}`, author, createdAt: new Date(NOW - daysAgo * DAY).toISOString() };
}

function harness() {
  const root = mkdtempSync(join(tmpdir(), "echo-cursor-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const rawStateStore = fileEchoStateStore(root, CITY);
  const sign = vi.fn((_key: string, _mention: EchoStoredMention) => {});
  const stateStore = {
    ...rawStateStore,
    upsertMention(mention: EchoStoredMention) {
      sign(mention.key, mention);
      return rawStateStore.upsertMention(mention);
    },
  };
  const config = Config["~standard"].validate({}) as { value: Config };
  const requested: URL[] = [];
  const timeline = vi.fn(() => Response.json({ data: { tweets: [post("10", 0), post("1", 10)] } }));
  const replies = vi.fn((_url: URL) => Response.json({ tweets: [] }));
  const top = vi.fn(() => Response.json({ tweets: [] }));
  const svc = echoProvider({
    city: CITY,
    config: config.value,
    keyStore: cityKeys(root, CITY),
    stateStore,
    autoAccounts: () => [{ target: EVENT, handle: "zuzalu" }],
    is: () => true,
    env: { TWITTERAPI_KEY: "demo" },
    now: () => NOW,
    fetcher: async (input) => {
      const url = new URL(String(input));
      requested.push(url);
      if (url.pathname === "/twitter/user/info")
        return Response.json({
          status: "success",
          data: url.searchParams.get("userName") === secondAuthor.userName ? secondAuthor : author,
        });
      if (url.pathname === "/twitter/user/last_tweets") return timeline();
      if (url.pathname.includes("/tweet/replies")) return replies(url);
      if (url.searchParams.get("queryType") === "Top") return top();
      return Response.json({ tweets: [] });
    },
  });
  onTestFinished(() => svc.stopAll());
  const run = async (max = 10, channels = ["x"], accounts = [ACCOUNT], event = EVENT, links: string[] = []) => {
    await svc.call(
      "start",
      { event, kind: "creator", title: "Zuzalu", start: 0, terms: [], accounts, links, queries: [], channels, max },
      CTX,
    );
    return vi.waitFor(() => {
      const job = stateStore.getJob(event);
      expect(job?.finishedAt).toBeDefined();
      return job;
    });
  };
  return { stateStore, replies, timeline, top, sign, requested, run, stop: () => svc.call("stop", { event: EVENT }, CTX) };
}

test("failed host writes keep older X posts eligible for the next run", async () => {
  const h = harness();
  h.sign
    .mockImplementationOnce(() => {})
    .mockImplementationOnce(() => {
      throw new Error("write failed");
    });
  expect(await h.run()).toMatchObject({ state: "failed", error: "write failed" });
  expect(h.stateStore.getCursor?.(ACCOUNT)).toBeUndefined();
  h.sign.mockClear();
  expect(await h.run()).toMatchObject({ state: "done", kept: 2 });
  expect(h.sign).toHaveBeenCalledWith("x:1", expect.objectContaining({ role: "own" }));
  expect(h.stateStore.getCursor?.(ACCOUNT)).toMatchObject({ sinceAt: NOW, sourceId: author.id });
});

test("stopping during host writes preserves the cursor for a full retry", async () => {
  const h = harness();
  h.sign.mockImplementationOnce(() => {
    void h.stop();
  });
  expect(await h.run()).toMatchObject({ state: "stopped" });
  expect(h.stateStore.getCursor?.(ACCOUNT)).toBeUndefined();
  expect(h.sign).toHaveBeenCalledTimes(1);
  expect(await h.run()).toMatchObject({ state: "done", kept: 2 });
});

test("the X timeline reuses the numeric account ID and includes delayed posts from the last week", async () => {
  const h = harness();
  h.stateStore.putCursor?.(ACCOUNT, { sinceAt: NOW, lastFetchedAt: NOW, sourceId: author.id });
  h.timeline.mockImplementation(() => Response.json({ data: { tweets: [post("8", 2), post("3", 7), post("2", 8)] } }));
  expect(await h.run()).toMatchObject({ state: "done", kept: 2 });
  expect(h.sign.mock.calls.map(([key]) => key).sort()).toEqual(["x:3", "x:8"]);
  expect(h.requested[0]?.searchParams.get("userId")).toBe(author.id);
  expect(h.stateStore.getCursor?.(ACCOUNT)?.sinceAt).toBe(NOW);
});

test("a failed X channel and an unavailable channel do not produce a successful job", async () => {
  const h = harness();
  h.timeline.mockImplementation(() => new Response(null, { status: 503 }));
  expect(await h.run(10, ["x", "wx"])).toMatchObject({
    state: "failed",
    error: expect.stringContaining("503"),
    channels: [
      { id: "x", status: "failed", why: expect.stringContaining("503") },
      { id: "wx", status: "skipped" },
    ],
  });
  expect(h.stateStore.getCursor?.(ACCOUNT)).toBeUndefined();
});

test("a single remaining call goes to the bound X timeline", async () => {
  const h = harness();
  expect(await h.run(1)).toMatchObject({ state: "done", calls: 1, kept: 2 });
  expect(h.requested.map((u) => u.pathname)).toEqual(["/twitter/user/last_tweets"]);
  expect(h.stateStore.usageOf("2026-12")).toBe(1);
});

test("both bound accounts have a chance before pagination, replies, and keyword searches", async () => {
  const h = harness();
  h.timeline.mockImplementationOnce(() =>
    Response.json({ tweets: [{ ...post("10", 0), replyCount: 5 }], has_next_page: true, next_cursor: "older" }),
  );
  h.timeline.mockImplementationOnce(() => Response.json({ tweets: [{ ...post("5", 2), author: secondAuthor }] }));
  expect(await h.run(2, ["x"], [ACCOUNT, "x:ZuChiangMai"])).toMatchObject({ state: "done", calls: 2, kept: 2 });
  expect(h.requested.map((u) => u.searchParams.get("userName"))).toEqual(["zuzalu", "ZuChiangMai"]);
  expect(h.stateStore.usageOf("2026-12")).toBe(2);
});

test("an account error does not prevent a second X account from being collected", async () => {
  const h = harness();
  h.timeline.mockImplementationOnce(() => new Response(null, { status: 503 }));
  expect(await h.run(2, ["x"], ["x:other", ACCOUNT])).toMatchObject({
    state: "failed",
    calls: 2,
    kept: 2,
    channels: [{ id: "x", status: "failed", found: 2 }],
  });
  expect(h.sign).toHaveBeenCalledTimes(2);
  expect(h.stateStore.usageOf("2026-12")).toBe(2);
  expect(h.stateStore.getCursor?.("x:other")).toBeUndefined();
});

test("a second page failure retains signed first-page items without advancing the account", async () => {
  const h = harness();
  h.timeline.mockImplementationOnce(() => Response.json({ tweets: [post("10", 0)], has_next_page: true, next_cursor: "older" }));
  h.timeline.mockImplementationOnce(() => new Response(null, { status: 503 }));
  expect(await h.run(4)).toMatchObject({ state: "failed", calls: 4, kept: 1, channels: [{ id: "x", status: "failed", found: 1 }] });
  expect(h.sign).toHaveBeenCalledWith("x:10", expect.objectContaining({ role: "own" }));
  expect(h.stateStore.getCursor?.(ACCOUNT)).toBeUndefined();
  expect(h.stateStore.usageOf("2026-12")).toBe(4);
});

test("reply requests follow both account timelines and retain each account's three-thread limit", async () => {
  const h = harness();
  for (const [i, account] of [author, secondAuthor].entries()) {
    const tweets = [1, 2, 3, 4].map((day) => ({ ...post(String(i * 10 + day), day), author: account, replyCount: 1 }));
    h.timeline.mockImplementationOnce(() => Response.json({ tweets }));
  }
  expect(await h.run(12, ["x"], [ACCOUNT, "x:ZuChiangMai"])).toMatchObject({ state: "done", calls: 12, kept: 8 });
  expect(h.requested.map((u) => u.searchParams.get("tweetId")).filter(Boolean)).toEqual(["1", "2", "3", "11", "12", "13"]);
  expect(h.requested.slice(0, 6).filter((u) => u.pathname.endsWith("last_tweets"))).toHaveLength(2);
  expect(h.stateStore.usageOf("2026-12")).toBe(12);
});

test("two simultaneous creator syncs cannot spend the same monthly quota twice", async () => {
  const h = harness();
  h.stateStore.writeSettings({ perEvent: 2, perMonth: 2 });
  const jobs = await Promise.all([h.run(2, ["x"], [ACCOUNT], "one"), h.run(2, ["x"], [ACCOUNT], "two")]);
  expect(h.requested).toHaveLength(2);
  expect(h.stateStore.usageOf("2026-12")).toBe(2);
  expect(jobs.reduce((sum, job) => sum + (job?.calls ?? 0), 0)).toBe(2);
});

test("Top can recover valid X posts and reader replies without reintroducing rejected authors or activity", async () => {
  const h = harness();
  h.timeline.mockImplementationOnce(() => Response.json({ tweets: [] }));
  h.top.mockImplementationOnce(() =>
    Response.json({
      tweets: [
        post("45", 2),
        { ...post("46", 2), isReply: true },
        { ...post("47", 2), author: { ...author, id: "99" } },
        { ...post("48", 2), author: { name: author.userName } },
        { ...post("49", 2), retweeted_tweet: { id: "300" } },
        post("50", 110),
        { ...post("51", 1), author: { userName: "reader" }, inReplyToId: "45", text: "@zuzalu thank you" },
      ],
    }),
  );
  const job = await h.run();
  expect(job?.items.map(({ key, role }) => [key, role])).toEqual([
    ["x:45", "own"],
    ["x:51", "person"],
  ]);
});

test("a targeted X reply backfill reads only confirmed posts in the selected watch without moving the timeline cursor", async () => {
  const h = harness();
  const link = (id: string) => `https://x.com/Zuzalu/status/${id}`;
  const parent = {
    author: "Zuzalu",
    authorId: author.id,
    role: "own" as const,
    at: NOW - 32 * DAY,
    via: "search" as const,
    ai: "y" as const,
    pf: "x",
    by: CITY,
    updatedAt: NOW - 32 * DAY,
  };
  h.stateStore.upsertMention({ ...parent, target: EVENT, key: "x:11111", url: link("11111") });
  h.stateStore.upsertMention({ ...parent, target: "other", key: "x:22222", url: link("22222") });
  h.stateStore.upsertMention({ ...parent, target: EVENT, key: "x:33333", url: link("33333"), kind: "repost" });
  h.stateStore.upsertMention({ ...parent, target: EVENT, key: "x:44444", url: link("44444"), at: NOW - 91 * DAY });
  h.sign.mockClear();
  const valid = { ...post("55555", 30), inReplyToId: "11111", author: { userName: "reader", id: "80" } };
  h.replies.mockImplementationOnce(() =>
    Response.json({
      tweets: [
        valid,
        { ...valid, id: "10101", inReplyToId: "88888" },
        { ...valid, id: "20202", inReplyToId: null },
        { ...valid, id: "30303", author },
        { ...valid, id: "40404", isRetweet: true },
        { ...valid, id: "50505", createdAt: new Date(NOW - 40 * DAY).toISOString() },
      ],
    }),
  );
  const job = await h.run(8, ["x"], [], EVENT, ["11111", "11111", "22222", "33333", "44444", "99999"].map(link));
  expect(h.requested.map((u) => u.searchParams.get("tweetId"))).toEqual(["11111"]);
  expect(job).toMatchObject({ state: "done", calls: 1, kept: 1 });
  expect(h.sign).toHaveBeenCalledWith("x:55555", expect.objectContaining({ role: "person", kind: "reply", replyTo: "x:11111", ai: "y" }));
  expect(h.stateStore.getCursor?.(ACCOUNT)).toBeUndefined();
});

test("linked backfill shares the budget across threads before continuing a high-volume post and keeps valid results on failure", async () => {
  const h = harness();
  const links = ["11111", "22222"].map((id) => `https://x.com/Zuzalu/status/${id}`);
  for (const [i, url] of links.entries()) {
    h.stateStore.upsertMention({
      target: EVENT,
      key: `x:${String(i + 1).repeat(5)}`,
      pf: "x",
      url,
      author: "Zuzalu",
      role: "own",
      ai: "y",
      via: "search",
      by: CITY,
      at: NOW - (i + 1) * DAY,
      updatedAt: NOW - (i + 1) * DAY,
    });
  }
  h.sign.mockClear();
  h.replies.mockImplementationOnce(() =>
    Response.json({
      tweets: [{ ...post("33333", 0), author: { userName: "other" }, inReplyToId: "11111" }],
      has_next_page: true,
      next_cursor: "next",
    }),
  );
  h.replies.mockImplementationOnce(() => Response.json({ tweets: [] }));
  h.replies.mockImplementationOnce(() => new Response(null, { status: 503 }));
  const job = await h.run(3, ["x"], [], EVENT, links);
  expect(h.requested.map((u) => [u.searchParams.get("tweetId"), u.searchParams.get("cursor")])).toEqual([
    ["11111", null],
    ["22222", null],
    ["11111", "next"],
  ]);
  expect(job).toMatchObject({ state: "failed", calls: 3, kept: 1 });
  expect(h.sign).toHaveBeenCalledWith("x:33333", expect.objectContaining({ role: "person", kind: "reply", replyTo: "x:11111" }));
});

test("manual account reads populate global per-account follower history using observation time", async () => {
  const h = harness();
  h.timeline.mockImplementation(() => Response.json({ data: { tweets: [{ ...post("7", 5), author: { ...author, followers: 34 } }] } }));
  await h.run();
  expect(h.stateStore.followerHistory(EVENT, "x", "zuzalu", NOW)).toEqual([{ at: NOW, count: 34 }]);
  expect(h.stateStore.followerHistory("other", "x", "zuzalu", NOW)).toEqual([{ at: NOW, count: 34 }]);
});

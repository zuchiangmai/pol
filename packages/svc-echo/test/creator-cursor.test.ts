import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cityKeys } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { Config, echoProvider, fileEchoStateStore } from "../src/index.ts";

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
  const stateStore = fileEchoStateStore(root, CITY);
  const config = Config["~standard"].validate({}) as { value: Config };
  const requested: URL[] = [];
  const timeline = vi.fn(() => Response.json({ data: { tweets: [post("10", 0), post("1", 10)] } }));
  const top = vi.fn(() => Response.json({ tweets: [] }));
  const sign = vi.fn(async (_key: string) => {});
  const svc = echoProvider({
    city: CITY,
    config: config.value,
    keyStore: cityKeys(root, CITY),
    stateStore,
    is: () => true,
    env: { TWITTERAPI_KEY: "demo" },
    now: () => NOW,
    signCityMention: sign,
    fetcher: async (input) => {
      const url = new URL(String(input));
      requested.push(url);
      if (url.pathname === "/twitter/user/info")
        return Response.json({
          status: "success",
          data: url.searchParams.get("userName") === secondAuthor.userName ? secondAuthor : author,
        });
      if (url.pathname === "/twitter/user/last_tweets") return timeline();
      if (url.searchParams.get("queryType") === "Top") return top();
      return Response.json({ tweets: [] });
    },
  });
  onTestFinished(() => svc.stopAll());
  const run = async (max = 10, channels = ["x"], accounts = [ACCOUNT], event = EVENT) => {
    await svc.call(
      "start",
      { event, kind: "creator", title: "Zuzalu", start: 0, terms: [], accounts, links: [], queries: [], channels, max },
      CTX,
    );
    return vi.waitFor(() => {
      const job = stateStore.getJob(event);
      expect(job?.finishedAt).toBeDefined();
      return job;
    });
  };
  return { stateStore, timeline, top, sign, requested, run, stop: () => svc.call("stop", { event: EVENT }, CTX) };
}

test("failed city writes keep older X posts eligible for the next run", async () => {
  const h = harness();
  h.sign.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("write failed"));
  expect(await h.run()).toMatchObject({ state: "failed", error: "write failed" });
  expect(h.stateStore.getCursor?.(ACCOUNT)).toBeUndefined();
  h.sign.mockClear();
  expect(await h.run()).toMatchObject({ state: "done", kept: 2 });
  expect(h.sign).toHaveBeenCalledWith("x:1", expect.objectContaining({ role: "own" }));
  expect(h.stateStore.getCursor?.(ACCOUNT)).toMatchObject({ sinceAt: NOW, sourceId: author.id });
});

test("stopping during city writes preserves the cursor for a full retry", async () => {
  const h = harness();
  h.sign.mockImplementationOnce(async () => {
    await h.stop();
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

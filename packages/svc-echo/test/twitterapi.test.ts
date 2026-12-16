import { describe, expect, test } from "vitest";
import { type EchoAdapterEnv, fetchAccountPosts, inspectExternalUrl, searchChannel } from "../src/adapters.ts";

const author = { userName: "Zuzalu", id: "1478899000111222333" };
const win = { fromMs: Date.UTC(2026, 11, 14), toMs: Date.UTC(2026, 11, 14, 8, 1, 26) };
const timeline = "/twitter/user/last_tweets";
const search = "/twitter/tweet/advanced_search";
const profile = "/twitter/user/info";

function post(id: string, at: string) {
  return { id, author, createdAt: `2026-12-14T${at}Z`, text: `Announcement ${id}`, retweeted_tweet: null, viewCount: 20 };
}

function mockApi(route: (url: URL) => unknown) {
  const urls: URL[] = [];
  const env: EchoAdapterEnv = {
    keyOf: (provider) => (provider === "twitterapi" ? "test" : undefined),
    timeoutMs: 1000,
    aiBase: "",
    aiModel: "",
    checkHostPublic: async () => true,
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      expect(url.origin).toBe("https://api.twitterapi.io");
      expect(new Headers(init?.headers).get("X-API-Key")).toBe("test");
      urls.push(url);
      return Response.json(route(url));
    },
  };
  return { urls, env };
}

describe("TwitterAPI account coverage", () => {
  test("reconciles a sparse timeline with the author's Latest posts inside the requested window", async () => {
    const first = post("101", "02:23:53");
    const second = post("102", "03:50:22");
    const third = post("103", "07:03:12");
    const { env, urls } = mockApi((url) => {
      if (url.pathname === profile) return { status: "success", data: author };
      if (url.pathname === timeline) return { status: "success", data: { tweets: [first, third] } };
      return {
        tweets: [
          { ...first, viewCount: 1 },
          second,
          post("104", "09:46:16"),
          { ...second, id: "105", author: { ...author, id: "99999" } },
          { ...second, id: "106", author: { userName: "other" } },
          { ...second, id: "107", isReply: true, inReplyToId: "10" },
          { ...second, id: "108", retweeted_tweet: { id: "11" } },
        ],
      };
    });
    const got = await fetchAccountPosts("x", "@Zuzalu", win, env);
    expect(urls.map((u) => u.pathname)).toEqual([profile, timeline, search]);
    expect(urls[0]?.searchParams.get("userName")).toBe("Zuzalu");
    expect(urls[1]?.searchParams.get("userId")).toBe(author.id);
    expect(urls[1]?.searchParams.has("userName")).toBe(false);
    expect(urls[2]?.searchParams.get("queryType")).toBe("Latest");
    const q = urls[2]?.searchParams.get("query");
    expect(q).toContain("from:Zuzalu");
    expect(q).toContain(`since_time:${win.fromMs / 1000}`);
    expect(q).toContain(`until_time:${win.toMs / 1000 + 1}`);
    expect(got.map((p) => p.key).sort()).toEqual(["x:101", "x:102", "x:103"]);
    expect(got.every((p) => p.role === "own")).toBe(true);
    expect(got.find((p) => p.key === "x:101")?.views).toBe(20);
  });

  test("continues through an old pinned post, a fresh post and an empty page with a cursor", async () => {
    const { env, urls } = mockApi((url) => {
      if (url.pathname !== timeline) return { tweets: [] };
      const cursor = url.searchParams.get("cursor");
      if (!cursor)
        return {
          data: { tweets: [{ ...post("1", "01:00:00"), createdAt: "2026-09-01T00:00:00Z" }, post("2", "04:00:00")] },
          has_next_page: true,
          next_cursor: "a",
        };
      if (cursor === "a") return { tweets: [], has_next_page: true, next_cursor: "b" };
      return { tweets: [post("3", "02:00:00")], has_next_page: true, next_cursor: "b" };
    });
    const got = await fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id, maxCalls: 4 }, env);
    expect(urls.filter((u) => u.pathname === timeline).map((u) => u.searchParams.get("cursor"))).toEqual([null, "a", "b"]);
    expect(got.map((p) => p.key).sort()).toEqual(["x:2", "x:3"]);
    expect(urls.length).toBeLessThanOrEqual(4);
  });

  test("a one-call budget uses the timeline even on first sync", async () => {
    const { env, urls } = mockApi(() => ({ tweets: [post("2", "04:00:00")], has_next_page: true, next_cursor: "a" }));
    const got = await fetchAccountPosts("x", "Zuzalu", { ...win, maxCalls: 1 }, env);
    expect(urls).toHaveLength(1);
    expect(urls[0]?.searchParams.get("userName")).toBe(author.userName);
    expect(got).toHaveLength(1);
  });

  test("a failed additional page preserves known posts and reports incomplete coverage", async () => {
    const { env } = mockApi((url) =>
      url.searchParams.has("cursor") ? { status: "error" } : { tweets: [post("2", "04:00:00")], has_next_page: true, next_cursor: "a" },
    );
    const issues: string[] = [];
    const got = await fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id, onPartial: (err) => issues.push(err.message) }, env);
    expect(got.map((p) => p.key)).toEqual(["x:2"]);
    expect(issues).toHaveLength(1);
  });

  test.each([{ status: "error", msg: "upstream error" }, { data: {} }])(
    "malformed and failed API responses cannot mean zero posts",
    async (payload) => {
      const { env } = mockApi(() => payload);
      await expect(fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id }, env)).rejects.toThrow(/TwitterAPI/);
      await expect(searchChannel("x", { ...win, query: "Zuzalu" }, env)).rejects.toThrow(/TwitterAPI/);
      await expect(inspectExternalUrl("https://x.com/Zuzalu/status/123456789", env)).rejects.toThrow(/TwitterAPI/);
    },
  );
});

test("unavailable profiles and mismatched profile ids cannot be treated as an empty timeline", async () => {
  for (const profileData of [
    { ...author, unavailable: true },
    { ...author, userName: "someone_else" },
  ]) {
    const { env, urls } = mockApi((url) => (url.pathname === profile ? { status: "success", data: profileData } : { tweets: [] }));
    await expect(fetchAccountPosts("x", "Zuzalu", win, env)).rejects.toThrow(/TwitterAPI/);
    expect(urls.map((u) => u.pathname)).toEqual([profile]);
  }
});

test("tweet IDs supply publication time when createdAt is missing, including the window boundary", async () => {
  const id = String((BigInt(win.toMs) - 1288834974657n) << 22n);
  const after = String(BigInt(id) + (1n << 22n));
  const { env } = mockApi(() => ({
    tweets: [
      { id, author },
      { id: after, author },
    ],
  }));
  const got = await fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id, maxCalls: 1 }, env);
  expect(got).toMatchObject([{ key: `x:${id}`, at: win.toMs }]);
});

test("a missing author handle cannot turn a display name into a matching account", async () => {
  const { env } = mockApi(() => ({ tweets: [{ ...post("999", "02:00:00"), author: { name: "Zuzalu" } }] }));
  const got = await fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id, maxCalls: 1 }, env);
  expect(got).toEqual([]);
});

test("a real TwitterAPI 404 can mark a missing tweet but a provider failure cannot", async () => {
  const { env } = mockApi(() => ({}));
  const inspect = (status: number) =>
    inspectExternalUrl("https://x.com/Zuzalu/status/123456789", { ...env, fetcher: async () => new Response(null, { status }) });
  await expect(inspect(404)).resolves.toMatchObject({ gone: true });
  await expect(inspect(503)).rejects.toThrow(/503/);
});

test("Latest follows its own cursor when the timeline is sparse and keeps a bounded request count", async () => {
  const { env, urls } = mockApi((url) => {
    if (url.pathname === timeline) return { tweets: [post("101", "02:23:53")] };
    if (!url.searchParams.has("cursor")) return { tweets: [], has_next_page: true, next_cursor: "search-page" };
    return { tweets: [post("102", "03:50:22")], has_next_page: true, next_cursor: "search-page" };
  });
  const got = await fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id, maxCalls: 4 }, env);
  expect(got.map((p) => p.key)).toEqual(["x:101", "x:102"]);
  expect(urls.map((u) => u.searchParams.get("cursor"))).toEqual([null, null, "search-page"]);
});

test("keeps a Latest request in a small budget even on a timeline with more pages", async () => {
  const { env, urls } = mockApi((url) =>
    url.pathname === timeline
      ? { tweets: [post("101", "02:23:53")], has_next_page: true, next_cursor: "older" }
      : { tweets: [post("102", "03:50:22")] },
  );
  const got = await fetchAccountPosts("x", "Zuzalu", { ...win, sourceId: author.id, maxCalls: 2 }, env);
  expect(urls.map((u) => u.pathname)).toEqual([timeline, search]);
  expect(got.map((p) => p.key)).toEqual(["x:101", "x:102"]);
});

test("when a timeline fails, recover through Latest but flag the account for retry", async () => {
  const { env, urls } = mockApi((url) => (url.pathname === timeline ? { status: "error" } : { tweets: [post("102", "03:50:22")] }));
  const issues: string[] = [];
  const got = await fetchAccountPosts(
    "x",
    "Zuzalu",
    { ...win, sourceId: author.id, maxCalls: 2, onPartial: (e) => issues.push(e.message) },
    env,
  );
  expect(urls.map((u) => u.pathname)).toEqual([timeline, search]);
  expect(got.map((p) => p.key)).toEqual(["x:102"]);
  expect(issues).toHaveLength(1);
});

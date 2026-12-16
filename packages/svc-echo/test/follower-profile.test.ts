import { expect, test, vi } from "vitest";
import { type EchoAdapterEnv, fetchAccountPosts, fetchFollowerProfile, searchChannel } from "../src/adapters.ts";
import { twitterApi, twitterHistoryPage } from "../src/twitterapi.ts";

const win = { fromMs: 1, toMs: 1_800_000_000_000 };
const x = { id: "12345", userName: "Garden", followers: 42, following: 91 };
const ins = { id: "67890", username: "Gallery", edge_followed_by: { count: 33 }, edge_follow: { count: 91 } };
const row = { id: "11000", createdAt: "2025-01-01T00:00:00Z", author: x, text: "News" };
function harness(payload: unknown) {
  const urls: URL[] = [];
  const onFollowers = vi.fn();
  const paidFetch = vi.fn((_id: string): typeof fetch => async (input) => {
    urls.push(new URL(String(input)));
    return Response.json(payload);
  });
  const env: EchoAdapterEnv = {
    keyOf: () => "demo",
    fetcher: async () => {
      throw Error("unexpected public read");
    },
    paidFetch,
    onFollowers,
    timeoutMs: 1000,
    aiBase: "",
    aiModel: "",
  };
  return { env, paidFetch, urls, onFollowers };
}

test("X and Instagram profiles use one paid request, exact counts and the matching account", async () => {
  const a = harness({ status: "success", data: x });
  await fetchFollowerProfile("x", "@garden", a.env);
  expect(a.urls.map((u) => u.pathname)).toEqual(["/twitter/user/info"]);
  expect(a.onFollowers.mock.calls).toEqual([["x", "garden", 42, "12345"]]);
  const b = harness({ code: 200, data: { user: ins } });
  await fetchFollowerProfile("ins", "@gallery", b.env);
  expect(b.urls.map((u) => u.pathname + u.search)).toEqual(["/api/v1/instagram/v3/get_user_profile?username=gallery"]);
  expect(b.onFollowers.mock.calls).toEqual([["ins", "gallery", 33, "67890"]]);
});

test("rounded, fractional, missing or private counts are never persisted", async () => {
  for (const followers of ["2K", "1.2万", 3.4, -1, null, true, 9007199254740992]) {
    const h = harness({ data: { ...x, followers } });
    await fetchFollowerProfile("x", "Garden", h.env);
    expect(h.onFollowers).not.toHaveBeenCalled();
  }
  for (const user of [
    { ...ins, username: "other" },
    { ...ins, is_private: true },
    { ...ins, is_unpublished: true },
    { ...ins, edge_followed_by: { count: "12K" } },
  ]) {
    const h = harness({ data: { user } });
    await fetchFollowerProfile("ins", "Gallery", h.env);
    expect(h.onFollowers).not.toHaveBeenCalled();
  }
  const h = harness({ data: { ...x, protected: true } });
  await fetchFollowerProfile("x", "Garden", h.env);
  expect(h.onFollowers).not.toHaveBeenCalled();
});

test("X timeline, history and keyword matches sample only the verified top-level author", async () => {
  const tweets = [
    { ...row, author: { ...x, userName: "outside" } },
    { ...row, author: { ...x, id: "00001" } },
    { ...row, retweeted_tweet: row },
    { ...row, inReplyToId: "98765" },
    { ...row, author: { ...x, protected: true } },
    { ...row, author: { ...x, followers: "0" }, quoted_tweet: row },
  ];
  const a = harness({ tweets });
  await fetchAccountPosts("x", "GARDEN", { ...win, maxCalls: 1, sourceId: x.id }, a.env);
  expect(a.urls).toHaveLength(1);
  expect(a.onFollowers.mock.calls).toEqual([["x", "garden", 0, "12345"]]);
  const b = harness({ tweets });
  await twitterHistoryPage("garden", { ...win, sourceId: x.id }, "", twitterApi("demo", b.paidFetch("twitterapi"), 1000, b.onFollowers));
  expect(b.onFollowers.mock.calls).toEqual(a.onFollowers.mock.calls);
  const c = harness({ tweets });
  await searchChannel("x", { ...win, query: "Garden", twitterAccounts: new Map([["garden", x.id]]) }, c.env);
  expect(c.onFollowers.mock.calls).toEqual(a.onFollowers.mock.calls);
});

test("Instagram public grid and provider users supply observed counts without a dedicated profile read", async () => {
  const h = harness({ data: { data: { user: ins }, items: [], more_available: false } });
  await fetchAccountPosts("ins", "gallery", { ...win, maxCalls: 1 }, h.env);
  expect(h.onFollowers.mock.calls).toEqual([["ins", "gallery", 33, "67890"]]);
  expect(h.urls).toHaveLength(1);
  const user = {
    username: "Gallery",
    pk: "45678",
    follower_count: 0,
    following_count: 91,
    polaris_ordered_timeline_connection: { edges: [] },
  };
  const onFollowers = vi.fn();
  const html = JSON.stringify([
    { xig_user_by_username: { ...user, username: "other", follower_count: 300 } },
    { xig_user_by_username: user },
  ]);
  const fetcher = vi.fn(async () => new Response(`<script type="application/json">${html}</script>`));
  await fetchAccountPosts("ins", "gallery", { ...win, maxCalls: 2 }, { ...h.env, onFollowers, fetcher, keyOf: () => undefined });
  expect(onFollowers.mock.calls).toEqual([["ins", "gallery", 0, "45678"]]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("Instagram media samples match original owners, not collaborators or suggested accounts", async () => {
  const media = { code: "abc1234", taken_at: 1_750_000_000, media_type: 1, like_count: 0, comment_count: 0 };
  const user = { ...ins, username: "another" };
  const h = harness({
    data: {
      items: [
        { ...media, user, coauthor_producers: [ins] },
        { ...media, code: "abc1235", owner: { ...ins, edge_followed_by: { count: "57" } } },
      ],
      more_available: false,
    },
  });
  await fetchAccountPosts("ins", "gallery", { ...win, maxCalls: 1 }, h.env);
  expect(h.onFollowers.mock.calls).toEqual([["ins", "gallery", 57, "67890"]]);
  expect(h.urls).toHaveLength(1);
});

test("invalid handles and unconfigured sources dispatch no profile requests", async () => {
  const h = harness({});
  for (const pf of ["x", "ins"] as const) {
    await fetchFollowerProfile(pf, "https://example.org/other", h.env);
    await fetchFollowerProfile(pf, "gallery", { ...h.env, keyOf: () => undefined });
  }
  expect(h.urls).toHaveLength(0);
  expect(h.onFollowers).not.toHaveBeenCalled();
});

test("profile reads reject an unavailable or mismatched X user and a failed TikHub response", async () => {
  for (const data of [
    { ...x, userName: "other" },
    { ...x, unavailable: true },
  ]) {
    const h = harness({ data });
    await expect(fetchFollowerProfile("x", "Garden", h.env)).rejects.toThrow("no matching account");
    expect(h.onFollowers).not.toHaveBeenCalled();
    expect(h.urls).toHaveLength(1);
  }
  const h = harness({ code: 429, data: { user: ins } });
  await expect(fetchFollowerProfile("ins", "gallery", h.env)).rejects.toThrow("profile unavailable");
  expect(h.onFollowers).not.toHaveBeenCalled();
  expect(h.urls).toHaveLength(1);
});

test("a direct Instagram profile supplies the same exact observation as wrapped profiles", async () => {
  const profile = {
    username: "gallery",
    pk: "67890",
    id: "67890",
    is_private: false,
    follower_count: 138,
    following_count: 81,
    edge_followed_by: { count: 138 },
  };
  for (const data of [profile, { user: profile }, { data: { user: profile } }]) {
    const h = harness({ code: 200, data });
    await fetchFollowerProfile("ins", "Gallery", h.env);
    expect(h.onFollowers.mock.calls).toEqual([["ins", "gallery", 138, "67890"]]);
    expect(h.urls).toHaveLength(1);
  }
  for (const data of [
    { ...profile, username: "other" },
    { ...profile, is_private: true },
    { ...profile, is_unpublished: true },
    { ...profile, edge_followed_by: { count: 12 } },
  ]) {
    const h = harness({ code: 200, data });
    await fetchFollowerProfile("ins", "Gallery", h.env);
    expect(h.onFollowers).not.toHaveBeenCalled();
  }
  const zero = harness({ code: 200, data: { username: "gallery", pk: "67890", edge_followed_by: { count: 0 } } });
  await fetchFollowerProfile("ins", "Gallery", zero.env);
  expect(zero.onFollowers.mock.calls).toEqual([["ins", "gallery", 0, "67890"]]);
});

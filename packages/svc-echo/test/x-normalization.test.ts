import { expect, test } from "vitest";
import { twitterTweetToCandidate } from "../src/adapters-cn.ts";
import { deduplicateCandidates } from "../src/normalize.ts";

test.each([
  [{ retweeted_tweet: null, isRetweet: false }, "post"],
  [{ retweeted_status: null }, "post"],
  [{ retweeted_tweet: null, quoted_tweet: { id: "80" } }, "quote"],
  [{ retweeted_tweet: null, inReplyToId: "90" }, "reply"],
  [{ retweeted_tweet: { id: "80" } }, "repost"],
  [{ retweeted_status: { id: "80" } }, "repost"],
  [{ retweeted_tweet: null, isRetweet: true }, "repost"],
  [{ text: "RT @example: Announcement" }, "repost"],
])("classifies X activity %j as %s", (fields, kind) => {
  expect(twitterTweetToCandidate({ id: "100", ...fields })?.kind).toBe(kind);
});

test("distinct posts on an X account retain independent metrics even when their excerpts match", () => {
  const text = "The community workshop opens at noon. Sign up today.";
  const posts = [1, 2, 3].map((id) => ({
    key: `x:${id}`,
    url: `https://x.com/example/status/${id}`,
    pf: "x",
    role: "own" as const,
    text,
    views: id * 100,
  }));
  const search = { key: "x:1", url: "https://x.com/example/status/1", pf: "x", text };
  expect(deduplicateCandidates([search, ...posts, ...posts])).toEqual(posts);
});

test("duplicate third-party X mentions still collapse by text", () => {
  const first = { key: "x:4", url: "https://x.com/reader/status/4", pf: "x", text: "Join the community workshop at noon." };
  const mirror = { ...first, key: "x:5", url: "https://x.com/mirror/status/5" };
  expect(deduplicateCandidates([first, mirror])).toEqual([first]);
});

import type { Item } from "@pol/app-kit";
import { expect, test } from "vitest";
import { deduplicateVoices, deriveEchoFollowup, inferSentiment, liveSummaryOf } from "../src/followup.ts";
import { creatorWorksAndDualOf, foldMentionsForTarget } from "../src/metrics.ts";
import type { JudgeBody, MentionBody } from "../src/records.ts";
import { CREATOR_WATCH } from "./fixtures.ts";

const city = CREATOR_WATCH.polis;
const targetId = CREATOR_WATCH.id;
const start = Date.UTC(2026, 10, 20);

function item<T>(key: string, body: T): Item<T> {
  return { cid: `bafyrei${"a".repeat(52)}`, by: city, to: city, at: start, key, body, pending: false };
}

function post(id: number, fields: Partial<MentionBody> = {}) {
  const author = fields.author ?? "publisher";
  return item<MentionBody>(`x:${id}`, {
    of: targetId,
    url: `https://x.com/${author}/status/${id}`,
    pf: "x",
    author,
    role: "own",
    via: "search",
    at: start + id,
    ai: "y",
    ...fields,
  });
}

function reply(id: number, fields: Partial<MentionBody> = {}) {
  return post(id, { author: `reader${id}`, role: "person", ...fields });
}

function read(mentions: Item<MentionBody>[], judges: Item<JudgeBody>[] = []) {
  const folded = foldMentionsForTarget({
    cityDid: city,
    targetId,
    start: null,
    zone: 0,
    ownAccounts: [],
    creatorAccounts: [{ pf: "x", handle: "publisher" }],
    managers: new Set([city]),
    mentions,
    judges,
    archivedUrls: new Set(),
  });
  const creator = creatorWorksAndDualOf(folded, 0);
  const watch = { ...CREATOR_WATCH, ...creator, handles: [{ pf: "x", handle: "publisher" }], terms: [] };
  return { ...creator, ...deriveEchoFollowup(new Map([[targetId, watch]]), new Map()) };
}

test("historical X reposts do not inflate works, including metrics and series", () => {
  const data = read([
    post(101, { quote: "RT @writer: news", snaps: [{ at: start, views: 900 }] }),
    post(102, { kind: "repost" }),
    post(103, { kind: "quote", quote: "RT @writer: quoted text", snaps: [{ at: start, views: 42 }] }),
    post(104, { quote: "Comment on RT @writer: news" }),
  ]);
  expect(data.ownPosts.map((m) => m.key)).toEqual(["x:104", "x:103"]);
  expect(data.accounts[0]).toMatchObject({ postCount: 2, views: 42 });
  expect(data.dailyDual[0]?.ownCount).toBe(2);
});

test("only direct references, native replies and human assignments reach a work", () => {
  const work = post(10000001);
  const parent = work.key;
  const data = read(
    [
      work,
      reply(10000002),
      reply(10000003, { replyTo: parent }),
      reply(10000004, { kind: "reply", replyTo: parent, at: start }),
      reply(10000005, { kind: "post", quote: `${work.body.url}2` }),
      reply(10000006, { kind: "reply", replyTo: parent }),
      reply(10000007, { kind: "post", quote: `Sources: ${work.body.url}?s=42` }),
      reply(10000008, { via: "hand", replyTo: parent }),
      reply(10000009, { quote: "Neutral announcement" }),
      reply(10000010, { kind: "reply", replyTo: "wx:unrelated" }),
    ],
    [item<JudgeBody>(`${targetId}~x:10000009`, { v: "y", replyTo: parent, stance: "support" })],
  );
  expect(data.externalPosts).toHaveLength(9);
  expect(data.contents[0]?.replies.map((m) => m.key).sort()).toEqual(["x:10000006", "x:10000007", "x:10000008", "x:10000009"]);
  expect(data.works[0]?.replyCount).toBe(4);
  expect(data.externalPosts.find((m) => m.key === "x:10000009")?.sentiment).toBe("positive");
  expect(data.externalPosts.filter((m) => m.replyTo)).toHaveLength(4);
});

test("a native X reply cannot attach to another platform, and self posts cannot supply audience sentiment", () => {
  const data = read([
    item<MentionBody>("wx:news", { ...post(10).body, pf: "wx", url: "https://example.org/blog", quote: "Best news!" }),
    reply(100, { kind: "reply", replyTo: "wx:news", quote: "Good work @one @two @publisher" }),
  ]);
  expect(data.works[0]?.replyCount).toBe(0);
  expect(liveSummaryOf(data.ownPosts).sentiment.total).toBe(0);
  expect(liveSummaryOf(data.externalPosts).sentiment.positive).toBe(1);
});

test("targeted appreciation, factual announcements and complaints are distinct", () => {
  const sentiments = [
    "Thanks @publisher for hosting us!",
    "Huge thanks to our host @publisher, and everyone else",
    "Thanks @publisher for this recap",
    "The session at @publisher starts today",
    "No thanks, I will pass",
    "Thanks in advance for any help",
    "Thanks for nothing",
    "not a good experience",
    "Clearance starts at noon",
  ].map((text) => inferSentiment(text, "extend"));
  expect(sentiments).toEqual(["positive", "positive", "positive", "neutral", "neutral", "neutral", "negative", "negative", "neutral"]);
  expect(inferSentiment("Registration at noon.")).toBe("neutral");
  expect(inferSentiment("Thanks @reader, but I disagree.")).toBe("neutral");
  expect(inferSentiment("Thanks @reader for nothing.")).toBe("negative");
  expect(inferSentiment("Thanks @reader")).toBe("neutral");
  expect(inferSentiment("不支持这个方案")).toBe("negative");
  expect(inferSentiment("非常不满意")).toBe("negative");
  expect(inferSentiment("Not recommended")).toBe("negative");
  expect(inferSentiment("I don't appreciate the last-minute changes")).toBe("negative");
  expect(inferSentiment("这个问题已经解决")).toBe("neutral");
  expect(read([reply(101, { quote: "Thanks @speaker for the notes from @publisher" })]).externalPosts[0]?.sentiment).toBe("neutral");
  const data = read([
    reply(101, { stance: "support", quote: "Registration at noon." }),
    reply(102, { stance: "extend", quote: "Thanks @publisher for the venue" }),
    reply(103, { author: "reader102", quote: "At @publisher this week" }),
    reply(104, { stance: "extend", quote: "@publisher @two @three @four" }),
  ]);
  const { voices, skippedCount } = deduplicateVoices(data.externalPosts);
  expect(skippedCount).toBe(1);
  expect(voices.map((v) => v.sentiment).sort()).toEqual(["neutral", "positive"]);
});

test("a repeated hashtag groups matching works without leaking unrelated mentions into their topics", () => {
  const data = read([
    post(101, { quote: "First #Research session" }),
    post(102, { quote: "Another #research panel" }),
    post(103, { quote: "A different #Workshop" }),
    post(107, { quote: "Research month is underway" }),
    post(108, { quote: "A note for researchers" }),
    reply(104, { kind: "reply", replyTo: "x:101" }),
    reply(105, { kind: "reply", replyTo: "x:103" }),
    reply(106, { quote: "Unrelated news" }),
  ]);
  expect(data.topics.find((t) => t.key === "topic:research")).toMatchObject({ ownPostCount: 3, externalCount: 1 });
  expect(data.topics.find((t) => t.key === "topic:workshop")).toMatchObject({ ownPostCount: 1, externalCount: 1 });
  expect(data.topics.reduce((n, t) => n + t.externalCount, 0)).toBe(3);
});
test("event praise at a named venue is scoped to the event unless the venue is praised too", () => {
  const data = read([
    reply(111, { quote: "A great workshop at @publisher." }),
    reply(112, { quote: "Today at @publisher! A great talk on media." }),
    reply(113, { quote: "We had a great time at @publisher. The venue is excellent!" }),
    reply(114, { quote: "Local concerts @publisher @another @host" }),
    reply(115, { quote: "The @publisher venue is lovely. Great event!" }),
  ]);
  const sentiments = new Map(data.externalPosts.map((m) => [m.key, m.sentiment]));
  expect(sentiments.get("x:111")).toBe("neutral");
  expect(sentiments.get("x:112")).toBe("neutral");
  expect(sentiments.get("x:113")).toBe("positive");
  expect(sentiments.get("x:115")).toBe("positive");
  expect(deduplicateVoices(data.externalPosts).skippedCount).toBe(0);
});

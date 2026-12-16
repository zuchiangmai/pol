import type { Item } from "@pol/app-kit";
import { expect, test } from "vitest";
import { deriveEchoFollowup } from "../src/followup.ts";
import { creatorWorksAndDualOf, foldMentionsForTarget } from "../src/metrics.ts";
import type { JudgeBody, MentionBody } from "../src/records.ts";
import { CREATOR_WATCH } from "./fixtures.ts";

const city = CREATOR_WATCH.polis;
const targetId = CREATOR_WATCH.id;
const start = Date.UTC(2026, 10, 20);
const sn = "1234567890abcdef1234567890abcdef";
const canonical = `wx:${sn.slice(0, 24)}`;
const url = `https://mp.weixin.qq.com/s?__biz=AAA&mid=3&idx=1&sn=${sn}`;
const old = "wx:old";
const shared = "wx:shared";

function item<T>(key: string, body: T, at = start): Item<T> {
  return { cid: `bafyrei${"a".repeat(52)}`, by: city, to: city, at, key, body, pending: false };
}

function article(key: string, fields: Partial<MentionBody> = {}) {
  return item<MentionBody>(key, {
    of: targetId,
    url: url + (key === shared ? "&scene=3&sessionid=9" : "&scene=1"),
    title: "A short introduction",
    pf: "wx",
    author: "publisher",
    role: "own",
    via: "search",
    at: start,
    ai: "y",
    ...fields,
  });
}

function fold(mentions: Item<MentionBody>[], judges: Item<JudgeBody>[] = []) {
  return foldMentionsForTarget({
    cityDid: city,
    targetId,
    start: null,
    zone: 0,
    ownAccounts: [],
    managers: new Set([city]),
    mentions,
    judges,
    archivedUrls: new Set(),
  });
}

test("WeChat share links merge observations before the creator report counts articles and replies", () => {
  const posts = [
    article(old, { snaps: [{ at: start + 1000 }] }),
    article(shared, { snaps: [{ at: start, views: 7, n: [["like", 0]] }] }),
    article("wx:comment", { kind: "reply", role: "person", author: "reader", replyTo: shared, at: start + 2000 }),
    article("wx:other", { of: "different", snaps: [{ at: start + 1, views: 900 }] }),
  ];
  for (const rows of [posts, posts.slice().reverse()]) {
    const data = creatorWorksAndDualOf(fold(rows), 0);
    expect(data.works).toHaveLength(1);
    expect(data.works[0]).toMatchObject({ ownViews: 7, replyCount: 1, snapCount: 1 });
    expect(data.dailyDual[0]?.ownCount).toBe(1);
    const watch = { ...CREATOR_WATCH, ...data, handles: [{ pf: "wx", handle: "publisher" }] };
    const report = deriveEchoFollowup(new Map([[targetId, watch]]), new Map());
    expect(report.contents[0]).toMatchObject({ views: 7, likes: 0, replyCount: 1 });
    expect(report.accounts[0]).toMatchObject({ views: 7, postCount: 1 });
  }
});

test("WeChat preserves manual decisions on older keys and keeps reported zero separate from missing", () => {
  const posts = [
    article(shared, { snaps: [{ at: start, views: 18, n: [["like", 3]] }] }),
    article(old, { snaps: [{ at: start + 70000, views: 0 }] }),
    article(canonical, { snaps: [{ at: start + 72000 }] }),
    article("wx:second", { url: url.replace(sn, "f".repeat(32)) }),
  ];
  const decisions = [
    item<JudgeBody>(`${targetId}~${old}`, { v: "n" }, start + 2000),
    item<JudgeBody>(`${targetId}~${canonical}`, { v: "y" }, start + 1000),
  ];
  const data = fold(posts, decisions);
  expect(data).toHaveLength(2);
  expect(data.find((m) => m.key === canonical)).toMatchObject({
    views: 0,
    n: [["like", 3]],
    snapCount: 2,
    verdict: "n",
    human: "n",
  });
});

test("a submitted WeChat URL cannot redirect a decision or supply counters under an unrelated key", () => {
  const submission = { ...article("wx:submitted", { snaps: [{ at: start + 1, views: 300 }] }), by: "did:zu:rrrrrrrrrrrrrrrrrrrrrrrr" };
  const folded = fold(
    [article(old, { snaps: [{ at: start, views: 7 }] }), submission],
    [item<JudgeBody>(`${targetId}~${old}`, { v: "y" })],
  );
  expect(folded.find((m) => m.key === old)).toMatchObject({ views: 7, human: "y" });
  expect(folded.find((m) => m.key === submission.key)?.verdict).toBe("u");
});

import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import {
  deduplicateVoices,
  discoverUntrackedPostAccounts,
  inferSentiment,
  isCheckinNoise,
  liveSummaryOf,
  sentimentSummaryOf,
} from "../src/followup.ts";
import * as echo from "../src/index.ts";
import type { EchoMentionView, EchoModel } from "../src/model.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const CREATOR = "did:zu:maya";
const START = Date.UTC(2026, 11, 5, 10, 0);
const NOW = START + 3 * 86_400_000;

function mkMention(
  key: string,
  author: string,
  pf: string,
  title: string,
  quote: string,
  eng: number,
  stance?: EchoMentionView["stance"],
): EchoMentionView {
  return {
    key,
    url: `https://example.com/${key}`,
    pf,
    at: START + 3_600_000,
    day: 0,
    author,
    role: "person",
    title,
    quote,
    via: "search",
    by: CITY,
    verdict: "y",
    ...(stance ? { stance } : {}),
    n: [["like", eng]],
    eng,
    eng7d: eng,
    deltaEng: 0,
    floor: false,
    gone: false,
    precision: "exact",
    snapCount: 1,
    archived: false,
  };
}

describe("sentiment and Live-style viewpoint synthesis", () => {
  test("classifies positive, neutral, and negative feedback and extracts Live consensus plus emerging bucket", () => {
    expect(inferSentiment("少见的真正把身份密钥交还给居民个人的实践", "support")).toBe("positive");
    expect(inferSentiment("如果结合熟人多签辅助恢复会怎么工作？", "question")).toBe("neutral");
    expect(inferSentiment("换手机时离线恢复短语门槛太高，非技术用户容易卡住", "critique")).toBe("negative");

    const mentions: EchoMentionView[] = [
      mkMention("m1", "alice", "bsky", "赞赏数据自主", "少见的把身份密钥交还给个人的清晰实践", 45, "support"),
      mkMention("m2", "bob", "x", "认可免托管方向", "签名记录跨应用留存非常实用", 38, "support"),
      mkMention("m3", "carol", "farcaster", "建议多签守护恢复", "探讨 2-of-3 熟人辅助恢复方案", 24, "extend"),
      mkMention("m4", "dave", "hn", "探讨硬件卡备份", "对比社交守护与硬件卡恢复步骤", 19, "extend"),
      mkMention("m5", "erin", "hn", "质疑非技术门槛高", "恢复短语对普通读者偏难，容易锁死", 52, "critique"),
    ];

    const sent = sentimentSummaryOf(mentions);
    expect(sent).toMatchObject({
      positive: 2,
      neutral: 2,
      negative: 1,
      total: 5,
      positivePct: 40,
      negativePct: 20,
      neutralPct: 40,
    });

    const summary = liveSummaryOf(mentions);
    expect(summary.totalPosts).toBe(5);
    expect(summary.totalAuthors).toBe(5);
    expect(summary.viewpoints).toHaveLength(2);
    expect(summary.emergingCount).toBe(1);
    expect(summary.emergingSample).toContain("恢复短语对普通读者偏难");
    expect(summary.consensus).toBeTruthy();
  });

  test("tracks multi-snapshot follow-up curves, independent platform accounts, Post receipts, and baseline multiples", async () => {
    const device = start(echo, {
      me: CREATOR,
      roles: [],
      residents: [COORD, CREATOR],
      now: NOW,
      offline: true,
    });
    device.office("coordinator", [COORD]);

    const model = device.model<EchoModel>("echo");
    await device.settle();

    const created = await unwrapOutcome(
      model.commands.saveWatch.run({
        kind: "creator",
        title: "Maya Lin",
        did: CREATOR,
        handles: [
          { pf: "xhs", handle: "mayalin" },
          { pf: "x", handle: "mayalin_lab" },
        ],
        terms: ["生物标志物", "空气传感器"],
      }),
    );
    const watchId = created.id;

    device.seed(CREATOR, {
      type: "post/note",
      key: "note-1",
      to: CITY,
      at: START,
      body: {
        text: "开源空气传感器 7 天实测部署记录",
        receipts: [{ platform: "x", url: "https://x.com/mayalin_lab/status/501", handle: "mayalin_lab" }],
      },
    });

    device.seed(CREATOR, {
      type: "echo/mention",
      key: "xhs:post_a",
      to: CITY,
      at: START,
      body: {
        of: watchId,
        url: "https://www.xiaohongshu.com/explore/672480000000000011111111",
        pf: "xhs",
        at: START,
        author: "mayalin",
        role: "own",
        title: "空气传感器常规周报",
        quote: "空气传感器常规周报",
        via: "hand",
        snaps: [{ at: START + 7_200_000, views: 2000, n: [["save", 60]] }],
      },
    });

    device.seed(CREATOR, {
      type: "echo/mention",
      key: "xhs:post_b",
      to: CITY,
      at: START + 86_400_000,
      body: {
        of: watchId,
        url: "https://www.xiaohongshu.com/explore/672480000000000022222222",
        pf: "xhs",
        at: START + 86_400_000,
        author: "mayalin",
        role: "own",
        title: "社区生物标志物实测田野笔记",
        quote: "居家血检误差复现表",
        via: "hand",
        snaps: [
          { at: START + 90_000_000, views: 3000, n: [["save", 80]] },
          { at: START + 130_000_000, views: 8200, n: [["save", 260]] },
          { at: START + 172_800_000, views: 12000, n: [["save", 480]] },
        ],
      },
    });

    device.seed(CITY, {
      type: "echo/mention",
      key: "fc:reply_1",
      to: CITY,
      at: START + 140_000_000,
      body: {
        of: watchId,
        url: "https://warpcast.com/arjun/0x99",
        pf: "farcaster",
        at: START + 140_000_000,
        author: "arjun",
        role: "person",
        title: "非常清晰的生物标志物实测对比",
        quote: "非常清晰的居家血检复现记录，推荐阅读",
        via: "search",
        ai: "y",
        stance: "support",
        replyTo: "xhs:post_b",
        snaps: [{ at: START + 150_000_000, n: [["like", 94]] }],
      },
    });

    device.seed(CITY, {
      type: "echo/mention",
      key: "hn:reply_2",
      to: CITY,
      at: START + 150_000_000,
      body: {
        of: watchId,
        url: "https://news.ycombinator.com/item?id=888",
        pf: "hn",
        at: START + 150_000_000,
        author: "skeptic_dev",
        role: "person",
        title: "样本量偏小问题",
        quote: "批评目前样本量偏小，难以推广",
        via: "search",
        ai: "y",
        stance: "critique",
        replyTo: "xhs:post_b",
        snaps: [{ at: START + 160_000_000, n: [["like", 31]] }],
      },
    });

    await device.settle();
    const snap = model.sources.echo.getSnapshot();

    expect(snap.accounts?.map((a) => `${a.pf}:@${a.handle}`)).toEqual(["xhs:@mayalin", "x:@mayalin_lab"]);
    const bioPost = snap.contents?.find((c) => c.key === "xhs:post_b");
    expect(bioPost).toBeDefined();
    expect(bioPost?.snaps).toHaveLength(3);
    expect(bioPost?.deltaEng).toBe(400);
    expect(bioPost?.baselineMultiple).toBeGreaterThan(1);
    expect(bioPost?.replyCount).toBe(2);
    expect(bioPost?.sentiment).toMatchObject({ positive: 1, negative: 1, total: 2, positivePct: 50, negativePct: 50 });
    expect(bioPost?.liveSummary.viewpoints).toHaveLength(2);
    expect(bioPost?.liveSummary.consensus).toBeTruthy();

    expect(snap.topics?.map((tp) => tp.title)).toContain("生物标志物");

    await unwrapOutcome(
      model.commands.addLink.run({
        target: watchId,
        url: "https://x.com/mayalin_lab/status/909",
        role: "own",
      }),
    );
    await device.settle();
    const afterPasteSnap = model.sources.echo.getSnapshot();
    const xPost = afterPasteSnap.contents?.find((c) => c.url === "https://x.com/mayalin_lab/status/909");
    expect(xPost?.account).toBe("mayalin_lab");
    const xAccount = afterPasteSnap.accounts?.find((a) => a.key === "x:mayalin_lab");
    expect(xAccount?.postCount).toBe(2);

    device.dispose();
  });

  test("filters check-in noise, deduplicates repeated authors to one voice per person, flags low-sample posts, and discovers untracked Post receipts", () => {
    expect(isCheckinNoise("已收藏慢慢看！")).toBe(true);
    expect(isCheckinNoise("先马后看 👍")).toBe(true);
    expect(isCheckinNoise("saved")).toBe(true);
    expect(isCheckinNoise("恢复短语对普通用户门槛偏高")).toBe(false);

    const noisyPool: EchoMentionView[] = [
      mkMention("n1", "visitor1", "xhs", "", "已收藏慢慢看！", 2),
      mkMention("n2", "visitor2", "x", "", "👍🔥", 1),
      mkMention("v1", "kaito", "x", "换机门槛", "肯定本地方向", 10, "support"),
      mkMention("v2", "kaito", "x", "换机门槛", "但手抄恢复词对普通人门槛太高", 22, "critique"),
      mkMention("v3", "arjun", "farcaster", "熟人多签", "建议增加 2-of-3 熟人恢复", 15, "extend"),
    ];

    const dedup = deduplicateVoices(noisyPool);
    expect(dedup.skippedCount).toBe(2);
    expect(dedup.voices).toHaveLength(2);
    expect(dedup.voices.find((v) => v.author === "kaito")?.stance).toBe("critique");

    const lowSummary = liveSummaryOf(noisyPool);
    expect(lowSummary.skippedCount).toBe(2);
    expect(lowSummary.totalAuthors).toBe(2);
    expect(lowSummary.lowSample).toBe(true);

    const discovered = discoverUntrackedPostAccounts(
      [
        { platform: "x", url: "https://x.com/zuchiangmai/status/1", handle: "zuchiangmai" },
        { platform: "x", url: "https://x.com/zuchiangmai/status/2", handle: "zuchiangmai" },
        { platform: "substack", url: "https://zuchiangmai.substack.com/p/hello", handle: "zuchiangmai.substack.com" },
      ],
      [],
    );
    expect(discovered).toEqual([
      { pf: "x", handle: "zuchiangmai", url: "https://x.com/zuchiangmai/status/1" },
      { pf: "substack", handle: "zuchiangmai.substack.com", url: "https://zuchiangmai.substack.com/p/hello" },
    ]);
  });
});

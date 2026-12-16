import { expect, test } from "vitest";
import { accountPostsJustOne } from "../src/adapters-cn.ts";
import { deduplicateCandidates } from "../src/normalize.ts";

test("WeChat history keeps unavailable counters absent and respects zeros and lower bounds", async () => {
  const title = "Open studio weekend and exhibition programme";
  const detailInfo = [{}, { statInfo: { readNum: 0, likeNum: 0 } }, { showDesc: "Reads: 1k+" }].map((fields, i) => ({
    title,
    contentUrl: `https://mp.weixin.qq.com/s?__biz=AAA&mid=3&idx=1&sn=${String(i).repeat(32)}`,
    ...fields,
  }));
  const rows = await accountPostsJustOne(
    "wx",
    "gh_gallery",
    { fromMs: 0, toMs: 10000 },
    "fixture",
    async () => Response.json({ code: 0, data: { is_end: 1, articles: [{ appMsg: { detailInfo } }] } }),
    1000,
  );
  expect(rows[0]?.views).toBeUndefined();
  expect(rows[0]?.metrics?.length ?? 0).toBe(0);
  expect(rows[1]).toMatchObject({ views: 0, metrics: [{ kind: "like", count: 0 }] });
  expect(rows[2]).toMatchObject({ views: 1000, floor: true });
  const second = rows[1];
  if (!second) throw new Error("Missing second post");
  const search = { key: second.key, url: second.url, pf: "wx", title };
  const deduped = deduplicateCandidates([search, ...rows]);
  expect(deduped).toHaveLength(3);
  expect(deduped[0]).toMatchObject({ role: "own", views: 0 });
});

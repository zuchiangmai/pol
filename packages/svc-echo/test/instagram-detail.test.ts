import { expect, test } from "vitest";
import { inspectExternalUrl } from "../src/adapters.ts";
import { instagramMediaCandidate, instagramObjects } from "../src/instagram-detail.ts";
import { parseExternalUrl } from "../src/normalize.ts";

const code = "C3812oLgATI";
const url = `https://www.instagram.com/reel/${code}`;
const key = `ins:${code}`;
const card = `<meta property="og:site_name" content="Instagram">
<meta property="og:title" content="Sample&#x2019;s gallery on Instagram: &quot;New work &#127775;&quot;">
<meta content="18K likes, 193 comments - sample.art on March 1, 2024: &quot;New work &#x1f31f;&quot;" property="og:description">`;

function inspect(html: string, link = url) {
  return inspectExternalUrl(link, {
    fetcher: async () => new Response(html),
    checkHostPublic: async (host) => host === "www.instagram.com",
    keyOf: () => undefined,
    timeoutMs: 5_000,
    aiBase: "",
    aiModel: "",
  });
}

function payload(media: unknown) {
  const data = { require: [{ result: { data: { xig_polaris_media: { code, if_not_gated_logged_out: media } } } }] };
  return `<script nonce="seed" type="application/json">${JSON.stringify(data)}</script>`;
}

test("Instagram reads the requested item beyond the preview and prefers exact publication and counters over rounded metadata", async () => {
  const media = {
    code,
    user: { username: "sample.art", pk: "123456" },
    coauthor_producers: [{ username: "other_artist" }],
    taken_at: 1709251401,
    product_type: "clips",
    like_count: 17685,
    comment_count: 193,
    caption: { text: "New work 🌟" },
  };
  const unrelated = { ...media, code: "C9oZNGfgATI", user: { username: "unrelated" }, like_count: 100 };
  const teaser = { code, user: media.user, caption: { text: "Short preview" } };
  const result = await inspect(card + " ".repeat(480_000) + payload(unrelated) + payload(teaser) + payload(media));
  expect(result).toMatchObject({
    key,
    pf: "ins",
    url,
    author: "sample.art",
    authorId: "123456",
    at: 1709251401000,
    text: "New work 🌟",
    metrics: [
      { kind: "like", count: 17685 },
      { kind: "reply", count: 193 },
    ],
  });
  expect(result.title).toContain("New work 🌟");
  expect(result.views).toBeUndefined();
});

test("Instagram preserves zero and skips hidden counters even if the preview has a rounded like count", async () => {
  const media = {
    code,
    user: { username: "sample.art" },
    like_and_view_counts_disabled: true,
    like_count: 1,
    comment_count: 0,
    play_count: 100,
  };
  const result = await inspect(card + payload(media));
  expect(result.metrics).toEqual([{ kind: "reply", count: 0 }]);
  expect(result.views).toBeUndefined();
  const visible = await inspect(payload({ ...media, like_and_view_counts_disabled: false, like_count: 0 }));
  expect(visible.metrics).toEqual([
    { kind: "like", count: 0 },
    { kind: "reply", count: 0 },
  ]);
  expect(visible.views).toBe(100);
});

test("Instagram parses exact metadata only, with a verified date and author when the site omits full JSON", async () => {
  const post = await inspect(`${card}<script type="application/json">invalid</script>`);
  expect(post.author).toBe("sample.art");
  expect(post.at).toBeUndefined();
  const dated = await inspect(`${card}<meta property="article:published_time" content="2024-03-01T00:00:00Z">`);
  expect(dated.at).toBe(Date.UTC(2024, 2, 1));
  expect(post.title).toContain("Sample’s gallery");
  expect(post.text).toBe("New work 🌟");
  expect(post.metrics).toEqual([{ kind: "reply", count: 193 }]);
  const exact = await inspect(card.replace("18K likes, 193 comments", "1,009 likes, 1 comment"));
  expect(exact.metrics).toEqual([
    { kind: "like", count: 1009 },
    { kind: "reply", count: 1 },
  ]);
});

test("Instagram canonical and tracking links have the same key and never mistake a site or unrelated user for an author", async () => {
  const canonical = `https://www.instagram.com/sample.art/p/${code}/?igsh=extra`;
  expect(parseExternalUrl(canonical)).toMatchObject({ key, id: code });
  expect(parseExternalUrl(canonical)?.url).not.toContain("igsh");
  expect(parseExternalUrl("https://www.instagram.com/p/AbCdE/")?.inferredAt).toBeUndefined();
  const other = payload({ code: "C9oZNGfgATI", user: { username: "another" }, like_count: 99 });
  const result = await inspect(`<meta property="og:site_name" content="Instagram">${other}`);
  expect(result.author).toBeUndefined();
  expect(result.at).toBeUndefined();
  expect((await inspect("<title>Log in</title>")).at).toBeUndefined();
  expect(result.metrics).toBeUndefined();
});

test("Instagram profile and API rows use only the public owner's identity and observed metrics", () => {
  const row = { code, user: { username: "sample.art", pk: 9876 }, caption: { text: "First line\nSecond line" }, product_type: "clips" };
  const candidates = [...instagramObjects(payload(row))].map(instagramMediaCandidate).filter(Boolean);
  expect(candidates).toEqual([
    {
      key,
      url,
      kind: "post",
      id: code,
      pf: "ins",
      author: "sample.art",
      authorId: "9876",
      title: "First line",
      text: "First line\nSecond line",
    },
  ]);
  expect(instagramMediaCandidate({ ...row, user: { ...row.user, is_private: true } })).toBeUndefined();
  expect(instagramMediaCandidate({ ...row, user: undefined })).toBeUndefined();
  expect(instagramMediaCandidate({ ...row, code: "other/12345" })).toBeUndefined();
  expect(
    instagramMediaCandidate({ ...row, taken_at: "1709251401", like_count: "18K", comment_count: -1, video_view_count: "31" }),
  ).toMatchObject({ at: 1709251401000, views: 31 });
});

import { ProviderError } from "@pol/svc-kit";
import { expect, test } from "vitest";
import type { EchoAdapterEnv } from "../src/adapters.ts";
import { instagramMediaCandidate } from "../src/instagram-detail.ts";
import { instagramFetcher, instagramHistoryFailure, instagramPage, instagramPosts } from "../src/instagram-feed.ts";

const start = Date.UTC(2026, 7, 20);
const window = { fromMs: start - 90 * 86_400_000, toMs: start, maxCalls: 12 };
const owner = { username: "garden", pk: "23" };
const studio = { username: "studio", pk: "34" };
const video = {
  code: "Dbabcde_001",
  user: studio,
  media_type: 2,
  product_type: "clips",
  coauthor_producers: [owner],
  taken_at: start / 1000,
  like_count: 14,
  comment_count: 0,
};
const item = {
  code: video.code,
  media_type: 2,
  owner: studio,
  caption_text: "New work",
  taken_at: new Date(start).toISOString(),
  like_count: 13,
  comment_count: 0,
  view_count: 123,
};
const image = { ...item, code: "Dfabcde_002", media_type: 1, view_count: 0, owner };
const other = { ...item, code: "Deabcde_003" };
const extra = { ...video, code: "Dgabcde_004", user: owner, coauthor_producers: [] };
const edges = (rows: unknown[]) => rows.map((node) => ({ node }));
const normal = (rows: unknown[], next = "") =>
  Response.json({ code: 200, data: { edges: edges(rows), page_info: { has_next_page: !!next, end_cursor: next } } });
const alternate = (rows: unknown[], next = "") =>
  Response.json({
    code: 200,
    data: {
      items: rows,
      count: rows.length,
      next_max_id: next || null,
      data: { user: { edge_owner_to_timeline_media: { edges: edges(rows) } } },
    },
  });
const page = (data: unknown) => new Response(`<script type="application/json">${JSON.stringify(data)}</script>`);
const profile = (rows: unknown[]) =>
  page({ xig_user_by_username: { ...owner, polaris_ordered_timeline_connection: { edges: edges(rows) } } });
function fixture(respond: (url: URL) => Response) {
  const requests: URL[] = [];
  const env: EchoAdapterEnv = {
    keyOf: (k) => (k === "tikhub" ? "sample" : undefined),
    timeoutMs: 5000,
    aiBase: "",
    aiModel: "",
    fetcher: async (input, init) => {
      const url = new URL(String(input));
      requests.push(url);
      expect(init?.redirect).toBe("error");
      expect(new Headers(init?.headers).get("authorization")).toBe(url.hostname === "api.tikhub.io" ? "Bearer sample" : null);
      return respond(url);
    },
  };
  return { requests, env };
}

test("items preserve ISO publication and actual video plays without giving photos a play count", () => {
  expect(instagramMediaCandidate(item)).toMatchObject({
    key: "ins:Dbabcde_001",
    at: start,
    views: 123,
    author: "studio",
    text: "New work",
    url: "https://www.instagram.com/reel/Dbabcde_001",
  });
  expect(instagramMediaCandidate({ ...item, code: undefined, shortcode: item.code, view_count: 0 })).toMatchObject({
    key: "ins:Dbabcde_001",
    views: 0,
  });
  expect(instagramMediaCandidate(image)?.views).toBeUndefined();
  expect(instagramMediaCandidate({ ...image, taken_at: "Yesterday" })?.at).toBeUndefined();
  expect(instagramMediaCandidate({ ...image, owner: { ...owner, is_private: true } })).toBeUndefined();
});

test("two provider shapes and a public grid are combined once and only explicit coauthors receive credit", async () => {
  const { env, requests } = fixture((u) => {
    if (u.searchParams.get("first") === "12") return normal([video], "regular");
    if (u.searchParams.get("first") === "50") return alternate([item, image, other], "alternate");
    if (u.pathname === "/garden/") return profile([video, extra]);
    if (u.pathname.includes(other.code)) return page({ media: { ...video, code: other.code, coauthor_producers: [] } });
    if (u.pathname.includes(extra.code)) return page({ media: extra });
    throw Error("Unexpected request");
  });
  const result = await instagramPage("garden", window, env);
  expect(requests.map((r) => r.searchParams.get("count"))).toEqual(["12", "50", null, null, null]);
  expect(result.next).toBe("regular");
  expect(result.fallback).toBeTruthy();
  expect(result.posts).toHaveLength(3);
  expect(result.posts).toContainEqual(
    expect.objectContaining({
      key: `ins:${video.code}`,
      q: "ins:@garden",
      views: 123,
      at: start,
      metrics: [
        { kind: "like", count: 14 },
        { kind: "reply", count: 0 },
      ],
    }),
  );
  expect(result.posts.find((p) => p.id === image.code)?.views).toBeUndefined();
  expect(result.posts.some((p) => p.id === extra.code)).toBe(true);
  expect(result.posts.some((p) => p.id === other.code)).toBe(false);
  const resume = fixture(() => alternate([image]));
  await instagramPage("garden", window, resume.env, result.fallback);
  expect(resume.requests.map((u) => u.searchParams.get("after"))).toEqual(["alternate"]);
  expect(resume.requests[0]?.searchParams.get("first")).toBe("50");
});
test("a narrow paid budget works when the provider itself chooses the items format", async () => {
  const { env, requests } = fixture(() => alternate([image, other], "items/token"));
  const result = await instagramPage("garden", { ...window, maxCalls: 1 }, env);
  expect(requests).toHaveLength(1);
  expect(result.posts.map((p) => p.id)).toEqual([image.code]);
  expect(result.next).toBeTruthy();
  expect(result.partial).toBe(true);
});
test("a public detail can confirm a missing joint author and supply the true date", async () => {
  const { env } = fixture((u) => {
    if (u.searchParams.get("first") === "12") return normal([]);
    if (u.searchParams.get("first") === "50") return alternate([{ ...item, taken_at: null }]);
    if (u.pathname === "/garden/") return profile([]);
    return page({ media: video });
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts[0]).toMatchObject({ author: "studio", q: "ins:@garden", at: start, views: 123 });
});
test("a missing detail leaves the page incomplete without discarding the verified primary rows", async () => {
  const { env } = fixture((u) => {
    if (u.searchParams.get("first") === "12") return normal([video], "more");
    if (u.searchParams.get("first") === "50") return alternate([other]);
    if (u.pathname === "/garden/") return profile([]);
    return new Response("<title>Login</title>");
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts.map((p) => p.id)).toEqual([video.code]);
  expect(result.partial).toBe(true);
  expect(result.next).toBe("more");
});
test("hidden metrics and conflicting authors cannot leak into a verified row through a second source", async () => {
  const { env } = fixture((u) => {
    if (u.searchParams.get("first") === "12") return normal([{ ...video, like_and_view_counts_disabled: true }, extra]);
    if (u.searchParams.get("first") === "50") return alternate([item, { ...item, code: extra.code, view_count: 441 }]);
    return profile([]);
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts.find((p) => p.id === video.code)?.metrics).toEqual([{ kind: "reply", count: 0 }]);
  expect(result.posts.map((p) => p.views)).toEqual([undefined, undefined]);
});
test("the aggregate per-run budget includes paid pages, public reads and continuation pages", async () => {
  for (const maxCalls of [1, 2, 3, 4, 5]) {
    const { env, requests } = fixture((u) => {
      if (u.hostname === "api.tikhub.io") return normal([video], u.searchParams.has("after") ? "" : "regular");
      if (u.pathname === "/garden/") return profile([extra]);
      return page({ media: extra });
    });
    const result = await instagramPosts("garden", { ...window, maxCalls }, env);
    expect(requests.length).toBeLessThanOrEqual(maxCalls);
    expect(result.some((r) => r.id === video.code)).toBe(true);
    if (maxCalls === 5) expect(requests.at(-1)?.searchParams.get("after")).toBe("regular");
  }
});
test("a rejected key never causes an extra charged call and can still save public evidence", async () => {
  const { env, requests } = fixture((u) => {
    if (u.hostname === "api.tikhub.io") return new Response("", { status: 401 });
    return u.pathname === "/garden/" ? profile([extra]) : page({ media: extra });
  });
  const status: number[] = [];
  const result = await instagramPage("garden", { ...window, onPartial: (e) => status.push(e.status) }, env);
  expect(result.posts.map((p) => p.id)).toEqual([extra.code]);
  expect(status).toEqual([401]);
  expect(requests.filter((r) => r.hostname === "api.tikhub.io")).toHaveLength(1);
});
test("expired, malformed and unexplained provider rejections are distinct", () => {
  expect(instagramHistoryFailure(new ProviderError("TikHub", 400, "cursor expired"))).toBe("expired");
  expect(instagramHistoryFailure(new ProviderError("TikHub", 400, "invalid Instagram history cursor"))).toBe("expired");
  expect(instagramHistoryFailure(new ProviderError("TikHub", 400, "Missing parameter first"))).toBe("parameters");
  expect(instagramHistoryFailure(new ProviderError("TikHub", 422))).toBe("parameters");
  expect(instagramHistoryFailure(new ProviderError("TikHub", 400))).toBe("unknown");
});
test("Instagram strips sensitive provider details before the shared billing adapter can discard or log a rejection", async () => {
  const target = "https://api.tikhub.io/api/v1/instagram/v3/get_user_posts?username=garden";
  for (const [status, body, kind] of [
    [400, { message: "invalid parameter after; secret-value" }, "parameters"],
    [400, { message: "cursor expired secret-value" }, "expired"],
    [400, { message: "error", message_zh: "游标已失效 secret-value" }, "expired"],
    [400, { detail: "secret-value" }, "unknown"],
    [422, { detail: [{ msg: "secret-value" }] }, "parameters"],
  ] as const) {
    const client = instagramFetcher(async () => Response.json(body, { status }));
    await expect(client(target)).rejects.toMatchObject({ status, said: kind, provider: "TikHub" });
  }
  const client = instagramFetcher(async () => new Response("secret-value", { status: 400 }));
  await expect(client(target)).rejects.toMatchObject({ status: 400, said: "unknown" });
  const response = await client("https://api.tikhub.io/api/v1/twitter/web/fetch_search_timeline");
  expect(response.status).toBe(400);
  expect(await response.text()).toBe("secret-value");
  const rateLimit = instagramFetcher(async () => new Response("retry", { status: 429 }));
  expect((await rateLimit(target)).status).toBe(429);
});
test("a logical refusal with an HTTP success status still classifies the cursor and removes response text", async () => {
  const { env } = fixture(() => Response.json({ code: 400, message: "cursor expired; secret-value" }));
  await expect(instagramPage("garden", window, env, "opaque")).rejects.toMatchObject({ status: 400, said: "expired" });
});
test("a manual run resumes with the other feed's own token after a 400 and never exceeds its budget", async () => {
  for (const maxCalls of [4, 5]) {
    const { env, requests } = fixture((u) => {
      if (u.hostname === "www.instagram.com") return profile([]);
      const wide = u.searchParams.get("first") === "50";
      const token = u.searchParams.get("after");
      if (!token) return wide ? alternate([image], "other-feed") : normal([video], "first-feed");
      if (token === "first-feed") return Response.json({ message: "invalid parameter first" }, { status: 400 });
      if (wide && token === "other-feed") return alternate([extra]);
      throw Error("Unexpected cursor");
    });
    const errors: number[] = [];
    const posts = await instagramPosts("garden", { ...window, maxCalls, onPartial: (error) => errors.push(error.status) }, env);
    expect(requests.length).toBe(maxCalls);
    expect(posts.some((p) => p.id === extra.code)).toBe(maxCalls === 5);
    expect(errors).toEqual(maxCalls === 5 ? [] : [400]);
  }
});
test("stale metadata should not erase fresh public counters or a known collaborator", async () => {
  const { env } = fixture((u) => {
    if (u.searchParams.get("first") === "12") return normal([{ ...video, like_count: undefined, comment_count: undefined }]);
    if (u.searchParams.get("first") === "50") return alternate([{ ...item, like_count: undefined, comment_count: undefined }]);
    if (u.pathname === "/garden/") return profile([video]);
    return page({ media: video });
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts[0]).toMatchObject({
    q: "ins:@garden",
    views: 123,
    metrics: [
      { kind: "like", count: 14 },
      { kind: "reply", count: 0 },
    ],
  });
});
test("malformed provider rows do not count as an empty completed page", async () => {
  const { env } = fixture(() => alternate([null]));
  const result = await instagramPage("garden", { ...window, maxCalls: 1 }, env);
  expect(result.posts).toEqual([]);
  expect(result.partial).toBe(true);
});

test("a malformed continuation cannot discard metrics from an otherwise usable alternate response", async () => {
  for (const raw of [42, null, undefined, 1e25]) {
    const { env } = fixture(() => Response.json({ code: 200, data: { items: [{ ...item, owner }], next_max_id: raw } }));
    const result = await instagramPage("garden", { ...window, maxCalls: 1 }, env);
    expect(result.posts[0]?.views).toBe(123);
    expect(result.next).toBe(raw === 42 ? "42" : "");
    expect(result.partial).toBe(raw === undefined || raw === 1e25);
  }
});

test("public reels match both profile and original author and supplement verified posts without a timestamp on the grid", async () => {
  const grid = { ...video, user: { pk: studio.pk }, play_count: 155, taken_at: undefined };
  const { env } = fixture((u) => {
    if (u.hostname === "api.tikhub.io") return normal([video]);
    if (u.pathname === "/garden/reels/")
      return page([
        { xig_user_by_username: owner },
        { xig_user_by_username: { pk: owner.pk, polaris_clips_connection: { edges: edges([grid]) } } },
      ]);
    return profile([]);
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts[0]).toMatchObject({ views: 155, q: "ins:@garden", at: start });
});
test("a blocked profile grid still allows public comment reads for verified posts, with one direct parent per reply", async () => {
  const author = { username: "reader", pk: "144" };
  const comment = { pk: "17999876543210001", text: "Great collection", user: author, created_at: start / 1000, comment_like_count: 2 };
  const original = { ...video, comment_count: 6 };
  const { env, requests } = fixture((u) => {
    if (u.hostname === "api.tikhub.io") return normal([original]);
    if (u.pathname.includes(video.code))
      return page([
        { ...original },
        {
          code: video.code,
          comments_connection: {
            edges: edges([
              comment,
              comment,
              { ...comment, pk: "12345999", is_covered: true },
              { ...comment, pk: "12345678", user: owner },
              { ...comment, pk: "55555555", user: { ...author, is_private: true } },
            ]),
          },
        },
        { code: other.code, comments_connection: { edges: edges([{ ...comment, pk: "987654321" }]) } },
      ]);
    return new Response("", { status: 302 });
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts).toHaveLength(1);
  expect(result.replies).toHaveLength(1);
  expect(result.replies[0]).toMatchObject({
    replyTo: `ins:${video.code}`,
    kind: "reply",
    role: "person",
    author: "reader",
    text: comment.text,
    at: start,
  });
  expect(requests.length).toBeLessThanOrEqual(window.maxCalls);
});

test("a public login gate cannot suppress verified videos from the Reels feed or grant credit to strangers", async () => {
  const { env, requests } = fixture((u) => {
    if (u.hostname === "www.instagram.com") return new Response("", { status: 302 });
    if (u.pathname.endsWith("get_user_reels"))
      return normal([
        { media: { ...video, play_count: 213 } },
        { media: extra },
        { media: { ...other, owner: studio, coauthor_producers: [] } },
      ]);
    if (u.searchParams.get("first") === "50") return Response.json({ message: "invalid parameter" }, { status: 400 });
    return normal([video]);
  });
  const result = await instagramPage("garden", window, env);
  expect(result.posts.map((p) => p.id)).toEqual([video.code, extra.code]);
  expect(result.posts[0]?.views).toBe(213);
  expect(requests.filter((u) => u.pathname.endsWith("get_user_reels")).map((u) => u.searchParams.get("first"))).toEqual(["12"]);
  expect(result.calls).toEqual(requests.length);
});

test("identical replies from distinct people survive an account backfill, repeats by ID do not", async () => {
  const { deduplicateCandidates } = await import("../src/normalize.ts");
  for (const pf of ["x", "ins"]) {
    const replies = Array.from({ length: 4 }, (_, i) => ({
      pf,
      key: `${pf}:${i}`,
      kind: "reply" as const,
      replyTo: `${pf}:abc`,
      role: "person" as const,
      author: `reader${i}`,
      url: `https://example.org/${i}`,
      text: "This was an outstanding community experience!",
    }));
    expect(deduplicateCandidates([...replies, ...replies])).toHaveLength(4);
  }
});

test("a cyclic history continuation retains every previously confirmed post", async () => {
  const { env } = fixture((u) => {
    if (u.hostname === "www.instagram.com") return profile([]);
    const after = u.searchParams.get("after");
    return alternate([{ ...image, code: after === "A" ? "Reel1111" : after === "B" ? "Reel2222" : image.code }], after === "A" ? "B" : "A");
  });
  const issues: number[] = [];
  const result = await instagramPosts("garden", { ...window, onPartial: (e) => issues.push(e.status) }, env);
  expect(result.map((p) => p.id)).toEqual([image.code, "Reel1111", "Reel2222"]);
  expect(issues).toEqual([400]);
});

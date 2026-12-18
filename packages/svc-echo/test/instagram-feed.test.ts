import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cityKeys } from "@pol/svc-kit";
import { expect, onTestFinished, test, vi } from "vitest";
import { watchedAccounts } from "../src/auto-sync.ts";
import { Config, type EchoStoredMention, echoProvider, fileEchoStateStore, mergeSnapshots } from "../src/index.ts";
import { assignCreatorReplies, evaluateCandidateEvidence } from "../src/normalize.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const start = Date.UTC(2026, 10, 20);
const day = 86400000;
const legacy = { pf: "web", handle: "instagram.com", url: "https://www.instagram.com/garden/?source=city" };
const watch = (handles: unknown[]) =>
  watchedAccounts(
    [{ by: "editor", target: "profile", body: { kind: "creator", handles } }],
    () => true,
    () => true,
  );

test("Instagram watches recover a legacy website profile and stay isolated from same-named X accounts", () => {
  expect(watch([legacy, { pf: "ins", handle: "Garden", mode: "auto" }, { pf: "x", handle: "garden" }])).toEqual([
    { target: "profile", targets: ["profile"], pf: "ins", handle: "garden" },
    { target: "profile", targets: ["profile"], handle: "garden" },
  ]);
  expect(
    watch([
      { ...legacy, url: "https://instagram.com.evil.test/garden/" },
      { ...legacy, url: "https://instagram.com/reel/ABCDEF/" },
      { pf: "ins", handle: ".." },
    ]),
  ).toEqual([]);
});

const seed = {
  kind: "creator" as const,
  title: "New Garden",
  start: 0,
  terms: ["instagram.com"],
  accounts: ["ins:garden"],
  links: [],
  speakers: [],
  place: "",
};
test("public hosts and cross-platform names are not proof of authorship or approval", () => {
  const c = { pf: "github", key: "github:1", url: "https://github.com/garden/read", author: "garden", text: "Read instagram.com" };
  expect(evaluateCandidateEvidence(c, seed).ai).toBe("n");
  expect(evaluateCandidateEvidence({ ...c, text: "web:instagram.com" }, { ...seed, terms: ["web:instagram.com"] }).ai).toBe("n");
  expect(evaluateCandidateEvidence({ ...c, author: "stranger", text: "New Garden schedule" }, seed)).toMatchObject({
    ai: "y",
    role: "person",
  });
  expect(evaluateCandidateEvidence({ ...c, author: "stranger", text: "New Garden schedule" }, seed).stance).toBeUndefined();
  const own = { ...c, pf: "x", key: "x:2", at: 200, role: "own" as const };
  expect(assignCreatorReplies([own, { ...c, pf: "x", at: 100, replyTo: "x:2" }])[1]?.replyTo).toBeUndefined();
});

function node(code: string, author = "garden", days = 1) {
  return {
    code,
    user: { username: author, pk: "17" },
    pk: "20",
    media_type: 1,
    like_count: 7,
    comment_count: 0,
    caption: { text: "Garden notes" },
    taken_at: (start - days * day) / 1000,
  };
}
const jsonPage = (obj: unknown) => new Response(`<script type="application/json">${JSON.stringify(obj)}</script>`);
const edges = (items: unknown[]) => items.map((node) => ({ node }));
function fixture(key = false) {
  const root = mkdtempSync(join(tmpdir(), "ig-sync-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  let now = start;
  const urls: URL[] = [];
  const rows = new Map<string, EchoStoredMention>();
  const a = node("Daabcdefg12");
  const b = { ...node("Dbabcdefg12", "studio", 21), coauthor_producers: [{ username: "garden" }] };
  const foreign = node("Dcabcdefg12", "stranger");
  const posts = [a, b, foreign];
  const accounts = watch([legacy]);
  let fail = false;
  let response = (url: URL) => {
    if (url.pathname === "/garden/")
      return jsonPage({
        xig_user_by_username: {
          pk: "17",
          username: "garden",
          is_private: false,
          polaris_ordered_timeline_connection: {
            edges: edges(posts.map((p) => ({ code: p.code, media_type: p.media_type, user: p.user }))),
            page_info: { has_next_page: true },
          },
        },
      });
    const details = posts.find((n) => url.pathname.includes(n.code));
    return jsonPage({ xig_polaris_media: { if_not_gated_logged_out: details } });
  };
  const init = () => {
    const rawState = fileEchoStateStore(root, CITY);
    const state = {
      ...rawState,
      upsertMention(mention: Parameters<typeof rawState.upsertMention>[0]) {
        if (fail) throw Error("write failed");
        const saved = rawState.upsertMention(mention);
        rows.set(saved.key, saved);
        return saved;
      },
    };
    const config = Config["~standard"].validate({});
    if (!("value" in config) || !config.value) throw Error("invalid config");
    const svc = echoProvider({
      city: CITY,
      config: config.value,
      stateStore: state,
      keyStore: cityKeys(root, CITY),
      is: () => true,
      env: key ? { TIKHUB_API_KEY: "test" } : {},
      now: () => now,
      autoAccounts: () => accounts,
      fetcher: async (input) => {
        const url = new URL(String(input));
        urls.push(url);
        return response(url);
      },
    });
    onTestFinished(() => svc.stopAll());
    return { svc, state };
  };
  return {
    ...init(),
    accounts,
    init,
    urls,
    rows,
    a,
    b,
    foreign,
    advance: (ms: number) => {
      now += ms;
    },
    fail: (v: boolean) => {
      fail = v;
    },
    set: (r: typeof response) => {
      response = r;
    },
  };
}
test("without keys public sync reads exact details, excludes unrelated authors and retains verified collaborators", async () => {
  const h = fixture();
  await h.svc.syncDue();
  expect(h.rows.size).toBe(2);
  expect(h.rows.get(`ins:${h.a.code}`)).toMatchObject({
    at: start - day,
    author: "garden",
    pf: "ins",
    role: "own",
    snaps: [
      {
        at: start,
        n: expect.arrayContaining([
          ["like", 7],
          ["reply", 0],
        ]),
      },
    ],
  });
  expect(h.rows.get(`ins:${h.b.code}`)).toMatchObject({ author: "studio", q: "ins:@garden", at: start - day * 21 });
  expect(h.urls.every((u) => u.hostname === "www.instagram.com")).toBe(true);
  const calls = h.urls.length;
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(calls);
  h.advance(day / 2);
  h.a.like_count = 19;
  await h.svc.syncDue();
  expect(h.rows.get(`ins:${h.a.code}`)?.snaps).toHaveLength(2);
  expect(h.rows.get(`ins:${h.a.code}`)?.snaps).toContainEqual(expect.objectContaining({ n: expect.arrayContaining([["like", 19]]) }));
});
test("TikHub pages resume after restart and only advance after successful persistence", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 400, perEvent: 1 });
  h.set((url) =>
    Response.json({
      code: 200,
      data: {
        data: {
          edges: edges([url.searchParams.has("after") ? h.b : h.a]),
          page_info: { has_next_page: !url.searchParams.has("after"), end_cursor: "next" },
        },
      },
    }),
  );
  await h.svc.syncDue();
  expect(h.urls[0]?.searchParams.get("username")).toBe("garden");
  expect(h.state.usageOf("2026-11")).toBe(1);
  h.svc.stopAll();
  const { svc, state } = h.init();
  h.fail(true);
  await expect(svc.syncDue()).rejects.toThrow("write failed");
  expect(state.syncProgress("profile", "ins:garden").cursor).toBe("next");
  h.fail(false);
  h.advance(day);
  await svc.syncDue();
  await svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("after")).toBe("next");
  expect(h.rows.size).toBe(2);
  expect(state.syncProgress("profile", "ins:garden").cursor).toBe("");
});
test("manual Instagram sync uses the bounded account feed without keyword discovery or duplicate captions", async () => {
  const h = fixture();
  h.state.addUsage("2026-11", 400);
  const result = await h.svc.call(
    "start",
    {
      event: "profile",
      title: "Garden",
      kind: "creator",
      start: 0,
      terms: ["instagram.com"],
      accounts: ["acct:garden@instagram.com"],
      links: [],
      queries: [],
      channels: ["ins"],
      max: 3,
    },
    { asker: CITY, to: CITY },
  );
  expect(result).toBeDefined();
  await vi.waitFor(() => expect(h.state.getJob("profile")?.state).toBe("done"));
  expect(h.urls).toHaveLength(3);
  expect(h.rows.size).toBe(2);
  expect(h.state.getJob("profile")).toMatchObject({ kept: 2, calls: 3, channels: [{ id: "ins", why: "public profile only" }] });
  expect(h.state.usageOf("2026-11")).toBe(400);
  expect(await readSync(h.svc)).toMatchObject([{ lastSuccess: start, count: 2, coverage: "recent" }]);
});

test("login pages are reported as incomplete without erasing existing posts or advancing refresh time", async () => {
  const h = fixture();
  await h.svc.syncDue();
  h.set(() => new Response("<title>Login</title>"));
  h.advance(day / 2);
  await expect(h.svc.syncDue()).rejects.toThrow("public Instagram profile unavailable");
  expect(h.rows.size).toBe(2);
  expect(h.state.syncProgress("profile", "ins:garden").refreshed).toBe(start);
});

test("provider requests stop at the automatic monthly reserve", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 2, perEvent: 1 });
  h.set(() => Response.json({ code: 200, data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: "page2" } } }));
  await h.svc.syncDue();
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(1);
  expect(h.state.syncProgress("profile", "ins:garden").cursor).toBe("page2");
});

test("a private account, unverified coauthor or mismatched profile must not be silently credited", async () => {
  const h = fixture();
  h.set(() =>
    jsonPage({
      xig_user_by_username: {
        pk: "17",
        username: "other",
        is_private: false,
        polaris_ordered_timeline_connection: { edges: edges([h.a]) },
      },
    }),
  );
  await expect(h.svc.syncDue()).rejects.toThrow("public Instagram profile unavailable");
  expect(h.rows.size).toBe(0);
});

test("opposition and informational text are not support", () => {
  const c = { pf: "x", key: "x:100", url: "https://x.com/other/status/100", author: "other" };
  for (const text of [
    "New Garden meeting starts next week",
    "New Garden 不推荐",
    "New Garden thanks for nothing",
    "New Garden, I don't recommend it",
  ]) {
    expect(evaluateCandidateEvidence({ ...c, text }, seed).stance).not.toBe("support");
  }
});
test("an incomplete observation cannot erase a real zero or replace earlier engagement with guessed data", () => {
  const snaps = mergeSnapshots(
    [
      {
        at: 1000,
        views: 81,
        n: [
          ["like", 7],
          ["reply", 3],
        ],
      },
    ],
    { at: 1100, n: [["like", 0]] },
  );
  expect(snaps).toEqual([
    {
      at: 1100,
      views: 81,
      n: [
        ["like", 0],
        ["reply", 3],
      ],
    },
  ]);
});
test("a detail error preserves earlier rows without declaring a complete refresh", async () => {
  const h = fixture();
  h.set((url) =>
    url.pathname === "/garden/"
      ? jsonPage({
          xig_user_by_username: {
            pk: "17",
            username: "garden",
            is_private: false,
            polaris_ordered_timeline_connection: { edges: edges([h.a, h.b]) },
          },
        })
      : url.pathname.includes(h.a.code)
        ? jsonPage({ item: h.a })
        : new Response("slow down", { status: 429 }),
  );
  await expect(h.svc.syncDue()).rejects.toThrow();
  expect(h.rows.size).toBe(1);
  expect(h.state.syncProgress("profile", "ins:garden").refreshed).toBe(0);
});
test("paid history rejects a non-advancing cursor without losing newer observations", async () => {
  const h = fixture(true);
  h.set(() => Response.json({ code: 200, data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: "stuck" } } }));
  await h.svc.syncDue();
  await expect(h.svc.syncDue()).rejects.toThrow("invalid Instagram history cursor");
  expect(h.rows.size).toBe(1);
  expect(h.state.syncProgress("profile", "ins:garden").cursor).toBe("");
});

test("a second watch on the primary author retains earlier collaboration evidence", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 400, perEvent: 1 });
  h.accounts.push({ target: "other", pf: "ins", handle: "studio" });
  h.set(() => Response.json({ code: 200, data: { edges: edges([h.b]), page_info: { has_next_page: false } } }));
  await h.svc.syncDue();
  await h.svc.syncDue();
  expect(h.state.getMention("profile", `ins:${h.b.code}`)).toMatchObject({ author: "studio", q: "ins:@garden" });
  expect(h.state.getMention("other", `ins:${h.b.code}`)).toMatchObject({ author: "studio" });
});

test("scheduled public reads rotate past an expired pin even across a restart", async () => {
  const h = fixture();
  h.a.taken_at = (start - 110 * day) / 1000;
  h.state.writeSettings({ perEvent: 2, perMonth: 400 });
  await h.svc.syncDue();
  expect(h.rows.size).toBe(0);
  h.svc.stopAll();
  h.advance(day / 2);
  await h.init().svc.syncDue();
  expect(h.urls).toHaveLength(4);
  expect(h.rows.has(`ins:${h.b.code}`)).toBe(true);
});

test("the paid monthly reserve never blocks scheduled public reads", async () => {
  const h = fixture();
  h.state.addUsage("2026-11", 400);
  await h.svc.syncDue();
  expect(h.rows.size).toBe(2);
  expect(h.state.usageOf("2026-11")).toBe(400);
});

test("a repeating provider history cursor pauses backfill across scheduled restarts", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 400, perEvent: 1 });
  h.set((u) =>
    Response.json({
      code: 200,
      data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: u.searchParams.get("after") === "a" ? "b" : "a" } },
    }),
  );
  await h.svc.syncDue();
  await h.svc.syncDue();
  h.svc.stopAll();
  const { svc, state } = h.init();
  h.advance(day);
  await svc.syncDue();
  await expect(svc.syncDue()).rejects.toThrow("repeated Instagram history cursor");
  expect(state.syncProgress("profile", "ins:garden").cursor).toBe("");
  h.advance(day);
  await svc.syncDue();
  await svc.syncDue();
  expect(h.urls.flatMap((u) => u.searchParams.getAll("after"))).toEqual(["a", "b"]);
});

async function readSync(svc: ReturnType<typeof fixture>["svc"]) {
  const value = await svc.call("state", {}, { asker: CITY, to: CITY });
  return value?.sync;
}

test("the account reports successful six-hour reads, including zeroes, without leaking provider cursors", async () => {
  const h = fixture();
  expect(await readSync(h.svc)).toMatchObject([
    { pf: "ins", handle: "garden", target: "profile", lastSuccess: 0, count: 0, coverage: "pending" },
  ]);
  await h.svc.syncDue();
  const calls = h.urls.length;
  h.advance(day / 4 - 1);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(calls);
  h.advance(1);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(2 * calls);
  const snapshot = [{ pf: "ins", target: "profile", handle: "garden", lastSuccess: start + day / 4, count: 2, coverage: "recent" }];
  expect(await readSync(h.svc)).toEqual(snapshot);
  h.advance(day / 4);
  h.set(() => new Response("Login"));
  await expect(h.svc.syncDue()).rejects.toThrow();
  h.svc.stopAll();
  expect(await readSync(h.init().svc)).toMatchObject([{ ...snapshot[0], coverage: "partial" }]);
});

test("when the paid reserve is exhausted the public feed can still update", async () => {
  const h = fixture(true);
  h.state.addUsage("2026-11", 320);
  await h.svc.syncDue();
  expect(h.rows.size).toBe(2);
  expect(h.urls.every((u) => u.hostname === "www.instagram.com")).toBe(true);
  expect(h.state.usageOf("2026-11")).toBe(320);
  expect(await readSync(h.svc)).toMatchObject([{ count: 2, coverage: "recent" }]);
});

test("a generic history rejection retries once after an hour without stalling a week", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 400, perEvent: 1 });
  h.set((u) =>
    u.searchParams.has("after")
      ? Response.json({ code: 400 }, { status: 400 })
      : Response.json({ code: 200, data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: "opaque" } } }),
  );
  await h.svc.syncDue();
  await expect(h.svc.syncDue()).rejects.toThrow();
  expect(await readSync(h.svc)).toEqual([
    { pf: "ins", handle: "garden", target: "profile", lastSuccess: start, count: 1, coverage: "retry" },
  ]);
  h.advance(day / 24 - 1);
  await h.svc.syncDue();
  expect(h.urls.length).toBe(2);
  h.advance(1);
  h.set(() => Response.json({ code: 200, data: { edges: edges([h.b]), page_info: { has_next_page: false } } }));
  const { svc } = h.init();
  await svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("after")).toBe("opaque");
  expect(h.rows.size).toBe(2);
  expect(await readSync(svc)).toMatchObject([{ lastSuccess: start, count: 1, coverage: "complete" }]);
});

test("expired cursors are replaced at the next refresh, and bad parameters wait for a new page", async () => {
  for (const [status, msg, coverage] of [
    [400, "cursor expired", "retry"],
    [422, "invalid parameter first", "partial"],
  ] as const) {
    const h = fixture(true);
    h.state.writeSettings({ perMonth: 400, perEvent: 1 });
    let cursor = "old";
    h.set((u) =>
      u.searchParams.has("after")
        ? Response.json({ code: status, message: msg }, { status })
        : Response.json({ code: 200, data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: cursor } } }),
    );
    await h.svc.syncDue();
    await expect(h.svc.syncDue()).rejects.toThrow();
    expect(h.state.syncProgress("profile", "ins:garden").cursor).toBe("");
    expect(await readSync(h.svc)).toMatchObject([{ coverage }]);
    h.advance(day / 4);
    cursor = "replaced";
    await h.svc.syncDue();
    expect(h.state.syncProgress("profile", "ins:garden").cursor).toBe("replaced");
  }
});

test("a secondary page token is tried on a bad primary continuation and not passed to the wrong query", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 400, perEvent: 2 });
  h.set((u) => {
    if (u.searchParams.get("after") === "primary") return Response.json({ message: "invalid parameter" }, { status: 400 });
    if (u.searchParams.get("after") === "secondary") return Response.json({ code: 200, data: { items: [h.b], next_max_id: null } });
    if (u.searchParams.get("first") === "50") return Response.json({ code: 200, data: { items: [h.a], next_max_id: "secondary" } });
    return Response.json({ code: 200, data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: "primary" } } });
  });
  await h.svc.syncDue();
  await expect(h.svc.syncDue()).rejects.toThrow();
  h.advance(day / 24);
  await h.svc.syncDue();
  expect(h.urls.at(-1)?.searchParams.get("first")).toBe("50");
  expect(h.urls.at(-1)?.searchParams.get("after")).toBe("secondary");
  expect(h.rows.size).toBe(2);
});

test("a failed database write on a delayed retry cannot issue another paid request every minute", async () => {
  const h = fixture(true);
  h.state.writeSettings({ perMonth: 400, perEvent: 1 });
  h.set((u) =>
    u.searchParams.has("after")
      ? Response.json({ code: 400 }, { status: 400 })
      : Response.json({ code: 200, data: { edges: edges([h.a]), page_info: { has_next_page: true, end_cursor: "retry" } } }),
  );
  await h.svc.syncDue();
  await expect(h.svc.syncDue()).rejects.toThrow();
  h.advance(day / 24);
  h.set(() => Response.json({ code: 200, data: { edges: edges([h.b]), page_info: { has_next_page: false } } }));
  h.fail(true);
  await expect(h.svc.syncDue()).rejects.toThrow("write failed");
  h.advance(60000);
  await h.svc.syncDue();
  expect(h.urls).toHaveLength(3);
});

test("the paid Reels supplement leaves room for month-end timeline checks", async () => {
  const h = fixture(true);
  h.state.addUsage("2026-11", 287);
  h.set((u) =>
    u.hostname === "api.tikhub.io"
      ? Response.json({ code: 200, data: { edges: edges([{ ...h.a, media_type: 2 }]), page_info: { has_next_page: false } } })
      : new Response("", { status: 302 }),
  );
  await h.svc.syncDue();
  expect(h.urls.some((u) => u.pathname.endsWith("get_user_reels"))).toBe(false);
  expect(h.state.usageOf("2026-11")).toBe(289);
  expect(h.rows.size).toBe(1);
});

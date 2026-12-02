import fc from "fast-check";
import { describe, expect, expectTypeOf, test } from "vitest";
import { personSlug, resolvePersonSlug } from "../src/names.ts";
import {
  documentTitle,
  homeTitle,
  type InternalRoute,
  isSafeInternalRoute,
  leadOf,
  passportAt,
  readSafeFrom,
  recordSlug,
  resolveRecordSlug,
  shortCodeOfId,
  titleSlug,
  withFrom,
} from "../src/routes.ts";

test("the home page's title is the name, then the tagline; with none, the name alone", () => {
  expect(homeTitle("ZuChiangMai", "A lasting Zuzalu hub in Chiang Mai")).toBe("ZuChiangMai · A lasting Zuzalu hub in Chiang Mai");
  expect(homeTitle("ZuChiangMai", "  x  ")).toBe("ZuChiangMai · x");
  for (const none of [undefined, "", "   "]) expect(homeTitle("ZuChiangMai", none)).toBe("ZuChiangMai");
  expect(homeTitle("A", "B").split(" · ")).toEqual(documentTitle("B", "A").split(" · ").reverse());
});

describe("safe internal return routes", () => {
  const UNSAFE: readonly (string | null | undefined)[] = [
    null,
    undefined,
    "",
    "events",
    "./events",
    "//evil.com",
    "//evil.com/events",
    "/\\evil.com",
    "/\\/evil.com",
    "https://evil.com",
    "http://evil.com/events",
    "javascript:alert(1)",
    "/javascript:alert(1)",
    "/x/JavaScript:alert(1)",
    "/data:text/html,hi",
    "/vbscript:msgbox",
    "/go/https://evil.com",
    "/%2F%2Fevil.com",
    "/%5Cevil.com",
    "/%E0%A4%A",
    "/events\r\nSet-Cookie: x=1",
    "/events\n",
    "/events\0",
    "/events\u0007",
    "/events\u007f",
    "/events\u2028x",
    " /events",
    `/${"a".repeat(2048)}`,
    "/..//evil.example",
    "/events/../../evil",
    "/events/./x",
    "/events/..",
    "/.",
    "/events/%2e%2e/x",
    "/events/%2E/x",
    "/events//x",
    "/events/%2F/x",
    "/events/\u200b",
    "/events/\u200f",
    "/events/\u202e",
    "/events/\u2066x",
    "/events/\ufeff",
    "/events/%E2%80%8B",
    "/events/%E2%80%AE",
    "/x/1abc://evil.example",
  ];

  test("rejects anything that could leave the site or smuggle a header", () => {
    for (const value of UNSAFE) expect(isSafeInternalRoute(value), JSON.stringify(value)).toBe(false);
  });

  test("accepts the site's own paths, with queries, hashes, DIDs and refs", () => {
    const SAFE = [
      "/",
      "/events",
      "/events/did:zu:abcdefghijklmnopqrstuvwx~k1/manage",
      "/events/did:web:localhost%3A8080~k1",
      "/events?tab=mine#upcoming",
      "/post/from-event/a,b?x=1",
      "/workshop/poap?from=%2Fevents%2Fnew",
      `/${"a".repeat(2047)}`,
      "/events/a.b/..x/x..",
      "/events?from=//evil.example#..",
      "/events/",
    ];
    for (const value of SAFE) expect(isSafeInternalRoute(value), value).toBe(true);
  });

  test("takes time in step with the length, whatever the characters", () => {
    const worst = ["a", "a1", "a.", "a+", "-a"].map((run) => `/${run.repeat(Math.floor(2047 / run.length))}`);
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) for (const value of worst) isSafeInternalRoute(value);
    expect(performance.now() - t0).toBeLessThan(100);
  });

  test("the guard narrows to InternalRoute", () => {
    const value: string = "/events";
    if (isSafeInternalRoute(value)) expectTypeOf(value).toEqualTypeOf<InternalRoute>();
    expectTypeOf<InternalRoute>().toEqualTypeOf<`/${string}`>();
    // @ts-expect-error an InternalRoute starts with a slash
    const bad: InternalRoute = "events";
    expect(bad).toBe("events");
  });

  test("withFrom adds or replaces from, keeps the rest of the query and the hash", () => {
    expect(withFrom("/workshop/poap", "/events/new")).toBe("/workshop/poap?from=%2Fevents%2Fnew");
    expect(withFrom("/live/e1?tab=says", "/events/e1")).toBe("/live/e1?tab=says&from=%2Fevents%2Fe1");
    expect(withFrom("/live/e1?from=%2Fold&x=1#top", "/events/e1")).toBe("/live/e1?from=%2Fevents%2Fe1&x=1#top");
    const nested = withFrom("/post/new", "/events/e1?from=/events#x");
    expect(readSafeFrom(nested.slice(nested.indexOf("?")), "/")).toBe("/events/e1?from=/events#x");
  });

  test("withFrom leaves an unsafe return point off and refuses an unsafe target", () => {
    const evil = "//evil.com" as InternalRoute;
    expect(withFrom("/workshop/poap", evil)).toBe("/workshop/poap");
    expect(withFrom("/workshop/poap?from=%2Fevents", evil)).toBe("/workshop/poap");
    expect(() => withFrom("//evil.com" as InternalRoute, "/events")).toThrow(RangeError);
  });

  test("readSafeFrom reads from out of a query, else falls back", () => {
    expect(readSafeFrom("?from=%2Fevents%2Fe1%2Fmanage", "/events")).toBe("/events/e1/manage");
    expect(readSafeFrom("from=/events/e1", "/events")).toBe("/events/e1");
    expect(readSafeFrom("", "/events")).toBe("/events");
    expect(readSafeFrom("?from=", "/events")).toBe("/events");
    expect(readSafeFrom("?x=1", "/events")).toBe("/events");
    expect(readSafeFrom("?from=%2F%2Fevil.com", "/events")).toBe("/events");
    expect(readSafeFrom("?from=https%3A%2F%2Fevil.com", "/events")).toBe("/events");
    expect(readSafeFrom("?from=javascript%3Aalert(1)", "/events")).toBe("/events");
    expect(readSafeFrom("?from=%2Fevents%0D%0ALocation%3A%20x", "/events")).toBe("/events");
    expect(readSafeFrom("?from=/a&from=//evil.com", "/events")).toBe("/a");
    expect(readSafeFrom("?from=//evil.com&from=/a", "/events")).toBe("/events");
  });
});

describe("withFrom stays within the route limit", () => {
  test("a return point that would push the address past the limit is left off, so the address is still safe", () => {
    const from = `/events/${"a".repeat(2040)}` as const;
    expect(isSafeInternalRoute(from)).toBe(true);
    const nested = withFrom("/archive", from);
    expect(isSafeInternalRoute(nested)).toBe(true);
    expect(nested).toBe("/archive");
    expect(withFrom("/archive?from=%2Fold#top", from)).toBe("/archive#top");
  });

  test("a return point just under the limit is kept and read back whole", () => {
    const from = `/events/${"a".repeat(2000)}` as const;
    const nested = withFrom("/a", from);
    expect(nested.length).toBeLessThanOrEqual(2048);
    expect(readSafeFrom(nested.slice(nested.indexOf("?")), "/")).toBe(from);
  });

  test("a return point with a line or paragraph separator is left off", () => {
    for (const bad of ["/events/x\u2028y", "/events/x\u2029y", "/events/%E2%80%A8"] as const) expect(withFrom("/live", bad)).toBe("/live");
  });
});

test("titleSlug extracts ASCII words and leaves pure CJK titles empty", () => {
  expect(titleSlug("Weekly Dinner · 周三晚餐")).toBe("weekly-dinner");
  expect(titleSlug("Zuzalu AI & ZK Day 2026")).toBe("zuzalu-ai-zk-day-2026");
  expect(titleSlug("清迈周会")).toBe("");
  expect(titleSlug("   ")).toBe("");
});

test("recordSlug and resolveRecordSlug handle composite refs, 64-hex ids, renames, and multi-author collisions", () => {
  const hexA = "8f3a91c04b2ee10293847566aabbccddeeff00112233445566778899aabbccdd";
  const hexB = "8f3a91c04b9911223344556677889900aabbccddeeff00112233445566778899";
  const items = [
    { id: "did:zu:alice111111~m3k9x2-1a2b", title: "Weekly Dinner · 周三晚餐" },
    { id: "did:zu:bob222222~m4p8q1-9z0x", title: "清迈读书会" },
    { id: "did:zu:alice111111~talk", title: "AI Talk" },
    { id: "did:zu:bob222222~talk", title: "AI Talk" },
    { id: hexA, title: "Townhall Notes" },
    { id: hexB, title: "清迈档案" },
  ];
  const ids = items.map((x) => x.id);

  expect(recordSlug("did:zu:alice111111~m3k9x2-1a2b", "Weekly Dinner · 周三晚餐", ids)).toBe("weekly-dinner-m3k9x2-1a2b");
  expect(recordSlug("did:zu:bob222222~m4p8q1-9z0x", "清迈读书会", ids)).toBe("m4p8q1-9z0x");
  expect(shortCodeOfId(hexA, [hexA])).toBe("8f3a91c04b");
  expect(shortCodeOfId(hexA, ids)).toBe("8f3a91c04b2e");
  expect(shortCodeOfId(hexB, ids)).toBe("8f3a91c04b99");

  for (const item of items) {
    const slug = recordSlug(item.id, item.title, ids);
    expect(slug).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
    expect(
      resolveRecordSlug(
        slug,
        items,
        (x) => x.id,
        (x) => x.title,
      ),
    ).toBe(item);
    expect(
      resolveRecordSlug(
        item.id,
        items,
        (x) => x.id,
        (x) => x.title,
      ),
    ).toBe(item);
    expect(
      resolveRecordSlug(
        encodeURIComponent(item.id),
        items,
        (x) => x.id,
        (x) => x.title,
      ),
    ).toBe(item);
  }

  const renamed = items.map((x, i) => (i === 0 ? { ...x, title: "Friday Feast" } : x));
  expect(
    resolveRecordSlug(
      "weekly-dinner-m3k9x2-1a2b",
      renamed,
      (x) => x.id,
      (x) => x.title,
    ),
  ).toBe(renamed[0]);
  expect(
    resolveRecordSlug(
      "8f3a91c04b2e",
      items,
      (x) => x.id,
      (x) => x.title,
    ),
  ).toBe(items[4]);
});

test("property: recordSlug round-trips and survives arbitrary title renames", () => {
  const didArb = fc.stringMatching(/^did:zu:[a-z2-7]{12,24}$/);
  const keyArb = fc.oneof(
    fc.stringMatching(/^[a-z0-9]{6,9}-[a-z0-9]{1,4}$/),
    fc.stringMatching(/^[0-9a-f]{64}$/),
    fc.stringMatching(/^[a-z0-9]{3,12}$/),
  );
  const titleArb = fc.oneof(
    fc.string({ minLength: 0, maxLength: 50 }),
    fc.constantFrom("Weekly Dinner", "读书会", "Zuzalu 2026 · 清迈", "Builder's Demo #4"),
  );
  const entryArb = fc.tuple(fc.boolean(), didArb, keyArb, titleArb, titleArb).map(([composite, did, key, title, nextTitle]) => ({
    id: composite && key.length < 40 ? `${did}~${key}` : key.length === 64 ? key : `${did}~${key}`,
    title,
    nextTitle,
  }));

  fc.assert(
    fc.property(fc.uniqueArray(entryArb, { selector: (x) => x.id, minLength: 1, maxLength: 20 }), (entries) => {
      const allIds = entries.map((e) => e.id);
      const renamed = entries.map((e) => ({ id: e.id, title: e.nextTitle }));
      for (const cur of entries) {
        const slug = recordSlug(cur.id, cur.title, allIds);
        expect(slug).toMatch(/^[a-z0-9][a-z0-9_-]*$/);
        expect(
          resolveRecordSlug(
            slug,
            entries,
            (x) => x.id,
            (x) => x.title,
          )?.id,
        ).toBe(cur.id);
        expect(
          resolveRecordSlug(
            cur.id,
            entries,
            (x) => x.id,
            (x) => x.title,
          )?.id,
        ).toBe(cur.id);
        expect(
          resolveRecordSlug(
            slug,
            renamed,
            (x) => x.id,
            (x) => x.title,
          )?.id,
        ).toBe(cur.id);
      }
    }),
    { numRuns: 150 },
  );
});

test("personSlug prefers @handle and falls back to u-<tail> with legacy DID compatibility", () => {
  const alice = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
  const bob = "did:zu:9999999999999999rhs64oiz";
  const carol = "did:zu:m4k8p2q7w1x9z3v5b6n8c4r2";
  const peers = [alice, bob, carol];
  const handles = new Map([[alice, "alice"]]);

  expect(personSlug(alice, handles.get(alice), peers)).toBe("@alice");
  const bobSlug = personSlug(bob, undefined, peers);
  expect(bobSlug.startsWith("u-")).toBe(true);
  expect(personSlug(carol, undefined, peers)).toBe("u-b6n8c4r2");

  const opts = {
    handleOf: (did: string) => handles.get(did),
    didOfHandle: (h: string) => (h === "alice" ? alice : undefined),
  };
  expect(resolvePersonSlug("@alice", peers, opts)).toBe(alice);
  expect(resolvePersonSlug("%40Alice", peers, opts)).toBe(alice);
  expect(resolvePersonSlug(bobSlug, peers, opts)).toBe(bob);
  expect(resolvePersonSlug("u-b6n8c4r2", peers, opts)).toBe(carol);
  expect(resolvePersonSlug(bob, peers, opts)).toBe(bob);
});

test("leadOf and passportAt accept confirmed domain handles on /join and /visit while rejecting V0.2 16-hex city ids", () => {
  const drawn = (p: string) => p.startsWith("/passport/");
  const moved = () => undefined;
  expect(leadOf(new URL("https://zuchiangmai.com/join/zuchiangmai.com#abc.123"), drawn, moved, [])).toEqual({
    kind: "to",
    address: "/passport/join/zuchiangmai.com#abc.123",
  });
  expect(leadOf(new URL("https://zuchiangmai.com/visit/zuchiangmai.com"), drawn, moved, [])).toEqual({
    kind: "to",
    address: "/passport/visit/zuchiangmai.com",
  });
  expect(leadOf(new URL("https://zuchiangmai.com/join/0123456789abcdef#old"), drawn, moved, [])).toEqual({
    kind: "gone",
  });
  expect(passportAt({ pathname: "/passport/join/zuchiangmai.com", hash: "#cid.secret" })).toEqual({
    path: "join/zuchiangmai.com",
    invite: { city: "zuchiangmai.com", code: "cid.secret" },
  });
  expect(passportAt({ pathname: "/passport/visit/zuchiangmai.com", hash: "" })).toEqual({
    path: "visit/zuchiangmai.com",
    visit: "zuchiangmai.com",
  });
});

test("recordSlug shortens V0.2 migrated v02-<64-hex> and composite DID-bearing keys without leaking raw DIDs", () => {
  const v02Id = `did:v02:${"a".repeat(64)}~v02-${"c".repeat(64)}`;
  const feedbackId = "did:zu:submitter~event-feedback:did:zu:host~m3k9x2-1a2b";
  const items = [
    { id: v02Id, title: "Open Day 2025" },
    { id: feedbackId, title: "Feedback Entry" },
  ];
  const v02Slug = recordSlug(
    v02Id,
    "Open Day 2025",
    items.map((x) => x.id),
  );
  expect(v02Slug).toBe("open-day-2025-cccccccccc");
  const fbSlug = recordSlug(
    feedbackId,
    "Feedback Entry",
    items.map((x) => x.id),
  );
  expect(fbSlug).not.toContain("did");
  expect(fbSlug.length).toBeLessThan(30);
  expect(
    resolveRecordSlug(
      v02Slug,
      items,
      (x) => x.id,
      (x) => x.title,
    )?.id,
  ).toBe(v02Id);
  expect(
    resolveRecordSlug(
      fbSlug,
      items,
      (x) => x.id,
      (x) => x.title,
    )?.id,
  ).toBe(feedbackId);
});

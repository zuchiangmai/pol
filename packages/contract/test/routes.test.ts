import { describe, expect, expectTypeOf, test } from "vitest";
import { documentTitle, homeTitle, type InternalRoute, isSafeInternalRoute, readSafeFrom, withFrom } from "../src/routes.ts";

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

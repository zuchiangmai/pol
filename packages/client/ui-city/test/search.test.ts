import { appId } from "@pol/contract/market";
import { expect, test, vi } from "vitest";
import { canSearch, type SearchApp, searchApp } from "../src/client/search.ts";
import { canSee } from "../src/client/use-search.ts";

const me = "did:zu:reader";
function app(name: SearchApp["name"]): SearchApp {
  return { id: appId("pol", name), publisher: "pol", name, path: "/" + name, title: name, icon: "", color: "", for: [] };
}

test("only published built-ins visible to this account can be queried", async () => {
  const invoke = vi.fn();
  for (const target of [
    { ...app("events"), publisher: "did:zu:another" },
    { ...app("archive"), id: appId("did:zu:other", "archive") },
    { ...app("demos"), publisher: "" },
  ]) {
    expect(await searchApp({ invoke }, target, "dinner", me, 5)).toEqual([]);
  }
  expect(canSearch({ ...app("who"), name: "another" }, me)).toBe(false);
  for (const name of ["demos", "post"] as const) expect(await searchApp({ invoke }, app(name), "private", undefined, 5)).toEqual([]);
  expect(await searchApp({ invoke }, app("events"), " ", me, 5)).toEqual([]);
  expect(invoke).not.toHaveBeenCalled();
  const visitor = { loaded: true, resident: false, roles: [] };
  expect(canSee([], visitor)).toBe(true);
  expect(canSee(["resident", "coordinator"], visitor)).toBe(false);
  expect(canSee(["coordinator"], { ...visitor, roles: ["coordinator"], loaded: false })).toBe(false);
  expect(canSee(["coordinator"], { ...visitor, roles: ["coordinator"] })).toBe(true);
});

test("each source resolves directly to a record, a transcript moment, or a message without putting the query in the URL", async () => {
  const cases: [SearchApp["name"], string, Record<string, unknown>, string[]][] = [
    ["events", "list", { items: [{ slug: "meet-42", title: "dinner", href: "https://example.invalid" }] }, ["/events/meet-42"]],
    [
      "who",
      "search",
      {
        matches: [
          { kind: "resident", slug: "@reader", handle: "reader", name: "Dinner" },
          { kind: "guest", slug: "@hidden" },
        ],
      },
      ["/who/@reader"],
    ],
    [
      "archive",
      "search",
      {
        items: [{ title: "dinner", code: "ab" }],
        lines: [
          { code: "cd", title: "Recording", t: 12345, text: "dinner" },
          { code: "cd", t: 0, text: "dinner" },
          { code: "cd", t: -100, text: "dinner" },
        ],
      },
      ["/archive/b/ab", "/archive/b/cd?t=12.345", "/archive/b/cd?t=0"],
    ],
    ["bulletin", "list", { notices: [{ id: "did:zu:reader~42", text: "dinner" }] }, ["/bulletin?notice=did%3Azu%3Areader~42"]],
    [
      "post",
      "list",
      { me, drafts: [{ id: "a+b", text: "dinner" }], posted: [{ key: "foo/bar", by: me, text: "dinner" }] },
      ["/post?draft=a%2Bb", "/post?sent=foo%2Fbar&by=did%3Azu%3Areader"],
    ],
    [
      "demos",
      "search",
      { items: [{ key: "a:b&c", bot: "a+b", botName: "Pol", sender: "user", text: "dinner" }] },
      ["/demos?bot=a%2Bb&message=a%3Ab%26c"],
    ],
  ];
  for (const [name, cmd, data, paths] of cases) {
    const invoke = vi.fn(async () => ({ ok: true as const, data }));
    const hits = await searchApp({ invoke }, app(name), "dinner", me, 5);
    expect(hits?.map((hit) => hit.path)).toEqual(paths);
    expect(invoke).toHaveBeenCalledWith(app(name).id, cmd, {
      [name === "bulletin" ? "search" : "query"]: "dinner",
      limit: 5,
      ...(name === "who" ? { kind: "residents" } : {}),
      ...(name === "archive" ? { quick: true } : {}),
    });
    if (name === "demos") expect(hits?.[0]).toMatchObject({ bot: "Pol", mine: true });
    if (name === "archive") expect(hits?.[1]?.title).toContain("00:12");
  }
});

test("a stale draft owner, malformed payload or missing target cannot produce another account's content", async () => {
  const invoke = async () => ({
    ok: true as const,
    data: {
      me: "did:zu:other",
      drafts: [{ id: "d1", text: "dinner" }],
      items: [null, { text: "dinner" }, { slug: "..", title: "dinner" }],
    },
  });
  for (const name of ["post", "events", "demos"] as const) expect(await searchApp({ invoke }, app(name), "dinner", me, 5)).toEqual([]);
});

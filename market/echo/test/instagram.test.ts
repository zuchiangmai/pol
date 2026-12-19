import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { normalizeAccountInput, normalizeStoredHandle } from "../src/identity.ts";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";
import { parseUrlLocally } from "../src/records.ts";
import { startEchoHost } from "./host-harness.ts";

const city = "did:web:city.example";
const me = "did:web:desk.example";
const now = 1_700_000_000_000;
const published = now - 7 * 86_400_000;
const url = "https://www.instagram.com/reel/AbCd_123/";
const key = "ins:AbCd_123";
const target = "w-archive";
const handles = [
  { pf: "ins", handle: "first" },
  { pf: "ins", handle: "second" },
];
const device = { me, city, roles: ["coordinator"], residents: [me], now } as const;

test("Instagram profile links and aliases opt into account discovery without treating a post or a platform path as an account", () => {
  for (const s of [
    "instagram:@team.lab",
    "https://www.instagram.com/team.lab/?hl=en",
    "instagram.com/team.lab",
    "acct:team.lab@instagram.com",
  ]) {
    expect(normalizeAccountInput(s).handle).toMatchObject({ pf: "ins", handle: "team.lab", mode: "auto" });
  }
  for (const s of [url, "https://instagram.com/share/reel/123", "instagram.com", "ins:a/b", "ins:..", "instagram:.garden"])
    expect(normalizeAccountInput(s).handle).toBeUndefined();
  expect(parseUrlLocally("https://instagram.com/team.lab/reel/AbCd_123/?igsh=abc")).toMatchObject({
    key,
    pf: "ins",
    url: "https://instagram.com/team.lab/reel/AbCd_123/",
  });
  expect(normalizeStoredHandle({ pf: "instagram", handle: "team.lab", mode: "link_only" }).mode).toBe("auto");
});

test("legacy web profiles sync the named Instagram account without a platform-wide query", async () => {
  const calls: Record<string, unknown>[] = [];
  const dev = startEchoHost({
    ...device,
    onEchoCall: async (call, input) => {
      if (call !== "start") return undefined;
      calls.push(input);
      return {
        job: { event: target, state: "done", at: now, calls: 1, max: 10, found: 0, kept: 0, unsure: 0, excluded: 0, channels: [] },
      };
    },
  });
  try {
    dev.office("coordinator", [me]);
    dev.seed(city, {
      type: "echo/mention",
      key: "hn:1234",
      to: city,
      at: now,
      body: {
        of: target,
        pf: "hn",
        via: "search",
        url: "https://news.ycombinator.com/item?id=1234",
        role: "person",
        q: "web:instagram.com",
        ai: "y",
      },
    });
    dev.seed(me, {
      type: "echo/watch",
      key: target,
      to: city,
      at: now,
      body: {
        kind: "creator",
        title: "Team",
        handles: [{ pf: "web", handle: "instagram.com", url: "https://www.instagram.com/team.lab" }],
        domains: ["instagram.com"],
        terms: ["Team", "instagram.com"],
        queries: ["www.instagram.com", "web:instagram.com"],
      },
    });
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    await unwrapOutcome(model.commands.listen.run({ target, maxCalls: 10 }));
    expect(calls[0]).toMatchObject({
      accounts: ["ins:team.lab"],
      links: ["https://www.instagram.com/team.lab"],
      channels: expect.arrayContaining(["ins"]),
      terms: ["Team"],
      queries: [],
    });
    expect(calls[0]?.domains).toBeUndefined();
    expect(model.sources.echo.getSnapshot().watchReports.get(target)?.confirmed).toEqual([]);
  } finally {
    dev.dispose();
  }
});

test("unresolved Instagram links respect the selected account, never the first account or an ingestion date", async () => {
  const dev = startEchoHost({ ...device });
  try {
    dev.office("coordinator", [me]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    const { id } = await unwrapOutcome(model.commands.saveWatch.run({ kind: "creator", title: "Team", handles, terms: ["Team"] }));
    await unwrapOutcome(model.commands.addLink.run({ target: id, url, role: "own", accountKey: "ins:second" }));
    await unwrapOutcome(model.commands.addLink.run({ target: id, url: "https://www.instagram.com/p/Qwert123/", role: "own" }));
    await dev.syncHost();
    const { accounts, contents } = model.sources.echo.getSnapshot();
    expect(accounts?.map((a) => [a.key, a.postCount]).sort()).toEqual([
      ["ins:first", 0],
      ["ins:second", 1],
    ]);
    expect(contents?.find((p) => p.key === key)?.accountKey).toBe("ins:second");
    expect(contents?.find((p) => p.key === key)?.at).toBeUndefined();
    expect(contents?.find((p) => p.key !== key)?.accountKey).toBeUndefined();
  } finally {
    dev.dispose();
  }
});

test("verified author overrides a selection, other authors stay external and missing metrics never erase observed counts", async () => {
  let pass = 0;
  let watchedId = "";
  const dev = startEchoHost({
    ...device,
    onEchoCall: async (call, input) => {
      if (call === "putlink") {
        const t = String(input.target);
        watchedId = t;
        dev.host.stateStore.upsertMention({
          target: t,
          key,
          pf: "ins",
          url,
          via: "hand",
          by: me,
          role: "own",
          ai: "y",
          author: "second",
          at: published,
          updatedAt: dev.ctx.clock.now(),
          snaps: [
            {
              at: dev.ctx.clock.now(),
              n: [
                ["like", 18],
                ["reply", 3],
              ],
            },
          ],
        });
        return { key };
      }
      if (call === "revisit") {
        pass++;
        const prev = dev.host.stateStore.getMention(watchedId, key);
        if (!prev) return { items: [], updated: 0 };
        if (pass === 1) {
          dev.host.stateStore.upsertMention({
            ...prev,
            updatedAt: dev.ctx.clock.now(),
            snaps: [{ at: dev.ctx.clock.now(), n: [["like", 0]], views: 0 }],
          });
          return { items: [{ key, url, pf: "ins", metrics: [{ kind: "like", count: 0 }], views: 0 }], updated: 1 };
        }
        if (pass === 2) {
          return { items: [{ key, url, pf: "ins" }], updated: 0 };
        }
        dev.host.stateStore.upsertMention({
          ...prev,
          author: "other",
          updatedAt: dev.ctx.clock.now(),
        });
        return { items: [{ key, url, pf: "ins", author: "other" }], updated: 1 };
      }
      return undefined;
    },
  });
  try {
    dev.office("coordinator", [me]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    const { id } = await unwrapOutcome(model.commands.saveWatch.run({ kind: "creator", title: "Team", handles, terms: ["Team"] }));
    const read = () => model.sources.echo.getSnapshot();
    await unwrapOutcome(model.commands.addLink.run({ target: id, url, role: "own", accountKey: "ins:first" }));
    await dev.syncHost();
    expect(read().contents?.[0]).toMatchObject({ accountKey: "ins:second", eng: 21, at: published });
    expect(read().contents?.[0]?.views).toBeUndefined();
    expect(read().contents?.[0]?.saves).toBeUndefined();
    dev.tick(90_000);
    await unwrapOutcome(model.commands.revisit.run({ target: id }));
    expect(read().contents?.[0]).toMatchObject({ eng: 3, views: 0, at: published });
    dev.tick(90_000);
    expect((await unwrapOutcome(model.commands.revisit.run({ target: id }))).updated).toBe(0);
    expect(read().contents?.[0]).toMatchObject({ eng: 3, views: 0, at: published });
    await unwrapOutcome(model.commands.revisit.run({ target: id }));
    expect(read().contents).toHaveLength(0);
    expect(read().watchReports.get(id)?.confirmed[0]).toMatchObject({ role: "person", author: "other" });
  } finally {
    dev.dispose();
  }
});

test("only city-confirmed Instagram collaborations are credited once, retain the original author and preserve provenance across revisits", async () => {
  let watchedId = "";
  const dev = startEchoHost({
    ...device,
    onEchoCall: async (call) => {
      if (call === "revisit") {
        const prev = dev.host.stateStore.getMention(watchedId, key);
        if (prev) {
          dev.host.stateStore.upsertMention({
            ...prev,
            updatedAt: dev.ctx.clock.now(),
            snaps: [{ at: dev.ctx.clock.now(), n: [["like", 21]] }],
          });
        }
        return { items: [{ key, url, pf: "ins", metrics: [{ kind: "like", count: 21 }] }], updated: 1 };
      }
      return undefined;
    },
  });
  try {
    dev.office("coordinator", [me]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    const { id } = await unwrapOutcome(model.commands.saveWatch.run({ kind: "creator", title: "Team", handles, terms: ["Team"] }));
    watchedId = id;
    const body = {
      pf: "ins",
      of: id,
      url,
      author: "partner",
      authorId: "123",
      kind: "post",
      role: "own",
      via: "search",
      q: "ins:@studio,@second",
      at: published,
      ai: "y",
      snaps: [
        {
          at: now - 120000,
          n: [
            ["like", 20],
            ["reply", 8],
          ],
        },
      ],
    };
    dev.seed(city, { type: "echo/mention", key, to: city, at: now - 120000, body });
    dev.seed(city, {
      type: "echo/mention",
      key: "ins:guest1",
      to: city,
      at: now - 100000,
      body: { ...body, url: "https://www.instagram.com/p/guest1/", q: "other" },
    });
    dev.seed(me, {
      type: "echo/mention",
      key: "ins:guest2",
      to: city,
      at: now - 100000,
      body: { ...body, url: "https://www.instagram.com/p/guest2/" },
    });
    await dev.syncHost();
    const read = () => model.sources.echo.getSnapshot();
    expect(read().contents).toHaveLength(1);
    expect(read().contents?.[0]).toMatchObject({ accountKey: "ins:second", likes: 20, platformReplies: 8, eng: 28 });
    expect(
      read()
        .watchReports.get(id)
        ?.confirmed.find((m) => m.key === key),
    ).toMatchObject({ author: "partner", coauthor: "second" });
    await unwrapOutcome(model.commands.revisit.run({ target: id }));
    expect(read().contents?.[0]).toMatchObject({ accountKey: "ins:second", likes: 21, platformReplies: 8, eng: 29 });
    expect(dev.host.stateStore.getMention(id, key)).toMatchObject({
      via: "search",
      kind: "post",
      authorId: "123",
      q: "ins:@studio,@second",
    });
    dev.host.stateStore.upsertMention({
      ...(dev.host.stateStore.getMention(id, key) as NonNullable<ReturnType<typeof dev.host.stateStore.getMention>>),
      ai: "n",
      updatedAt: now + 90000,
    });
    await dev.syncHost();
    expect(read().contents).toEqual([]);
  } finally {
    dev.dispose();
  }
});

test("X reposts and quotes are distinct from bookmarks and Instagram handles cannot match X authors", async () => {
  const dev = startEchoHost({ ...device });
  try {
    dev.office("coordinator", [me]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();
    const { id } = await unwrapOutcome(
      model.commands.saveWatch.run({
        kind: "creator",
        title: "Team",
        handles: [...handles, { pf: "x", handle: "third" }],
        terms: ["Team"],
      }),
    );
    for (const [n, author] of ["second", "third"].entries()) {
      const code = String(n + 100000000);
      dev.seed(city, {
        type: "echo/mention",
        key: `x:${code}`,
        to: city,
        at: now,
        body: {
          pf: "x",
          of: id,
          url: `https://x.com/${author}/status/${code}`,
          author,
          role: "own",
          via: "search",
          at: published,
          ai: "y",
          snaps: [
            {
              at: now,
              n: [
                ["repost", 10],
                ["quote", 5],
                ["save", 2],
                ["like", 3],
              ],
            },
          ],
        },
      });
    }
    await dev.syncHost();
    const { contents, accounts } = model.sources.echo.getSnapshot();
    expect(contents).toHaveLength(1);
    expect(contents?.[0]).toMatchObject({ accountKey: "x:third", eng: 20, likes: 3, saves: 2 });
    expect(accounts?.find((a) => a.key === "x:third")).toMatchObject({ postCount: 1, eng: 20, saves: 2 });
  } finally {
    dev.dispose();
  }
});

test("quota and the live model preserve valid account sync status and accept older hosts", async () => {
  const status = { target, pf: "ins", handle: "first", lastSuccess: now, count: 0, coverage: "backfilling" };
  const wx = { ...status, pf: "wx", count: 11, coverage: "recent" };
  let current = true;
  const dev = start(echo, {
    ...device,
    services: {
      echo: async () => ({
        channels: [],
        providers: [],
        caps: { run: 10, month: 100 },
        usage: { month: "2026-11", calls: 10 },
        ...(current ? { sync: [status, wx, { ...status, count: -1 }, { ...wx, pf: "unknown" }] } : {}),
      }),
    },
  });
  try {
    const model = dev.model<EchoModel>("echo");
    await dev.settle();
    const q = await unwrapOutcome(model.commands.quota.run({ refresh: true }));
    expect(q.sync).toEqual([status, wx]);
    expect(model.sources.echo.getSnapshot().service?.sync).toEqual(q.sync);
    current = false;
    await unwrapOutcome(model.commands.quota.run({ refresh: true }));
    expect(model.sources.echo.getSnapshot().service?.sync).toBeUndefined();
  } finally {
    dev.dispose();
  }
});

test("quota reads validated follower history, preserving a zero count and a signed decrease across pages", async () => {
  const history = [
    { at: now - 86400000, count: 2 },
    { at: now, count: 0 },
  ];
  const row = { target, pf: "ins", handle: "first", followers: 0, at: now, change: -2, history };
  const second = { target, pf: "x", handle: "second", followers: 0, at: now, history: history.slice(1) };
  const dev = start(echo, {
    ...device,
    services: {
      echo: async () => ({
        channels: [],
        providers: [],
        caps: { run: 10, month: 100 },
        usage: { month: "2026-11", calls: 10 },
        audiences: [row, { ...row, followers: -2 }, { ...row, at: 0 }, { ...row, pf: "wx" }, second],
      }),
    },
  });
  try {
    const model = dev.model<EchoModel>("echo");
    await dev.settle();
    const first = await unwrapOutcome(model.commands.quota.run({ refresh: true, limit: 1 }));
    expect(first.audiences).toEqual([row]);
    expect(first.nextCursor).toBeTruthy();
    const next = await unwrapOutcome(model.commands.quota.run({ limit: 1, cursor: first.nextCursor ?? "" }));
    expect(next.audiences).toEqual([second]);
    expect(next.nextCursor).toBeUndefined();
    expect(model.sources.echo.getSnapshot().service?.audiences).toEqual([row, second]);
  } finally {
    dev.dispose();
  }
});

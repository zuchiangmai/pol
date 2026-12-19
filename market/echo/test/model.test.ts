import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { REFUSED } from "../src/echo.ts";
import * as echoApp from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";
import { createSharedEchoHost, type EchoHostDevice, startEchoHost } from "./host-harness.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const RES = "did:zu:resident";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

function plant(device: EchoHostDevice): void {
  device.seed(HOST, {
    type: "ev/event",
    key: "talk",
    to: CITY,
    body: {
      title: "城邦夜谈：身份怎么带走",
      start: START,
      end: START + 3_600_000,
      place: "4Seas 大厅",
      about: "讨论本地优先与签名记录",
      agenda: [{ at: START, title: "开场", who: "Ada" }],
    },
  });
  device.seed(COORD, {
    type: "ev/review",
    key: TALK,
    to: CITY,
    body: { ok: true },
  });

  device.seed(RES, { type: "ev/join", key: TALK, to: CITY, at: START - 86_400_000, body: {} });
  device.seed("did:zu:g2", { type: "ev/join", key: TALK, to: CITY, at: START - 3_600_000, body: {} });
  device.seed(HOST, { type: "ev/seen", key: `talk~${RES}`, to: CITY, body: { who: RES, how: "scan" } });
  device.seed(HOST, { type: "ev/seen", key: "talk~did:zu:walk", to: CITY, body: { who: "did:zu:walk" } });

  device.seed(RES, {
    type: "live/say",
    key: "q1",
    to: CITY,
    at: START + 600_000,
    body: { event: TALK, text: "设备丢了以后身份怎么恢复？" },
  });
  device.seed(RES, { type: "garden/name", key: "ada", to: CITY, at: START - 10_000, body: {} });
  device.seed(RES, {
    type: "site/page",
    key: "night-talk",
    to: CITY,
    at: START + 86_400_000,
    body: { title: "夜谈参会笔记", text: `记录今晚 /events/${TALK} 的收获。` },
  });
  device.seed(RES, {
    type: "post/note",
    key: "p1",
    to: CITY,
    at: START + 3_600_000,
    body: {
      text: "刚参加完清迈城邦夜谈！",
      event: TALK,
      receipts: [{ platform: "bsky", url: "https://bsky.app/profile/ada.bsky.social/post/3kposse", handle: "ada.bsky.social" }],
    },
  });
}

test("non-operator resident reads event report read-only, while non-coordinator event host adds link, manages seeds, judges, and archives recap", async () => {
  const shared = createSharedEchoHost(CITY, () => NOW);
  const resDevice = startEchoHost({
    sharedHost: shared,
    me: RES,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
  });
  const hostDevice = startEchoHost({
    sharedHost: shared,
    me: HOST,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
  });
  try {
    resDevice.office("coordinator", [COORD]);
    hostDevice.office("coordinator", [COORD]);
    plant(resDevice);
    await resDevice.syncHost();
    await hostDevice.syncHost();

    const resModel = resDevice.model<EchoModel>("echo");
    const initial = resModel.sources.echo.getSnapshot();
    expect(initial.viewerRole).toBe("resident");
    expect(initial.events.map((e) => e.id)).toEqual([TALK]);

    const rep0 = initial.reports.get(TALK);
    expect(rep0?.event.selfHosted).toBe(true);
    expect(rep0?.turnout).toMatchObject({ registered: 2, came: 2, walk: 1, scan: 1 });
    expect(rep0?.city.live.questions).toBe(1);
    expect(rep0?.city.garden.essays[0]?.handle).toBe("ada");
    expect(rep0?.confirmed.map((m) => m.key)).toEqual(["bsky:ada.bsky.social_3kposse"]);

    await expect(
      unwrapOutcome(
        resModel.commands.addLink.run({
          target: TALK,
          url: "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d?xhsshare=WeixinSession",
        }),
      ),
    ).rejects.toThrow(REFUSED.hostOrCoord);
    await expect(unwrapOutcome(resModel.commands.saveSeed.run({ event: TALK, cat: "夜谈" }))).rejects.toThrow(REFUSED.hostOrCoord);
    await expect(
      unwrapOutcome(resModel.commands.judge.run({ target: TALK, keys: ["xhs:67248000000000001a2b3c4d"], verdict: "y" })),
    ).rejects.toThrow(REFUSED.hostOrCoord);

    const hostModel = hostDevice.model<EchoModel>("echo");
    expect(hostModel.sources.echo.getSnapshot().viewerRole).toBe("host");
    expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.canManage).toBe(true);

    await unwrapOutcome(
      hostModel.commands.addLink.run({
        target: TALK,
        url: "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d?xhsshare=WeixinSession",
      }),
    );
    expect(hostDevice.records("echo/mention")).toHaveLength(0);
    expect(shared.stateStore.getMention(TALK, "xhs:67248000000000001a2b3c4d")).toBeDefined();

    await unwrapOutcome(
      hostModel.commands.saveSeed.run({ event: TALK, cat: "  共学 ", tags: ["身份怎么带走"], accounts: ["@4seas_host"] }),
    );
    expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.seed).toMatchObject({
      cat: "共学",
      tags: ["身份怎么带走"],
      accounts: ["4seas_host"],
    });

    await unwrapOutcome(
      hostModel.commands.judge.run({ target: TALK, keys: ["xhs:67248000000000001a2b3c4d"], verdict: "y", role: "person" }),
    );
    const confirmedNow = hostModel.sources.echo.getSnapshot().reports.get(TALK);
    expect(confirmedNow?.pending).toHaveLength(0);
    expect(confirmedNow?.outward.mentions).toBe(2);

    await unwrapOutcome(hostModel.commands.saveNote.run({ target: TALK, text: "本机复盘草稿" }));
    expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.note).toBe("本机复盘草稿");

    await unwrapOutcome(hostModel.commands.publishNote.run({ target: TALK, title: "夜谈复盘", text: "公开归档复盘正文" }));
    expect(hostDevice.records("arc/item").some((r) => r.header.by === HOST && (r.body as { kind?: string }).kind === "text")).toBe(true);

    await expect(unwrapOutcome(hostModel.commands.setProviderKey.run({ provider: "bocha", key: "sk-secret" }))).rejects.toThrow(
      REFUSED.coordinator,
    );
  } finally {
    resDevice.dispose();
    hostDevice.dispose();
    shared.dispose();
  }
});

test("coordinator runs multi-channel discovery, configures caps & keys via svc.echo, and unchanged snapshots keep reference", async () => {
  const calls: [string, unknown][] = [];
  const mockSvc = {
    channels: [{ id: "bsky", group: "open", free: true, on: true }],
    providers: [{ id: "bocha", status: "ok", from: "city" }],
    caps: { run: 35, month: 350 },
    usage: { month: "2026-11", calls: 4 },
  };
  const coordDevice = startEchoHost({
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    onEchoCall: async (call, input, next) => {
      calls.push([call, input]);
      if (call === "state" || call === "key") return mockSvc;
      if (call === "caps") return { caps: { run: 25, month: 250 } };
      if (call === "start") {
        return {
          job: {
            event: TALK,
            state: "running",
            at: NOW,
            calls: 1,
            max: 20,
            found: 2,
            kept: 1,
            unsure: 1,
            excluded: 0,
            channels: [{ id: "bsky", status: "running", found: 2 }],
            items: [],
          },
        };
      }
      if (call === "snapshot") {
        const res = await next();
        if (typeof res.snapshot === "string") {
          const parsed = JSON.parse(res.snapshot) as { echo: Record<string, unknown> };
          parsed.echo.service = mockSvc;
          return { snapshot: JSON.stringify(parsed) };
        }
        return res;
      }
      return undefined;
    },
    services: {
      ai: async () => ({
        text: JSON.stringify({ q: [{ q: "城邦夜谈 4Seas 11月", a: "attend" }] }),
        model: "m",
        tokens: 10,
        cut: false,
      }),
    },
  });
  try {
    coordDevice.office("coordinator", [COORD]);
    plant(coordDevice);
    const model = coordDevice.model<EchoModel>("echo");
    await coordDevice.syncHost();

    const snap1 = model.sources.echo.getSnapshot();
    expect(snap1.steward).toBe(true);
    expect(snap1.periods["30d"]).toMatchObject({
      eventsCount: 1,
      selfHostedCount: 1,
      selfHostedRate: 1,
      totalCame: 2,
    });

    const refreshSpy = vi.spyOn(coordDevice.ctx.city, "refresh");
    coordDevice.online(true);
    await coordDevice.settle();
    expect(model.sources.echo.getSnapshot()).toBe(snap1);
    expect(refreshSpy).not.toHaveBeenCalled();

    expect((await unwrapOutcome(model.commands.suggest.run({ target: TALK, terms: [] }))).queries).toEqual(["城邦夜谈 4Seas 11月"]);

    await unwrapOutcome(model.commands.setProviderKey.run({ provider: "bocha", key: "bocha-city-key" }));
    expect(model.sources.echo.getSnapshot().service?.providers[0]).toEqual({
      id: "bocha",
      status: "ok",
      from: "city",
    });

    await unwrapOutcome(
      model.commands.listen.run({
        target: TALK,
        cat: "夜谈",
        tags: ["身份怎么带走"],
        accounts: [],
        links: [],
        queries: ["城邦夜谈 4Seas 11月"],
        sources: ["bsky"],
        maxCalls: 20,
      }),
    );
    expect(model.sources.echo.getSnapshot().jobs.get(TALK)?.state).toBe("running");
    expect(calls.some(([c]) => c === "start")).toBe(true);
  } finally {
    coordDevice.dispose();
  }
});

test("pasted link is inspected and persisted on Host under canonical key without moving keys", async () => {
  const device = startEchoHost({
    me: HOST,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
    fetcher: async (input) => {
      const u = String(input);
      if (u.includes("getPostThread")) {
        return new Response(
          JSON.stringify({
            thread: {
              post: {
                uri: "at://did:plc:abc/app.bsky.feed.post/3kXyZ",
                author: { handle: "Ada.bsky.social", displayName: "Ada" },
                record: { text: "夜谈的笔记", createdAt: new Date(START + 60_000).toISOString() },
                likeCount: 12,
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("<html><head><title>身份怎么带走</title></head></html>", { status: 200 });
    },
  });
  try {
    device.office("coordinator", [COORD]);
    plant(device);
    const model = device.model<EchoModel>("echo");
    await device.syncHost();

    await unwrapOutcome(
      model.commands.addLink.run({ target: TALK, url: "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ?ref_src=share" }),
    );
    const stored = device.host.stateStore.getMention(TALK, "bsky:ada.bsky.social_3kXyZ");
    expect(stored).toMatchObject({
      target: TALK,
      key: "bsky:ada.bsky.social_3kXyZ",
      url: "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ",
      author: "Ada",
      quote: "夜谈的笔记",
    });
    expect(device.records("echo/mention")).toHaveLength(0);
    const after = model.sources.echo
      .getSnapshot()
      .reports.get(TALK)
      ?.confirmed.find((m) => m.key === "bsky:ada.bsky.social_3kXyZ");
    expect(after).toMatchObject({ author: "Ada", quote: "夜谈的笔记" });
    expect(after?.n).toContainEqual(["like", 12]);
  } finally {
    device.dispose();
  }
});

test("event watch folds host auto-drafted process & viewpoints with manager overrides, and org entity restricts link intake to coordinators and delegated operators", async () => {
  const OPERATOR = "did:zu:nora";
  const OTHER_RES = "did:zu:bob";
  const shared = createSharedEchoHost(CITY, () => NOW);

  const coordDev = startEchoHost({
    sharedHost: shared,
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES, OPERATOR, OTHER_RES],
    now: NOW,
  });
  const opDev = startEchoHost({
    sharedHost: shared,
    me: OPERATOR,
    roles: [],
    residents: [COORD, HOST, RES, OPERATOR, OTHER_RES],
    now: NOW,
  });
  const bobDev = startEchoHost({
    sharedHost: shared,
    me: OTHER_RES,
    roles: [],
    residents: [COORD, HOST, RES, OPERATOR, OTHER_RES],
    now: NOW,
  });
  try {
    coordDev.office("coordinator", [COORD]);
    opDev.office("coordinator", [COORD]);
    bobDev.office("coordinator", [COORD]);
    const coordModel = coordDev.model<EchoModel>("echo");
    await coordDev.syncHost();

    const evWatchId = (
      await unwrapOutcome(
        coordModel.commands.saveWatch.run({
          kind: "event",
          title: "Sandbox × 项飙：重建附近",
          start: START,
          place: "新加坡 Sandbox",
          speakers: ["项飙"],
          terms: ["Sandbox 项飙"],
          exclude: ["docker"],
          queries: [],
          sources: ["bsky", "x"],
        }),
      )
    ).id;

    coordDev.seed(CITY, {
      type: "echo/draft",
      key: evWatchId,
      to: CITY,
      at: START + 10_000,
      body: {
        steps: [
          { id: "s1", date: "11.17", title: "自动归纳：夜场对话首发", desc: "现场速记流出" },
          { id: "s2", date: "11.18", title: "自动归纳：长文破圈", desc: "多平台转发" },
        ],
        viewpoints: [
          { id: "vp1", stance: "support", title: "自动归纳：共担具体麻烦", desc: "认同共同关切" },
          { id: "vp2", stance: "critique", title: "自动归纳：质疑悬浮飞地", desc: "反思脱离本地街道" },
        ],
      },
    });
    coordDev.seed(CITY, {
      type: "echo/mention",
      key: "xhs:672480000000000099887766",
      to: CITY,
      at: START + 20_000,
      body: {
        of: evWatchId,
        url: "https://www.xiaohongshu.com/explore/672480000000000099887766",
        pf: "xhs",
        at: START + 3_600_000,
        author: "林舟",
        role: "person",
        title: "刚从 Sandbox 出来",
        quote: "项飙谈带毛刺的真实现场",
        via: "search",
        ai: "y",
        step: "s1",
        topic: "vp1",
        stance: "support",
        snaps: [{ at: START + 20_000, n: [["like", 120]], views: 5000 }],
      },
    });
    await coordDev.syncHost();

    const evView0 = coordModel.sources.echo.getSnapshot().watchReports.get(evWatchId);
    expect(evView0?.kind).toBe("event");
    if (evView0?.kind === "event") {
      expect(evView0.steps.map((s) => s.title)).toEqual(["自动归纳：夜场对话首发", "自动归纳：长文破圈"]);
      expect(evView0.viewpoints.map((v) => v.title)).toEqual(["自动归纳：共担具体麻烦", "自动归纳：质疑悬浮飞地"]);
    }
    expect(evView0?.confirmed).toHaveLength(1);

    await unwrapOutcome(
      coordModel.commands.saveStructure.run({
        target: evWatchId,
        steps: [
          { id: "s1", date: "11.17", title: "新加坡夜场对话与前排速记", desc: "现场速记流出" },
          { id: "s2", date: "11.18", title: "公众号万字长文破圈", desc: "多平台转发" },
        ],
        viewpoints: [
          { id: "vp1", stance: "support", title: "共担具体麻烦才能长出附近", desc: "认同共同关切" },
          { id: "vp2", stance: "critique", title: "质疑游牧社区仍是悬浮飞地", desc: "反思脱离本地街道" },
        ],
      }),
    );
    await unwrapOutcome(
      coordModel.commands.judge.run({
        target: evWatchId,
        keys: ["xhs:672480000000000099887766"],
        verdict: "y",
        role: "person",
        step: "s2",
        topic: "vp2",
        stance: "critique",
      }),
    );

    const evView1 = coordModel.sources.echo.getSnapshot().watchReports.get(evWatchId);
    if (evView1?.kind === "event") {
      expect(evView1.steps[0]?.title).toBe("新加坡夜场对话与前排速记");
      expect(evView1.viewpoints[1]?.title).toBe("质疑游牧社区仍是悬浮飞地");
    }
    expect(evView1?.confirmed[0]).toMatchObject({ step: "s2", topic: "vp2", stance: "critique" });

    await unwrapOutcome(
      coordModel.commands.addLink.run({
        target: evWatchId,
        url: "58 推荐阅读小红书笔记 https://www.xiaohongshu.com/explore/672480000000000011223344 复制本条信息",
      }),
    );
    expect(coordModel.sources.echo.getSnapshot().watchReports.get(evWatchId)?.confirmed).toHaveLength(2);

    const opModel = opDev.model<EchoModel>("echo");
    await opDev.syncHost();
    await expect(
      unwrapOutcome(
        opModel.commands.saveWatch.run({
          kind: "creator",
          title: "Unauthorized Entity",
          handles: [{ pf: "x", handle: "bob_dev" }],
          terms: ["Bob"],
        }),
      ),
    ).rejects.toThrow(REFUSED.coordinator);

    const crWatchId = (
      await unwrapOutcome(
        coordModel.commands.saveWatch.run({
          kind: "creator",
          title: "Nora Lab",
          roleLabel: "Organization",
          handles: [{ pf: "x", handle: "noralin_dev" }],
          domains: ["nora.zuchiangmai.com"],
          stewards: [OPERATOR],
          terms: ["Nora Lab", "noralin"],
          exclude: [],
          queries: [],
          sources: ["x", "hn"],
        }),
      )
    ).id;

    await opDev.syncHost();
    await unwrapOutcome(
      opModel.commands.addLink.run({
        target: crWatchId,
        url: "https://x.com/noralin_dev/status/1893600000000000001",
        role: "own",
      }),
    );
    await unwrapOutcome(
      opModel.commands.addLink.run({
        target: crWatchId,
        url: "https://news.ycombinator.com/item?id=429810",
        role: "person",
        replyTo: "x:1893600000000000001",
      }),
    );

    const crView = opModel.sources.echo.getSnapshot().watchReports.get(crWatchId);
    expect(crView?.kind).toBe("creator");
    expect(crView?.canAddLink).toBe(true);
    expect(crView?.confirmed).toHaveLength(2);
    if (crView?.kind === "creator") {
      expect(crView.ownCount).toBe(1);
      expect(crView.externalCount).toBe(1);
    }

    await bobDev.syncHost();
    const bobModel = bobDev.model<EchoModel>("echo");
    expect(bobModel.sources.echo.getSnapshot().watchReports.get(crWatchId)?.canAddLink).toBe(false);
    await expect(
      unwrapOutcome(bobModel.commands.addLink.run({ target: crWatchId, url: "https://x.com/random/status/1899999999999999999" })),
    ).rejects.toThrow(REFUSED.creatorOrCoord);
  } finally {
    coordDev.dispose();
    opDev.dispose();
    bobDev.dispose();
    shared.dispose();
  }
});

test("untriggered calendar events stay out of watches and period pulse, surface in untrackedEvents, and promote when imported", async () => {
  const dev = startEchoHost({
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
  });
  try {
    dev.office("coordinator", [COORD]);
    plant(dev);

    for (const idx of [1, 2, 3]) {
      const key = `lang-exchange-${idx}`;
      const refKey = `${HOST}~${key}`;
      dev.seed(HOST, {
        type: "ev/event",
        key,
        to: CITY,
        body: {
          title: "Language & Culture Exchange",
          start: START + idx * 3_600_000,
          end: START + (idx + 1) * 3_600_000,
          place: "Event Space - 1st Floor 4Seas Nimman",
          about: "Weekly meetup",
        },
      });
      dev.seed(COORD, {
        type: "ev/review",
        key: refKey,
        to: CITY,
        body: { ok: true },
      });
    }

    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();

    const snap0 = model.sources.echo.getSnapshot();
    expect(snap0.watches.map((w) => w.id)).toEqual([TALK]);
    expect(snap0.periods["30d"].eventsCount).toBe(1);
    expect(snap0.untrackedEvents.map((e) => e.id)).toEqual([
      `${HOST}~lang-exchange-3`,
      `${HOST}~lang-exchange-2`,
      `${HOST}~lang-exchange-1`,
    ]);
    expect(snap0.residents.find((r) => r.did === RES)?.handle).toBe("ada");

    const importedId = (
      await unwrapOutcome(
        model.commands.saveWatch.run({
          kind: "event",
          title: "Language & Culture Exchange",
          start: START + 3 * 3_600_000,
          eventRef: `${HOST}~lang-exchange-3`,
          place: "Event Space - 1st Floor 4Seas Nimman",
          terms: ["4Seas Language Exchange"],
          exclude: [],
        }),
      )
    ).id;
    const snap1 = model.sources.echo.getSnapshot();
    expect(snap1.watches.map((w) => w.id)).toContain(importedId);
    expect(snap1.untrackedEvents.map((e) => e.id)).toEqual([`${HOST}~lang-exchange-2`, `${HOST}~lang-exchange-1`]);
  } finally {
    dev.dispose();
  }
});

test("creator watch auto-includes bound handle channels (wx, x) on saveWatch and on listenWatch for legacy default-source records", async () => {
  const startCalls: Record<string, unknown>[] = [];
  const dev = startEchoHost({
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    onEchoCall: async (call, input) => {
      if (call === "state") return { channels: [], providers: [], caps: { run: 40, month: 400 }, usage: { month: "2026-12", calls: 0 } };
      if (call === "start") {
        const obj = input as Record<string, unknown>;
        startCalls.push(obj);
        return {
          job: {
            event: String(obj.event ?? ""),
            state: "running",
            at: NOW,
            calls: 0,
            max: 30,
            found: 0,
            kept: 0,
            unsure: 0,
            excluded: 0,
            channels: [],
          },
        };
      }
      return undefined;
    },
  });
  try {
    dev.office("coordinator", [COORD]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();

    const createdId = (
      await unwrapOutcome(
        model.commands.saveWatch.run({
          kind: "creator",
          title: "ZuChiangMai",
          roleLabel: "Organization",
          handles: [
            { pf: "wx", handle: "zuchiangmai" },
            { pf: "x", handle: "4seasDeSoc" },
            { pf: "x", handle: "ZuChiangMai" },
          ],
          terms: ["ZuChiangMai"],
        }),
      )
    ).id;

    const createdView = model.sources.echo.getSnapshot().watchReports.get(createdId);
    expect(createdView?.sources.slice(0, 2)).toEqual(["wx", "x"]);

    dev.seed(COORD, {
      type: "echo/watch",
      key: "w-legacy-zcm",
      to: CITY,
      at: NOW + 1_000,
      body: {
        kind: "creator",
        title: "ZuChiangMai Legacy",
        handles: [
          { pf: "wx", handle: "zuchiangmai" },
          { pf: "x", handle: "4seasDeSoc" },
        ],
        terms: ["ZuChiangMai"],
        sources: ["bsky", "hn", "github", "mastodon", "reddit"],
      },
    });
    await dev.syncHost();

    await unwrapOutcome(model.commands.listen.run({ target: "w-legacy-zcm", maxCalls: 25 }));
    expect(startCalls).toHaveLength(1);
    expect(((startCalls[0]?.channels ?? []) as string[]).slice(0, 2)).toEqual(["wx", "x"]);
    expect(startCalls[0]?.channels).not.toContain("bsky");
    expect(startCalls[0]?.channels).not.toContain("reddit");
    expect(startCalls[0]?.accounts).toEqual(["wx:zuchiangmai", "x:4seasDeSoc"]);
  } finally {
    dev.dispose();
  }
});

test("saveAccount adds standalone social media accounts, setAccountEntities links across multiple entities without duplicates, and removeAccount strips them", async () => {
  const startCalls: Record<string, unknown>[] = [];
  const dev = startEchoHost({
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    onEchoCall: async (call, input) => {
      if (call === "state") return { channels: [], providers: [], caps: { run: 40, month: 400 }, usage: { month: "2026-12", calls: 0 } };
      if (call === "start") {
        startCalls.push(input as Record<string, unknown>);
        return {
          job: {
            event: String((input as Record<string, unknown>).event ?? ""),
            state: "running",
            at: NOW,
            calls: 0,
            max: 30,
            found: 0,
            kept: 0,
            unsure: 0,
            excluded: 0,
            channels: [],
          },
        };
      }
      return undefined;
    },
  });
  try {
    dev.office("coordinator", [COORD]);
    const model = dev.model<EchoModel>("echo");
    await dev.syncHost();

    const saved = await unwrapOutcome(
      model.commands.saveAccount.run({
        handles: [{ pf: "x", handle: "ZuChiangMai" }],
        entityIds: [],
      }),
    );
    expect(saved.keys).toEqual(["x:zuchiangmai"]);
    expect(saved.entityIds).toEqual([]);
    await dev.syncHost();

    const idRecs = dev.records("echo/identity");
    expect(idRecs).toHaveLength(1);
    expect((idRecs[0]?.body as { actorDid?: string } | undefined)?.actorDid).toBeUndefined();

    const snap0 = model.sources.echo.getSnapshot();
    const standaloneAcc = (snap0.accounts ?? []).find((a) => a.key === "x:zuchiangmai");
    expect(standaloneAcc).toBeDefined();
    expect(standaloneAcc?.entityIds).toEqual([]);
    expect(standaloneAcc?.ownerTitle).toBe("");

    await unwrapOutcome(
      model.commands.addLink.run({
        target: "__accounts__",
        url: "https://x.com/ZuChiangMai/status/1899000000000000001",
        role: "own",
        accountKey: "x:zuchiangmai",
      }),
    );
    await unwrapOutcome(model.commands.listen.run({ target: "__accounts__", maxCalls: 15 }));
    expect(startCalls.some((c) => c.event === "__accounts__")).toBe(true);

    const linked1 = await unwrapOutcome(
      model.commands.setAccountEntities.run({
        accountKey: "x:zuchiangmai",
        entityIds: [],
        newEntityTitle: "ZuChiangMai",
      }),
    );
    expect(linked1.entityIds).toHaveLength(1);
    const zcmId = linked1.entityIds[0] as string;

    const fourSeasId = (
      await unwrapOutcome(
        model.commands.saveWatch.run({
          kind: "creator",
          title: "4Seas",
          roleLabel: "Organization",
          handles: [{ pf: "x", handle: "4seasDeSoc" }],
          terms: ["4Seas"],
        }),
      )
    ).id;

    await unwrapOutcome(
      model.commands.setAccountEntities.run({
        accountKey: "x:zuchiangmai",
        entityIds: [zcmId, fourSeasId],
      }),
    );
    await dev.syncHost();

    const snapMulti = model.sources.echo.getSnapshot();
    const matchingRows = (snapMulti.accounts ?? []).filter((a) => a.key === "x:zuchiangmai");
    expect(matchingRows).toHaveLength(1);
    expect([...(matchingRows[0]?.entityIds ?? [])].sort()).toEqual([zcmId, fourSeasId].sort());
    expect([...(matchingRows[0]?.entityTitles ?? [])].sort()).toEqual(["4Seas", "ZuChiangMai"]);

    const matchingPosts = (snapMulti.contents ?? []).filter((c) => c.url === "https://x.com/ZuChiangMai/status/1899000000000000001");
    expect(matchingPosts).toHaveLength(1);
    expect([...(matchingPosts[0]?.entityIds ?? [])].sort()).toEqual([zcmId, fourSeasId].sort());

    await unwrapOutcome(
      model.commands.setAccountEntities.run({
        accountKey: "x:zuchiangmai",
        entityIds: [],
      }),
    );
    await dev.syncHost();
    const unlinkedAgain = (model.sources.echo.getSnapshot().accounts ?? []).find((a) => a.key === "x:zuchiangmai");
    expect(unlinkedAgain?.entityIds).toEqual([]);
    expect(unlinkedAgain?.ownerTitle).toBe("");

    await unwrapOutcome(model.commands.removeAccount.run({ accountKey: "x:zuchiangmai" }));
    await dev.syncHost();
    expect((model.sources.echo.getSnapshot().accounts ?? []).find((a) => a.key === "x:zuchiangmai")).toBeUndefined();
  } finally {
    dev.dispose();
  }
});

test("rehydrates omitted untracked watchReports, coalesces boot snapshot RPCs, and hydrates echo/cache per identity without leakage", async () => {
  let snapCalls = 0;
  let releaseSnap: (() => void) | undefined;
  let holdSnap = true;
  const dev = startEchoHost({
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    onEchoCall: async (call, _input, next) => {
      if (call !== "snapshot") return undefined;
      snapCalls += 1;
      if (holdSnap) {
        await new Promise<void>((resolve) => {
          releaseSnap = resolve;
        });
      }
      return next();
    },
  });
  try {
    dev.office("coordinator", [COORD]);
    plant(dev);
    const untrackedId = `${HOST}~untracked-coffee`;
    dev.seed(HOST, {
      type: "ev/event",
      key: "untracked-coffee",
      to: CITY,
      body: {
        title: "Morning Coffee",
        start: START + 7_200_000,
        end: START + 10_800_000,
        place: "4Seas",
        about: "Casual coffee chat",
      },
    });
    dev.seed(COORD, {
      type: "ev/review",
      key: untrackedId,
      to: CITY,
      body: { ok: true },
    });
    dev.seed(COORD, {
      type: "echo/identity",
      key: "acct~x~cachedorg",
      to: CITY,
      body: {
        pf: "x",
        handle: "CachedOrg",
        acct: "acct:cachedorg@x.com",
        trust: "steward",
      },
    });

    const model = dev.model<EchoModel>("echo");
    expect(model.sources.echo.getSnapshot().loaded).toBe(true);
    expect(model.sources.echo.getSnapshot().syncing).toBe(true);
    expect(snapCalls).toBe(1);

    dev.online(true);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    expect(snapCalls).toBe(1);

    holdSnap = false;
    releaseSnap?.();
    await dev.settle();

    const loadedSnap = model.sources.echo.getSnapshot();
    expect(loadedSnap.syncing).toBeUndefined();
    expect(loadedSnap.reports.has(untrackedId)).toBe(true);
    expect(loadedSnap.watchReports.has(untrackedId)).toBe(true);
    expect(loadedSnap.untrackedEvents.map((u) => u.id)).toContain(untrackedId);
    expect(loadedSnap.reports.has(TALK)).toBe(true);
    expect(loadedSnap.watchReports.has(TALK)).toBe(true);
    const cachedRaw = String(dev.kept.get(`echo/cache\0${CITY}|${COORD}`)?.raw ?? "");
    const cachedWire = JSON.parse(cachedRaw) as { echo: { reports: [string, unknown][] } };
    expect(new Map(cachedWire.echo.reports).has(untrackedId)).toBe(false);
    expect(new Map(cachedWire.echo.reports).has(TALK)).toBe(true);
    expect((loadedSnap.accounts ?? []).map((a) => a.key)).toContain("x:cachedorg");
    expect(dev.kept.has(`echo/cache\0${CITY}|${COORD}`)).toBe(true);

    holdSnap = true;
    dev.as(RES, [], true);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    const resPending = model.sources.echo.getSnapshot();
    expect(resPending.syncing).toBe(true);
    expect(resPending.accounts ?? []).toEqual([]);

    holdSnap = false;
    releaseSnap?.();
    await dev.settle();
    expect(model.sources.echo.getSnapshot().syncing).toBeUndefined();
    expect(model.sources.echo.getSnapshot().viewerRole).toBe("resident");

    holdSnap = true;
    dev.as(COORD, ["coordinator"], true);
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
    const hydratedCoord = model.sources.echo.getSnapshot();
    expect(hydratedCoord.syncing).toBeUndefined();
    expect(hydratedCoord.steward).toBe(true);
    expect((hydratedCoord.accounts ?? []).map((a) => a.key)).toContain("x:cachedorg");

    holdSnap = false;
    releaseSnap?.();
    await dev.settle();
  } finally {
    dev.dispose();
  }
});

test("Echo folds Replay (arc/deck) and Recap/Article (arc/article) counts and publishes Debrief titles by default", async () => {
  const shared = createSharedEchoHost(CITY, () => NOW);
  const dev = startEchoHost({
    sharedHost: shared,
    me: HOST,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
  });
  try {
    dev.office("coordinator", [COORD]);
    plant(dev);
    dev.seed(RES, {
      type: "arc/deck",
      key: "talk-replay",
      to: CITY,
      at: START + 1_200_000,
      body: {
        title: "城邦夜谈回放",
        pages: 5,
        files: [{ cid: "cid-slides", type: "application/pdf", size: 120 }],
        event: TALK,
      },
    });
    dev.seed(RES, {
      type: "arc/article",
      key: "talk-recap:en",
      to: CITY,
      at: START + 1_800_000,
      body: {
        kind: "recap",
        work: "talk-recap",
        title: "Night Talk Recap",
        event: TALK,
        lang: "en",
        file: "cid-recap-en",
        size: 100,
      },
    });
    dev.seed(RES, {
      type: "arc/article",
      key: "talk-recap:zh-Hans",
      to: CITY,
      at: START + 1_900_000,
      body: {
        kind: "recap",
        work: "talk-recap",
        title: "夜谈整理稿",
        event: TALK,
        lang: "zh-Hans",
        file: "cid-recap-zh",
        size: 110,
      },
    });
    await dev.syncHost();

    const model = dev.model<EchoModel>("echo");
    await dev.settle();
    const rep = model.sources.echo.getSnapshot().reports.get(TALK);
    expect(rep?.city.archive.files).toBe(1);
    expect(rep?.city.archive.notes).toBe(1);

    await unwrapOutcome(model.commands.publishNote.run({ target: TALK, text: "Key debrief takeaways." }));
    await dev.syncHost();
    await dev.settle();
    expect(model.sources.echo.getSnapshot().reports.get(TALK)?.city.archive.notes).toBe(2);
    const published = dev.records("arc/item").at(-1);
    expect(published?.body?.title).toContain("· Debrief");
  } finally {
    dev.dispose();
  }
});

test("visitor cold boot without svc.echo refreshes snapshot immediately when services/changed announces echo", async () => {
  const dev = start(echoApp, {
    me: "",
    resident: false,
    residents: [],
    city: CITY,
    now: NOW,
  });
  try {
    const model = dev.model<EchoModel>("echo");
    await dev.settle();
    expect(model.sources.echo.getSnapshot().echoServiceAvailable).toBe(false);
    expect(model.sources.echo.getSnapshot().accounts ?? []).toEqual([]);

    let snapshotCalls = 0;
    dev.serve("echo", async (call) => {
      if (call === "snapshot") {
        snapshotCalls += 1;
        return {
          snapshot: JSON.stringify({
            echo: {
              loaded: true,
              city: { id: CITY, name: "ZuChiangMai" },
              viewerRole: "visitor",
              steward: false,
              events: [],
              myEvents: [],
              untrackedEvents: [],
              residents: [],
              badgeOptions: [],
              reports: [],
              watches: [
                {
                  id: "ent-zcm",
                  kind: "creator",
                  title: "ZuChiangMai",
                  sub: "1 原发 · 0 回声",
                  count: 1,
                  unsure: 0,
                  spark: [0, 0, 0, 0, 0, 0, 1],
                  sortAt: NOW,
                },
              ],
              watchReports: [],
              categories: [],
              covers: [],
              service: null,
              jobs: [],
              accounts: [
                {
                  key: "x:zuchiangmai",
                  pf: "x",
                  handle: "ZuChiangMai",
                  ownerKind: "org",
                  ownerTitle: "ZuChiangMai",
                  entityIds: ["ent-zcm"],
                  entityTitles: ["ZuChiangMai"],
                  ownPostCount: 1,
                  views: 1200,
                  likes: 18,
                  saves: 5,
                  platformReplies: 2,
                  replyCount: 0,
                  replyEng: 0,
                  sentiment: { support: 0, extend: 0, critique: 0, question: 0, positiveRate: null },
                },
              ],
              contents: [],
              topics: [],
              people: [],
              discoveredAccounts: [],
            },
            recap: { rows: [] },
            domainGraph: { eventEchoes: {}, workEchoes: {} },
          }),
        };
      }
      return {};
    });

    await dev.settle();
    const after = model.sources.echo.getSnapshot();
    expect(snapshotCalls).toBe(1);
    expect(after.echoServiceAvailable).toBe(true);
    expect(after.watches.map((w) => w.id)).toEqual(["ent-zcm"]);
    expect((after.accounts ?? []).map((a) => a.key)).toEqual(["x:zuchiangmai"]);
  } finally {
    dev.dispose();
  }
});

test("visitor snapshot 429 keeps syncing skeleton active, retries automatically, strips legacy job HTML, and persists dismissedJobAt", async () => {
  let snapshotCalls = 0;
  let releaseRetry: (() => void) | undefined;
  const retryGate = new Promise<void>((resolve) => {
    releaseRetry = resolve;
  });
  const dev = start(echoApp, {
    me: "",
    resident: false,
    residents: [],
    city: CITY,
    now: NOW,
    services: {
      echo: async (call) => {
        if (call === "snapshot") {
          snapshotCalls += 1;
          if (snapshotCalls === 1) {
            throw Object.assign(new Error("echo/snapshot answered 429: Too Many Requests"), {
              status: 429,
              word: "full",
              err: "full",
              step: "wait",
            });
          }
          await retryGate;
          return {
            snapshot: JSON.stringify({
              echo: {
                loaded: true,
                city: { id: CITY, name: "ZuChiangMai" },
                viewerRole: "visitor",
                steward: false,
                events: [],
                myEvents: [],
                untrackedEvents: [],
                residents: [],
                badgeOptions: [],
                reports: [],
                watches: [
                  {
                    id: "ent-zcm",
                    kind: "creator",
                    title: "ZuChiangMai",
                    sub: "1 post · 0 echoes",
                    count: 1,
                    unsure: 0,
                    spark: [0, 0, 0, 0, 0, 0, 1],
                    sortAt: NOW,
                  },
                ],
                watchReports: [],
                categories: [],
                covers: [],
                service: null,
                jobs: [
                  [
                    "ent-zcm",
                    {
                      event: "ent-zcm",
                      state: "done",
                      at: 1797669568499,
                      done: 1797669577040,
                      calls: 8,
                      max: 40,
                      found: 0,
                      kept: 0,
                      unsure: 0,
                      excluded: 0,
                      channels: [
                        {
                          id: "bsky",
                          status: "failed",
                          found: 0,
                          why: "Bluesky: 403 <html><head><title>403 Forbidden</title><link href='//fonts.bunny.net/css?family=Rubik:300' rel='st",
                        },
                      ],
                    },
                  ],
                ],
                accounts: [
                  {
                    key: "x:zuchiangmai",
                    pf: "x",
                    handle: "ZuChiangMai",
                    ownerKind: "org",
                    ownerTitle: "ZuChiangMai",
                    entityIds: ["ent-zcm"],
                    entityTitles: ["ZuChiangMai"],
                    ownPostCount: 1,
                    views: 1200,
                    likes: 18,
                    saves: 5,
                    platformReplies: 2,
                    replyCount: 0,
                    replyEng: 0,
                    sentiment: { support: 0, extend: 0, critique: 0, question: 0, positiveRate: null },
                  },
                ],
                contents: [],
                topics: [],
                people: [],
                discoveredAccounts: [],
              },
              recap: { rows: [] },
              domainGraph: { eventEchoes: {}, workEchoes: {} },
            }),
          };
        }
        return {};
      },
    },
  });
  try {
    const model = dev.model<EchoModel>("echo");
    await Promise.resolve();
    await Promise.resolve();
    expect(snapshotCalls).toBe(1);
    expect(model.sources.echo.getSnapshot().syncing).toBe(true);

    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    expect(snapshotCalls).toBe(2);
    expect(model.sources.echo.getSnapshot().syncing).toBe(true);

    releaseRetry?.();
    await dev.settle();
    const after = model.sources.echo.getSnapshot();
    expect(snapshotCalls).toBe(2);
    expect(after.syncing).toBeUndefined();
    expect((after.accounts ?? []).map((a) => a.key)).toEqual(["x:zuchiangmai"]);
    const bskyWhy = after.jobs.get("ent-zcm")?.channels[0]?.why ?? "";
    expect(bskyWhy).toContain("403 Forbidden");
    expect(bskyWhy).not.toContain("<html");
    expect(bskyWhy).not.toContain("<link");

    const setRes = await model.commands.setPref.run({ dismissedJobAt: 1797669568499 });
    expect(setRes.ok).toBe(true);
    expect(model.sources.pref.getSnapshot().dismissedJobAt).toBe(1797669568499);
  } finally {
    dev.dispose();
  }
});

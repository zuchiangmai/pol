import { unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test, vi } from "vitest";
import { REFUSED } from "../src/echo.ts";
import * as echo from "../src/index.ts";
import type { EchoModel } from "../src/model.ts";

const CITY = "did:zu:city";
const COORD = "did:zu:coord";
const HOST = "did:zu:host";
const RES = "did:zu:resident";
const START = Date.UTC(2026, 10, 17, 19, 0);
const NOW = START + 2 * 86_400_000;
const TALK = `${HOST}~talk`;

function plant(device: ReturnType<typeof start>): void {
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

test("resident adds link offline (pending triage), and non-coordinator event host manages seeds, confirms link, and archives recap", async () => {
  const resDevice = start(echo, {
    me: RES,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
    offline: true,
  });
  resDevice.office("coordinator", [COORD]);
  plant(resDevice);
  const resModel = resDevice.model<EchoModel>("echo");
  await resDevice.settle();

  const initial = resModel.sources.echo.getSnapshot();
  expect(initial.viewerRole).toBe("resident");
  expect(initial.events.map((e) => e.id)).toEqual([TALK]);

  const rep0 = initial.reports.get(TALK);
  expect(rep0?.event.selfHosted).toBe(true);
  expect(rep0?.turnout).toMatchObject({ registered: 2, came: 2, walk: 1, scan: 1 });
  expect(rep0?.city.live.questions).toBe(1);
  expect(rep0?.city.garden.essays[0]?.handle).toBe("ada");
  expect(rep0?.confirmed.map((m) => m.key)).toEqual(["bsky:ada.bsky.social_3kposse"]);

  await unwrapOutcome(
    resModel.commands.addLink.run({
      target: TALK,
      url: "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d?xhsshare=WeixinSession",
    }),
  );
  const afterPaste = resModel.sources.echo.getSnapshot().reports.get(TALK);
  expect(afterPaste?.pending.map((m) => m.key)).toEqual(["xhs:67248000000000001a2b3c4d"]);
  await expect(unwrapOutcome(resModel.commands.saveSeed.run({ event: TALK, cat: "夜谈" }))).rejects.toThrow(REFUSED.hostOrCoord);
  await expect(
    unwrapOutcome(resModel.commands.judge.run({ target: TALK, keys: ["xhs:67248000000000001a2b3c4d"], verdict: "y" })),
  ).rejects.toThrow(REFUSED.hostOrCoord);

  const hostDevice = start(echo, {
    me: HOST,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
  });
  hostDevice.office("coordinator", [COORD]);
  plant(hostDevice);
  for (const r of resDevice.records("echo/mention")) {
    hostDevice.seed(r.header.by, {
      type: "echo/mention",
      key: r.header.key,
      to: CITY,
      at: Number(r.header.at),
      body: r.body ?? {},
    });
  }
  const hostModel = hostDevice.model<EchoModel>("echo");
  await hostDevice.settle();
  hostDevice.online(true);
  await hostDevice.settle();

  expect(hostModel.sources.echo.getSnapshot().viewerRole).toBe("host");
  expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.canManage).toBe(true);

  await unwrapOutcome(hostModel.commands.saveSeed.run({ event: TALK, cat: "  共学 ", tags: ["身份怎么带走"], accounts: ["@4seas_host"] }));
  expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.seed).toMatchObject({
    cat: "共学",
    tags: ["身份怎么带走"],
    accounts: ["4seas_host"],
  });

  await unwrapOutcome(hostModel.commands.judge.run({ target: TALK, keys: ["xhs:67248000000000001a2b3c4d"], verdict: "y", role: "person" }));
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
});

test("coordinator runs multi-channel discovery, configures caps & keys via svc.echo, and unchanged snapshots keep reference", async () => {
  const calls: [string, unknown][] = [];
  const coordDevice = start(echo, {
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    services: {
      echo: async (call, input) => {
        calls.push([call, input]);
        if (call === "state" || call === "key") {
          return {
            channels: [{ id: "bsky", group: "open", free: true, on: true }],
            providers: [{ id: "bocha", status: "ok", from: "city" }],
            caps: { run: 35, month: 350 },
            usage: { month: "2026-11", calls: 4 },
          };
        }
        if (call === "caps") {
          return { caps: { run: 25, month: 250 } };
        }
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
        return {};
      },
      ai: async () => ({
        text: JSON.stringify({ q: [{ q: "城邦夜谈 4Seas 11月", a: "attend" }] }),
        model: "m",
        tokens: 10,
        cut: false,
      }),
    },
  });
  coordDevice.office("coordinator", [COORD]);
  plant(coordDevice);
  const model = coordDevice.model<EchoModel>("echo");
  await coordDevice.settle();
  coordDevice.online(true);
  await coordDevice.settle();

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
});

test("with a host that never answers, a pasted link is kept at once under the key this device works out", async () => {
  const device = start(echo, { me: RES, roles: [], residents: [COORD, HOST, RES], now: NOW, offline: true, hangHost: true });
  device.office("coordinator", [COORD]);
  plant(device);
  const model = device.model<EchoModel>("echo");

  await unwrapOutcome(
    model.commands.addLink.run({ target: TALK, url: "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ?ref_src=share" }),
  );
  const pending = model.sources.echo.getSnapshot().reports.get(TALK)?.pending ?? [];
  expect(pending.map((m) => m.key)).toEqual(["bsky:ada.bsky.social_3kXyZ"]);
  expect(pending[0]?.url).toBe("https://bsky.app/profile/Ada.bsky.social/post/3kXyZ");
  expect(device.records("echo/mention").every((r) => r.pending === true)).toBe(true);
});

test("what the city's service says of a pasted link is filled in after the link is kept, and does not move it", async () => {
  let answer: () => void = () => undefined;
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  const device = start(echo, {
    me: RES,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
    services: {
      echo: async (call) => {
        if (call !== "inspect") return {};
        await answered;
        return {
          item: {
            key: "bsky:Ada.bsky.social_3kXyZ",
            url: "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ",
            pf: "bsky",
            author: "Ada",
            title: "身份怎么带走",
            text: "夜谈的笔记",
            metrics: [{ kind: "like", count: 12 }],
          },
        };
      },
    },
  });
  device.office("coordinator", [COORD]);
  plant(device);
  const model = device.model<EchoModel>("echo");
  await device.settle();

  await unwrapOutcome(model.commands.addLink.run({ target: TALK, url: "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ" }));
  const before = model.sources.echo.getSnapshot().reports.get(TALK)?.pending ?? [];
  expect(before.map((m) => [m.key, m.title])).toEqual([["bsky:ada.bsky.social_3kXyZ", ""]]);

  answer();
  await device.settle();
  const after = model.sources.echo.getSnapshot().reports.get(TALK)?.pending ?? [];
  expect(after.map((m) => [m.key, m.author, m.title, m.quote])).toEqual([
    ["bsky:ada.bsky.social_3kXyZ", "Ada", "身份怎么带走", "夜谈的笔记"],
  ]);
  expect(after[0]?.n).toEqual([["like", 12]]);
  expect(device.records("echo/mention").map((r) => r.header.key)).toEqual(["bsky:ada.bsky.social_3kXyZ"]);
});

test("event watch folds host auto-drafted process & viewpoints with manager overrides, and creator watch restricts link intake strictly to coordinators and the bound did:zu creator", async () => {
  const CREATOR = "did:zu:nora";
  const OTHER_RES = "did:zu:bob";

  const coordDev = start(echo, {
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES, CREATOR, OTHER_RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  coordDev.office("coordinator", [COORD]);
  const coordModel = coordDev.model<EchoModel>("echo");
  await coordDev.settle();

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
  await coordDev.settle();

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

  const creatorDev = start(echo, {
    me: CREATOR,
    roles: [],
    residents: [COORD, HOST, RES, CREATOR, OTHER_RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  creatorDev.office("coordinator", [COORD]);
  const creatorModel = creatorDev.model<EchoModel>("echo");
  await creatorDev.settle();

  await expect(
    unwrapOutcome(
      creatorModel.commands.saveWatch.run({
        kind: "creator",
        title: "Someone Else",
        did: OTHER_RES,
        handles: [{ pf: "x", handle: "bob_dev" }],
        domains: [],
        terms: ["Bob"],
        exclude: [],
        queries: [],
        sources: ["x"],
      }),
    ),
  ).rejects.toThrow(REFUSED.creatorOrCoord);

  const crWatchId = (
    await unwrapOutcome(
      creatorModel.commands.saveWatch.run({
        kind: "creator",
        title: "Nora Lin",
        roleLabel: "驻留独立创作者",
        did: CREATOR,
        handles: [{ pf: "x", handle: "noralin_dev" }],
        domains: ["nora.zuchiangmai.com"],
        terms: ["Nora Lin", "noralin"],
        exclude: [],
        queries: [],
        sources: ["x", "hn"],
      }),
    )
  ).id;

  await unwrapOutcome(
    creatorModel.commands.addLink.run({
      target: crWatchId,
      url: "https://x.com/noralin_dev/status/1893600000000000001",
      role: "own",
    }),
  );
  await unwrapOutcome(
    creatorModel.commands.addLink.run({
      target: crWatchId,
      url: "https://news.ycombinator.com/item?id=429810",
      role: "person",
      replyTo: "x:1893600000000000001",
    }),
  );

  const crView = creatorModel.sources.echo.getSnapshot().watchReports.get(crWatchId);
  expect(crView?.kind).toBe("creator");
  expect(crView?.canAddLink).toBe(true);
  expect(crView?.confirmed).toHaveLength(2);
  if (crView?.kind === "creator") {
    expect(crView.ownCount).toBe(1);
    expect(crView.externalCount).toBe(1);
  }

  const bobDev = start(echo, {
    me: OTHER_RES,
    roles: [],
    residents: [COORD, HOST, RES, CREATOR, OTHER_RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
  bobDev.office("coordinator", [COORD]);
  for (const r of creatorDev.records("echo/watch")) {
    bobDev.seed(r.header.by, { type: "echo/watch", key: r.header.key, to: CITY, at: Number(r.header.at), body: r.body ?? {} });
  }
  const bobModel = bobDev.model<EchoModel>("echo");
  await bobDev.settle();

  expect(bobModel.sources.echo.getSnapshot().watchReports.get(crWatchId)?.canAddLink).toBe(false);
  await expect(
    unwrapOutcome(bobModel.commands.addLink.run({ target: crWatchId, url: "https://x.com/random/status/1899999999999999999" })),
  ).rejects.toThrow(REFUSED.creatorOrCoord);
});

test("untriggered calendar events stay out of watches and period pulse, surface in untrackedEvents, and promote offline when imported", async () => {
  const dev = start(echo, {
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    offline: true,
    hangHost: true,
  });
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
  await dev.settle();

  const snap0 = model.sources.echo.getSnapshot();
  expect(snap0.watches.map((w) => w.id)).toEqual([TALK]);
  expect(snap0.periods["30d"].eventsCount).toBe(1);
  expect(snap0.untrackedEvents.map((e) => e.id)).toEqual([`${HOST}~lang-exchange-3`, `${HOST}~lang-exchange-2`, `${HOST}~lang-exchange-1`]);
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
});

test("creator watch auto-includes bound handle channels (wx, x) on saveWatch and on listenWatch for legacy default-source records", async () => {
  const startCalls: Record<string, unknown>[] = [];
  const dev = start(echo, {
    me: COORD,
    roles: ["coordinator"],
    residents: [COORD, HOST, RES],
    now: NOW,
    services: {
      echo: async (call, input) => {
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
        return {};
      },
    },
  });
  dev.office("coordinator", [COORD]);
  const model = dev.model<EchoModel>("echo");
  await dev.settle();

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
  await dev.settle();

  await unwrapOutcome(model.commands.listen.run({ target: "w-legacy-zcm", maxCalls: 25 }));
  expect(startCalls).toHaveLength(1);
  expect(((startCalls[0]?.channels ?? []) as string[]).slice(0, 2)).toEqual(["wx", "x"]);
  expect(startCalls[0]?.channels).not.toContain("bsky");
  expect(startCalls[0]?.channels).not.toContain("reddit");
  expect(startCalls[0]?.accounts).toEqual(["wx:zuchiangmai", "x:4seasDeSoc"]);
});

test("Echo folds Replay (arc/deck) and Recap/Article (arc/article) counts and publishes Debrief titles by default", async () => {
  const dev = start(echo, {
    me: HOST,
    roles: [],
    residents: [COORD, HOST, RES],
    now: NOW,
    offline: true,
  });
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
      title: "夜谈纪要",
      event: TALK,
      lang: "zh-Hans",
      file: "cid-recap-zh",
      size: 110,
    },
  });

  const model = dev.model<EchoModel>("echo");
  await dev.settle();
  const rep = model.sources.echo.getSnapshot().reports.get(TALK);
  expect(rep?.city.archive.files).toBe(1);
  expect(rep?.city.archive.notes).toBe(1);

  await unwrapOutcome(model.commands.publishNote.run({ target: TALK, text: "Key debrief takeaways." }));
  await dev.settle();
  expect(model.sources.echo.getSnapshot().reports.get(TALK)?.city.archive.notes).toBe(2);
  const published = dev.records("arc/item").at(-1);
  expect(published?.body?.title).toContain("· Debrief");
});

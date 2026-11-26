// Integration tests for `@pol-market/echo`'s compartment object layer:
// - Offline-first resident link pasting (`device.online(false)`);
// - Event host (`hostsOf`, non-coordinator) managing seeds, confirming resident links,
//   keeping private recap drafts, and publishing recaps to `/archive`;
// - Cross-app POSSE backlinks (`post/note` with `event` & `receipts`, `live/say`, `site/page`);
// - Coordinator-only multi-channel discovery, provider keys, and quota caps via `svc.echo`;
// - Reference stability (`kept`) across idle ticks.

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
  // Approved resident-hosted event (reflecting the 70% self-hosted community events)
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

  // Pre-start sign-ups & host check-ins
  device.seed(RES, { type: "ev/join", key: TALK, to: CITY, at: START - 86_400_000, body: {} });
  device.seed("did:zu:g2", { type: "ev/join", key: TALK, to: CITY, at: START - 3_600_000, body: {} });
  device.seed(HOST, { type: "ev/seen", key: `talk~${RES}`, to: CITY, body: { who: RES, how: "scan" } });
  device.seed(HOST, { type: "ev/seen", key: "talk~did:zu:walk", to: CITY, body: { who: "did:zu:walk" } });

  // Cross-app in-city ripples: Live Q&A, Garden essay, and Post Studio POSSE receipt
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
  // 1. Offline resident device pastes an external link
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
  // POSSE receipt from `post/note` is automatically confirmed!
  expect(rep0?.confirmed.map((m) => m.key)).toEqual(["bsky:ada.bsky.social_3kposse"]);

  // Resident pastes a Xiaohongshu link while completely offline
  await resModel.addLink(TALK, "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d?xhsshare=WeixinSession");
  const afterPaste = resModel.sources.echo.getSnapshot().reports.get(TALK);
  // Resident link enters `pending` ("u") until host or coordinator confirms
  expect(afterPaste?.pending.map((m) => m.key)).toEqual(["xhs:67248000000000001a2b3c4d"]);
  // Resident cannot judge or edit seeds
  await expect(resModel.saveSeed(TALK, { cat: "夜谈" })).rejects.toThrow(REFUSED.hostOrCoord);
  await expect(resModel.judge(TALK, ["xhs:67248000000000001a2b3c4d"], "y")).rejects.toThrow(REFUSED.hostOrCoord);

  // 2. Event host (not a coordinator!) manages seeds, confirms the resident's link, and publishes recap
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

  await hostModel.saveSeed(TALK, { cat: "  共学 ", tags: ["身份怎么带走"], accounts: ["@4seas_host"] });
  expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.seed).toMatchObject({
    cat: "共学",
    tags: ["身份怎么带走"],
    accounts: ["4seas_host"],
  });

  await hostModel.judge(TALK, ["xhs:67248000000000001a2b3c4d"], "y", "person");
  const confirmedNow = hostModel.sources.echo.getSnapshot().reports.get(TALK);
  expect(confirmedNow?.pending).toHaveLength(0);
  expect(confirmedNow?.outward.mentions).toBe(2);

  await hostModel.saveNote(TALK, "本机复盘草稿");
  expect(hostModel.sources.echo.getSnapshot().reports.get(TALK)?.note).toBe("本机复盘草稿");

  await hostModel.publishNote(TALK, "夜谈复盘", "公开归档复盘正文");
  expect(hostDevice.records("arc/item").some((r) => r.header.by === HOST && (r.body as { kind?: string }).kind === "note")).toBe(true);

  // Host is still blocked from coordinator-only city discovery & provider key settings
  await expect(hostModel.setProviderKey("bocha", "sk-secret")).rejects.toThrow(REFUSED.coordinator);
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

  // Reference stability on no-op settle
  const refreshSpy = vi.spyOn(coordDevice.ctx.city, "refresh");
  coordDevice.online(true);
  await coordDevice.settle();
  expect(model.sources.echo.getSnapshot()).toBe(snap1);
  expect(refreshSpy).not.toHaveBeenCalled();

  expect(await model.suggest(TALK, [])).toEqual(["城邦夜谈 4Seas 11月"]);

  await model.setProviderKey("bocha", "bocha-city-key");
  expect(model.sources.echo.getSnapshot().service?.providers[0]).toEqual({
    id: "bocha",
    status: "ok",
    from: "city",
  });

  await model.listen(
    TALK,
    {
      cat: "夜谈",
      tags: ["身份怎么带走"],
      accounts: [],
      links: [],
      queries: ["城邦夜谈 4Seas 11月"],
      sources: ["bsky"],
    },
    20,
  );
  expect(model.sources.echo.getSnapshot().jobs.get(TALK)?.state).toBe("running");
  expect(calls.some(([c]) => c === "start")).toBe(true);
});

test("with a host that never answers, a pasted link is kept at once under the key this device works out", async () => {
  const device = start(echo, { me: RES, roles: [], residents: [COORD, HOST, RES], now: NOW, offline: true, hangHost: true });
  device.office("coordinator", [COORD]);
  plant(device);
  const model = device.model<EchoModel>("echo");

  // svc.echo is there and never answers: the paste does not wait for it.
  await model.addLink(TALK, "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ?ref_src=share");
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
            // The host keys this link another way; the mention stays where this device put it.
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

  await model.addLink(TALK, "https://bsky.app/profile/Ada.bsky.social/post/3kXyZ");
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

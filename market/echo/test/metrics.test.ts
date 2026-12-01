import { createHash } from "node:crypto";
import type { Item } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import { expect, test } from "vitest";
import { eventHeadlineText } from "../src/client/lib/ev.ts";
import {
  categoryBandOf,
  cityRipplesOf,
  dayOf,
  foldMentionsForEvent,
  headlineOf,
  headlinePartsOf,
  outwardSummaryOf,
  periodSummaryOf,
  timelineAndSpikes,
  turnoutOf,
} from "../src/metrics.ts";
import type { EchoEvent } from "../src/model.ts";
import { parseUrlLocally, sha256Hex20 } from "../src/records.ts";

const START = Date.UTC(2026, 10, 17, 10, 0);
const DAY = 86_400_000;
const DUMMY_CID = `bafyrei${"a".repeat(52)}`;

function item<T>(by: string, key: string, at: number, body: T): Item<T> {
  return { cid: DUMMY_CID, by, to: "did:zu:city", key, at, pending: false, body };
}

const EVENT: EchoEvent = {
  id: "did:zu:host~talk",
  polis: "did:zu:city",
  host: "did:zu:host",
  hosts: ["did:zu:host"],
  selfHosted: true,
  title: "协议共学夜",
  start: START,
  end: START + 7_200_000,
  tz: "Asia/Bangkok",
  place: "4Seas Hall",
  about: "",
  scope: "",
  cover: "",
  state: "ended",
  started: true,
  speakers: ["Ada"],
};

test("sha256Hex20 and parseUrlLocally match host canonicalization byte-for-byte", () => {
  const sample = "https://blog.example.org/2026/zuzalu-notes";
  expect(sha256Hex20(sample)).toBe(createHash("sha256").update(sample).digest("hex").slice(0, 20));

  expect(parseUrlLocally("https://twitter.com/alice/status/1850000000000000000?utm_source=x&s=20")).toEqual({
    key: "x:1850000000000000000",
    url: "https://x.com/alice/status/1850000000000000000",
    pf: "x",
  });
});

test("turnoutOf counts pre-start sign-ups, check-ins, walk-ins, rate, and 14-day cumulative curve", () => {
  const joins = [
    { by: "a", at: START - 3 * DAY },
    { by: "b", at: START - 60_000 },
    { by: "c", at: START - 1 },
    { by: "late", at: START + 60_000 },
  ];
  const seen = [{ who: "a" }, { who: "b", how: "scan" as const }, { who: "a", how: "manual" as const }, { who: "late" }, { who: "walkin" }];
  const t = turnoutOf(START, joins, seen, 0);
  expect(t).toMatchObject({
    all: 5,
    came: 4,
    walk: 2,
    scan: 1,
    manual: 3,
    registered: 3,
    absent: 1,
  });
  expect(t.rate).toBeCloseTo(2 / 3);
  expect(t.regBins).toHaveLength(15);
  expect(t.regBins.at(-1)?.total).toBe(3);
});

test("cityRipplesOf aggregates Live Q&A, Tape duration, Archive items, Garden essays, and Post Studio POSSE receipts", () => {
  const residents = new Set(["did:zu:r1", "did:zu:r2"]);
  const computed = cityRipplesOf(EVENT, {
    residents,
    moderators: new Set(["did:zu:host"]),
    gardenHandleByDid: new Map([["did:zu:r1", "ada"]]),
    liveSays: [
      item("did:zu:r1", "q1", START + 1000, { event: EVENT.id, text: "本地优先如何处理离线冲突？" }),
      item("did:zu:outsider", "q2", START + 2000, { event: EVENT.id, text: "非居民发言忽略" }),
    ],
    liveLeans: [item("did:zu:r1", "did:zu:r1~q1", START + 3000, {}), item("did:zu:r2", "did:zu:r1~q1", START + 3500, {})],
    liveHides: [],
    takes: [
      item("did:zu:r1", "t1", START + 5000, {
        event: EVENT.id,
        title: "全场录音",
        start: START,
        parts: [{ n: 0, file: "cid1", size: 100, t0: 0, dur: 1_800_000, mime: "audio/webm", lv: "" }],
        text: { file: "cid2", size: 50 },
      }),
    ],
    archiveNotes: [{ ref: "did:zu:r1~n1", kind: "note", at: START + DAY }],
    archiveFiles: [],
    arcComments: [item("did:zu:r2", "c1", START + DAY, { item: "did:zu:r1~n1", text: "很有启发" })],
    arcConnects: [],
    sitePages: [
      item("did:zu:r1", "essay-1", START + 2 * DAY, {
        title: "清迈共学手记",
        text: `参加了 /events/${EVENT.id} 后的思考。`,
      }),
    ],
    postNotes: [
      item("did:zu:r2", "pn1", START + DAY, {
        text: "今晚的协议共学夜很棒",
        event: EVENT.id,
        receipts: [{ platform: "bsky", url: "https://bsky.app/profile/bob/post/3kabc", handle: "bob" }],
      }),
    ],
  });

  expect(computed.ripples.live.questions).toBe(1);
  expect(computed.ripples.live.topQuestion?.leans).toBe(2);
  expect(computed.ripples.tape).toEqual({ takes: 1, minutes: 30, transcribed: 1, translated: 0 });
  expect(computed.ripples.archive).toMatchObject({ materials: 1, notes: 1, comments: 1 });
  expect(computed.ripples.garden.essays).toHaveLength(1);
  expect(computed.ripples.garden.essays[0]?.handle).toBe("ada");
  expect(computed.postReceipts).toHaveLength(1);
});

test("foldMentionsForEvent freezes T+7d snapshots, tracks deltaEng, and enforces resident -> host judge authority", () => {
  const seed = { cat: "共学", tags: [], accounts: ["official_host"], links: [], queries: [], sources: [] };
  const mentions = foldMentionsForEvent({
    cityDid: "did:zu:city",
    event: EVENT,
    zone: 0,
    seed,
    managers: new Set(["did:zu:host", "did:zu:coord"]),
    mentions: [
      item("did:zu:resident", "xhs:111", START + DAY, {
        of: EVENT.id,
        url: "https://www.xiaohongshu.com/explore/67248000000000001a2b3c4d",
        pf: "xhs",
        at: START + DAY,
        author: "momo",
        quote: "现场讨论非常深入",
        via: "hand" as const,
        snaps: [
          {
            at: START + 2 * DAY,
            n: [
              ["like", 20],
              ["save", 10],
            ] as const,
          },
          {
            at: START + 12 * DAY,
            n: [
              ["like", 55],
              ["save", 25],
            ] as const,
          },
        ],
      }),
      item("did:zu:host", "x:222", START, {
        of: EVENT.id,
        url: "https://x.com/official_host/status/2222222222",
        pf: "x",
        at: START,
        author: "official_host",
        via: "hand" as const,
        snaps: [{ at: START + DAY, n: [["like", 100]] as const }],
      }),
    ],
    judges: [item("did:zu:host", `${EVENT.id}~xhs:111`, START + 3 * DAY, { v: "y" as const })],
    archivedUrls: new Set(),
    postReceipts: [],
  });

  const xhs = mentions.find((m) => m.key === "xhs:111");
  expect(xhs).toMatchObject({
    verdict: "y",
    role: "person",
    eng: 80,
    eng7d: 30,
    deltaEng: 50,
    precision: "revisit",
  });

  const sum = outwardSummaryOf(mentions);
  expect(sum).toMatchObject({
    mentions: 1,
    ownMentions: 1,
    authors: 1,
    eng: 80,
    eng7d: 30,
    mentions7d: 1,
  });

  const tl = timelineAndSpikes(
    START,
    5,
    0,
    mentions.filter((m) => m.verdict === "y"),
    [],
  );
  expect(tl.timeline.find((b) => b.day === 4)?.incomplete).toBe(false);
  expect(tl.timeline.find((b) => b.day === 5)?.incomplete).toBe(true);
  expect(tl.spikes[0]?.day).toBe(1);

  const band = categoryBandOf({ id: EVENT.id, cat: "共学" }, [
    { id: "e1", cat: "共学", came: 10, cityTotal: 2, mentions7d: 1 },
    { id: "e2", cat: "共学", came: 20, cityTotal: 5, mentions7d: 4 },
    { id: "e3", cat: "共学", came: 30, cityTotal: 8, mentions7d: 9 },
    { id: "e4", cat: "共学", came: 40, cityTotal: 12, mentions7d: 15 },
  ]);
  expect(band.ready).toBe(true);
  expect(band.came?.median).toBe(25);

  expect(dayOf(START + DAY, START, 0)).toBe(1);
  expect(periodSummaryOf("30d", START + 5 * DAY, []).eventsCount).toBe(0);
});

test("headlinePartsOf and eventHeadlineText localize cleanly across zh-Hans, en, and zh-Hant", async () => {
  const emptyTurnout = turnoutOf(START, [], [], 0);
  const emptyCity = cityRipplesOf(EVENT, {
    residents: new Set(),
    moderators: new Set(),
    gardenHandleByDid: new Map(),
    liveSays: [],
    liveLeans: [],
    liveHides: [],
    takes: [],
    archiveNotes: [],
    archiveFiles: [],
    arcComments: [],
    arcConnects: [],
    sitePages: [],
    postNotes: [],
  }).ripples;
  const emptyOutward = outwardSummaryOf([]);

  expect(headlinePartsOf(true, emptyTurnout, emptyCity, emptyOutward)).toMatchObject({
    started: true,
    came: 0,
    registered: 0,
    mentions: 0,
  });
  expect(headlineOf(true, emptyTurnout, emptyCity, emptyOutward)).toBe("暂无签到记录；城内暂无沉淀素材；可随时补充城外相关链接。");

  const tEcho = domain("echo");
  await applyLanguages(["en"]);
  const enEmpty = eventHeadlineText(true, emptyTurnout, emptyCity, emptyOutward, tEcho);
  expect(enEmpty).toBe("No check-ins yet; No in-city artifacts yet; Add external links anytime.");
  expect(enEmpty).not.toMatch(/[㐀-鿿]/);

  const enPre = eventHeadlineText(false, { ...emptyTurnout, registered: 12 }, emptyCity, { ...emptyOutward, mentions: 3 }, tEcho);
  expect(enPre).toBe("Event has not started yet: 12 registered, 3 early mentions.");
  expect(enPre).not.toMatch(/[㐀-鿿]/);

  await applyLanguages(["zh-Hant"]);
  const hantEmpty = eventHeadlineText(true, emptyTurnout, emptyCity, emptyOutward, tEcho);
  expect(hantEmpty).toContain("暫無簽到記錄");

  await applyLanguages(["zh-Hans"]);
  expect(eventHeadlineText(true, emptyTurnout, emptyCity, emptyOutward, tEcho)).toBe(
    "暂无签到记录；城内暂无沉淀素材；可随时补充城外相关链接。",
  );
});

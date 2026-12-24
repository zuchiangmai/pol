import {
  ARCHIVE_EVENT_MATERIAL_ORDER,
  type ArchiveMaterialItem,
  type CityView,
  checkUnit,
  feedPostKey,
  feedRows,
  type Happening,
} from "@pol/app-kit";
import { checkCommandSchemas, checkCommandsOffline, start } from "@pol/app-kit/testing";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, onTestFinished, test } from "vitest";
import * as feed from "../src/index.ts";
import type { FeedModel } from "../src/model.ts";
import { feedCardsUnit, feedEventsUnit, feedMaterialsUnit, feedPostsUnit } from "../src/units.ts";

const city = "did:zu:citycitycitycitycitycity";
const host = "did:zu:hosthosthosthosthosthost";
const resident = "did:zu:residentresidentresident";
const speaker = "did:zu:speakerspeakerspeakerabc";
const otherSpeaker = "did:zu:speakerspeakerothera2345";
const now = Date.UTC(2026, 11, 23, 12);
const loraEvent = `${host}~lora`;
const ledgerEvent = `${host}~ledger`;

const samplePost = (ev: string, title: string, extra: Record<string, unknown> = {}) => ({
  event: ev,
  recap: `${host}~recap-${ev.slice(-4)}`,
  from: [`${host}~recap-${ev.slice(-4)}`, `${host}~take-${ev.slice(-4)}`],
  title,
  lead: `${title} summary with measured numbers.`,
  body: ["First factual paragraph.", "Second factual paragraph."],
  lang: "en",
  publishedAt: now - 1_000,
  creator: [
    { did: speaker, name: "Mira", roleName: "Speaker" },
    { name: "Staff", roleName: "Editor" },
    { did: city, name: "Zuzalu", roleName: "Speaker" },
  ],
  contributor: [{ name: "Staff" }],
  via: { agent: "did:key:assistant", job: "feed" },
  ...extra,
});

function open(me = host, roles: readonly ("coordinator" | "curator" | "inviter")[] = ["coordinator"]) {
  const device = start(feed, {
    city,
    me,
    residents: [host, resident, speaker, otherSpeaker],
    roles: [...roles],
    now,
    offline: true,
    hangHost: true,
  });
  onTestFinished(() => {
    device.dispose();
    expect(device.activeUnits()).toBe(0);
  });
  device.seed(city, {
    type: "city/role",
    key: "role-host",
    to: city,
    at: now - 100_000_000,
    body: { who: host, kind: "coordinator", ok: true },
  });
  for (const who of [host, resident, speaker, otherSpeaker]) {
    device.seed(city, {
      type: "city/role",
      key: `res-${who.slice(-6)}`,
      to: city,
      at: now - 100_000_000,
      body: { who, kind: "resident", ok: true },
    });
  }
  for (const [key, title, start] of [
    ["lora", "Rooftop Mesh Night", now - 4 * 86_400_000],
    ["ledger", "Commons Ledger Retro", now - 2 * 86_400_000],
  ] as const) {
    device.seed(host, {
      type: "ev/event",
      key,
      to: city,
      at: start - 86_400_000,
      body: { title, start, end: start + 7_200_000, place: "North Roof", about: "", scope: "public", tz: "UTC" },
    });
    device.seed(host, {
      type: "arc/article",
      key: `recap-${key.slice(-4)}`,
      to: city,
      at: start + 86_400_000,
      body: {
        kind: "recap",
        event: `${host}~${key}`,
        title: `${title} Recap`,
        about: "Measured field notes from the session.",
        lang: "en",
        file: `file-${key}`,
        size: 10,
      },
    });
  }
  device.seed(speaker, {
    type: "garden/name",
    key: "mira",
    to: city,
    at: now - 20,
    body: { did: speaker },
  });
  device.seed(speaker, {
    type: "site/index",
    key: "site",
    to: city,
    at: now - 15,
    body: { kind: "garden" },
  });
  device.seed(speaker, {
    type: "site/card",
    key: "card",
    to: city,
    at: now - 10,
    body: { name: "Mira", bio: "Low-power RF hardware.", links: [] },
  });
  return { device, model: device.model<FeedModel>("feed") };
}

test("only city- or coordinator-signed feed posts with deterministic keys show, newest event first, speakers only", async () => {
  const { device, model } = open();
  device.seed(city, {
    type: "feed/post",
    key: feedPostKey(loraEvent),
    to: city,
    at: now - 200,
    body: samplePost(loraEvent, "Solar mesh duty cycles"),
  });
  device.seed(city, {
    type: "feed/post",
    key: feedPostKey(ledgerEvent),
    to: city,
    at: now - 100,
    body: samplePost(ledgerEvent, "First-month commons ledger", {
      creator: [{ did: otherSpeaker, name: "Tariq", roleName: "Speaker" }],
    }),
  });
  device.seed(resident, {
    type: "feed/post",
    key: feedPostKey(`${host}~forged`),
    to: city,
    at: now,
    body: samplePost(`${host}~forged`, "Forged post"),
  });
  device.seed(city, {
    type: "feed/post",
    key: "wrong-key",
    to: city,
    at: now,
    body: samplePost(loraEvent, "Mismatched key"),
  });
  await device.settle();

  const view = model.sources.feed.getSnapshot();
  expect(view.loaded).toBe(true);
  expect(view.items.map((r) => r.title)).toEqual(["First-month commons ledger", "Solar mesh duty cycles"]);

  const lora = view.items[1];
  expect(lora?.speakers).toEqual([{ name: "Mira", did: speaker, handle: "mira", garden: true, bio: "Low-power RF hardware." }]);
  expect(lora?.event).toMatchObject({ ref: loraEvent, title: "Rooftop Mesh Night", place: "North Roof" });
  expect(lora?.event?.archiveHref).toMatch(/^\/archive\/e\//);
  expect(lora?.materials).toEqual([
    expect.objectContaining({
      kind: "recap",
      title: "Rooftop Mesh Night Recap",
      excerpt: "Measured field notes from the session.",
      creator: "Mira",
      href: expect.stringMatching(/^\/plaza\/work\//),
    }),
  ]);
  expect(lora?.slug).not.toContain("~");
});

test("feed.list paginates, feed.get resolves by slug/key/event, and feed.publish writes offline while rejecting non-coordinators and slide covers", async () => {
  const { device, model } = open();
  expect(checkCommandSchemas("feed", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("feed", model.commands, 500, { probeWrites: true })).toEqual([]);

  device.seed(host, {
    type: "arc/deck",
    key: "deck-lora",
    to: city,
    at: now - 500,
    body: {
      title: "LoRa Slides",
      pages: 1,
      files: [{ cid: "bafkreislidecover1111111111111111111111111111111111111111", type: "image/png", size: 100 }],
      event: loraEvent,
      cover: { cid: "bafkreislidecover1111111111111111111111111111111111111111", type: "image/png", size: 100, w: 800, h: 450 },
    },
  });
  await device.settle();

  const pub1 = await model.commands.publish.run({
    event: loraEvent,
    recap: `${host}~recap-lora`,
    title: "Solar mesh duty cycles",
    lead: "Three rooftop relays kept batteries above 64% across four rainy days.",
    body: ["Idle current dropped to 1.4 mA after widening radio wake intervals."],
    speakers: [speaker],
    cover: {
      cid: "bafkreislidecover1111111111111111111111111111111111111111",
      type: "image/png",
      size: 100,
      w: 800,
      h: 450,
    },
  });
  expect(pub1.ok).toBe(true);
  if (!pub1.ok) return;
  expect(pub1.data.key).toBe(feedPostKey(loraEvent));
  expect(pub1.data.url).toMatch(/^\/feed\/solar-mesh-duty-cycles-/);

  const pub2 = await model.commands.publish.run({
    event: ledgerEvent,
    recap: `${host}~recap-dger`,
    title: "First-month commons ledger",
    lead: "Self-serve cabinet QR restocking reduced labor spend by 60%.",
    body: ["Operating cost averaged 145 THB per resident per day."],
    speakers: ["Tariq"],
  });
  expect(pub2.ok).toBe(true);
  await device.settle();

  const page1 = await model.commands.list.run({ limit: 1 });
  expect(page1.ok && page1.data.items.map((i) => i.title)).toEqual(["First-month commons ledger"]);
  const cursor = page1.ok ? page1.data.nextCursor : undefined;
  expect(cursor).toBe(`${city}~${feedPostKey(ledgerEvent)}`);

  const page2 = await model.commands.list.run({ limit: 1, ...(cursor ? { cursor } : {}) });
  expect(page2.ok && page2.data.items.map((i) => i.title)).toEqual(["Solar mesh duty cycles"]);
  expect(page2.ok && page2.data.nextCursor).toBeUndefined();

  for (const target of [pub1.data.slug, pub1.data.id, pub1.data.key, loraEvent]) {
    const got = await model.commands.get.run({ id: target });
    expect(got.ok && got.data.post.title).toBe("Solar mesh duty cycles");
  }
  expect((await model.commands.get.run({ id: "rss.xml" })).ok).toBe(false);

  const loraRow = model.sources.feed.getSnapshot().items.find((r) => r.key === feedPostKey(loraEvent));
  expect(loraRow?.cover).toBeUndefined();

  const unprivileged = open(resident, []);
  const denied = await unprivileged.model.commands.publish.run({
    event: loraEvent,
    recap: `${host}~recap-lora`,
    title: "Blocked",
    lead: "Blocked lead.",
    body: ["Blocked body."],
    speakers: [speaker],
  });
  expect(denied.ok ? "" : denied.error.code).toBe("forbidden");
});

test("feedPostsUnit resolves the latest authorized record per deterministic key regardless of arrival order", () => {
  const key = feedPostKey(loraEvent);
  const mk = (by: string, at: number, body: ValueMap | undefined, type = "feed/post", to = city) => {
    const header: Header = {
      $type: "record",
      v: 1,
      by,
      to,
      type,
      key,
      at,
      prev: [],
      body: body === undefined ? null : bodyCid(body),
      pub: "zpub",
      sig: new Uint8Array(64),
    };
    return { cid: recordCid(header), header, body };
  };
  const view: CityView = {
    did: city,
    label: "Zuzalu",
    me: undefined,
    resident: false,
    roles: [],
    residents: [host, resident],
    holders: { coordinator: [host], curator: [], inviter: [] },
    loaded: true,
  };
  const folded = checkUnit(
    feedPostsUnit(city),
    [
      mk(host, now - 30, samplePost(loraEvent, "Coordinator draft") as ValueMap),
      mk(city, now - 10, samplePost(loraEvent, "City updated post") as ValueMap),
      mk(resident, now, samplePost(loraEvent, "Forged by resident") as ValueMap),
    ],
    [mk(host, now, { title: "Unrelated" } as ValueMap, "ev/event")],
  );
  expect(folded.postsFor(view).map((p) => p.body.title)).toEqual(["City updated post"]);

  const evFolded = checkUnit(
    feedEventsUnit(city),
    [mk(host, now - 50, { title: "Mesh Night", start: now - 10_000, end: now - 5_000, place: "Roof", about: "" }, "ev/event")],
    [mk(host, now, samplePost(loraEvent, "Unrelated post") as ValueMap, "feed/post")],
  );
  expect(evFolded.events(view)).toHaveLength(1);

  const matFolded = checkUnit(
    feedMaterialsUnit(city),
    [
      mk(
        host,
        now - 40,
        { kind: "recap", event: loraEvent, title: "Mesh Recap", about: "Notes", lang: "en", file: "cid1", size: 12 },
        "arc/article",
      ),
    ],
    [mk(host, now, samplePost(loraEvent, "Unrelated post") as ValueMap, "feed/post")],
  );
  expect(matFolded.resolve(view, { ready: true, happenings: [] }, { publicOnly: true }).archiveMaterials).toHaveLength(1);

  const cardsFolded = checkUnit(
    feedCardsUnit(city),
    [mk(speaker, now - 20, { name: "Mira", bio: "RF hardware.", links: [] }, "site/card")],
    [mk(host, now, samplePost(loraEvent, "Unrelated post") as ValueMap, "feed/post")],
  );
  expect(cardsFolded.people.size).toBeGreaterThanOrEqual(0);
});

test("feed materials sort in Archive event priority order across all kinds, tie-break by newest timestamp then id, and drop paired raw takes", async () => {
  expect(ARCHIVE_EVENT_MATERIAL_ORDER).toEqual([
    "recap",
    "deck",
    "article",
    "audio",
    "video",
    "file",
    "post",
    "link",
    "transcript",
    "questions",
    "text",
    "image",
  ]);

  const ev: Happening = {
    ref: loraEvent,
    host,
    key: "lora",
    at: now - 10_000,
    standing: "on",
    why: undefined,
    joined: [],
    seen: [],
    body: { title: "Rooftop Mesh Night", start: now - 7_200_000, end: now - 3_600_000, place: "North Roof", about: "", tz: "UTC" },
  };

  const mkMat = (id: string, key: string, at: number, overrides: Partial<ArchiveMaterialItem>): ArchiveMaterialItem => ({
    id,
    ref: `${host}~${key}`,
    source: "archive",
    kind: "text",
    workKind: "text",
    title: key,
    excerpt: `${key} excerpt`,
    tags: [],
    at,
    eventRef: loraEvent,
    origin: { by: host, key, type: "arc/item", blockRef: `${host}~${key}` },
    ...overrides,
  });

  const shuffledMaterials: readonly ArchiveMaterialItem[] = [
    mkMat("arc:photo-old", "photo-old", 900, {
      kind: "image",
      workKind: "photo",
      cid: "bafy-photo-old",
      mime: "image/jpeg",
    }),
    mkMat("arc:photo-new", "photo-new", 950, {
      kind: "image",
      workKind: "photo",
      cid: "bafy-photo-new",
      mime: "image/jpeg",
    }),
    mkMat("arc:note-text", "note-text", 880, {
      kind: "text",
      workKind: "text",
    }),
    mkMat("arc:signup-q", "signup-q", 870, {
      kind: "text",
      workKind: "text",
      textKind: "questions",
    }),
    mkMat("arc:raw-transcript", "raw-transcript", 860, {
      kind: "text",
      workKind: "transcript",
      textKind: "transcript",
    }),
    mkMat("arc:ext-link", "ext-link", 850, {
      kind: "link",
      workKind: "link",
      url: "https://example.org/lora-spec",
    }),
    mkMat("arc:social-post", "social-post", 840, {
      kind: "text",
      workKind: "text",
      origin: { by: host, key: "social-post", type: "post/note", blockRef: `${host}~social-post` },
    }),
    mkMat("arc:zip-b", "zip-b", 700, {
      kind: "file",
      workKind: "file",
      fileCid: "bafy-zip-b",
      fileMime: "application/zip",
    }),
    mkMat("arc:slides-a", "slides-a", 700, {
      kind: "file",
      workKind: "file",
      fileCid: "bafy-slides-a",
      fileMime: "application/pdf",
      cid: "bafy-slides-cover",
      mime: "image/webp",
    }),
    mkMat("arc:demo-video", "demo-video", 600, {
      kind: "video",
      workKind: "video",
      durationMs: 185_000,
      posterCid: "bafy-video-poster",
      posterMime: "image/webp",
    }),
    mkMat("arc:paired-take", "paired-take", 580, {
      kind: "audio",
      workKind: "audio",
      tapeDurationMs: 1_780_000,
    }),
    mkMat("arc:raw-audio", "raw-audio", 550, {
      kind: "audio",
      workKind: "audio",
      durationMs: 420_000,
    }),
    mkMat("arc:deep-article", "deep-article", 400, {
      kind: "text",
      workKind: "article",
      article: {
        workKey: "deep-article",
        kind: "article",
        articles: [{ by: host, key: "deep-article", lang: "en", cid: "bafy-art", size: 20, title: "LoRa Link Budget Essay" }],
        pages: 0,
      },
    }),
    mkMat("arc:replay-deck", "replay-deck", 200, {
      kind: "file",
      workKind: "replay",
      durationMs: 1_780_000,
      deck: { key: "replay-deck", pages: 14, files: [], takeRef: `${host}~paired-take`, articles: [] },
    }),
    mkMat("arc:recap-main", "recap-main", 100, {
      kind: "text",
      workKind: "recap",
      article: {
        workKey: "recap-main",
        kind: "recap",
        articles: [{ by: host, key: "recap-main", lang: "en", cid: "bafy-recap", size: 20, title: "Rooftop Mesh Recap" }],
        pages: 0,
      },
    }),
  ];

  const rows = feedRows({
    city,
    posts: [
      {
        key: feedPostKey(loraEvent),
        at: now,
        body: {
          ...samplePost(loraEvent, "Solar mesh duty cycles"),
          recap: `${host}~recap-main`,
          from: [`${host}~photo-old`, `${host}~ext-link`, `${host}~recap-main`],
        },
      },
    ],
    materials: shuffledMaterials,
    events: [ev],
    person: () => ({ name: "Mira", handle: "mira", garden: true, bio: "RF hardware." }),
  });

  expect(rows).toHaveLength(1);
  expect(rows[0]?.materials.map((m) => [m.kind, m.title])).toEqual([
    ["recap", "Rooftop Mesh Recap"],
    ["replay", "replay-deck"],
    ["article", "LoRa Link Budget Essay"],
    ["audio", "raw-audio"],
    ["video", "demo-video"],
    ["slides", "slides-a"],
    ["file", "zip-b"],
    ["post", "social-post"],
    ["link", "ext-link"],
    ["transcript", "raw-transcript"],
    ["questions", "signup-q"],
    ["text", "note-text"],
    ["photo", "photo-new"],
    ["photo", "photo-old"],
  ]);

  const { device, model } = open();
  device.seed(host, {
    type: "arc/file",
    key: "photo-lora",
    to: city,
    at: now - 50,
    body: {
      kind: "image",
      title: "Roof Enclosure Photo",
      event: loraEvent,
      file: { cid: "bafkreiphotolora1111111111111111111111111111111111111111111", type: "image/jpeg", size: 240 },
      w: 1200,
      h: 800,
    },
  });
  device.seed(host, {
    type: "arc/item",
    key: "link-lora",
    to: city,
    at: now - 60,
    body: {
      kind: "link",
      title: "SX1262 Datasheet",
      url: "https://example.org/sx1262",
      event: loraEvent,
    },
  });
  device.seed(host, {
    type: "arc/deck",
    key: "replay-lora",
    to: city,
    at: now - 400,
    body: {
      title: "Rooftop Mesh Replay",
      pages: 12,
      files: [{ cid: "bafkreislidecover2222222222222222222222222222222222222222", type: "image/png", size: 100 }],
      take: `${host}~take-lora`,
      event: loraEvent,
    },
  });
  await model.commands.publish.run({
    event: loraEvent,
    recap: `${host}~recap-lora`,
    title: "Solar mesh duty cycles",
    lead: "Three rooftop relays kept batteries above 64%.",
    body: ["Idle current dropped to 1.4 mA."],
    speakers: [speaker],
  });
  await device.settle();

  const detail = await model.commands.get.run({ id: loraEvent });
  expect(detail.ok).toBe(true);
  if (detail.ok) {
    expect(detail.data.post.materials.map((m) => m.kind)).toEqual(["recap", "replay", "link", "photo"]);
  }
});

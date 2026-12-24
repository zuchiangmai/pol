// @vitest-environment happy-dom

import { cell, type FeedRow } from "@pol/app-kit";
import { applyLanguages, domain } from "@pol/locale/words";
import { hookOf, standardKit } from "@pol/ui/testing";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, test } from "vitest";
import type { FeedView } from "../src/model.ts";

const { FeedPage } = await import("../src/client/page.tsx");
const { feedStore } = await import("../src/client/store.ts");

afterEach(() => {
  document.body.replaceChildren();
});

const DAY1 = Date.UTC(2026, 11, 23, 18, 50);
const DAY2 = Date.UTC(2026, 11, 22, 20, 40);

const ITEMS: readonly FeedRow[] = [
  {
    id: "did:zu:city~k1",
    key: "k1",
    slug: "rooftop-lora-power-k1",
    at: DAY1,
    when: DAY1,
    tz: "UTC",
    title: "Sleep-cycle power budgeting for rooftop LoRa nodes",
    lead: "Three rooftop weather relays run on 2-watt solar panels, staying above 64% charge through four rainy days.",
    body: [
      "Each rooftop relay runs off a 2-watt solar panel and a single LiFePO4 cell.",
      "Stretching preamble listening to 120 seconds reduced sleep draw to 1.4 mA.",
    ],
    lang: "en",
    cover: { cid: "cid-photo-1", type: "image/jpeg", w: 800, h: 450 },
    event: {
      ref: "did:zu:host~lora",
      title: "21-Day Rooftop Solar LoRa Relay Postmortem",
      start: DAY1,
      end: DAY1 + 3_600_000,
      tz: "UTC",
      place: "Maker Longtable",
      archiveHref: "/archive/e/21-day-rooftop-lora-a1b2",
    },
    speakers: [
      {
        name: "Sara Lin",
        did: "did:zu:sara",
        handle: "sara",
        garden: true,
        bio: "Off-grid environmental sensing and low-power RF hardware.",
      },
    ],
    materials: [
      {
        ref: "did:zu:host~recap1",
        kind: "recap",
        title: "Sleep-cycle power budgeting for rooftop LoRa nodes",
        excerpt: "Stretching preamble wake intervals to 120s cut sleep draw to 1.4 mA across 96h rain.",
        creator: "Sara Lin",
        href: "/plaza/work/sleep-cycle-power-r1",
      },
      {
        ref: "did:zu:host~replay1",
        kind: "replay",
        title: "21-Day Rooftop Solar LoRa Relay Postmortem",
        durationMs: 1_780_000,
        creator: "Sara Lin",
        href: "/archive/b/rooftop-replay-v1",
      },
      {
        ref: "did:zu:host~video1",
        kind: "video",
        title: "Rain Gauge Bench Clip",
        durationMs: 95_000,
        creator: "Sara Lin",
        href: "/archive/b/rain-gauge-vid1",
      },
      {
        ref: "did:zu:host~slides1",
        kind: "slides",
        title: "rooftop-lora-sleep-budget.pdf",
        cover: { cid: "cid-slide-cover", mime: "image/webp" },
        creator: "Sara Lin",
        href: "/archive/b/rooftop-slides-s1",
      },
      {
        ref: "did:zu:host~file1",
        kind: "file",
        title: "rain-shield-cad-firmware.zip",
        creator: "Sara Lin",
        href: "/archive/b/rain-shield-f1",
      },
      {
        ref: "did:zu:host~photo1",
        kind: "photo",
        title: "North Roof Relay Enclosure",
        cover: { cid: "cid-photo-1", mime: "image/jpeg" },
        creator: "Sara Lin",
        href: "/archive/b/north-roof-p1",
      },
    ],
    editions: [{ lang: "en", slug: "rooftop-lora-power-k1" }],
  },
  {
    id: "did:zu:city~k2",
    key: "k2",
    slug: "commons-monthly-ledger-k2",
    at: DAY2,
    when: DAY2,
    tz: "UTC",
    title: "First-month commons ledger and self-serve restocking",
    lead: "Replacing a staffed front desk with QR self-restocking cut labor costs by three-fifths.",
    body: ["Shared operating costs averaged 145 THB per resident per day."],
    lang: "en",
    event: {
      ref: "did:zu:host~commons",
      title: "Commons Monthly Retro",
      start: DAY2,
      end: DAY2 + 3_600_000,
      tz: "UTC",
      place: "Main Courtyard",
      archiveHref: "/archive/e/commons-monthly-retro-c2d3",
    },
    speakers: [
      {
        name: "Maya",
        did: "did:zu:maya",
        garden: false,
        bio: "",
      },
    ],
    materials: [
      {
        ref: "did:zu:host~recap2",
        kind: "recap",
        title: "First-month commons ledger and self-serve restocking",
        excerpt: "QR-logged cabinet restocking brought daily spend to 145 THB.",
        creator: "Maya",
        href: "/plaza/work/commons-ledger-r2",
      },
    ],
    editions: [{ lang: "en", slug: "commons-monthly-ledger-k2" }],
  },
];

function draw(sub: string, items: readonly FeedRow[] = ITEMS) {
  const source = cell<FeedView>({ loaded: true, city: { id: "did:zu:city", name: "ZuChiangMai" }, items });
  const store = feedStore().create();
  const box = document.createElement("div");
  document.body.append(box);
  const root = createRoot(box);
  const props = {
    ...standardKit(),
    useFile: (cid: string) => (cid ? "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" : undefined),
    sub,
    useFeed: hookOf(source),
    useStore: hookOf(store),
    actions: store.actions,
    t: domain("feed"),
  };
  act(() => root.render(<FeedPage {...props} />));
  return { box, root };
}

test("timeline groups by day, links active-Garden speaker to /@handle and non-Garden speaker to /archive/e/, with zero edit/filter/share-card controls", async () => {
  await applyLanguages(["en"]);
  const { box } = draw("");
  const dayHeads = [...box.querySelectorAll(".fd-day-head")].map((el) => el.textContent);
  expect(dayHeads).toEqual(["Wednesday, Dec 23", "Tuesday, Dec 22"]);

  const speakerLinks = [...box.querySelectorAll("a.fd-speaker")].map((el) => ({
    text: el.textContent,
    href: el.getAttribute("href"),
  }));
  expect(speakerLinks).toEqual([
    { text: "Sara Lin", href: "/@sara" },
    { text: "Maya", href: "/archive/e/commons-monthly-retro-c2d3" },
  ]);

  expect(box.textContent).not.toContain("Edit");
  expect(box.textContent).not.toContain("Share Card");
  expect(box.textContent).not.toContain("Draft");
});

test("detail view renders single h1, Materials cards with creator-only footer, Personal Site vs Event Archive origin cards, and localized zh-Hans labels", async () => {
  await applyLanguages(["zh-Hans"]);
  const first = draw("/rooftop-lora-power-k1");
  expect(first.box.querySelectorAll("h1")).toHaveLength(1);
  expect(first.box.querySelector(".fd-meta-time")?.textContent).toBe("2026-12-23 18:50");
  expect(first.box.querySelector(".fd-label")?.textContent).toBe("资料");
  expect(first.box.querySelector(".fd-act")?.textContent).toBe("复制链接");
  expect(first.box.querySelector(".fd-play")?.textContent).toBe("▶ 29:40");

  const cardKinds = [...first.box.querySelectorAll(".fd-card-kind")].map((el) => el.textContent?.trim());
  expect(cardKinds).toEqual(["回顾稿", "回放", "视频", "课件", "文件", "图片"]);

  const cardFoots = [...first.box.querySelectorAll(".fd-card-foot")].map((el) => el.textContent?.trim());
  expect(cardFoots).toEqual(["Sara Lin→", "Sara Lin→", "Sara Lin→", "Sara Lin→", "Sara Lin→", "Sara Lin→"]);
  expect(first.box.querySelectorAll(".fd-cards > .fd-card")).toHaveLength(6);

  const origin1 = first.box.querySelector("a.fd-origin");
  expect(origin1?.getAttribute("href")).toBe("/@sara");
  expect(origin1?.querySelector(".fd-origin-act")?.textContent).toBe("个人网站 ↗");
  expect(first.box.querySelector(".fd-neighbor-older .fd-neighbor-dir")?.textContent).toBe("下一条快讯 →");

  const second = draw("/commons-monthly-ledger-k2");
  const origin2 = second.box.querySelector("a.fd-origin");
  expect(origin2?.getAttribute("href")).toBe("/archive/e/commons-monthly-retro-c2d3");
  expect(origin2?.querySelector(".fd-origin-act")?.textContent).toBe("活动归档 ↗");
  expect(second.box.querySelector(".fd-neighbor .fd-neighbor-dir")?.textContent).toBe("← 上一条快讯");

  await applyLanguages(["en"]);
});

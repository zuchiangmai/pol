// Canonical fixture data for 广场's screen snapshot tests (`screens.test.tsx`).

import type { PlazaCity, PlazaEvent, ShowcaseEvent, ShowcasePhoto, ShowcaseResident } from "../../src/model.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Wednesday 18 November 2026, noon UTC. */
export const NOW = Date.UTC(2026, 10, 18, 12, 0);

export const CITY: PlazaCity = {
  id: "did:zu:city",
  name: "ZuChiangMai",
  count: 59,
  eventsTotal: 58,
  worksTotal: 142,
};

const ev = (key: string, title: string, start: number, more: Partial<PlazaEvent> = {}): PlazaEvent => ({
  id: `did:zu:host~${key}`,
  title,
  start,
  end: start + 2 * HOUR,
  tz: "Asia/Bangkok",
  place: "",
  state: "",
  seriesKey: `title:${title.toLowerCase()}`,
  href: `/events/did:zu:host~${key}`,
  ...more,
});

const pic = (id: string, cid: string): ShowcasePhoto => ({
  id: `did:zu:res~${id}`,
  cid,
  mime: "image/webp",
  url: "",
  w: 1200,
  h: 800,
});

export const COMING: readonly PlazaEvent[] = [
  ev("now", "Nimman 共读夜", NOW - HOUR, { place: "一楼图书室" }),
  ev("tmr", "AI 行业治理研讨", NOW + DAY - 2 * HOUR, { tz: "UTC", place: "4Seas 大厅" }),
  ev("next", "周四尼曼慢跑", NOW + 7 * DAY, { place: "4Seas 入口" }),
  ev("far", "下月峰会", NOW + 30 * DAY, { place: "清迈" }),
];

export const EVENTS: readonly ShowcaseEvent[] = [
  {
    ...ev("sandbox", "Nimman Innovation Sandbox 联合启动", NOW - DAY, { place: "4Seas 一楼大厅", state: "ended" }),
    photos: [pic("p1", "bafkreilaunch"), pic("p2", "bafkreicube"), pic("p3", "bafkreicrowd")],
    realPhotos: 3,
    count: 16,
    people: 47,
    pinned: true,
    pinOrder: 1,
    explicit: "shown",
    shown: true,
  },
  {
    ...ev("now", "Nimman 共读夜", NOW - HOUR, { place: "一楼图书室" }),
    photos: [pic("p4", "bafkreinow")],
    realPhotos: 1,
    count: 4,
    people: 18,
    pinned: false,
    pinOrder: 0,
    explicit: "auto",
    shown: true,
  },
  {
    ...ev("opening", "ETHChiangmai 开幕主旨", NOW - 2 * DAY, { place: "4Seas 大厅", state: "ended" }),
    photos: [pic("p5", "bafkreivitalik"), pic("p6", "bafkreistage")],
    realPhotos: 2,
    count: 8,
    people: 52,
    pinned: false,
    pinOrder: 0,
    explicit: "auto",
    shown: true,
  },
  {
    ...ev("market", "Nomad Market 创客市集", NOW - 4 * DAY, { place: "4Seas Nimman", state: "ended" }),
    photos: [pic("p7", "bafkreimarket")],
    realPhotos: 1,
    count: 3,
    people: 34,
    pinned: false,
    pinOrder: 0,
    explicit: "auto",
    shown: true,
  },
  {
    ...ev("off", "测试活动", NOW - 6 * DAY, { tz: "UTC", place: "广场" }),
    photos: [pic("p8", "bafkreioff")],
    realPhotos: 0,
    count: 1,
    people: 2,
    pinned: false,
    pinOrder: 0,
    explicit: "hidden",
    shown: false,
  },
];

export const RESIDENTS: readonly ShowcaseResident[] = [
  { did: "did:zu:andy", name: "Andy", role: "复旦大学历史地理博士", href: "/@andy", at: NOW - DAY },
  { did: "did:zu:taliya", name: "Taliya Weinstein", role: "AI 与生物医学工程师", href: "/@taliya", at: NOW - 2 * DAY },
  { did: "did:zu:naitong", name: "Naitong Zhang", role: "独立经济与艺术研究", href: "/@naitongzhang", at: NOW - 3 * DAY },
  { did: "did:zu:gary", name: "Gary Yong", role: "电影导演与视觉艺术", href: "/@gary", at: NOW - 4 * DAY },
];

export const fileUrl = (cid: string): string => `blob:${cid}`;

export const WIDE = 1040;
export const PHONE = 390;

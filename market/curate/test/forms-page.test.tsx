// @vitest-environment happy-dom

import { type EventFeedbackSummary, type FoldedFormEntry, formDefKey, recordCodeMap, recordSlug } from "@pol/app-kit";
import { readSafeFrom } from "@pol/contract/routes";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { CurateFormsSnap } from "../src/model.ts";
import { type Drawn, draw, type Setting } from "./face.tsx";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 15)));
};

const setText = (el: HTMLTextAreaElement | HTMLInputElement, value: string): void => {
  const proto = Object.getPrototypeOf(el) as { value?: PropertyDescriptor };
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
};

const at = (section: string, item?: string): string => (item ? `${data.CITY}/${section}/${item}` : `${data.CITY}/${section}`);

async function open(sub: string, over: Partial<Setting> & { forms?: CurateFormsSnap } = {}): Promise<Drawn> {
  drawn = await draw(sub, {
    me: data.ME,
    events: data.EVENTS,
    city: data.CITY_OF,
    office: "curator",
    names: data.NAMES,
    handles: { [data.ANN]: "anna", [data.BEN]: "ben" },
    now: data.AT,
    ...over,
  });
  await settle();
  return drawn;
}

const APP_1: FoldedFormEntry = {
  id: `${data.GUEST}~app1`,
  by: data.GUEST,
  key: "app1",
  at: data.AT - 3_600_000,
  form: formDefKey("host-apply", data.CITY),
  target: data.CITY,
  scope: "host-apply",
  answers: {
    name: "林小远",
    contact: { channel: "WhatsApp", value: "+66819998888" },
    background: "带过 6 场社区漫步",
    topic: "清迈自然声音共学",
    link: "https://example.org/walk",
  },
  pending: false,
  status: "wait",
  note: "",
  reviewBy: "",
  reviewAt: 0,
  reviewRec: "",
};

const APP_2: FoldedFormEntry = {
  id: `${data.ANN}~app2`,
  by: data.ANN,
  key: "app2",
  at: data.AT - 7_200_000,
  form: formDefKey("host-apply", data.CITY),
  target: data.CITY,
  scope: "host-apply",
  answers: {
    name: "安娜",
    contact: { channel: "Telegram", value: "@anna_cm" },
    background: "每周固定读书会",
    topic: "深夜建筑史围炉",
  },
  pending: false,
  status: "ok",
  note: "已通过 Telegram 确认时间",
  reviewBy: data.ME,
  reviewAt: data.AT - 1_800_000,
  reviewRec: "rev-2",
};

const FEEDBACK_SUMMARY: EventFeedbackSummary = {
  target: data.MARKET.id,
  count: 2,
  pendingCount: 1,
  averages: { overall: 4.5, communication: 5, support: 4 },
  entries: [
    {
      id: `${data.GUEST}~event-feedback:${data.MARKET.id}`,
      by: data.GUEST,
      key: `event-feedback:${data.MARKET.id}`,
      at: data.AT - 1_200_000,
      form: formDefKey("event-feedback", data.MARKET.id),
      target: data.MARKET.id,
      scope: "event-feedback",
      answers: {
        overall: 5,
        communication: 5,
        support: 4,
        highlights: "1. 摊位布置很有温度\n2. 现场交流氛围极佳",
        issues: "音响线可以再长一点",
      },
      pending: true,
      status: "wait",
      note: "",
      reviewBy: "",
      reviewAt: 0,
      reviewRec: "",
    },
    {
      id: `${data.BEN}~event-feedback:${data.MARKET.id}`,
      by: data.BEN,
      key: `event-feedback:${data.MARKET.id}`,
      at: data.AT - 2_400_000,
      form: formDefKey("event-feedback", data.MARKET.id),
      target: data.MARKET.id,
      scope: "event-feedback",
      answers: { overall: 4, communication: 5, support: 4, highlights: "认识了很多朋友" },
      pending: false,
      status: "wait",
      note: "",
      reviewBy: "",
      reviewAt: 0,
      reviewRec: "",
    },
  ],
};

test("curate drawer shows signup count, inline feedback actions, and dual-mode QR sheet while hiding feedback on archived, rejected, or trashed events", async () => {
  const copied: string[] = [];
  const savedQr: [string, string, string][] = [];
  const marketSlug = recordSlug(data.MARKET.id, data.MARKET.title, recordCodeMap(data.EVENTS.map((e) => e.id)));

  const { box, said } = await open(at("calendar", data.MARKET.id), {
    forms: { loaded: true, online: true, defs: new Map(), feedback: [FEEDBACK_SUMMARY], applications: [] },
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      saveQrImage: async (title, label, url) => {
        savedQr.push([title, label, url]);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
  });

  const drawerText = box.querySelector(".cu-drawer")?.textContent ?? "";
  expect(drawerText).toContain("2 人报名");
  expect(drawerText).toContain("★ 4.5（2 条反馈）");

  const detailLink = box.querySelector<HTMLAnchorElement>(".cu-ev-fb-more");
  expect(detailLink?.getAttribute("href")).toBe(`/curate/feedback/${marketSlug}`);

  const formLink = [...box.querySelectorAll<HTMLAnchorElement>(".cu-ev-fb a")].find((a) => a.textContent?.trim() === "打开表单");
  expect(formLink).toBeDefined();
  const formHref = formLink?.getAttribute("href") ?? "";
  expect(formHref.slice(0, formHref.indexOf("?"))).toBe(`/events/${marketSlug}/feedback`);
  expect(readSafeFrom(formHref.slice(formHref.indexOf("?")), "/events")).toBe(`/curate/calendar/${marketSlug}`);

  const copyFbBtn = [...box.querySelectorAll<HTMLButtonElement>(".cu-ev-fb button")].find((b) => b.textContent?.trim() === "复制链接");
  await act(async () => copyFbBtn?.click());
  await settle();
  expect(copied).toEqual([`https://city.example/events/${marketSlug}/feedback`]);
  expect(said).toContain("已复制");

  const qrBtn = [...box.querySelectorAll<HTMLButtonElement>(".cu-ev-fb button")].find((b) => b.textContent?.trim() === "二维码");
  await act(async () => qrBtn?.click());
  await settle();
  const qrSheet = document.querySelector<HTMLElement>(".ui-sheet.cu-qr-sheet");
  expect(qrSheet).not.toBeNull();
  expect(qrSheet?.querySelector('svg[aria-label="QR"]')).not.toBeNull();
  expect(qrSheet?.textContent).toContain(`city.example/events/${marketSlug}/feedback`);

  const saveBtn = [...(qrSheet?.querySelectorAll<HTMLButtonElement>("button") ?? [])].find((b) => b.textContent?.trim() === "保存图片");
  await act(async () => saveBtn?.click());
  await settle();
  expect(savedQr).toEqual([["市集", "反馈码", `https://city.example/events/${marketSlug}/feedback`]]);

  const evModeTab = [...(qrSheet?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? [])].find(
    (b) => b.textContent?.trim() === "活动码",
  );
  await act(async () => evModeTab?.click());
  await settle();
  expect(document.querySelector(".ui-sheet.cu-qr-sheet")?.textContent).toContain(`city.example/events/${marketSlug}`);

  const pendingWithVetting = data.ev("did:zu:ext_host", "新来茶席", data.AT + 86_400_000, {
    review: "wait",
    everListed: false,
  });
  const extApp: FoldedFormEntry = {
    ...APP_1,
    id: "did:zu:ext_host~app-ext",
    by: "did:zu:ext_host",
    key: "app-ext",
    ref: pendingWithVetting.id,
  };
  const drawnWithVetting = await open(at("inbox", pendingWithVetting.id), {
    events: [pendingWithVetting],
    forms: { loaded: true, online: true, defs: new Map(), feedback: [], applications: [], vetting: [extApp] },
    actions: {
      pass: async () => true,
      reviewApplication: async () => true,
    },
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
  });
  expect(drawnWithVetting.box.querySelector(".cu-inbox")?.textContent).toContain("新发起人");
  const vettingText = drawnWithVetting.box.querySelector(".cu-drawer")?.textContent ?? "";
  expect(vettingText).toContain("发起人信息");
  expect(vettingText).toContain("林小远");
  expect(vettingText).toContain("WhatsApp · +66819998888");

  const copyContactBtn = [...drawnWithVetting.box.querySelectorAll(".cu-vetting button")].find((b) => b.textContent?.includes("复制"));
  await act(async () => (copyContactBtn as HTMLButtonElement).click());
  expect(copied).toContain("+66819998888");

  const inlineNote = drawnWithVetting.box.querySelector('.cu-vetting textarea[data-note="1"]') as HTMLTextAreaElement;
  await act(async () => setText(inlineNote, "已加 WhatsApp 确认场地"));
  const approveEvBtn = [...drawnWithVetting.box.querySelectorAll(".cu-drawer .cu-actions button")].find(
    (b) => b.textContent?.trim() === "通过",
  );
  await act(async () => (approveEvBtn as HTMLButtonElement).click());
  await settle();
  expect(drawnWithVetting.asked).toContainEqual(["pass", ["新来茶席"], "已加 WhatsApp 确认场地"]);

  const archived = await open(at("calendar", data.ARCHIVED.id));
  expect(archived.box.querySelector(".cu-ev-fb")).toBeNull();
  expect([...archived.box.querySelectorAll(".cu-dbar button")].find((b) => b.textContent?.includes("二维码"))).toBeUndefined();

  const rejected = await open(at("returned", data.JOG.id));
  expect(rejected.box.querySelector(".cu-ev-fb")).toBeNull();
});

test("发起人 view exposes form link, QR sheet, open/close switch, and application review actions", async () => {
  const copied: string[] = [];
  const forms: CurateFormsSnap = {
    loaded: true,
    online: true,
    defs: new Map(),
    feedback: [],
    applications: [APP_1, APP_2],
    vetting: [APP_1, APP_2],
  };
  const { box, asked, said } = await open(at("hosts", APP_1.id), {
    forms,
    actions: { reviewApplication: async () => true, setFormOpen: async () => true },
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
  });

  const text = box.textContent ?? "";
  expect(text).toContain("发起人");
  expect(text).toContain("林小远");
  expect(text).toContain("开放申请");

  const applyFormLink = [...box.querySelectorAll<HTMLAnchorElement>(".cu-head a")].find((a) => a.textContent?.trim() === "申请表");
  expect(applyFormLink?.getAttribute("href")).toContain("/events/host-apply?from=");

  const copyBtn = [...box.querySelectorAll<HTMLButtonElement>(".cu-head button")].find((b) => b.textContent?.includes("复制链接"));
  await act(async () => copyBtn?.click());
  expect(copied).toEqual(["https://city.example/events/host-apply"]);
  expect(said).toContain("已复制");

  const qrBtn = [...box.querySelectorAll<HTMLButtonElement>(".cu-head button")].find((b) => b.textContent?.includes("二维码"));
  await act(async () => qrBtn?.click());
  await settle();
  expect(document.querySelector(".ui-sheet.cu-qr-sheet")?.textContent).toContain("city.example/events/host-apply");
  await act(async () => document.querySelector<HTMLButtonElement>(".ui-sheet-close")?.click());
  await settle();

  const openSwitch = box.querySelector<HTMLButtonElement>('.cu-policy [role="switch"]');
  expect(openSwitch?.getAttribute("aria-checked")).toBe("true");
  await act(async () => openSwitch?.click());
  await settle();
  expect(asked).toContainEqual(["setFormOpen", "申请发起活动", false]);

  const noteArea = box.querySelector('textarea[data-note="1"]') as HTMLTextAreaElement;
  await act(async () => setText(noteArea, "WhatsApp 已语音沟通，确认时间"));
  const okBtn = [...box.querySelectorAll(".cu-actions button")].find((b) => b.textContent?.trim() === "通过");
  await act(async () => (okBtn as HTMLButtonElement).click());
  await settle();
  expect(asked).toContainEqual(["reviewApplication", APP_1.id, "ok", "WhatsApp 已语音沟通，确认时间"]);

  const approvedDrawer = await open(at("applications", APP_2.id), {
    forms,
    actions: { reviewApplication: async () => true },
  });
  const approvedNote = approvedDrawer.box.querySelector('textarea[data-note="1"]') as HTMLTextAreaElement;
  await act(async () => setText(approvedNote, "更新沟通记录"));
  const saveBtn = [...approvedDrawer.box.querySelectorAll(".cu-actions button")].find((b) => b.textContent?.trim() === "保存");
  await act(async () => (saveBtn as HTMLButtonElement).click());
  await settle();
  expect(approvedDrawer.asked).toContainEqual(["reviewApplication", APP_2.id, "ok", "更新沟通记录"]);

  const shutCity = hookOf<CityNow>({
    did: data.CITY,
    name: data.CITY_NAME,
    loaded: true,
    resident: true,
    roles: ["curator"],
    closed: data.AT,
  });
  const closedView = await open(at("hosts", APP_1.id), { forms, useCity: shutCity });
  expect(closedView.box.querySelectorAll(".cu-drawer .cu-actions button")).toHaveLength(0);
  expect(closedView.box.textContent).toContain("这座城已关闭");
});

test("反馈 view lists all active events concisely, filters by 有反馈 / 无反馈, toggles form open, and opens floating comment sheet with paging", async () => {
  const copied: string[] = [];
  const forms: CurateFormsSnap = {
    loaded: true,
    online: true,
    defs: new Map(),
    feedback: [FEEDBACK_SUMMARY],
    applications: [],
  };
  const { box, asked } = await open(at("feedback", data.MARKET.id), {
    forms,
    actions: { setFormOpen: async () => true },
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
  });

  const chipTexts = [...box.querySelectorAll(".cu-chip")].map((c) => c.textContent ?? "");
  expect(chipTexts).toEqual(["全部10", "有反馈1", "无反馈9"]);

  const rowTitles = [...box.querySelectorAll(".cu-listcol .cu-rows b")].map((b) => b.textContent ?? "");
  expect(rowTitles).toContain("市集");
  expect(rowTitles).toContain("讲座");
  expect(rowTitles).not.toContain("旧版活动");
  expect(rowTitles).not.toContain("晨跑");

  const noneChip = [...box.querySelectorAll<HTMLButtonElement>(".cu-chip")].find((c) => c.textContent?.startsWith("无反馈"));
  await act(async () => noneChip?.click());
  await settle();
  expect([...box.querySelectorAll(".cu-listcol .cu-rows b")].map((b) => b.textContent)).not.toContain("市集");

  const allChip = [...box.querySelectorAll<HTMLButtonElement>(".cu-chip")].find((c) => c.textContent?.startsWith("全部"));
  await act(async () => allChip?.click());
  await settle();

  const drawer = box.querySelector(".cu-drawer");
  expect(drawer?.textContent).toContain("市集");
  expect(drawer?.textContent).toContain("广场 · 本 · 2 人报名");
  expect(drawer?.textContent).toContain("4.5");
  expect(drawer?.textContent).toContain("5.0");
  expect(drawer?.textContent).toContain("4.0");
  expect(drawer?.textContent).toContain("2 条反馈");
  expect(drawer?.querySelector(".cu-qr-thumb svg")).not.toBeNull();

  const marketSlug = recordSlug(data.MARKET.id, data.MARKET.title, recordCodeMap(data.EVENTS.map((e) => e.id)));
  const openFormLink = [...(drawer?.querySelectorAll<HTMLAnchorElement>(".cu-fb-share a") ?? [])].find(
    (a) => a.textContent?.trim() === "打开表单",
  );
  expect(openFormLink?.getAttribute("href")).toContain(`/events/${marketSlug}/feedback?from=`);

  const copyBtn = [...(drawer?.querySelectorAll<HTMLButtonElement>(".cu-fb-share button") ?? [])].find(
    (b) => b.textContent?.trim() === "复制链接",
  );
  await act(async () => copyBtn?.click());
  await settle();
  expect(copied).toEqual([`https://city.example/events/${marketSlug}/feedback`]);

  const fbSwitch = drawer?.querySelector<HTMLButtonElement>('.cu-fb-toggle [role="switch"]');
  expect(fbSwitch?.getAttribute("aria-checked")).toBe("true");
  await act(async () => fbSwitch?.click());
  await settle();
  expect(asked).toContainEqual(["setFormOpen", "市集", false]);

  const commentCards = [...(drawer?.querySelectorAll<HTMLButtonElement>(".cu-fb-card") ?? [])];
  expect(commentCards).toHaveLength(2);
  await act(async () => commentCards[0]?.click());
  await settle();

  const modal = document.querySelector<HTMLElement>(".ui-sheet.cu-comment-sheet");
  expect(modal).not.toBeNull();
  expect(modal?.textContent).toContain("顾客");
  expect(modal?.textContent).toContain("1. 摊位布置很有温度");
  expect(modal?.textContent).toContain("音响线可以再长一点");
  expect(modal?.textContent).toContain("未发送");
  expect(modal?.textContent).toContain("1 / 2");

  const nextCommentBtn = [...(modal?.querySelectorAll<HTMLButtonElement>(".cu-cm-nav button") ?? [])].find(
    (b) => b.textContent?.trim() === "下一条",
  );
  await act(async () => nextCommentBtn?.click());
  await settle();
  const modalAfterNext = document.querySelector<HTMLElement>(".ui-sheet.cu-comment-sheet");
  expect(modalAfterNext?.textContent).toContain("本");
  expect(modalAfterNext?.textContent).toContain("认识了很多朋友");
  expect(modalAfterNext?.textContent).toContain("2 / 2");

  await act(async () => {
    modalAfterNext?.querySelector(".cu-cm-body")?.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
  });
  await settle();
  expect(document.querySelector(".ui-sheet.cu-comment-sheet")?.textContent).toContain("顾客");
});

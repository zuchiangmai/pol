// @vitest-environment happy-dom

import { type EventFeedbackSummary, type FoldedFormEntry, formDefKey, recordCodeMap, recordSlug } from "@pol/app-kit";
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
        highlights: "摊位布置很有温度",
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

test("curate drawer offers 复制反馈链接 for active events and hides it on archived or trashed events", async () => {
  const copied: string[] = [];
  const { box, said } = await open(at("calendar", data.MARKET.id), {
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
  });
  const btn = [...box.querySelectorAll(".cu-dbar button")].find((b) => b.textContent?.includes("复制反馈链接"));
  expect(btn).toBeDefined();
  await act(async () => (btn as HTMLButtonElement).click());
  await settle();
  const marketSlug = recordSlug(
    data.MARKET.id,
    data.MARKET.title,
    recordCodeMap(data.EVENTS.map((e) => e.id)),
  );
  expect(copied).toEqual([`https://city.example/events/${marketSlug}/feedback`]);
  expect(said).toEqual(["已复制"]);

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
  expect([...drawnWithVetting.box.querySelectorAll(".cu-head button")].find((b) => b.textContent?.includes("申请链接"))).toBeUndefined();
  const drawerText = drawnWithVetting.box.querySelector(".cu-drawer")?.textContent ?? "";
  expect(drawerText).toContain("发起人信息");
  expect(drawerText).toContain("林小远");
  expect(drawerText).toContain("WhatsApp · +66819998888");
  expect(drawerText).toContain("带过 6 场社区漫步");

  const copyContactBtn = [...drawnWithVetting.box.querySelectorAll(".cu-vetting button")].find((b) => b.textContent?.includes("复制"));
  expect(copyContactBtn).toBeDefined();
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
  expect([...archived.box.querySelectorAll(".cu-dbar button")].find((b) => b.textContent?.includes("复制反馈链接"))).toBeUndefined();
});

test("发起人 view displays external hosts, copies apply link, preserves status on note save, and supports legacy applications route", async () => {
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
    actions: { reviewApplication: async () => true },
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
  expect(text).toContain("WhatsApp · +66819998888");
  expect(text).toContain("带过 6 场社区漫步");
  expect(text).toContain("清迈自然声音共学");

  const copyBtn = [...box.querySelectorAll(".cu-head button")].find((b) => b.textContent?.includes("申请链接"));
  await act(async () => (copyBtn as HTMLButtonElement).click());
  expect(copied).toEqual(["https://city.example/events/host-apply"]);
  expect(said).toContain("已复制");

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

test("反馈 view displays per-event rating averages, response counts, and detailed entries", async () => {
  const copied: string[] = [];
  const forms: CurateFormsSnap = {
    loaded: true,
    online: true,
    defs: new Map(),
    feedback: [FEEDBACK_SUMMARY],
    applications: [],
  };
  const { box } = await open(at("feedback", data.MARKET.id), {
    forms,
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
      publicUrl: (path) => `https://city.example${path}`,
    },
  });

  const text = box.textContent ?? "";
  expect(text).toContain(data.MARKET.title);
  expect(text).toContain("2 份反馈");
  expect(text).toContain("4.5");
  expect(text).toContain("5.0");
  expect(text).toContain("4.0");
  expect(text).toContain("摊位布置很有温度");
  expect(text).toContain("音响线可以再长一点");
  expect(text).toContain("未发送");

  const copyBtn = [...box.querySelectorAll(".cu-dbar button")].find((b) => b.textContent?.includes("复制反馈链接"));
  await act(async () => (copyBtn as HTMLButtonElement).click());
  await settle();
  const marketSlug = recordSlug(
    data.MARKET.id,
    data.MARKET.title,
    recordCodeMap(data.EVENTS.map((e) => e.id)),
  );
  expect(copied).toEqual([`https://city.example/events/${marketSlug}/feedback`]);
});

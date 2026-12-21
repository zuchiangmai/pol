// @vitest-environment happy-dom

import { CAPABILITIES_OFF, defaultHostApplyDef, type FoldedFormEntry, formDefKey } from "@pol/app-kit";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Ev, EvCity } from "../src/model.ts";
import { DEFAULT_APPS, type Drawn, draw, type Setting } from "./face.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const ME = "did:zu:host";
const VISITOR = "did:zu:visitor";
const HOUR = 3_600_000;
const EV_ID = `${ME}~e1`;

const city: EvCity = { id: CITY, name: "清迈清泉", loaded: true, members: new Set([ME]), member: true, reviewer: false };

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const setField = (el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void => {
  const proto = Object.getPrototypeOf(el) as { value?: PropertyDescriptor };
  const desc = Object.getOwnPropertyDescriptor(proto, "value");
  desc?.set?.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
};

function sampleEvent(over: Partial<Ev> = {}): Ev {
  const start = Date.now() - 4 * HOUR;
  return {
    id: EV_ID,
    host: ME,
    by: ME,
    at: start - HOUR,
    title: "社区声景夜聊",
    about: "带着录音设备一起散步。",
    place: "院子二楼",
    start,
    end: start + 2 * HOUR,
    tz: "UTC",
    scope: "public",
    polis: CITY,
    state: "",
    stateAt: 0,
    stateFrom: "",
    sequence: 0,
    updated: start - HOUR,
    agenda: [],
    steps: [],
    cover: "",
    coverType: "",
    image: "",
    srcHosts: [],
    tint: "teal",
    motif: "rings",
    crew: [],
    mods: [],
    guests: [],
    medal: "",
    frame: "stamp",
    going: new Map(),
    here: new Map(),
    seen: new Map(),
    badges: new Map(),
    review: "ok",
    why: "",
    reviewAt: start - HOUR,
    reviewRec: "r1",
    reviewBy: "",
    leads: [],
    lead: "",
    src: null,
    everListed: true,
    approve: false,
    checkin: "off",
    checkinCode: "",
    live: false,
    plan: null,
    hosts: [ME],
    hostLog: [{ at: Number.NEGATIVE_INFINITY, id: EV_ID, by: ME, hosts: [ME] }],
    tags: [],
    archived: false,
    removed: false,
    removedBy: "",
    removedRec: "",
    key: "e1",
    cap: null,
    pending: false,
    people: new Map(),
    checked: new Map(),
    atStart: new Set(),
    capabilities: CAPABILITIES_OFF,
    ...over,
  };
}

async function open(sub: string, ready: string, setting: Partial<Setting>): Promise<Drawn> {
  drawn?.unmount();
  const page = await draw(sub, {
    me: ME,
    city,
    events: [sampleEvent()],
    names: { [ME]: "阿林", [VISITOR]: "小远" },
    ...setting,
  });
  drawn = page;
  await vi.waitFor(() => expect(page.box.querySelector(ready), sub).not.toBeNull());
  return page;
}

test("manage overview exposes 复制反馈链接 and copies public feedback URL", async () => {
  const copied: string[] = [];
  const { box, said } = await open(`${EV_ID}/manage`, ".ev-manage", {
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
    },
  });
  const row = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("复制反馈链接"));
  expect(row).toBeDefined();
  await act(async () => row?.click());
  expect(copied).toEqual(["http://localhost:3000/events/e1/feedback"]);
  expect(said).toContain("已复制");
});

test("/events/<id>/feedback auto-populates event and host info, validates, and submits feedback", async () => {
  const { box, asked } = await open(`${EV_ID}/feedback`, ".ev-form-page", {
    me: VISITOR,
    city: { ...city, member: false },
    actions: { submitForm: async () => ({ id: `${VISITOR}~fb`, key: "fb" }) },
  });
  const text = box.textContent ?? "";
  expect(text).toContain("社区声景夜聊");
  expect(text).toContain("阿林");
  expect(text).toContain("整体体验");
  expect(text).toContain("团队沟通");
  expect(text).toContain("现场支持");

  for (const id of ["overall", "communication", "support"]) {
    const scoreBtn = box.querySelector(`button[data-field="${id}"][data-score="5"]`) as HTMLButtonElement | null;
    expect(scoreBtn).not.toBeNull();
    await act(async () => scoreBtn?.click());
  }
  const hi = box.querySelector('textarea[data-field="highlights"]') as HTMLTextAreaElement;
  await act(async () => setField(hi, "麦克风音质很清澈"));
  const submit = box.querySelector('button[type="submit"]') as HTMLButtonElement;
  await act(async () => submit.click());

  expect(asked).toContainEqual([
    "submitForm",
    {
      def: expect.objectContaining({ id: formDefKey("event-feedback", EV_ID) }),
      answers: { overall: 5, communication: 5, support: 5, highlights: "麦克风音质很清澈" },
    },
  ]);

  const closedCity = hookOf<CityNow>({ did: CITY, name: "清迈清泉", loaded: true, resident: false, roles: [], closed: Date.now() });
  const shut = await open(`${EV_ID}/feedback`, ".ev-form-page", { me: VISITOR, useCity: closedCity });
  expect(shut.box.textContent).toContain("这座城已关闭");
  expect((shut.box.querySelector('button[type="submit"]') as HTMLButtonElement).disabled).toBe(true);
});

test("/events/host-apply submits host application and shows live office review status", async () => {
  const existing: FoldedFormEntry = {
    id: `${VISITOR}~k1`,
    by: VISITOR,
    key: "k1",
    at: Date.UTC(2026, 10, 20, 12, 0),
    form: formDefKey("host-apply", CITY),
    target: CITY,
    scope: "host-apply",
    answers: {
      name: "小远",
      contact: { channel: "WhatsApp", value: "+66899990000" },
      background: "带过 5 场读书沙龙",
      topic: "清迈社区音频实验",
    },
    pending: false,
    status: "ok",
    note: "已加 WhatsApp 对接场地时间",
    reviewBy: ME,
    reviewAt: Date.UTC(2026, 10, 20, 15, 0),
    reviewRec: "rev-cid",
  };
  const { box, asked } = await open("host-apply", ".ev-form-page", {
    me: VISITOR,
    city: { ...city, member: false, allowVisitors: false },
    forms: { loaded: true, defs: new Map(), entries: [existing] },
    actions: { submitForm: async () => ({ id: `${VISITOR}~k2`, key: "k2" }) },
  });
  const pageText = box.textContent ?? "";
  expect(pageText).toContain("申请发起活动");
  expect(pageText).toContain("已通过");
  expect(pageText).toContain("已加 WhatsApp 对接场地时间");

  await act(async () => {
    setField(box.querySelector('input[data-field="name"]') as HTMLInputElement, "小远");
    setField(box.querySelector('select[data-field="contact-channel"]') as HTMLSelectElement, "Telegram");
    setField(box.querySelector('input[data-field="contact-value"]') as HTMLInputElement, "@xiaoyuan");
    setField(box.querySelector('textarea[data-field="background"]') as HTMLTextAreaElement, "组织过黑客松");
    setField(box.querySelector('textarea[data-field="topic"]') as HTMLTextAreaElement, "社区广播工作坊");
    setField(box.querySelector('input[data-field="link"]') as HTMLInputElement, "https://example.org/work");
  });
  await act(async () => (box.querySelector('button[type="submit"]') as HTMLButtonElement).click());

  expect(asked).toContainEqual([
    "submitForm",
    {
      def: expect.objectContaining({ id: defaultHostApplyDef(CITY).id, scope: "host-apply" }),
      answers: {
        name: "小远",
        contact: { channel: "Telegram", value: "@xiaoyuan" },
        background: "组织过黑客松",
        topic: "社区广播工作坊",
        link: "https://example.org/work",
      },
    },
  ]);

  const home = await open("", ".ev-list", { me: VISITOR, city: { ...city, member: false, allowVisitors: true } });
  expect(home.box.querySelector('a[href="/events/host-apply"]')).toBeNull();
  expect(home.box.textContent).not.toContain("申请主办活动");

  const copiedFeedback: string[] = [];
  const pastNow = (sampleEvent().end ?? Date.now()) + 60_000;
  const pastHost = await open(EV_ID, ".ev-pub", {
    me: ME,
    now: pastNow,
    device: {
      copyText: async (text) => {
        copiedFeedback.push(text);
        return true;
      },
    },
  });
  const pastBanner = pastHost.box.querySelector(".ev-past-feedback-bar");
  expect(pastBanner).not.toBeNull();
  expect(pastBanner?.textContent).toContain("活动已结束");
  const copyFeedbackBtn = [...pastHost.box.querySelectorAll(".ev-past-feedback-bar button")].find((b) =>
    b.textContent?.includes("复制反馈链接"),
  );
  expect(copyFeedbackBtn).toBeDefined();
  await act(async () => (copyFeedbackBtn as HTMLButtonElement).click());
  expect(copiedFeedback).toEqual(["http://localhost:3000/events/e1/feedback"]);
  expect(pastHost.said).toContain("已复制");

  const pastGuest = await open(EV_ID, ".ev-pub", { me: VISITOR, now: pastNow });
  expect(pastGuest.box.querySelector(".ev-past-feedback-bar")).toBeNull();
});

test("new event page requires inline vetting for an unverified external host", async () => {
  const newVisitor = await open("new", ".ev-create", {
    me: VISITOR,
    apps: [...DEFAULT_APPS, "spaces"],
    city: {
      ...city,
      member: false,
      allowVisitors: true,
      spaces: [
        {
          id: "sp1",
          name: "一楼大厅",
          place: "主楼",
          kind: "public",
          cap: 40,
          hours: "09:00–22:00",
          rule: "direct",
          about: "",
          order: 0,
          by: ME,
          at: Date.now() - HOUR,
          pending: false,
        },
      ],
      spaceHolds: [],
    },
    events: [],
    actions: {
      create: async () => ({ id: `${VISITOR}~created1`, unfinished: [] }),
      submitForm: async () => ({ id: `${VISITOR}~vet1`, key: "vet1" }),
    },
  });
  expect(newVisitor.box.textContent).toContain("发起人信息");

  const publicBtn = [...newVisitor.box.querySelectorAll<HTMLButtonElement>(".ev-scope-seg button")].find((b) => b.textContent === "公开");
  expect(publicBtn?.disabled).toBe(false);
  expect(publicBtn?.getAttribute("aria-pressed")).toBe("true");

  await act(async () => {
    setField(newVisitor.box.querySelector(".ev-title-in") as HTMLTextAreaElement, "清迈声音共学");
    setField(newVisitor.box.querySelector('input[placeholder="输入地点或线上链接"]') as HTMLInputElement, "一楼大厅");
  });
  await vi.waitFor(() => expect(newVisitor.box.querySelector(".ui-space-panel")).not.toBeNull());
  await act(async () => (newVisitor.box.querySelector(".ev-go") as HTMLButtonElement).click());
  expect(newVisitor.asked.some(([name]) => name === "create")).toBe(false);

  await act(async () => {
    setField(newVisitor.box.querySelector('input[data-field="name"]') as HTMLInputElement, "小远");
    setField(newVisitor.box.querySelector('select[data-field="contact-channel"]') as HTMLSelectElement, "WhatsApp");
    setField(newVisitor.box.querySelector('input[data-field="contact-value"]') as HTMLInputElement, "+66819998888");
    setField(newVisitor.box.querySelector('textarea[data-field="background"]') as HTMLTextAreaElement, "带过六场工作坊");
    setField(newVisitor.box.querySelector('input[data-field="link"]') as HTMLInputElement, "https://example.org/walk");
  });
  await act(async () => (newVisitor.box.querySelector(".ev-go") as HTMLButtonElement).click());

  expect(newVisitor.asked).toContainEqual([
    "create",
    expect.objectContaining({ title: "清迈声音共学", scope: "public", space: "sp1" }),
    null,
    [],
  ]);
  expect(newVisitor.asked).toContainEqual([
    "submitForm",
    expect.objectContaining({
      ref: `${VISITOR}~created1`,
      def: expect.objectContaining({ id: defaultHostApplyDef(CITY).id, scope: "host-apply" }),
      answers: {
        name: "小远",
        contact: { channel: "WhatsApp", value: "+66819998888" },
        background: "带过六场工作坊",
        topic: "清迈声音共学",
        link: "https://example.org/walk",
      },
    }),
  ]);
});

test("approved visitors and residents can create an event without repeating host vetting", async () => {
  const approvedVisitor = await open("new", ".ev-create", {
    me: VISITOR,
    city: { ...city, member: false, allowVisitors: true },
    forms: {
      loaded: true,
      defs: new Map(),
      entries: [
        {
          id: `${VISITOR}~k1`,
          by: VISITOR,
          key: "k1",
          at: Date.now() - 1000,
          form: defaultHostApplyDef(CITY).id,
          target: CITY,
          scope: "host-apply",
          answers: { name: "小远" },
          pending: false,
          status: "ok",
          note: "已核验",
          reviewBy: ME,
          reviewAt: Date.now() - 500,
          reviewRec: "rev-cid",
        },
      ],
    },
  });
  expect(approvedVisitor.box.textContent).not.toContain("发起人信息");

  const residentPage = await open("new", ".ev-create", { me: ME, city });
  expect(residentPage.box.textContent).not.toContain("发起人信息");
});

test("opening feedback from a peek resolves the canonical event and renders the form", async () => {
  const peekFeedback = await open(`peek/${EV_ID}/feedback`, ".ev-form-page", { me: VISITOR, city: { ...city, member: false } });
  expect(peekFeedback.box.textContent).toContain("活动后反馈");
  expect(peekFeedback.box.textContent).toContain("社区声景夜聊");
  expect(peekFeedback.box.querySelector(`button[data-field="overall"][data-score="5"]`)).not.toBeNull();
  expect(peekFeedback.went).toContain("/events/e1/feedback");
});

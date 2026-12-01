// @vitest-environment happy-dom

import { CAPABILITIES_OFF, defaultHostApplyDef, type FoldedFormEntry, formDefKey } from "@pol/app-kit";
import type { CityNow } from "@pol/ui";
import { hookOf } from "@pol/ui/testing";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Ev, EvCity } from "../src/model.ts";
import { type Drawn, draw, type Setting } from "./face.tsx";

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

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 15)));
};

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

async function open(sub: string, setting: Partial<Setting> = {}): Promise<Drawn> {
  drawn = await draw(sub, {
    me: ME,
    city,
    events: [sampleEvent()],
    names: { [ME]: "阿林", [VISITOR]: "小远" },
    ...setting,
  });
  return drawn;
}

test("manage overview exposes 复制反馈链接 and copies public feedback URL", async () => {
  const copied: string[] = [];
  const { box, said } = await open(`${EV_ID}/manage`, {
    device: {
      copyText: async (text) => {
        copied.push(text);
        return true;
      },
    },
  });
  await settle();
  const row = [...box.querySelectorAll("button")].find((b) => b.textContent?.includes("复制反馈链接"));
  expect(row).toBeDefined();
  await act(async () => row?.click());
  await settle();
  expect(copied).toEqual([`http://localhost:3000/events/${EV_ID}/feedback`]);
  expect(said).toContain("已复制");
});

test("/events/<id>/feedback auto-populates event and host info, validates, and submits feedback", async () => {
  const { box, asked } = await open(`${EV_ID}/feedback`, {
    me: VISITOR,
    city: { ...city, member: false },
    actions: { submitForm: async () => ({ id: `${VISITOR}~fb`, key: "fb" }) },
  });
  await settle();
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
  await settle();

  expect(asked).toContainEqual([
    "submitForm",
    {
      def: expect.objectContaining({ id: formDefKey("event-feedback", EV_ID) }),
      answers: { overall: 5, communication: 5, support: 5, highlights: "麦克风音质很清澈" },
    },
  ]);

  const closedCity = hookOf<CityNow>({ did: CITY, name: "清迈清泉", loaded: true, resident: false, roles: [], closed: Date.now() });
  const shut = await open(`${EV_ID}/feedback`, { me: VISITOR, useCity: closedCity });
  await settle();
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
  const { box, asked } = await open("host-apply", {
    me: VISITOR,
    city: { ...city, member: false, allowVisitors: false },
    forms: { loaded: true, defs: new Map(), entries: [existing] },
    actions: { submitForm: async () => ({ id: `${VISITOR}~k2`, key: "k2" }) },
  });
  await settle();
  const pageText = box.textContent ?? "";
  expect(pageText).toContain("主办方办活动申请");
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
  await settle();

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

  const home = await open("", { me: VISITOR, city: { ...city, member: false, allowVisitors: false } });
  await settle();
  expect(home.box.querySelector('a[href="/events/host-apply"]')).not.toBeNull();
});

// @vitest-environment happy-dom

import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { CAPABILITIES_OFF, type CityHold, type CitySpace } from "@pol/app-kit";
import { appWords } from "@pol/locale/words";
import { act, type ReactNode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { exportGuests } from "../src/client/manage/csv.ts";
import type { BatchGuestsOutcome, CapabilityId, Ev, EvCity, EventSlotOwner, OsRecord, Person } from "../src/model.ts";
import type * as SelectModule from "../src/select.ts";
import { anchored, DEFAULT_APPS, type Drawn, draw, type Setting, snapOf } from "./face.tsx";
import * as data from "./screens/data.ts";

const reads = vi.hoisted(() => ({ attendance: 0 }));

vi.mock("../src/select.ts", async (importOriginal) => {
  const real = await importOriginal<typeof SelectModule>();
  return {
    ...real,
    attendanceOf: (...args: Parameters<typeof real.attendanceOf>) => {
      reads.attendance++;
      return real.attendanceOf(...args);
    },
  };
});

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const HOUR = 3_600_000;
const MIN = 60_000;
const { ME, ANN, BEN, GUEST, WALK, CITY, READING } = data;
const MANAGE = `/events/read/manage`;

const city: EvCity = { id: CITY, name: data.CITY_NAME, loaded: true, members: new Set(data.RESIDENTS), member: true, reviewer: false };

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const settle = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await act(async () => new Promise<void>((resolve) => setTimeout(resolve, 20)));
};
const button = (box: ParentNode, text: string): HTMLButtonElement | undefined =>
  [...box.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);
const withText = (box: ParentNode, text: string): HTMLElement | undefined =>
  [...box.querySelectorAll<HTMLElement>("a, button")].find((b) => b.textContent?.includes(text));
const press = async (el: Element | null | undefined): Promise<void> => {
  await act(async () => (el as HTMLElement | null)?.click());
  await settle();
};
const key = async (el: Element | null, name: string): Promise<void> => {
  await act(async () => {
    el?.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));
  });
  await settle();
};

const rec = (type: string, by: string, at: number): OsRecord => data.rec(type, by, at);

function listOf(people: readonly Person[]): Pick<Ev, "people" | "going" | "here" | "seen" | "checked" | "atStart"> {
  const going = new Map<string, OsRecord>();
  const here = new Map<string, OsRecord>();
  for (const p of people) {
    if (p.status === "going" || p.status === "checked") going.set(p.who, rec("ev/join", p.who, p.joinAt ?? 0));
    if (p.status === "checked") here.set(p.who, rec("ev/seen", ME, p.checkAt ?? 0));
  }
  return {
    people: new Map(people.map((p) => [p.who, p])),
    going,
    here,
    seen: here,
    checked: new Map([...here].map(([who, r]) => [who, { at: r.at, by: r.by, kind: "manual", rec: r, here: r }])),
    atStart: new Set(people.filter((p) => p.start).map((p) => p.who)),
  };
}

const on = (...ids: CapabilityId[]): Ev["capabilities"] => {
  const caps = { ...CAPABILITIES_OFF };
  for (const id of ids) caps[id] = { enabled: true, source: "record" };
  return caps;
};

function before(over: Partial<Ev> = {}): Ev {
  const now = Date.now();
  return data.ev(READING, ME, "读书会", now + 48 * HOUR, { place: "天台", ...over });
}
function day(over: Partial<Ev> = {}): Ev {
  const now = Date.now();
  return data.ev(READING, ME, "读书会", now - 20 * MIN, {
    end: now + 90 * MIN,
    place: "天台",
    checkin: "self",
    checkinCode: "venue-code",
    ...over,
  });
}
function after(over: Partial<Ev> = {}): Ev {
  const now = Date.now();
  return data.ev(READING, ME, "读书会", now - 4 * HOUR, { end: now - 2 * HOUR, place: "天台", checkin: "host", ...over });
}

const crowd = (): Person[] => {
  const now = Date.now();
  return [
    data.person(ANN, "checked", now - 2 * HOUR, { start: true, checkAt: now - 10 * MIN, kind: "self" }),
    data.person(BEN, "checked", now - 2 * HOUR, { start: true, checkAt: now - 5 * MIN, kind: "scan" }),
    data.person(GUEST, "going", now - 2 * HOUR, { start: true }),
    data.person(WALK, "checked", now - 3 * MIN, { start: false, checkAt: now - 3 * MIN, kind: "manual", pending: true }),
    data.person("did:zu:waiting", "pending", now - HOUR),
  ];
};

type Seen = [string, unknown];
function slots(fill: (name: string, owner: unknown) => ReactNode = () => null): {
  seen: Seen[];
  renderSlot: NonNullable<Setting["renderSlot"]>;
} {
  const seen: Seen[] = [];
  return {
    seen,
    renderSlot: anchored((name, owner) => {
      seen.push([name, owner]);
      return fill(name, owner);
    }),
  };
}
const ownerOf = (seen: Seen[], name: string): EventSlotOwner | undefined =>
  seen.findLast(([n]) => n === name)?.[1] as EventSlotOwner | undefined;

async function open(sub: string, events: readonly Ev[], over: Partial<Setting> = {}): Promise<Drawn> {
  drawn?.unmount();
  document.body.replaceChildren();
  drawn = await draw(sub, { me: ME, events, city, title: "events", names: data.NAMES, ...over });
  await settle();
  return drawn;
}

const legacy = (name: string): ReactNode =>
  ["events.poap", "events.materials", "events.record", "events.says"].includes(name) ? (
    <div className="legacy-card">{`旧卡 ${name}`}</div>
  ) : null;

const emptyCards = (box: ParentNode): Element[] =>
  [...box.querySelectorAll(".ev-panel")].filter((card) =>
    [...card.children].every((c) => c.matches("[data-slot]") && c.childElementCount === 0),
  );
const fromOf = (href: string | null | undefined): string | null => new URL(href ?? "", "http://x").searchParams.get("from");
const hrefTo = (box: ParentNode, path: string): HTMLAnchorElement | undefined =>
  [...box.querySelectorAll<HTMLAnchorElement>("a")].find((a) => (a.getAttribute("href") ?? "").split("?")[0] === path);

describe("the manage page follows the event's phase", () => {
  test("before, the day and after each open their own view, with no empty card when nothing is switched on", async () => {
    for (const [e, phase] of [
      [before(), "before"],
      [day(), "day"],
      [after(), "after"],
    ] as const) {
      const { renderSlot } = slots(legacy);
      const { box } = await open(`${READING}/manage`, [e], { renderSlot });
      const view = box.querySelector(".ev-tab [data-phase]");
      expect(view?.getAttribute("data-phase")).toBe(phase);
      expect(box.textContent).not.toContain("旧卡");
      expect(box.querySelector('[aria-label="开启现场"]')).toBeNull();
      expect(box.textContent).not.toContain("尚未配置纪念章");
      expect(emptyCards(box)).toEqual([]);
    }
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/client/events.css"), "utf8");
    expect(css).toContain(
      ".ev-strip:not(:has(> :not([data-slot]), > [data-slot] > :not([data-slot-error]):is(:not(:empty), img, svg, video, audio, canvas, iframe, input, select, textarea, button))) { display: none; }",
    );
  });

  test("the old plugin places are never asked for, even with their capability on", async () => {
    for (const e of [before({ capabilities: on("live") }), day({ capabilities: on() }), after({ capabilities: on("live") })]) {
      const { renderSlot, seen } = slots(legacy);
      const { box } = await open(`${READING}/manage`, [e], { renderSlot });
      expect(box.textContent).not.toContain("旧卡");
      expect(
        seen.map(([name]) => name).filter((name) => ["events.poap", "events.materials", "events.record", "events.says"].includes(name)),
      ).toEqual([]);
    }
  });

  test("before: the invite rows and the host list are gone, sign-ups, the strip and the content row stay", async () => {
    const { box } = await open(`${READING}/manage`, [before({ ...listOf(crowd()), plan: 30 })]);
    const view = box.querySelector(".ev-overview") as HTMLElement;
    expect(view.textContent).not.toContain("邀请");
    expect(view.querySelector(".ev-hosts")).toBeNull();
    expect(view.textContent).toContain("计划 30 人");
    expect(view.querySelector(`a[href="${MANAGE}/guests/pending"]`)).not.toBeNull();
    expect(view.querySelector(".ev-strip")).not.toBeNull();
    const edit = hrefTo(view, `/events/read/edit`);
    expect(edit?.textContent).toContain("编辑活动内容");
    expect(fromOf(edit?.getAttribute("href"))).toBe(MANAGE);
    expect(view.querySelector(`a[href="${MANAGE}/settings"]`)?.textContent).toContain("发起人与协作者");
  });

  test("each new slot gets an owner naming this event, its surface and its phase, and a way back here", async () => {
    const base = { event: { city: CITY, event: READING }, sub: READING, role: "host", from: MANAGE };
    let s = slots();
    await open(`${READING}/manage`, [before()], { renderSlot: s.renderSlot });
    expect(ownerOf(s.seen, "events.next")).toEqual({ ...base, phase: "before", surface: "prepare" });
    expect(ownerOf(s.seen, "events.strip")).toEqual({ ...base, guestUpload: true, phase: "before", surface: "prepare" });

    s = slots();
    const live = await open(`${READING}/manage`, [day()], { renderSlot: s.renderSlot });
    expect(ownerOf(s.seen, "events.strip")).toEqual({ ...base, guestUpload: true, phase: "day", surface: "live" });
    await press(button(live.box, "更多工具"));
    expect(ownerOf(s.seen, "events.toolbox")).toEqual({ ...base, phase: "day", surface: "live" });

    s = slots();
    await open(`${READING}/manage`, [after()], { renderSlot: s.renderSlot });
    expect(ownerOf(s.seen, "events.next")).toEqual({ ...base, phase: "after", surface: "recap" });
    expect(ownerOf(s.seen, "events.recap")).toEqual({ ...base, guestUpload: true, phase: "after", surface: "recap" });

    s = slots();
    const prep = await open(`${READING}/manage`, [before()], { renderSlot: s.renderSlot });
    await press(button(prep.box, "宣发与分享"));
    expect(ownerOf(s.seen, "events.promote")).toEqual({ ...base, phase: "before", surface: "prepare" });
  });

  test("someone who does not host the event gets its public page at /manage", async () => {
    const { box } = await open(`${READING}/manage`, [before()], { me: ANN });
    expect(box.querySelector(".ev-manage")).toBeNull();
    expect(box.querySelector(".ev-pub")).not.toBeNull();
  });

  test("a coordinator of the city gets the manage page of an event they do not host; a curator does not", async () => {
    const office = { ...city, coordinators: new Set([ANN]), curators: new Set(["did:zu:curator"]) };
    const coordinator = await open(`${READING}/manage`, [before()], { me: ANN, city: office });
    expect(coordinator.box.querySelector(".ev-manage")).not.toBeNull();
    coordinator.unmount();
    const curator = await open(`${READING}/manage`, [before()], { me: "did:zu:curator", city: office });
    expect(curator.box.querySelector(".ev-manage")).toBeNull();
  });
});

describe("the preparation header shows where the event's space stands", () => {
  const hall: CitySpace = {
    id: "hall",
    name: "大厅",
    place: "天台",
    kind: "room",
    cap: 30,
    hours: "",
    rule: "review",
    about: "",
    order: 0,
    by: ANN,
    at: 0,
    pending: false,
  };
  const holdOf = (standing: CityHold["standing"], why = ""): CityHold => ({
    id: `ev:${READING}`,
    key: "k1",
    space: "hall",
    start: 0,
    end: 1,
    tz: "UTC",
    title: "读书会",
    by: ME,
    at: 0,
    standing,
    why,
    reviewBy: "",
    reviewAt: 0,
    from: "events",
    ref: READING,
    eventHold: true,
    pending: false,
  });
  const withSpaces = (standing: CityHold["standing"], why = ""): Partial<Setting> => ({
    city: { ...city, spaces: [hall], spaceHolds: [holdOf(standing, why)] },
    apps: [...DEFAULT_APPS, "spaces"],
  });
  const pill = (box: ParentNode): Element | null => box.querySelector(".ev-manage-top .ev-space-pill");

  test("each standing reads as its own label beside the publication state", async () => {
    const waiting = await open(`${READING}/manage`, [before({ space: "hall" })], withSpaces("wait"));
    expect(pill(waiting.box)?.textContent).toBe("大厅：空间待审批");
    expect(pill(waiting.box)?.getAttribute("data-standing")).toBe("wait");
    const ok = await open(`${READING}/manage`, [before({ space: "hall" })], withSpaces("ok"));
    expect(pill(ok.box)?.textContent).toBe("大厅：空间已确认");
    const no = await open(`${READING}/manage`, [before({ space: "hall" })], withSpaces("no", "那天维修"));
    expect(pill(no.box)?.textContent).toBe("大厅：空间未通过");
    expect(pill(no.box)?.getAttribute("title")).toBe("那天维修");
  });

  test("no pill when Spaces is off on this device, or the event holds no space", async () => {
    const off = await open(`${READING}/manage`, [before({ space: "hall" })], { ...withSpaces("wait"), apps: DEFAULT_APPS });
    expect(pill(off.box)).toBeNull();
    const none = await open(`${READING}/manage`, [before()], { city });
    expect(pill(none.box)).toBeNull();
  });
});

describe("宣发与分享", () => {
  test("one sheet holds the link, the poster QR and the promote slot, and closing it keeps the page where it was", async () => {
    const s = slots((name) => (name === "events.promote" ? <div className="promo">Social Layer</div> : null));
    const { box, said, went } = await open(`${READING}/manage`, [before()], { renderSlot: s.renderSlot });
    const page = box.querySelector(".ev-overview");
    window.scrollTo(0, 420);
    const opener = button(box, "宣发与分享");
    await press(opener);
    const sheet = document.querySelector('.ev-sheet[role="dialog"]') as HTMLElement;
    expect(sheet.textContent).toContain("宣发与分享");
    expect(sheet.querySelector(".ev-qr")).not.toBeNull();
    expect(sheet.querySelector(".promo")?.textContent).toBe("Social Layer");
    await press(button(sheet, "复制链接"));
    expect(said).toContain("已复制");
    await key(sheet, "Escape");
    expect(document.querySelector('.ev-sheet[role="dialog"]')).toBeNull();
    expect(went).toEqual([]);
    expect(box.querySelector(".ev-overview")).toBe(page);
    expect(window.scrollY).toBe(420);
  });

  test("a cancelled event offers no promotion", async () => {
    const { box } = await open(`${READING}/manage`, [before({ state: "cancelled" })]);
    expect(button(box, "宣发与分享")).toBeUndefined();
  });
});

describe("the day", () => {
  test("progress, the pending link, the venue code, the strip and the newest check-ins with how and whether sent", async () => {
    const { box } = await open(`${READING}/manage`, [day({ ...listOf(crowd()) })]);
    const live = box.querySelector(".ev-live-tab") as HTMLElement;
    expect(live.textContent).toContain("2 / 3 已签到");
    expect(live.querySelector(`a[href="${MANAGE}/guests/pending"]`)).not.toBeNull();
    expect(button(live, "现场签到码")).toBeDefined();
    expect(live.querySelector(".ev-strip")).not.toBeNull();
    const rows = [...live.querySelectorAll(".ev-recent li")];
    expect(rows.map((li) => li.querySelector(".ev-recent-n")?.textContent)).toEqual([data.NAMES[WALK], data.NAMES[BEN], data.NAMES[ANN]]);
    expect(rows[0]?.querySelector(".unsent")).not.toBeNull();
    expect(rows[1]?.querySelector(".unsent")).toBeNull();
    expect(rows[1]?.querySelector(".ev-tag")?.textContent).toBe("扫码");
  });

  test("the venue code sheet copies the self check-in address without printing it, and is refused while self check-in is off", async () => {
    const copied: string[] = [];
    const copyText = async (text: string): Promise<boolean> => {
      copied.push(text);
      return true;
    };
    const page = await open(`${READING}/manage`, [day()], { device: { copyText } });
    await press(button(page.box, "现场签到码"));
    const venue = `http://localhost:3000/events/${READING}/self-checkin?k=venue-code`;
    expect(document.querySelector(".ev-sheet")?.textContent).not.toContain(venue);
    await press(button(document.querySelector(".ev-sheet") as HTMLElement, "复制链接"));
    expect(copied).toEqual([venue]);
    const host = await open(`${READING}/manage`, [day({ checkin: "host" })]);
    expect(button(host.box, "现场签到码")).toBeUndefined();
    expect(fromOf(hrefTo(host.box, `/events/read/checkin`)?.getAttribute("href"))).toBe(MANAGE);
  });

  test("live is reached from settings, not switched on from the day view", async () => {
    const { box, asked } = await open(`${READING}/manage`, [day()]);
    expect(box.querySelector('[aria-label="开启现场"]')).toBeNull();
    expect(asked.filter(([name]) => name === "edit")).toEqual([]);
  });

  test("wide: 更多工具 is a popover of the tools other apps add, none the tabs already lead to; focus stays put when a record arrives, and the trigger or Escape closes it", async () => {
    const s = slots((name) =>
      name === "events.toolbox" ? (
        <>
          <a href="/zutalk/captions">实时字幕</a>
          <a href="/zutalk/rec">录音</a>
        </>
      ) : null,
    );
    const page = await open(`${READING}/manage`, [day({ capabilities: on() })], {
      renderSlot: s.renderSlot,
      device: { wide: () => true },
    });
    const trigger = button(page.box, "更多工具") as HTMLButtonElement;
    const pop = (): HTMLElement | null => document.querySelector('.ev-more-pop[role="dialog"]');
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await press(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(pop()?.classList.contains("ev-sheet")).toBe(true);
    const links = [...(pop()?.querySelectorAll("a") ?? [])];
    expect(links.map((x) => x.textContent?.trim())).toEqual(["实时字幕", "录音"]);
    expect(pop()?.querySelector(`a[href^="${MANAGE}/guests"], a[href^="${MANAGE}/settings"], a[href^="/events/read/edit"]`)).toBeNull();
    expect(pop()?.querySelector("[role=menuitem]")).toBeNull();
    await act(async () => links[0]?.focus());
    page.put(day({ capabilities: on(), plan: 30 }));
    await settle();
    expect(document.activeElement?.textContent).toBe("实时字幕");
    await press(trigger);
    expect(pop()).toBeNull();
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    await press(trigger);
    expect(pop()).not.toBeNull();
    await key(pop(), "Escape");
    expect(pop()).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  test("更多工具 keeps a hidden copy of the toolbox, which the page's styles read to leave it out when no app adds a tool", async () => {
    const none = await open(`${READING}/manage`, [day()], { device: { wide: () => true } });
    const probe = none.box.querySelector(".ev-more-tools > .ev-more-probe") as HTMLElement;
    expect(probe.hidden).toBe(true);
    expect(probe.querySelector("[data-slot] > *")).toBeNull();
    const css = readFileSync(join(import.meta.dirname, "../src/client/events.css"), "utf8");
    expect(css).toContain(
      ".ev-more-tools:not(:has(> .ev-more-probe > :not([data-slot]), > .ev-more-probe > [data-slot] > :not([data-slot-error])",
    );
    const s = slots((name) => (name === "events.toolbox" ? <a href="/zutalk/captions">实时字幕</a> : null));
    const some = await open(`${READING}/manage`, [day({ capabilities: on() })], {
      renderSlot: s.renderSlot,
      device: { wide: () => true },
    });
    expect(some.box.querySelector(".ev-more-tools > .ev-more-probe a")?.textContent).toBe("实时字幕");
  });

  test("narrow: 更多工具 opens a bottom sheet of the added tools; Escape closes it and gives focus back", async () => {
    const s = slots((name) => (name === "events.toolbox" ? <a href="/zutalk/captions">实时字幕</a> : null));
    const { box } = await open(`${READING}/manage`, [day({ capabilities: on() })], {
      renderSlot: s.renderSlot,
      device: { wide: () => false },
    });
    const trigger = button(box, "更多工具") as HTMLButtonElement;
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    await press(trigger);
    const sheet = document.querySelector('.ev-sheet[role="dialog"]') as HTMLElement;
    expect(sheet.textContent).toContain("更多工具");
    expect([...sheet.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toEqual(["/zutalk/captions"]);
    await key(sheet, "Escape");
    expect(document.querySelector('.ev-sheet[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});

describe("after", () => {
  test("four tiles: the rate is over the approved sign-ups and walk-ins stand apart", async () => {
    const { box } = await open(`${READING}/manage`, [after({ ...listOf(crowd()) })]);
    const tiles = [...box.querySelectorAll(".ev-ov-stats > div")].map((d) => [
      d.querySelector("dt")?.textContent,
      d.querySelector("dd")?.textContent,
    ]);
    expect(tiles).toEqual([
      ["已报名", "3"],
      ["签到人数", "3"],
      ["签到率", "67%"],
      ["临时到场", "1"],
    ]);
  });

  test("with no one approved there is no rate to show", async () => {
    const now = Date.now();
    const walkIn = data.person(WALK, "checked", now - 3 * HOUR, { start: false, checkAt: now - 3 * HOUR });
    const { box } = await open(`${READING}/manage`, [after({ ...listOf([walkIn]) })]);
    const labels = [...box.querySelectorAll(".ev-ov-stats dt")].map((d) => d.textContent);
    expect(labels).toEqual(["已报名", "签到人数", "临时到场"]);
    expect(box.querySelector(".ev-ov-stats")?.textContent).not.toContain("%");
  });

  test("the list is exported straight from this device, and the next one is a copy away", async () => {
    const saved: [string, string, string][] = [];
    const { box } = await open(`${READING}/manage`, [after({ ...listOf(crowd()) })], {
      device: {
        save: (name, text, type) => {
          saved.push([name, text, type]);
          return undefined;
        },
      },
    });
    expect(box.textContent).not.toContain("进入现场");
    await press(withText(box, "导出名单"));
    expect(saved).toHaveLength(1);
    expect(saved[0]?.[0]).toBe("读书会 名单.csv");
    expect(saved[0]?.[1]).toContain(data.NAMES[ANN]);
    expect(saved[0]?.[2]).toBe("text/csv");
    expect(withText(box, "复制办下一期")).toBeDefined();
  });

  test("only hosts may export the list", () => {
    const t = appWords("events");
    const e = after({ ...listOf(crowd()) });
    const snap = snapOf({ me: ANN, events: [e], city });
    const out = exportGuests(t, snap, { city: CITY, event: READING }, (who) => who);
    expect(out).toEqual({ ok: false, error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." } });
    const mine = exportGuests(t, { ...snap, me: ME }, { city: CITY, event: READING }, (who) => who);
    expect(mine.ok && mine.data.text).toContain(ANN.slice(0, 16));
  });
});

describe("the exported guest list is safe in a spreadsheet, column by column", () => {
  test("an ID that reads as a formula, or carries quotes and commas, is neutralised and quoted like every other cell", () => {
    const t = appWords("events");
    const now = Date.now();
    const evil = ['=HYPERLINK("x",1)', "+1,2", "@SUM(A1)", "-2+3", "12345"];
    const e = after({ ...listOf(evil.map((who, i) => data.person(who, "going", now - HOUR - i))) });
    const out = exportGuests(t, snapOf({ me: ME, events: [e], city }), { city: CITY, event: READING }, () => "名");
    const text = out.ok ? out.data.text : "";
    for (const id of [`"'=HYPERLINK(""x"",1"`, `"'+1,2"`, "'@SUM(A1)", "'-2+3", "'12345"]) expect(text).toContain(`名,${id},`);
    for (const raw of ["名,=", "名,+", "名,@", "名,-"]) expect(text).not.toContain(raw);
  });
});

describe("the guest list answers person by person", () => {
  test("a batch that partly fails says how many were left and keeps them picked to try again", async () => {
    const now = Date.now();
    const a = data.person("did:zu:aaa", "pending", now - HOUR);
    const b = data.person("did:zu:bbb", "pending", now - HOUR);
    const outcome: BatchGuestsOutcome = {
      items: [
        { who: a.who, status: "ok" },
        { who: b.who, status: "failed", error: { code: "offline", retryable: true, messageKey: "连不上本城。" } },
      ],
    };
    const page = await open(`${READING}/manage/guests`, [before({ ...listOf([a, b]), approve: true })], {
      names: { [a.who]: "阿甲", [b.who]: "阿乙" },
      actions: { decide: async () => outcome },
    });
    const pick = (name: string): HTMLInputElement | null => page.box.querySelector(`input[type="checkbox"][aria-label="${name}"]`);
    await press(pick("阿甲"));
    await press(pick("阿乙"));
    await press(button(page.box, "通过（2）"));
    expect(page.asked.find(([name]) => name === "decide")?.[1]).toEqual({
      key: { city: CITY, event: READING },
      whos: [a.who, b.who],
      decision: "approve",
    });
    expect(page.box.querySelector(".ev-undone-h")?.textContent).toBe("1 人未完成，仍为选中，可再试一次");
    expect(pick("阿甲")?.checked).toBe(false);
    expect(pick("阿乙")?.checked).toBe(true);
  });

  test("each person a batch left undone is named with their own reason until the next batch", async () => {
    const now = Date.now();
    const [a, b, c] = ["did:zu:aaa", "did:zu:bbb", "did:zu:ccc"].map((who) => data.person(who, "pending", now - HOUR));
    if (!a || !b || !c) throw new Error("three people");
    let outcome: BatchGuestsOutcome = {
      items: [
        { who: a.who, status: "ok" },
        { who: b.who, status: "failed", error: { code: "offline", retryable: true, messageKey: "连不上本城。" } },
        { who: c.who, status: "failed", error: { code: "unavailable", retryable: true, messageKey: "这里出了问题。" } },
      ],
    };
    const page = await open(`${READING}/manage/guests`, [before({ ...listOf([a, b, c]), approve: true })], {
      names: { [a.who]: "阿甲", [b.who]: "阿乙", [c.who]: "阿丙" },
      actions: { decide: async () => outcome },
    });
    const pick = (name: string): HTMLInputElement | null => page.box.querySelector(`input[type="checkbox"][aria-label="${name}"]`);
    for (const name of ["阿甲", "阿乙", "阿丙"]) await press(pick(name));
    await press(button(page.box, "通过（3）"));
    const rows = [...page.box.querySelectorAll(".ev-undone li")].map((li) => li.textContent);
    expect(rows).toEqual(["阿乙连不上本城。", "阿丙这里出了问题。"]);
    expect(page.box.querySelector(".ev-undone")?.getAttribute("role")).toBe("status");
    expect(page.said).toEqual([]);
    outcome = {
      items: [
        { who: b.who, status: "ok" },
        { who: c.who, status: "ok" },
      ],
    };
    await press(button(page.box, "通过（2）"));
    expect(page.box.querySelector(".ev-undone")).toBeNull();
  });

  test("people whose change is still only on this device are marked unsent on the list", async () => {
    const { box } = await open(`${READING}/manage/guests`, [day({ ...listOf(crowd()) })]);
    const row = (name: string | undefined): Element | undefined =>
      [...box.querySelectorAll('[data-testid="guest"]')].find((li) => li.textContent?.includes(name ?? "?"));
    expect(row(data.NAMES[WALK])?.querySelector(".unsent")?.textContent).toContain("未发送");
    expect(row(data.NAMES[ANN])?.querySelector(".unsent")).toBeNull();
  });
});

describe("declining someone checked in", () => {
  test("is one decline that takes back the check-in, and the page sequences nothing itself", async () => {
    const now = Date.now();
    const a = data.person("did:zu:aaa", "checked", now - HOUR, { checkAt: now - 60_000, kind: "manual" });
    const page = await open(`${READING}/manage/guests`, [before({ ...listOf([a]), approve: true })], {
      names: { [a.who]: "阿甲" },
      actions: { decide: async () => ({ items: [{ who: a.who, status: "ok" }] }) },
    });
    await key(page.box.querySelector<HTMLElement>(".ev-roster-row .ev-pill"), "Enter");
    const item = [...document.querySelectorAll(".ui-menu [role=menuitem]")].find((x) => x.textContent === "不通过");
    await press(item);
    const sheet = document.querySelector<HTMLElement>(".ui-sheet");
    if (!sheet) throw new Error("no decline sheet");
    await press(button(sheet, "不通过"));
    expect(page.asked.filter(([name]) => name === "uncheckMany")).toEqual([]);
    expect(page.asked.filter(([name]) => name === "decide").map(([, input]) => input)).toEqual([
      { key: { city: CITY, event: READING }, whos: [a.who], decision: "decline", reason: "", uncheck: true },
    ]);
  });
});

describe("retry advice follows each failure", () => {
  const people = (): Person[] => ["did:zu:aaa", "did:zu:bbb", "did:zu:ccc"].map((who) => data.person(who, "pending", Date.now() - HOUR));
  const names = { "did:zu:aaa": "阿甲", "did:zu:bbb": "阿乙", "did:zu:ccc": "阿丙" };
  const batch = async (outcome: BatchGuestsOutcome): Promise<Drawn> => {
    const page = await open(`${READING}/manage/guests`, [before({ ...listOf(people()), approve: true })], {
      names,
      actions: { decide: async () => outcome },
    });
    for (const name of ["阿甲", "阿乙", "阿丙"]) await press(page.box.querySelector(`input[type="checkbox"][aria-label="${name}"]`));
    await press(button(page.box, "通过（3）"));
    return page;
  };
  const picked = (page: Drawn, name: string): boolean | undefined =>
    page.box.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="${name}"]`)?.checked;

  test("a refusal that will not change gives no advice to try again and is not kept picked", async () => {
    const page = await batch({
      items: [
        { who: "did:zu:aaa", status: "ok" },
        { who: "did:zu:bbb", status: "failed", error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." } },
        {
          who: "did:zu:ccc",
          status: "failed",
          error: { code: "invalid", field: "whos", retryable: false, messageKey: "这个人不在名单上" },
        },
      ],
    });
    expect(page.box.querySelector(".ev-undone-h")?.textContent).toBe("2 人未完成");
    expect(page.box.querySelector(".ev-undone")?.textContent).not.toContain("再试");
    expect(picked(page, "阿乙")).toBe(false);
    expect(picked(page, "阿丙")).toBe(false);
  });

  test("with both kinds, only the ones that may go through later are kept picked, and the advice counts them", async () => {
    const page = await batch({
      items: [
        { who: "did:zu:aaa", status: "ok" },
        { who: "did:zu:bbb", status: "failed", error: { code: "offline", retryable: true, messageKey: "连不上本城。" } },
        { who: "did:zu:ccc", status: "failed", error: { code: "forbidden", retryable: false, messageKey: "Only hosts can do this." } },
      ],
    });
    expect(page.box.querySelector(".ev-undone-h")?.textContent).toBe("2 人未完成，其中 1 人仍为选中，可再试一次");
    const rows = [...page.box.querySelectorAll(".ev-undone li")].map((li) => li.textContent);
    expect(rows).toEqual(["阿乙连不上本城。", "阿丙仅发起人可执行此操作"]);
    expect(picked(page, "阿乙")).toBe(true);
    expect(picked(page, "阿丙")).toBe(false);
  });
});

describe("events' own overlays wear its warm theme", () => {
  test("the guest status menu, the decline sheet and the close dialog carry ev-sheet and the warm tone", async () => {
    const now = Date.now();
    const a = data.person("did:zu:aaa", "pending", now - HOUR);
    const page = await open(`${READING}/manage/guests`, [before({ ...listOf([a]), approve: true })], { names: { [a.who]: "阿甲" } });
    const pill = page.box.querySelector<HTMLElement>(".ev-roster-row .ev-pill");
    await key(pill, "Enter");
    expect(document.querySelector(".ui-menu")?.classList.contains("ev-sheet")).toBe(true);
    expect(document.querySelector(".ui-menu")?.classList.contains("ui-tone-warm")).toBe(true);
    expect(page.box.querySelector(".ev-app")?.classList.contains("ui-tone-warm")).toBe(true);
    expect(page.box.querySelector(".ev-page")?.classList.contains("ui-tone-warm")).toBe(true);
    await key(document.querySelector(".ui-menu"), "Escape");
    await press(page.box.querySelector('input[type="checkbox"][aria-label="阿甲"]'));
    await press(button(page.box, "不通过（1）"));
    expect(document.querySelector(".ui-sheet")?.classList.contains("ev-sheet")).toBe(true);
    expect(document.querySelector(".ui-sheet")?.classList.contains("ui-tone-warm")).toBe(true);

    const settings = await open(`${READING}/manage/settings`, [before()]);
    await press(button(settings.box, "关闭活动"));
    expect(document.querySelector('[role="alertdialog"]')?.classList.contains("ev-sheet")).toBe(true);
    expect(document.querySelector('[role="alertdialog"]')?.classList.contains("ui-tone-warm")).toBe(true);
  });

  test("a date picker on the page opens its calendar in the warm tone", async () => {
    const page = await open(`${READING}/edit`, [before()]);
    await press(page.box.querySelector(".ui-datebox"));
    expect(document.querySelector(".ui-datepop")?.classList.contains("ui-tone-warm")).toBe(true);
  });

  test("every sheet, dialog, menu, popover, select list and picker events draws names the theme", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "../src/client");
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx"));
    const bare: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(dir, file), "utf8");
      const opens = [
        ...text.matchAll(/<(Sheet|AlertDialog|SelectContent|Menu|PopoverContent|DatePicker|TimePicker|ZonePicker|Combobox)\b/g),
      ];
      opens.forEach((m, i) => {
        const tail = text.slice(m.index, opens[i + 1]?.index ?? text.length);
        const own = /^<(Sheet|AlertDialog|SelectContent|Menu|PopoverContent)\b/.test(m[0]);
        const sheet = /className=(?:"[^"]*\bev-sheet\b|\{`[^`]*\bev-sheet\b)/.test(tail);
        if ((own && !sheet) || !/\btone="warm"/.test(tail)) bare.push(`${file}:${text.slice(0, m.index).split("\n").length}`);
      });
    }
    expect(bare).toEqual([]);
  });
});

describe("the guest detail's place for other apps", () => {
  test("opens with the event, the person and the guest list as the way back, and takes no room when nothing fills it", async () => {
    const owners: unknown[] = [];
    const page = await open(`${READING}/manage/guests`, [day({ ...listOf(crowd()) })], {
      renderSlot: anchored((name, owner) => {
        if (name !== "events.guest") return null;
        owners.push(owner);
        return null;
      }),
    });
    expect(page.box.querySelector(".ev-guest")).toBeNull();
    await press([...page.box.querySelectorAll(".ev-who-b")].find((b) => b.textContent?.includes(data.NAMES[ANN] ?? "?")));
    const detail = page.box.querySelector(".ev-guest");
    expect(detail?.querySelector('[data-slot="events.guest"]')?.childElementCount).toBe(0);
    expect(owners.at(-1)).toEqual({
      event: { city: CITY, event: READING },
      sub: READING,
      who: ANN,
      from: `${MANAGE}/guests`,
      at: "detail",
    });
  });

  test("each roster row on the page takes one compact mark per app, told it is a row, and an empty one takes no room", async () => {
    const owners: Record<string, unknown>[] = [];
    const page = await open(`${READING}/manage/guests`, [day({ ...listOf(crowd()) })], {
      renderSlot: anchored((name, owner) => {
        if (name !== "events.guest") return null;
        const o = owner as Record<string, unknown>;
        owners.push(o);
        return o.who === ANN ? <span className="mark">已领章</span> : null;
      }),
    });
    const rows = [...page.box.querySelectorAll('[data-testid="guest"]')];
    expect(rows).toHaveLength(crowd().length);
    const ann = rows.find((li) => li.textContent?.includes(data.NAMES[ANN] ?? "?"));
    expect(ann?.querySelector(".ev-roster-x .mark")?.textContent).toBe("已领章");
    const ben = rows.find((li) => li.textContent?.includes(data.NAMES[BEN] ?? "?"));
    expect(ben?.querySelector(".ev-roster-x")?.textContent).toBe("");
    expect(owners.find((o) => o.who === BEN)).toEqual({
      event: { city: CITY, event: READING },
      sub: READING,
      who: BEN,
      from: `${MANAGE}/guests`,
      at: "row",
    });
  });

  test("each row of the live check-in feed takes the same place, told it is a feed row", async () => {
    const owners: Record<string, unknown>[] = [];
    const page = await open(`${READING}/manage/live`, [day({ ...listOf(crowd()) })], {
      renderSlot: anchored((name, owner) => {
        if (name !== "events.guest") return null;
        owners.push(owner as Record<string, unknown>);
        return <span className="mark">章</span>;
      }),
    });
    const feed = [...page.box.querySelectorAll(".ev-recent li")];
    expect(feed).toHaveLength(3);
    expect(feed.every((li) => li.querySelector(".ev-recent-x .mark"))).toBe(true);
    expect(owners.find((o) => o.who === WALK)).toEqual({
      event: { city: CITY, event: READING },
      sub: READING,
      who: WALK,
      from: `${MANAGE}/live`,
      at: "feed",
    });
  });

  test("the live tab reads the newest arrivals again only when what it reads changed, not each time the page draws", async () => {
    const page = await open(`${READING}/manage/live`, [day({ checkin: "self", checkinCode: "venue", ...listOf(crowd()) })]);
    const before = reads.attendance;
    expect(before).toBeGreaterThan(0);
    await press(button(page.box, "现场签到码"));
    await settle();
    expect(document.querySelector(".ev-sheet")).not.toBeNull();
    expect(reads.attendance).toBe(before);
    await act(async () => page.put(day({ checkin: "self", checkinCode: "venue", plan: 31, ...listOf(crowd()) })));
    await settle();
    expect(reads.attendance).toBeGreaterThan(before);
  });

  test("over 2,000 guests only the page's rows are drawn, and a change to one person leaves the other rows' owners as they were", async () => {
    const now = Date.now();
    const many = Array.from({ length: 2000 }, (_, i) => data.person(`did:zu:g${String(i).padStart(4, "0")}`, "going", now - HOUR - i));
    const owners = new Map<string, unknown[]>();
    const page = await open(`${READING}/manage/guests`, [day({ ...listOf(many) })], {
      renderSlot: anchored((name, owner) => {
        if (name !== "events.guest") return null;
        const who = (owner as { who: string }).who;
        owners.set(who, [...(owners.get(who) ?? []), owner]);
        return null;
      }),
    });
    expect(page.box.querySelectorAll('[data-testid="guest"]')).toHaveLength(20);
    expect(owners.size).toBe(20);
    const first = many[0] as Person;
    const changed = many.map((p) => (p.who === first.who ? { ...p, pending: true } : p));
    await act(async () => page.put(day({ ...listOf(changed) })));
    await settle();
    for (const [who, list] of owners) {
      if (who === first.who) continue;
      expect(new Set(list).size, who).toBe(1);
    }
  });
});

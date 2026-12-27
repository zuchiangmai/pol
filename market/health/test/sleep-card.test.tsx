// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { type SleepBoard, SleepCardView } from "../src/client/board/sleep-card.tsx";
import { SleepSpark } from "../src/client/board/sleep-chart.tsx";
import { SleepDetail, SleepPageView } from "../src/client/board/sleep-page.tsx";
import { sleepData } from "../src/client/chat/chat-sleep.ts";
import type { SleepPage } from "../src/client/lib/health/db/sleep-night.ts";
import { addDays } from "../src/client/lib/health/score/sleep/clock.ts";
import type { Night } from "../src/client/lib/health/score/sleep/night.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await applyLanguages(["en"]);
});
afterEach(() => {
  document.body.replaceChildren();
});

const TODAY = "2026-03-31";
const trend = Array.from({ length: 30 }, (_, i) => ({
  day: addDays(TODAY, i - 29),
  asleep: 420 + (i % 3) * 10,
  bed: 480,
  shifted: false,
  sourceId: 1,
  efficiency: 88 + (i % 3),
}));
const source = { id: 1, connector: "oura", externalId: "ring", name: "Ring", last: TODAY };

const draw = async (board: SleepBoard | null) => {
  const host = document.createElement("div");
  document.body.append(host);
  const go = vi.fn();
  await act(async () => {
    createRoot(host).render(<SleepCardView board={board} today={TODAY} go={go} />);
  });
  return { host, go };
};

test("shows the weekly average, the goal, a flagged change, the trend and bedtime variability", async () => {
  const { host, go } = await draw({
    summary: {
      duration: { asleep: 372, bed: 450, nap: 25, n: 7, bedOnly: false },
      goal: { min: 420, max: 540, custom: false },
      deviation: { z: -2.4, median: 420, delta: -48, flag: true },
      regularity: { kind: "bedtime", sd: 24, n: 14, band: 1, sourceId: 1 },
      regularityNeeds: 0,
      jetlag: null,
      trend,
      score: null,
      recent: 7,
    },
    sources: [source],
  });
  const text = host.textContent ?? "";
  expect(text).toContain("Recommended 7–9 h");
  expect(text).toContain("Naps: 25 min a day");
  expect(text).toContain("Last 7 nights averaged 48 min less than usual");
  expect(text).toContain("Bedtime varies by ±24 min · Very regular");
  expect(text).not.toContain("From ");
  const srcs = host.querySelector<HTMLDetailsElement>("details.h-srcs");
  expect(srcs?.open).toBe(false);
  expect(srcs?.querySelector("summary")?.textContent).toBe("Sources: Ring");
  expect([...host.querySelectorAll(".h-srcs .h-tag")].map((e) => e.textContent)).toEqual(["Ring"]);
  expect(host.querySelectorAll(".h-sl-bar")).toHaveLength(30);
  expect(host.querySelector(".h-sl-goal")).not.toBeNull();
  expect([...host.querySelectorAll(".h-val")].map((e) => e.textContent)).toEqual([
    "7 hr 20 minAsleep, latest night10 min above average",
    "90%Efficiency, latest night1% above average",
  ]);
  expect(text).not.toContain("Sleep details");
  const open = host.querySelector<HTMLButtonElement>(".h-sl-open");
  expect(open?.textContent).toBe("Sleep");
  await act(async () => {
    open?.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: 0, clientY: 0 }));
    open?.click();
  });
  expect(go).toHaveBeenCalledWith("health/sleep");
});

test("shows the latest night's score as a ring with its parts, and explains how it is worked out", async () => {
  const { host } = await draw({
    summary: {
      duration: null,
      goal: null,
      deviation: null,
      regularity: null,
      regularityNeeds: 4,
      jetlag: null,
      trend,
      score: {
        day: TODAY,
        total: 84,
        asleep: 440,
        duration: { points: 50, max: 50 },
        efficiency: { points: 24, max: 25, value: 92 },
        bedtime: { points: 10, max: 25, shift: -84 },
      },
      recent: 7,
    },
    sources: [source],
  });
  expect(host.querySelector(".h-ss-ring")?.getAttribute("aria-label")).toBe("Sleep score: Good");
  expect(host.querySelector(".h-ss-n")?.textContent).toBe("Good");
  expect(host.querySelector(".h-ss-dial")?.textContent).not.toMatch(/\d/);
  expect(host.querySelector(".h-ss-rows")?.textContent).not.toMatch(/\/\d/);
  expect(host.querySelectorAll(".h-ss-fill")).toHaveLength(3);
  const rows = [...host.querySelectorAll(".h-ss-rows li")].map((e) => e.textContent);
  expect(rows[0]).toBe("Asleep7 hr 20 min10 min above average");
  expect(rows[1]).toBe("Efficiency92%1% above average");
  expect(rows[2]).toBe("Bedtime84 min earlyAgainst your usual bedtime");
  expect(host.querySelector(".h-ss-dial .h-ss-cap")?.textContent).toBe("Sleep score");
  const why = host.querySelector<HTMLButtonElement>(".h-ss .h-slp-why");
  const about = host.querySelector<HTMLElement>(".h-ss-about");
  expect(about?.hidden).toBe(true);
  await act(async () => why?.click());
  expect(about?.hidden).toBe(false);
  expect(about?.textContent).toContain("80 or more is Good");
});

const scored = (total: number, more: Partial<SleepBoard> = {}): SleepBoard => ({
  summary: {
    duration: null,
    goal: null,
    deviation: null,
    regularity: null,
    regularityNeeds: 4,
    jetlag: null,
    trend,
    score: {
      day: TODAY,
      total,
      asleep: 440,
      duration: { points: 40, max: 50 },
      efficiency: null,
      bedtime: null,
    },
    recent: 7,
  },
  sources: [source],
  ...more,
});

test("the score level is Good from 80, Fair from 60 and Poor below, and never shows the number", async () => {
  for (const [total, word] of [
    [80, "Good"],
    [79, "Fair"],
    [60, "Fair"],
    [59, "Poor"],
  ] as const) {
    const { host } = await draw(scored(total));
    expect(host.querySelector(".h-ss-n")?.textContent).toBe(word);
    expect(host.querySelector(".h-ss-ring")?.getAttribute("aria-label")).toBe(`Sleep score: ${word}`);
    expect(host.querySelector(".h-ss-main")?.textContent).not.toContain(String(total));
    document.body.replaceChildren();
  }
});

test("the level word is sized once for the widest level so it stays inside the ring", async () => {
  const proto = SVGGraphicsElement.prototype;
  const had = proto.getBBox;
  proto.getBBox = function (this: SVGGraphicsElement) {
    const size = Number.parseFloat(this.style.fontSize) || 30;
    return { x: 0, y: 0, width: (this.textContent ?? "").length * size * 0.6, height: size } as DOMRect;
  };
  try {
    const { host } = await draw(scored(90));
    const word = host.querySelector<SVGTextElement>(".h-ss-n:not(.h-ss-probe)");
    expect(Number.parseFloat(word?.style.fontSize ?? "")).toBeCloseTo((30 * 58) / 72);
    expect(word?.getAttribute("textLength")).toBeNull();
    expect(host.querySelector(".h-ss-probe")?.textContent).toBe("");
  } finally {
    proto.getBBox = had;
  }
});

test("sources fold into one line that names each source once and opens to the list", async () => {
  const other = { id: 2, connector: "whoop", externalId: "strap", name: "Strap", last: TODAY };
  const twin = { ...source, id: 3, last: addDays(TODAY, -3) };
  const board = scored(90, { sources: [source, other, twin] });
  const { host } = await draw({
    ...board,
    summary: { ...board.summary, trend: trend.map((n, i) => ({ ...n, sourceId: (i % 3) + 1 })) },
  });
  const fold = host.querySelector<HTMLDetailsElement>("details.h-srcs");
  expect(fold?.querySelector("summary")?.textContent).toBe("Sources: Ring and Strap");
  expect(fold?.open).toBe(false);
  await act(async () => fold?.querySelector("summary")?.click());
  expect(fold?.open).toBe(true);
  expect([...(fold?.querySelectorAll(".h-tag") ?? [])].map((e) => e.textContent)).toEqual(["Ring", "Strap"]);
});

test("compares the latest night in bed with earlier nights in bed only, and says when it matches the average", async () => {
  const bedNights = trend.map((n) => ({ ...n, asleep: null, bed: 480, efficiency: null }));
  const { host } = await draw({
    summary: {
      duration: null,
      goal: null,
      deviation: null,
      regularity: null,
      regularityNeeds: 4,
      jetlag: null,
      trend: bedNights,
      score: null,
      recent: 0,
    },
    sources: [source],
  });
  const text = host.textContent ?? "";
  expect(text).toContain("In bed, latest night");
  expect(text).toContain("Same as average");
  expect(text).not.toContain("Efficiency");
});

test("shows the date and durations of a night when the pointer is over its bar", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const days = trend.map((n) => n.day);
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 300, 56));
  const root = createRoot(host);
  const draw = () => root.render(<SleepSpark nights={trend} days={days} goal={null} pointer={{ x: 299, y: 10 }} />);
  await act(async () => draw());
  await act(async () => draw());
  rect.mockRestore();
  const tip = host.querySelector(".h-sl-tip")?.textContent ?? "";
  expect(tip).toContain("Mar 31, 2026");
  expect(tip).toContain("In bed");
  expect(host.querySelectorAll(".h-sl-on")).toHaveLength(1);
});

test("says when a source records only time in bed, with no goal, and shows the regularity index for staged data", async () => {
  const { host } = await draw({
    summary: {
      duration: { asleep: null, bed: 480, nap: null, n: 6, bedOnly: true },
      goal: null,
      deviation: null,
      regularity: { kind: "sri", value: 81.6, days: 13, sourceId: 1 },
      regularityNeeds: 0,
      jetlag: null,
      trend: null,
      score: null,
      recent: 7,
    },
    sources: [source],
  });
  const text = host.textContent ?? "";
  expect(text).toContain("This source records time in bed, not time asleep.");
  expect(text).toContain("Sleep regularity index 82 (13 days)");
  expect(text).not.toContain("Recommended");
  expect(host.querySelector(".h-sl-spark")).toBeNull();
});

test("says how many nights are missing when there are too few, and still opens the detail page", async () => {
  const { host } = await draw({
    summary: {
      duration: null,
      goal: null,
      deviation: null,
      regularity: null,
      regularityNeeds: 4,
      jetlag: null,
      trend: null,
      score: null,
      recent: 0,
    },
    sources: [],
  });
  expect(host.textContent).toContain("Needs 5 more nights of data");
  expect(host.querySelector(".h-sl-open")).not.toBeNull();
});

const nightOf = (i: number): Night => {
  const day = addDays(TODAY, -i);
  const end = Date.parse(`${day}T07:00:00Z`);
  return {
    day,
    sourceId: 1,
    kind: "staged",
    start: end - 8 * 3_600_000,
    end,
    tz: 0,
    asleepMs: 7 * 3_600_000,
    bedMs: 8 * 3_600_000,
    naps: [],
    napMs: 0,
    stages: { core: 4 * 3_600_000, deep: 3_600_000, rem: 2 * 3_600_000, unspecified: 0, awake: 1_800_000 },
    efficiency: 88,
  };
};

const page: SleepPage = {
  summary: {
    duration: { asleep: 420, bed: 480, nap: null, n: 7, bedOnly: false },
    goal: { min: 420, max: 540, custom: false },
    deviation: null,
    regularity: { kind: "sri", value: 90, days: 13, sourceId: 1 },
    regularityNeeds: 0,
    jetlag: { sjl: 90, sjlSc: 75, msw: 180, msf: 270, msfSc: 255, work: 10, free: 4 },
    trend: null,
    score: null,
    recent: 7,
  },
  sources: [source, { id: 2, connector: "apple_health", externalId: "watch", name: "Watch", last: "2026-03-20" }],
  nights: Array.from({ length: 10 }, (_, i) => nightOf(i)),
  before: Array.from({ length: 5 }, (_, i) => ({ ...nightOf(i + 30), asleepMs: 7.5 * 3_600_000 })),
  settings: { "sleep.source": '["oura","ring"]', "sleep.workdays": 31, "sleep.goal.min": null, "sleep.goal.max": null },
  daily: [
    { code: "x:daily_sleep_avg_hrv", day: TODAY, value: 52 },
    { code: "loinc:112429-6", day: TODAY, value: 41 },
    { code: "x:sleep_performance", day: TODAY, value: 81 },
  ],
  dailyBefore: [{ code: "x:daily_sleep_avg_hrv", day: addDays(TODAY, -40), value: 48 }],
};

test("the detail page leads with key numbers, keeps RMSSD and SDNN apart, labels brand scores, and saves settings", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const onSetting = vi.fn();
  const onAsk = vi.fn();
  const setRange = vi.fn();
  await act(async () => {
    createRoot(host).render(
      <SleepPageView
        data={page}
        range={30}
        setRange={setRange}
        today={TODAY}
        onSetting={onSetting}
        onAsk={onAsk}
        metrics={<p>all metrics</p>}
      />,
    );
  });
  const text = host.textContent ?? "";
  for (const s of [
    "Duration",
    "Timing",
    "Sleep regularity index",
    "1 hr 15 min",
    "30 min less than the previous 30 days",
    "4 ms more than the previous 30 days",
    "On free days, the middle of sleep is 90 min later than on workdays",
    "Stages",
    "Light4 hr 0 min 53%",
    "Efficiency",
    "HRV (RMSSD), during sleep",
    "HRV (SDNN), all day",
    "RMSSD and SDNN measure different things and can’t be compared.",
    "Brand algorithms, not public",
    "WHOOP sleep performance",
    "all metrics",
  ])
    expect(text).toContain(s);
  expect(host.querySelector(".h-slp-sec h2")?.textContent).toBe("Key numbers");
  const key = host.querySelector(".h-slp-key")?.textContent ?? "";
  for (const k of ["Average asleep", "88%", "Efficiency", "23:00 – 07:00"]) expect(key).toContain(k);
  expect(key).not.toContain("Sleep regularity index");
  expect([...host.querySelectorAll(".h-slp-sec .h-srcs .h-tag")].map((e) => e.textContent)).toEqual(["Ring"]);
  expect(host.querySelector(".h-slp-opt, input[type=radio]")).toBeNull();
  const why = host.querySelector<HTMLButtonElement>('.h-slp-why[aria-label="What is HRV (RMSSD), during sleep?"]');
  const about = why ? document.getElementById(why.getAttribute("aria-controls") ?? "") : null;
  expect(about?.hidden).toBe(true);
  await act(async () => why?.click());
  expect(why?.getAttribute("aria-expanded")).toBe("true");
  expect(about?.hidden).toBe(false);
  expect(host.querySelector(".h-slp-pie svg")?.getAttribute("aria-label")).toBe("Sleep stages");
  expect(host.textContent).not.toContain("Hirshkowitz");
  const buttons = [...host.querySelectorAll("button")];
  const day = (name: string) => buttons.find((b) => b.textContent === name);
  expect(host.querySelector(".h-slp-set-now")?.textContent).toBe("Free days: Sat and Sun");
  await act(async () => {
    day("Sat")?.click();
  });
  await act(async () => {
    day("Sun")?.click();
  });
  expect(day("Sat")?.getAttribute("aria-pressed")).toBe("true");
  expect(host.querySelector(".h-slp-set-now")?.textContent).toBe("No free days");
  expect(day("Sun")?.getAttribute("aria-pressed")).toBe("true");
  await act(async () => {
    buttons.find((b) => b.textContent === "7 days")?.click();
    host.querySelector<HTMLButtonElement>(".h-slp-ask")?.click();
  });
  expect(onSetting).toHaveBeenNthCalledWith(1, { "sleep.workdays": 31 | (1 << 5) });
  expect(onSetting).toHaveBeenNthCalledWith(2, { "sleep.workdays": 31 | (1 << 5) | (1 << 6) });
  expect(setRange).toHaveBeenCalledWith(7);
  expect(onAsk).toHaveBeenCalled();
  expect(host.querySelector(".h-slp-bar .h-slp-ask")?.textContent).toBe("Analyze the last 30 days of sleep");
  expect(host.querySelectorAll(".h-sl-timing .h-sl-bar")).toHaveLength(10);
});

test("the assistant gets summary numbers only, never one row per night", () => {
  const block = sleepData(page, 30);
  expect(block.startsWith(`<sleep range="${addDays(TODAY, -9)}..${TODAY}" source="oura" kind="staged">`)).toBe(true);
  expect(block).toContain("| Mean main sleep | 7 h 00 min | 10 | goal 7–9 h (NSF 2015) |");
  expect(block).toContain("| Mean bedtime | 23:00 | 10 | circular mean |");
  expect(block).toContain("| Mean efficiency | 88 % | 10 |  |");
  expect(block).toContain("| Social jetlag, last 28 days | +75 min | 14 | sleep-corrected; Roenneberg 2019 |");
  expect(block).not.toContain(TODAY + " |");
  expect(block.endsWith("</sleep>")).toBe(true);
});

test("a night that starts far from the usual bedtime is highlighted on the timing chart", async () => {
  const late = nightOf(0);
  const nights = [...page.nights.slice(1), { ...late, start: late.start + 5 * 3_600_000, asleepMs: 2 * 3_600_000, bedMs: 3 * 3_600_000 }];
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    createRoot(host).render(
      <SleepPageView
        data={{ ...page, nights }}
        range={30}
        setRange={() => {}}
        today={TODAY}
        onSetting={() => {}}
        onAsk={() => {}}
        metrics={null}
      />,
    );
  });
  expect(host.querySelectorAll(".h-sl-shift")).toHaveLength(1);
  expect(host.textContent).toContain("Highlighted nights began more than 3 hours away from the usual bedtime.");
});

test("a sleep goal is saved in one call only when both hours are valid, and a half-filled or bad pair says how to fix it", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const onSetting = vi.fn();
  await act(async () => {
    createRoot(host).render(
      <SleepPageView data={page} range={30} setRange={() => {}} today={TODAY} onSetting={onSetting} onAsk={() => {}} metrics={null} />,
    );
  });
  const [from, to] = [...host.querySelectorAll<HTMLInputElement>(".h-slp-goal input")];
  const type = async (el: HTMLInputElement | undefined, v: string, next: HTMLElement | null = null) => {
    if (!el) throw new Error("missing input");
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      set?.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      el.dispatchEvent(new FocusEvent("focusout", { bubbles: true, relatedTarget: next }));
    });
  };
  await type(from, "9", to ?? null);
  expect(onSetting).not.toHaveBeenCalled();
  expect(host.textContent).not.toContain("Enter both hours");
  await type(from, "9");
  expect(onSetting).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Enter both hours, or leave both empty.");
  await type(to, "7");
  expect(onSetting).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Enter hours from 1 to 24, with the smaller number first.");
  await type(to, "9.5");
  expect(onSetting).toHaveBeenCalledTimes(1);
  expect(onSetting).toHaveBeenCalledWith({ "sleep.goal.min": 540, "sleep.goal.max": 570 });
  expect(host.textContent).not.toContain("Enter hours from 1 to 24");
});

test("an own sleep goal says so and can go back to the recommendation for the age", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const onSetting = vi.fn();
  const own = {
    ...page,
    summary: { ...page.summary, goal: null },
    settings: { ...page.settings, "sleep.goal.min": 450, "sleep.goal.max": 510 },
  };
  await act(async () => {
    createRoot(host).render(
      <SleepPageView
        data={own}
        range={30}
        setRange={() => {}}
        today={TODAY}
        age={40}
        onSetting={onSetting}
        onAsk={() => {}}
        metrics={null}
      />,
    );
  });
  const now = [...host.querySelectorAll(".h-slp-set-now")].map((p) => p.textContent);
  expect(now[1]).toContain("Your own goal");
  const goalSet = host.querySelectorAll("fieldset")[2];
  await act(async () => {
    goalSet?.querySelector("input")?.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
  });
  expect(onSetting).not.toHaveBeenCalled();
  await act(async () => {
    [...host.querySelectorAll("button")].find((b) => b.textContent === "Use the recommendation for your age")?.click();
  });
  expect(onSetting).toHaveBeenCalledWith({ "sleep.goal.min": null, "sleep.goal.max": null });
});

test("the goal line names the recommendation for the age, or says why there is none", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const line = async (age: number | null) => {
    await act(async () => {
      root.render(
        <SleepPageView
          data={page}
          range={30}
          setRange={() => {}}
          today={TODAY}
          age={age}
          onSetting={() => undefined}
          onAsk={() => {}}
          metrics={null}
        />,
      );
    });
    return host.querySelectorAll(".h-slp-set-now")[1]?.textContent;
  };
  expect(await line(40)).toBe("Recommended for your age: 7–9 hours");
  expect(await line(15)).toBe("No recommendation for your age. Enter your own goal.");
  expect(await line(null)).toBe("Add your birth date to see the recommendation for your age.");
});

test("a workday pick that could not be saved goes back to the saved days", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const onSetting = vi.fn(() => Promise.resolve(false));
  await act(async () => {
    createRoot(host).render(
      <SleepPageView data={page} range={30} setRange={() => {}} today={TODAY} onSetting={onSetting} onAsk={() => {}} metrics={null} />,
    );
  });
  const sat = () => [...host.querySelectorAll("button")].find((b) => b.textContent === "Sat");
  await act(async () => {
    sat()?.click();
  });
  expect(onSetting).toHaveBeenCalledTimes(1);
  expect(sat()?.getAttribute("aria-pressed")).toBe("false");
});

test("a period that can't be read leaves the numbers under the period they belong to, and new data is read in while the page is open", async () => {
  const sleepPage = vi.fn(async (a: { days: number }) => {
    if (a.days === 365) throw new Error("read failed");
    return page;
  });
  const put = vi.fn();
  const deps = { db: { rpc: { sleepPage } }, profile: { get: async () => ({}) }, draft: { put } } as unknown as Parameters<
    typeof SleepDetail
  >[0]["deps"];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const show = (stamp: number) => act(async () => root.render(<SleepDetail deps={deps} back={() => {}} go={() => {}} stamp={stamp} />));
  const pressed = () => host.querySelector('.h-segctl [aria-pressed="true"]')?.textContent;
  await show(0);
  await act(async () => ([...host.querySelectorAll(".h-segctl button")].at(-1) as HTMLElement).click());
  expect(host.textContent).toContain("Can’t read the data.");
  expect(pressed()).toBe("30 days");
  await act(async () => host.querySelector<HTMLElement>(".h-slp-ask")?.click());
  expect(put.mock.calls[0]?.[0].data.label).toBe("Sleep summary · 30 days");
  await act(async () => ([...host.querySelectorAll(".h-segctl button")][0] as HTMLElement).click());
  expect(pressed()).toBe("7 days");
  expect(host.textContent).not.toContain("Can’t read the data.");
  const before = sleepPage.mock.calls.length;
  await show(1);
  expect(sleepPage.mock.calls).toHaveLength(before + 1);
});

test("the card says it is loading until the summary has been read", async () => {
  const { host } = await draw(null);
  expect(host.querySelector('[role="status"]')?.textContent).toBe("Loading…");
});

test("a week or less of nights is listed night by night, and more nights become charts", async () => {
  const show = async (nights: Night[]) => {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () =>
      createRoot(host).render(
        <SleepPageView
          data={{ ...page, nights }}
          range={30}
          setRange={() => {}}
          today={TODAY}
          onSetting={async () => true}
          onAsk={() => {}}
          metrics={null}
        />,
      ),
    );
    return [...host.querySelectorAll(".h-slp-sec h2")].map((h) => h.textContent);
  };
  const one = page.nights[0] as Night;
  const nights = (n: number) => Array.from({ length: n }, (_, i) => ({ ...one, day: addDays(TODAY, -i) }));
  const few = await show(nights(2));
  expect(few).toContain("Each night");
  expect(few).not.toContain("Timing");
  const many = await show(nights(8));
  expect(many).toEqual(expect.arrayContaining(["Duration", "Timing"]));
  expect(many).not.toContain("Each night");
});

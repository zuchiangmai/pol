// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { Deps } from "../src/client/deps.ts";

let scan: (code: string) => void = () => {};
vi.mock("@pol/qr", () => ({
  lens: (_: HTMLElement, onHit: (code: string) => void) => {
    scan = onHit;
    return () => {};
  },
}));

const { CheckIns, checkIn, dueStamps, newsOf } = await import("../src/client/board/check-ins.tsx");
const { CheckInGuide, guideOf } = await import("../src/client/board/check-in-guide.tsx");
const { Board } = await import("../src/client/board/board.tsx");

vi.hoisted(() => {
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

beforeAll(async () => {
  await applyLanguages(["en"]);
});
afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

const TODAY = "2026-12-24";
const ago = (n: number) => new Date(Date.UTC(2026, 11, 24 - n)).toISOString().slice(0, 10);
const run = (period: number, ...days: number[]) => {
  const r = checkIn(days.map(ago), period, TODAY);
  return [r.state, r.left, r.visits];
};

describe("check-in periods", () => {
  it("keeps a visit good until the day the next one is due, and knows when that day has passed", () => {
    expect(run(7, 4)).toEqual(["done", 3, 1]);
    expect(run(7, 5)).toEqual(["done", 2, 1]);
    expect(run(7, 6)).toEqual(["done", 1, 1]);
    expect(run(7, 7)).toEqual(["due", 0, 1]);
    expect(run(7, 8)).toEqual(["late", -1, 1]);
  });

  it("counts the days someone came, and a long gap takes none of them away", () => {
    expect(run(28, 0, 0, 1)).toEqual(["done", 28, 2]);
    expect(run(7, 0, 90, 200)).toEqual(["done", 7, 3]);
    expect(run(7, 90, 200)).toEqual(["late", -83, 2]);
  });

  it("has nothing to show without a visit", () => {
    expect(run(7)).toEqual(["none", 0, 0]);
  });
});

function spoken(card?: Element) {
  const copy = card?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll("[aria-hidden]") ?? []) hidden.remove();
  return copy?.textContent;
}

it("shows a station's latest result with its unit, also once its stamp has run out", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 12), toFake: ["Date"] });
  const at = (n: number) => new Date(2026, 11, 24 - n, 9).getTime();
  const fig = (label: string, value: string, unit: string) => ({ label, value, unit, days: [] });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () =>
    createRoot(host).render(
      <CheckIns
        go={vi.fn()}
        visits={{ seca: [at(6)], dynamo: [at(90)], fd: [], bike: [] }}
        heads={{ seca: fig("Skeletal muscle mass", "30.0", "kg"), dynamo: fig("Right, best", "429", "N"), fd: null, bike: null }}
      />,
    ),
  );
  expect([...host.querySelectorAll("button")].map(spoken)).toEqual([
    "Body Fat & Muscle30.0 kgSkeletal muscle massChecked in Dec 18Next in 22 days",
    "Grip Strength429 NRight, best90 days since your last visit",
    "Jump & PowerHow high you can jumpNot tested yet",
    "VO2 maxHow well your body uses oxygenNot tested yet",
  ]);
});

it("titles each station by what it tests and opens it", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 12), toFake: ["Date"] });
  const at = (n: number) => new Date(2026, 11, 24 - n, 9).getTime();
  const go = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () =>
    createRoot(host).render(<CheckIns go={go} visits={{ seca: [at(6), at(30)], dynamo: [], fd: [at(12), at(26)], bike: [at(30)] }} />),
  );
  const cards = [...host.querySelectorAll("button")];
  expect(cards.map(spoken)).toEqual([
    "Body Fat & MuscleSECA mBCA ProChecked in Dec 18Next in 22 days",
    "Grip StrengthHow strong your grip isNot tested yet",
    "Jump & PowerVALD ForceDecksChecked in Dec 12Next in 2 days",
    "VO2 maxKICKR BIKE SHIFT30 days since your last visit",
  ]);
  expect(host.querySelector("a")).toBeNull();
  const dates = [...host.querySelectorAll("svg .h-st-d")].map((d) => d.textContent);
  expect(dates).toEqual(["Dec 18", "Dec 18", "Dec 12", "Dec 12"]);
  for (const c of cards) c.click();
  expect(go.mock.calls.flat()).toEqual(["health/seca", "health/check-in/dynamo", "health/fd", "health/check-in/bike"]);
});

it("says a test can be done again on the day it is due", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 12), toFake: ["Date"] });
  const visits = { seca: [], dynamo: [], fd: [], bike: [new Date(2026, 11, 17, 9).getTime()] };
  const go = vi.fn();
  const host = await draw(<CheckIns go={go} visits={visits} />);
  const card = host.querySelectorAll("button")[3];
  expect(spoken(card)).toBe("VO2 maxKICKR BIKE SHIFTYou can test again today");
  card?.click();
  expect(go.mock.calls).toEqual([["health/check-in/bike"]]);
});

it("points to the testing place instead of four empty cards", async () => {
  localStorage.removeItem("health:stations-seen");
  const open = async () => {
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => createRoot(host).render(<CheckIns go={vi.fn()} visits={{ seca: [], dynamo: [], fd: [], bike: [] }} />));
    return host;
  };
  const host = await open();
  expect(host.querySelector("h2")?.textContent).toBe("Get tested at Zuzalu Longevity Building");
  expect([...host.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Confirm"]);
  const map = host.querySelector("a");
  expect([map?.textContent?.trim(), map?.getAttribute("href"), map?.target]).toEqual([
    "Directions in Google Maps",
    "https://maps.app.goo.gl/uhbgd1BNYyjgz4Gr5?g_st=ic",
    "_blank",
  ]);
  act(() => host.querySelector("button")?.click());
  expect(host.querySelector("h2")).toBeNull();
  expect(host.querySelectorAll(".h-ci-c")).toHaveLength(4);
  expect(document.activeElement).toBe(host.querySelector(".h-ci-c"));
  const later = await open();
  expect(later.querySelectorAll(".h-ci-c")).toHaveLength(4);
  const icon = later.querySelector("a");
  expect([icon?.textContent, icon?.getAttribute("aria-label"), icon?.getAttribute("href")]).toEqual([
    "",
    "Directions in Google Maps",
    "https://maps.app.goo.gl/uhbgd1BNYyjgz4Gr5?g_st=ic",
  ]);
});

it("reads a visit from a fast clock as today on the stamp", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 12), toFake: ["Date"] });
  const host = document.createElement("div");
  document.body.append(host);
  const visits = { seca: [], dynamo: [], fd: [], bike: [new Date(2027, 0, 1, 1).getTime()] };
  await act(async () => createRoot(host).render(<CheckIns go={vi.fn()} visits={visits} />));
  expect(spoken(host.querySelectorAll("button")[3])).toContain("Checked in Dec 31Next in 7 days");
});

async function draw(node: React.ReactNode) {
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => createRoot(host).render(node));
  return host;
}

it("guides to the right checkpoint, rejects a stray code and opens the device's code once", async () => {
  const go = vi.fn();
  const deps = { devicePrefix: "https://city.test/health/d/", shell: { go }, libLink: { put: vi.fn() } } as unknown as Deps;
  for (const [i, kind] of (["seca", "dynamo", "fd", "bike"] as const).entries()) {
    expect(guideOf(`check-in/${kind}`)).toBe(kind);
    const host = await draw(<CheckInGuide deps={deps} kind={kind} back={() => {}} report={() => {}} />);
    expect(host.textContent).toContain(`Go to #${i + 1} checkpoint `);
    expect(atob(host.querySelector("img")?.src.split(",")[1] ?? "")).toContain(`<title>Checkpoint ${i + 1}</title>`);
  }
  expect(guideOf("check-in/other")).toBeNull();
  await act(async () => scan("hello"));
  expect(document.body.textContent).toContain("This code isn’t valid");
  expect(go).not.toHaveBeenCalled();
  await act(async () => {
    scan("https://zuchiangmai.com/health/s/kickr-01");
    scan("https://zuchiangmai.com/health/s/kickr-01");
  });
  expect(go.mock.calls).toEqual([["health/s/kickr-01"]]);
});

it.each(["sleepSummary", "cvdRecord"])("says when %s can't be read, offers another try", async (broken) => {
  const never = () => new Promise(() => {});
  const rpc = {
    sleepSummary: never,
    cvdRecord: never,
    fitRides: async () => [],
    [broken]: async () => {
      throw new Error("read");
    },
  };
  const deps = { db: { rpc, revision: () => 0 }, profile: { get: async () => ({}) } } as unknown as Deps;
  const reload = vi.fn();
  let keys = "";
  const host = await draw(
    <Board deps={deps} go={vi.fn()} stamp={0} on reload={reload}>
      {(cards) => {
        keys = cards?.map((c) => c.key).join() ?? "";
        return cards?.find((c) => c.key === "unread")?.node;
      }}
    </Board>,
  );
  expect(keys).toBe("sleep,unread");
  expect(host.textContent).toContain("Can’t read the data.");
  host.querySelector("button")?.click();
  expect(reload).toHaveBeenCalled();
});

describe("the stamp given after a test", () => {
  const NOW = new Date(2026, 11, 24, 12).getTime();
  const at = (n: number, hour = 9) => new Date(2026, 11, 24 - n, hour).getTime();
  const visits = (o: Partial<Parameters<typeof dueStamps>[0]>) => ({ seca: [], dynamo: [], fd: [], bike: [], ...o });

  it("is due once for each new day of testing, while the card would show a stamp", () => {
    expect(dueStamps(visits({ bike: [at(0)], seca: [at(3)] }), {}, NOW)).toEqual({ bike: at(0), seca: at(3) });
    expect(dueStamps(visits({ bike: [at(0)] }), { bike: at(0) }, NOW)).toEqual({});
    expect(dueStamps(visits({ bike: [at(0), at(0, 11)] }), { bike: at(0) }, NOW)).toEqual({});
    expect(dueStamps(visits({ bike: [at(0), at(4)] }), { bike: at(4) }, NOW)).toEqual({ bike: at(0) });
    expect(dueStamps(visits({ bike: [at(6)] }), {}, NOW)).toEqual({ bike: at(6) });
    expect(dueStamps(visits({ bike: [at(7)] }), {}, NOW)).toEqual({});
  });

  it("isn't given again each day because a device's clock ran ahead", () => {
    const ahead = at(-5);
    expect(dueStamps(visits({ bike: [ahead] }), { bike: ahead }, NOW)).toEqual({});
  });

  const award = (o: object = {}) => ({ due: { bike: at(0) }, hold: false, opened: vi.fn(), landed: vi.fn(), showing: vi.fn(), ...o });
  const watched: Element[] = [];
  const eyes = () => {
    const see: (() => void)[] = [];
    watched.length = 0;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(run: (e: { intersectionRatio: number }[]) => void) {
          see.push(() => run([{ intersectionRatio: 0.6 }]));
        }
        observe(el: Element) {
          watched.push(el);
        }
        disconnect() {}
      },
    );
    return see;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("waits until the cards are seen, records it when it lands, and leaves the stamp on the card", async () => {
    vi.useFakeTimers({ now: NOW });
    const see = eyes();
    const a = award();
    const host = await draw(<CheckIns go={vi.fn()} visits={visits({ bike: [at(0), at(20)] })} award={a} />);
    const card = () => host.querySelectorAll(".h-ci-c")[3];
    expect(card()?.querySelector(".h-ci-s svg")).toBeNull();
    expect(host.querySelector("dialog")).toBeNull();
    expect(watched).toEqual([card()]);
    await act(async () => see[0]?.());
    const dialog = host.querySelector("dialog");
    expect(dialog?.open).toBe(true);
    expect(dialog?.querySelector("h2")?.textContent).toBe("Well done.");
    expect(spoken(dialog?.querySelector("li") ?? undefined)).toBe("Checked in Dec 24VO2 maxKICKR BIKE SHIFTStamp 2");
    expect(a.opened).toHaveBeenCalledWith({ bike: at(0) });
    expect(a.showing.mock.calls).toEqual([[true]]);
    expect(a.landed).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTime(1000));
    expect(a.landed.mock.calls).toEqual([[{ bike: at(0) }]]);
    await act(async () => dialog?.querySelector("button")?.click());
    expect(host.querySelector("dialog")).toBeNull();
    expect(a.landed).toHaveBeenCalledTimes(1);
    expect(a.showing).toHaveBeenLastCalledWith(false);
    expect(document.activeElement).toBe(card());
  });

  it("holds back while something else is open, and just shows the stamp where the effect can't run", async () => {
    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    const see = eyes();
    await draw(<CheckIns go={vi.fn()} visits={visits({ bike: [at(0)] })} award={award({ hold: true })} />);
    expect(see).toHaveLength(0);
    vi.stubGlobal("IntersectionObserver", undefined);
    const a = award();
    const host = await draw(<CheckIns go={vi.fn()} visits={visits({ bike: [at(0)] })} award={a} />);
    expect(a.landed).toHaveBeenCalledWith({ bike: at(0) });
    expect(host.querySelectorAll(".h-ci-c")[3]?.querySelector(".h-ci-s svg")).toBeTruthy();
    expect(host.querySelector("dialog")).toBeNull();
  });
});

describe("what a card says about the last test", () => {
  const track = (...points: [daysAgo: number, v: number][]) => ({
    label: "",
    value: "",
    unit: "N",
    days: points.map(([n, v]) => ({ at: Date.parse(`${ago(n)}T09:00:00Z`), tz: 0, v })),
  });

  it("always compares on the day of a test, also when nothing really changed", () => {
    expect(newsOf("dynamo", track([30, 400], [0, 404]), TODAY)).toBe("About the same as last time.");
    expect(newsOf("dynamo", track([30, 400], [1, 404]), TODAY)).toBeNull();
  });

  it("keeps a real change for a week, then leaves the line to the next test", () => {
    expect(newsOf("dynamo", track([30, 300], [6, 400]), TODAY)).toBe("About 100 N higher than last time.");
    expect(newsOf("dynamo", track([30, 300], [7, 400]), TODAY)).toBeNull();
  });

  it("has nothing to compare after one test, or for a test without a line", () => {
    expect(newsOf("dynamo", track([0, 300]), TODAY)).toBeNull();
    expect(newsOf("dynamo", track(), TODAY)).toBeNull();
    expect(newsOf("dynamo", null, TODAY)).toBeNull();
  });
});

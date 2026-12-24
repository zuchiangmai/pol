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

const { CheckIns, checkIn } = await import("../src/client/board/check-ins.tsx");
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
  return [r.state, r.left, r.streak, r.dots.map((d) => (d ? "x" : "-")).join("")];
};

describe("check-in periods", () => {
  it("asks for the next visit two days ahead and calls it late the day after it was due", () => {
    expect(run(7, 4)).toEqual(["done", 3, 1, "-----x"]);
    expect(run(7, 5)).toEqual(["due", 2, 1, "-----x"]);
    expect(run(7, 7)).toEqual(["due", 0, 1, "-----x"]);
    expect(run(7, 8)).toEqual(["late", -1, 0, "----x-"]);
    expect(run(7, 14)).toEqual(["late", -7, 0, "----x-"]);
    expect(run(7, 15)).toEqual(["late", -8, 0, "---x--"]);
  });

  it("counts whole periods, not visits", () => {
    expect(run(28, 0, 0, 1)).toEqual(["done", 28, 1, "-----x"]);
    expect(run(7, 0, 7, 14)).toEqual(["done", 7, 3, "---xxx"]);
    expect(run(7, 0, 14)).toEqual(["done", 7, 1, "---x-x"]);
    expect(run(7, ...Array.from({ length: 70 }, (_, i) => i))).toEqual(["done", 7, 10, "xxxxxx"]);
  });

  it("breaks the row at a late visit, and an extra visit never shortens it", () => {
    expect(run(7, 0, 13)[2]).toBe(1);
    expect(run(7, 0, 8, 15)[2]).toBe(1);
    expect(run(7, 0, 1, 14)[2]).toBe(1);
    expect(run(7, 1, 8, 15)[2]).toBe(3);
    expect(run(7, 0, 1, 8, 15)[2]).toBe(3);
  });

  it("has nothing to show without a visit", () => {
    expect(run(7)).toEqual(["none", 0, 0, "------"]);
  });
});

function spoken(card?: Element) {
  const copy = card?.cloneNode(true) as Element | undefined;
  for (const hidden of copy?.querySelectorAll("[aria-hidden]") ?? []) hidden.remove();
  return copy?.textContent;
}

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
    "Grip StrengthVALD DynaMo PlusNo check-ins yet",
    "Jump & PowerVALD ForceDecksDue in 2 days 2 in a row",
    "VO2 MaxKICKR BIKE SHIFTLast visit Nov 24 · 23 days overdue",
  ]);
  expect(host.querySelector("a")).toBeNull();
  const dates = [...host.querySelectorAll("svg .h-st-d")].map((d) => d.textContent);
  expect(dates).toEqual(["Dec 18", "Dec 18"]);
  for (const c of cards) c.click();
  expect(go.mock.calls.flat()).toEqual(["health/seca", "health/check-in/dynamo", "health/check-in/fd", "health/check-in/bike"]);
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
    const host = await draw(<CheckInGuide deps={deps} kind={kind} back={() => {}} />);
    expect(host.textContent).toContain(`Go to checkpoint ${i + 1} `);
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

it.each(["sleepSummary", "cvdRecord"])("says when %s can't be read, offers another try and keeps the saved order", async (broken) => {
  const never = () => new Promise(() => {});
  const rpc = {
    sleepSummary: never,
    cvdRecord: never,
    fitRides: async () => [],
    getSettings: async () => ({ "board.order": "cvd,sleep" }),
    [broken]: async () => {
      throw new Error("read");
    },
  };
  const deps = { db: { rpc }, profile: { get: async () => ({}) } } as unknown as Deps;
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
  expect(keys).toBe("cvd,sleep,unread");
  expect(host.textContent).toContain("Can’t read the data.");
  host.querySelector("button")?.click();
  expect(reload).toHaveBeenCalled();
});

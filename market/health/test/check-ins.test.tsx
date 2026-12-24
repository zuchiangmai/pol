// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CheckIns, checkIn } from "../src/client/board/check-ins.tsx";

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

  it("has nothing to show without a visit", () => {
    expect(run(7)).toEqual(["none", 0, 0, "------"]);
  });
});

it("titles each station by what it tests, opens it, and counts this month's stations", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 24, 12), toFake: ["Date"] });
  const at = (n: number) => new Date(2026, 11, 24 - n, 9).getTime();
  const go = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () =>
    createRoot(host).render(<CheckIns go={go} visits={{ seca: [at(6), at(30)], dynamo: [], fd: [at(12), at(26)], bike: [at(30)] }} />),
  );
  expect(host.querySelector("header")?.textContent).toBe("Body check-insThis month 2 / 4");
  expect(host.querySelectorAll(".h-ci-bar [data-on]")).toHaveLength(2);
  const cards = [...host.querySelectorAll("button")];
  expect(cards.map((c) => c.textContent)).toEqual([
    "Body CompositionSECA mBCA ProChecked in Dec 18Next in 22 days",
    "Strength & MobilityVALD DynaMo PlusNo check-ins yet",
    "Jump PerformanceVALD ForceDecksDue in 2 days 2 in a row",
    "Cycling PowerKICKR BIKE SHIFTLast visit Nov 24 · 23 days overdue",
  ]);
  cards[1]?.click();
  expect(go).toHaveBeenCalledWith("health/s/dynamo-01");
});

it("reads a visit from a fast clock as today, on the stamp and in the month", async () => {
  vi.useFakeTimers({ now: new Date(2026, 11, 31, 12), toFake: ["Date"] });
  const host = document.createElement("div");
  document.body.append(host);
  const visits = { seca: [], dynamo: [], fd: [], bike: [new Date(2027, 0, 1, 1).getTime()] };
  await act(async () => createRoot(host).render(<CheckIns go={vi.fn()} visits={visits} />));
  expect(host.querySelector("header")?.textContent).toContain("1 / 4");
  expect(host.querySelectorAll("button")[3]?.textContent).toContain("Checked in Dec 31Next in 7 days");
});

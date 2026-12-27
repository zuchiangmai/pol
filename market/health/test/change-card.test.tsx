// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { BikeReport } from "../src/client/devices/bike/bike-report.tsx";
import { ChangeCard } from "../src/client/devices/change-card.tsx";
import { DynamoReport } from "../src/client/devices/dynamo/dynamo-report.tsx";
import { sessionsOf } from "../src/client/devices/forcedecks/fd-model.ts";
import { FdReport } from "../src/client/devices/forcedecks/fd-report.tsx";
import { SecaReport } from "../src/client/devices/seca/seca.tsx";

vi.hoisted(() => {
  process.env.TZ = "UTC";
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(async () => void (await applyLanguages(["en"])));
afterEach(() => document.body.replaceChildren());

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 9, 1, 3);
const mount = async (node: React.ReactNode) => {
  const box = document.createElement("div");
  document.body.append(box);
  await act(async () => createRoot(box).render(node));
  return box;
};
const card = async (...v: number[]) => {
  const readings = v.map((x, i) => ({ v: x, at: T0 + i * 7 * DAY, tz: 0 }));
  const box = await mount(
    <ChangeCard
      lines={[{ key: "a", label: "Muscle", readings }]}
      latest
      rule={{ noise: { fixed: 1 }, pick: "last", unit: "kg", digits: 1 }}
    />,
  );
  return { box, said: box.querySelector(".h-chg-l")?.textContent, note: box.querySelector(".h-note")?.textContent };
};

test("states the change plainly, and is surer the more tests there are", async () => {
  const one = (await card(30)).box;
  expect(one.textContent).toBe("Over timeMuscle30.0 kgStarting point, Oct 1, 2026Your next test will be compared with this one.");
  expect(one.querySelector(".h-chg-plot")).toBeNull();
  expect((await card()).box.childElementCount).toBe(0);
  const two = await card(30, 34);
  expect(two.said).toBe("Muscle34.0 kgAbout 4.0 kg higher than last time.");
  expect(two.note).toBe("A few more tests will make it clearer. Tests compare best at the same time of day and in the same state.");
  expect(two.box.querySelector(".h-chg-plot")).toBeNull();
  expect([...two.box.querySelectorAll(".h-chg-two li")].map((x) => x.textContent)).toEqual(["Oct 1, 202630.0 kg", "Oct 8, 202634.0 kg"]);
  const four = await card(30, 30, 30, 26);
  expect([four.said, four.note]).toEqual(["Muscle26.0 kgAbout 4.0 kg lower than before.", "A few more tests will make it clearer."]);
  const six = await card(30, 30, 30, 34, 34, 34);
  expect([six.said, six.note]).toEqual(["Muscle34.0 kgAbout 4.0 kg higher than when you started.", undefined]);
  expect(six.box.querySelector(".h-chg-from")).toBeTruthy();
  const calm = await card(30, 30, 30, 30, 30, 31);
  expect([calm.said, calm.note]).toEqual(["Muscle31.0 kgAbout the same as when you started.Highest so far", undefined]);
  expect([...calm.box.querySelectorAll(".visually-hidden li")].at(-1)?.textContent).toBe("Muscle Nov 5, 2026 31.0 kg");
});

test("the grip report judges each hand alone, and other movements have no chart", async () => {
  const hand = (n: number, side: "left" | "right", best: number, movement = "grip", mode: "force" | "rom" = "force") => ({
    source_id: 1,
    uid: "t",
    device: "dynamo-01",
    start_ms: T0 + n * DAY,
    end_ms: T0 + n * DAY + 20_000,
    tz_min: 0,
    side,
    movement,
    mode,
    best,
    bad_s: 0,
    reps: 3,
  });
  const show = (tests: ReturnType<typeof hand>[]) => mount(<DynamoReport tests={tests} series={async () => []} back={() => {}} />);
  const both = await show([hand(0, "left", 300), hand(7, "left", 370), hand(0, "right", 300), hand(7, "right", 305)]);
  expect([...both.querySelectorAll(".h-chg-l li")].map((x) => x.textContent)).toEqual([
    "Left370 NAbout 70 N higher than last time.",
    "Right305 NAbout the same as last time.",
  ]);
  const one = await show([hand(0, "left", 300), hand(7, "left", 370), hand(7, "right", 305)]);
  expect(one.querySelectorAll(".h-chg-l li")).toHaveLength(1);
  const angle = await show([hand(0, "left", 140, "shoulder_flexion", "rom"), hand(7, "left", 160, "shoulder_flexion", "rom")]);
  expect(angle.querySelector(".h-chg")).toBeNull();
});

test("the body report shows one chart for muscle, not one on every card", async () => {
  const scan = (n: number, smm: number) => ({
    start_ms: T0 + n * DAY,
    tz_min: 0,
    device: "seca-mbca-01",
    values: { "x:body_skeletal_muscle_mass": smm, "loinc:41982-0": 20 + n, "loinc:29463-7": 70 + n },
  });
  const box = await mount(<SecaReport scans={[scan(21, 31), scan(14, 30), scan(7, 28.2), scan(0, 28)]} back={() => {}} />);
  expect(box.querySelectorAll("figure")).toHaveLength(0);
  expect(box.querySelectorAll(".h-chg-plot")).toHaveLength(1);
  expect(box.querySelector(".h-chg-l")?.textContent).toBe("Skeletal muscle mass31.0 kgAbout 2.8 kg higher than before.Highest so far");
});

test("a station's own name is a heading once, and every report has the same history button and banner", async () => {
  const start = (n: number) => ({ start_ms: T0 + n * DAY, end_ms: T0 + n * DAY + 1_200_000, tz_min: 0 });
  const jump = (n: number) => ({
    ...start(n),
    uid: "t",
    device: "forcedecks-01",
    test: "cmj",
    values: { "x:fd/cmj/jump_height_imp_mom": 25 + n },
  });
  const pull = (n: number) => ({
    ...start(n),
    source_id: 1,
    uid: "t",
    device: "dynamo-01",
    side: "left" as const,
    movement: "grip",
    mode: "force" as const,
    best: 300 + n,
    bad_s: 0,
    reps: 3,
  });
  const ride = (n: number) => ({
    ...start(n),
    source_id: 1,
    uid: "t",
    device: "kickr-bike-01",
    values: {},
    np: null,
    fitness: { efforts: [{ power: 140, hr: 138, late: false }], peak: null, hasHr: true, kg: { value: 75, at: T0 }, rest: 60 },
  });
  const scan = (n: number) => ({ ...start(n), device: "s", values: { "x:body_skeletal_muscle_mass": 30, "loinc:41982-0": 20 } });
  const rider = { birth: "1986-05", bpMed: false, pregnant: false, careful: false };
  const back = () => {};
  const none = async () => null;
  for (const [title, page] of [
    ["Body Fat & Muscle", <SecaReport key="s" scans={[scan(7), scan(0)]} back={back} />],
    ["Grip Strength", <DynamoReport key="d" tests={[pull(7), pull(0)]} series={async () => []} back={back} />],
    ["Jump & Power", <FdReport key="f" sessions={sessionsOf([jump(0), jump(7)])} back={back} />],
    ["VO2 max", <BikeReport key="b" rides={[ride(7), ride(0)]} series={none} rider={rider} go={back} back={back} />],
  ] as const) {
    const box = await mount(page);
    const heads = [...box.querySelectorAll("h1, h2, h3")].map((x) => x.textContent?.toLowerCase());
    expect(heads.filter((x) => x === title.toLowerCase())).toHaveLength(1);
    const first =
      title === "Body Fat & Muscle"
        ? ["skeletal muscle mass", "body fat percentage", "visceral adipose tissue", "over time"]
        : ["over time"];
    expect(heads.slice(1, 1 + first.length)).toEqual(first);
    expect(box.querySelector(".h-top p")?.textContent).toMatch(/ · Oct 8, 2026$/);
    const button = box.querySelector<HTMLButtonElement>('.h-top-r [aria-label="History"]');
    await act(async () => button?.click());
    const rows = box.querySelectorAll<HTMLButtonElement>(".h-sec-hist li button");
    expect(rows).toHaveLength(2);
    await act(async () => rows[1]?.click());
    expect(box.querySelector(".h-banner")?.textContent).toContain("Oct 1, 2026");
    expect(box.querySelector(".h-chg")).toBeNull();
    expect(box.textContent).not.toContain("Only one day of data");
  }
});

test("a ride without a result shows its figures first, then why", async () => {
  const ride = {
    source_id: 1,
    uid: "t",
    device: "kickr-bike-01",
    start_ms: T0,
    end_ms: T0 + 1_200_000,
    tz_min: 0,
    values: {},
    np: null,
    fitness: { efforts: [], peak: null, hasHr: false, kg: null, rest: null },
  };
  const rider = { birth: "1986-05", bpMed: false, pregnant: false, careful: false };
  const box = await mount(<BikeReport rides={[ride]} series={async () => null} rider={rider} go={() => {}} back={() => {}} />);
  expect([...box.querySelectorAll("h2")].map((x) => x.textContent)).toEqual(["Ride details", "This ride’s result"]);
});

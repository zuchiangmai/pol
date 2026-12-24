// @vitest-environment happy-dom

import { applyLanguages } from "@pol/locale/words";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { ChangeCard } from "../src/client/devices/change-card.tsx";
import { DynamoReport } from "../src/client/devices/dynamo/dynamo-report.tsx";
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
    <ChangeCard name="Muscle" lines={[{ key: "a", readings }]} pick="last" noise={{ fixed: 1 }} unit="kg" digits={1} />,
  );
  return { box, said: box.querySelector(".h-chg-l")?.textContent, note: box.querySelector(".h-note")?.textContent };
};

test("states the change plainly, and is surer the more tests there are", async () => {
  expect((await card(30)).box.childElementCount).toBe(0);
  const two = await card(30, 34);
  expect(two.said).toBe("34.0 kgAbout 4.0 kg higher than last time.");
  expect(two.note).toBe("A few more tests will make it clearer. Tests compare best at the same time of day and in the same state.");
  const four = await card(30, 30, 30, 26);
  expect([four.said, four.note]).toEqual(["26.0 kgAbout 4.0 kg lower than before.", "A few more tests will make it clearer."]);
  const six = await card(30, 30, 30, 34, 34, 34);
  expect([six.said, six.note]).toEqual(["34.0 kgAbout 4.0 kg higher than when you started.", undefined]);
  expect(six.box.querySelector(".h-chg-from")).toBeTruthy();
  const calm = await card(30, 30, 30, 30, 30, 31);
  expect([calm.said, calm.note]).toEqual(["31.0 kgAbout the same as when you started.", undefined]);
  expect([...calm.box.querySelectorAll(".visually-hidden li")].at(-1)?.textContent).toBe("Nov 5, 2026 31.0 kg");
});

test("the grip report judges each hand alone, and other movements have no chart", async () => {
  const hand = (n: number, side: "left" | "right", best: number, movement = "grip", mode: "force" | "rom" = "force") => ({
    source_id: 1,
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
  expect(box.querySelector(".h-chg-l")?.textContent).toBe("31.0 kgAbout 2.8 kg higher than before.");
});

// @vitest-environment happy-dom
import { applyLanguages } from "@pol/locale/words";
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { BikeReport } from "../src/client/devices/bike/bike-report.tsx";
import { DynamoReport } from "../src/client/devices/dynamo/dynamo-report.tsx";
import { sessionsOf } from "../src/client/devices/forcedecks/fd-model.ts";
import { FdReport } from "../src/client/devices/forcedecks/fd-report.tsx";
import type { Kind } from "../src/client/devices/registry.tsx";
import { SecaReport } from "../src/client/devices/seca/seca.tsx";
import { StampBookProvider } from "../src/client/devices/visit/book.ts";

vi.hoisted(() => {
  process.env.TZ = "UTC";
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
beforeAll(() => applyLanguages(["en"]));
afterEach(() => document.body.replaceChildren());

const T0 = Date.UTC(2026, 9, 1, 9);
const DAY = 86_400_000;
const at = (n: number) => ({ start_ms: T0 + n * DAY, end_ms: T0 + n * DAY + 1_200_000, tz_min: 0 });
const scan = (n: number) => ({ ...at(n), device: "s", values: { "x:body_skeletal_muscle_mass": 30, "loinc:41982-0": 20 } });
const pull = (n: number) => ({
  ...at(n),
  source_id: 1,
  uid: "t",
  device: "dynamo-01",
  side: "left" as const,
  movement: "grip",
  mode: "force" as const,
  best: 300,
  bad_s: 0,
  reps: 3,
});
const jump = (n: number) => ({ ...at(n), uid: "t", device: "fd-01", test: "cmj", values: { "x:fd/cmj/jump_height_imp_mom": 25 } });
const ride = (n: number, efforts: { power: number; hr: number; late: boolean }[]) => ({
  ...at(n),
  source_id: 1,
  uid: "t",
  device: "kickr-bike-01",
  values: {},
  np: null,
  fitness: { efforts, peak: null, hasHr: true, kg: { value: 75, at: T0 }, rest: 60 },
});
const rider = { birth: "1986-05", bpMed: false, pregnant: false, careful: false };
const back = () => {};
const bike = (efforts: { power: number; hr: number; late: boolean }[]) => (
  <BikeReport rides={[ride(7, efforts), ride(0, efforts)]} series={async () => null} rider={rider} go={back} back={back} />
);
const PAGES: readonly (readonly [Kind, string, RegExp, ReactElement])[] = [
  ["seca", "Skeletal muscle mass", /^30\.00 kg/, <SecaReport key="s" scans={[scan(7), scan(0)]} back={back} />],
  ["dynamo", "Peak force", /^300 N/, <DynamoReport key="d" tests={[pull(7), pull(0)]} series={async () => []} back={back} />],
  ["fd", "Jump height", /^25 cm|^25\.0 cm/, <FdReport key="f" sessions={sessionsOf([jump(0), jump(7)])} back={back} />],
  ["bike", "Maximal oxygen uptake", /^\d+ mL\/kg\/min/, bike([{ power: 140, hr: 138, late: false }])],
];

const show = async (page: ReactElement, stamped: Partial<Record<Kind, number>>) => {
  const box = document.createElement("div");
  document.body.append(box);
  const book = { results: { scans: null, fd: null, rides: null, dynamo: null }, stamped, reviews: 0, keep: back };
  await act(async () => createRoot(box).render(<StampBookProvider value={book}>{page}</StampBookProvider>));
  await act(async () => {});
  return [...box.querySelectorAll<HTMLElement>(".h-sec")];
};

test.each(PAGES)("the %s report opens with its result, the day's stamp beside it, then the history", async (kind, title, value, page) => {
  const [first, second] = await show(page, { [kind]: T0 + 7 * DAY });
  expect(first?.getAttribute("aria-label")).toBe(title);
  expect(first?.querySelector(".h-sec-vrow")?.textContent).toMatch(value);
  expect(first?.querySelector(".h-sec-vrow .h-res-stamp")?.textContent).toContain("Oct 8");
  expect(first?.querySelector(".h-sec-why")).not.toBeNull();
  expect(second?.querySelector("h2")?.textContent).toBe("Over time");
});

test.each(PAGES)("the %s report has no stamp for a visit that was never stamped", async (kind, _title, _value, page) => {
  for (const stamped of [{}, { [kind]: T0 }]) expect((await show(page, stamped))[0]?.querySelector(".h-res-stamp")).toBeNull();
});

test("a stamped ride too short for a result keeps its stamp beside the reason", async () => {
  const [first] = await show(bike([]), { bike: T0 + 7 * DAY });
  expect(first?.querySelector(".h-sec-v")).toBeNull();
  expect(first?.querySelector(".h-sec-vrow .h-res-stamp")).not.toBeNull();
});

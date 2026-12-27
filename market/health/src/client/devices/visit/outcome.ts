import { domain, fmt } from "@pol/locale/words";
import { localToday } from "../../day.ts";
import type { BodyScan } from "../../lib/health/db/lab-results.ts";
import type { BikeRide } from "../../lib/health/lab/bike.ts";
import type { DynamoMode, DynamoTest } from "../../lib/health/lab/dynamo.ts";
import { type Rider, rideVo2, vo2Text, whyText } from "../bike/bike-vo2.tsx";
import { clockOf } from "../clock.ts";
import { asymmetry } from "../dynamo/dynamo-model.ts";
import { bestOf, type FdSession, figureOf, isSound, KEY } from "../forcedecks/fd-model.ts";
import type { Kind } from "../registry.tsx";
import { C, numOf, type Segment, SSMM } from "../seca/seca-model.ts";
import { type Arc, evenly, handArcs, jumpArcs, PARTS, rideArcs } from "./ring.ts";

const t = domain("health");

export const CLOCKS_MS = 2 * 60_000;
const VISIT_MS = 30 * 60_000;
const LISTED = 3;

export interface Results {
  scans: readonly BodyScan[] | null;
  fd: readonly FdSession[] | null;
  rides: readonly BikeRide[] | null;
  dynamo: readonly DynamoTest[] | null;
}

export type Test =
  | { kind: "seca"; device: string; at: number }
  | { kind: "fd"; device: string; ids: readonly string[]; since: number | null }
  | { kind: "dynamo"; device: string; uid: string; movement: string; mode: DynamoMode; at: number }
  | { kind: "bike"; uid: string; rider: Rider | null | undefined };

export interface Figure {
  label: string;
  value: string;
  unit: string;
}

export interface Outcome {
  kind: Kind;
  at: number;
  figures: Figure[];
  arcs: Arc[];
  count?: number;
  parts?: Segment[];
  note?: string;
}

export const fixed = (v: number, digits: number): string => fmt.number(v, { minimumFractionDigits: digits, maximumFractionDigits: digits });

function scanned(scans: readonly BodyScan[], test: Test & { kind: "seca" }): Outcome | null {
  const s = scans.find((x) => x.start_ms === test.at && x.device === test.device);
  if (!s) return null;
  const parts = PARTS.filter((p) => numOf(s, SSMM[p]) !== null);
  const figures = [
    { label: t("Skeletal muscle mass"), code: C.smm, unit: "kg" },
    { label: t("Body fat"), code: C.fmp, unit: "%" },
    { label: t("Visceral fat"), code: C.vat, unit: "L" },
  ].flatMap(({ label, code, unit }) => {
    const v = numOf(s, code);
    return v === null ? [] : [{ label, value: fixed(v, 1), unit }];
  });
  return { kind: "seca", at: s.start_ms, figures, arcs: evenly(PARTS.map((p) => (parts.includes(p) ? 1 : 0))), parts };
}

export const measuredBefore = (sessions: readonly FdSession[], uid: string, since: number): boolean => {
  const trials = sessions.flatMap((s) => s.trials).filter((x) => x.uid === uid);
  return trials.length > 0 && trials.every((x) => x.start_ms < since - CLOCKS_MS);
};

function jumped(sessions: readonly FdSession[], test: Test & { kind: "fd" }): Outcome | null {
  const { ids, since } = test;
  const mine = sessions
    .flatMap((s) => s.trials)
    .filter((x) => x.device === test.device && (ids.length ? ids.includes(x.uid) : since !== null && x.start_ms >= since - CLOCKS_MS))
    .sort((a, b) => a.start_ms - b.start_ms);
  const newest = mine.at(-1);
  if (!newest) return null;
  const trials = mine.filter((x) => x.uid === newest.uid && x.test === newest.test);
  const count = trials.length;
  const base = { kind: "fd" as const, at: (trials[0] ?? newest).start_ms, arcs: jumpArcs(count), count };
  const code = KEY[newest.test];
  const best = bestOf(trials, newest.test);
  const top = code ? figureOf(trials[best], code) : null;
  if (!code || top === null)
    return { ...base, figures: [{ label: newest.test.toUpperCase(), value: fmt.number(count), unit: t("reps", { $ctx: "unit" }) }] };
  const rest =
    count > LISTED
      ? [{ label: t("Jumps"), value: fmt.number(count), unit: "" }]
      : trials.flatMap((x, i) => {
          const v = figureOf(x, code);
          return i === best || v === null || !isSound(x, newest.test)
            ? []
            : [{ label: t("Jump {k, number}", { k: i + 1 }), value: fixed(v, 1), unit: "cm" }];
        });
  return { ...base, figures: [{ label: t("Best jump"), value: fixed(top, 1), unit: "cm" }, ...rest] };
}

export function handsOf(tests: readonly DynamoTest[], main: DynamoTest) {
  const day = localToday(main.start_ms);
  const alike = tests
    .filter(
      (x) =>
        x.device === main.device &&
        x.mode === main.mode &&
        x.movement === main.movement &&
        x.best !== null &&
        x.start_ms <= main.start_ms &&
        localToday(x.start_ms) === day,
    )
    .sort((a, b) => b.start_ms - a.start_ms);
  const of = (side: "left" | "right") => (main.side === side ? main : alike.find((x) => x.side === side));
  return { left: of("left"), right: of("right") };
}

function gripped(tests: readonly DynamoTest[], test: Test & { kind: "dynamo" }): Outcome | null {
  const alike = tests
    .filter((x) => x.device === test.device && x.mode === test.mode && x.movement === test.movement && x.best !== null)
    .sort((a, b) => b.start_ms - a.start_ms);
  const main = alike.find((x) => x.uid === test.uid) ?? alike.find((x) => Math.abs(test.at - x.start_ms) <= VISIT_MS);
  if (!main) return null;
  const { left, right } = handsOf(tests, main);
  const unit = test.mode === "force" ? "N" : "°";
  const best = (label: string, x: DynamoTest | undefined): Figure[] => (x?.best == null ? [] : [{ label, value: fixed(x.best, 0), unit }]);
  const apart = asymmetry(left?.best ?? null, right?.best ?? null);
  return {
    kind: "dynamo",
    at: main.start_ms,
    figures: [
      ...best(t("Right, best"), right),
      ...best(t("Left, best"), left),
      ...(apart === null ? [] : [{ label: t("Difference"), value: fmt.number(apart), unit: "%" }]),
    ],
    arcs: handArcs(left?.reps ?? 0, right?.reps ?? 0),
  };
}

function rode(rides: readonly BikeRide[], test: Test & { kind: "bike" }): Outcome | null {
  const ride = rides.find((r) => r.uid === test.uid);
  if (!ride || test.rider === undefined) return null;
  const figure = (label: string, v: number | null | undefined, unit: string): Figure[] =>
    v == null ? [] : [{ label, value: fixed(v, 0), unit }];
  const r = test.rider && rideVo2(ride, rides, test.rider);
  const base = { kind: "bike" as const, at: ride.start_ms, arcs: rideArcs(1, r?.ok ? 1 : 0) };
  if (r?.ok)
    return {
      ...base,
      figures: [
        { label: t("VO2 max", { $ctx: "result name" }), value: vo2Text(r.value), unit: "mL/kg/min" },
        ...figure(t("Average heart rate"), ride.values["x:bike/hr_avg"], t("/min")),
      ],
    };
  return {
    ...base,
    figures: [
      ...figure(t("Average power"), ride.values["x:bike/power_avg"], "W"),
      { label: t("Time"), value: clockOf(ride.end_ms - ride.start_ms), unit: "" },
    ],
    ...(r ? { note: whyText(r.why) } : {}),
  };
}

export function outcomeOf(results: Results, test: Test): Outcome | null {
  switch (test.kind) {
    case "seca":
      return results.scans && scanned(results.scans, test);
    case "fd":
      return results.fd && jumped(results.fd, test);
    case "dynamo":
      return results.dynamo && gripped(results.dynamo, test);
    case "bike":
      return results.rides && rode(results.rides, test);
  }
}

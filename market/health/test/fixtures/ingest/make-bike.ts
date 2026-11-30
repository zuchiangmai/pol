import { writeFileSync } from "node:fs";
import { join } from "node:path";

const START = Date.UTC(2026, 10, 1, 2, 0, 0);
const SECONDS = 600;
const END = START + SECONDS * 1000;
const TZ = 480;
const COAST = [300, 310];
const NO_HR = [120, 135];

const uuid7 = (ms: number, tail: string): string => {
  const h = ms.toString(16).padStart(12, "0");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-7000-8000-${tail.padStart(12, "0")}`;
};
const round = (v: number, d: number): number => Math.round(v * 10 ** d) / 10 ** d;
const inside = (i: number, [a, b]: number[]): boolean => i >= (a as number) && i < (b as number);

type Line = { code: string; v: number | null; u: string; t: number; end?: number };
const power: Line[] = [];
const cadence: Line[] = [];
const hr: Line[] = [];
for (let i = 0; i < SECONDS; i++) {
  const t = START + i * 1000;
  const still = i < 5 || inside(i, COAST);
  power.push({ code: "x:bike/power_1s", v: still ? 0 : 150 + (i % 30), u: "W", t });
  cadence.push({ code: "x:bike/cadence_1s", v: still ? 0 : 85 + (i % 7), u: "/min", t });
  if (!inside(i, NO_HR)) hr.push({ code: "x:bike/hr_1s", v: 110 + Math.floor(i / 10), u: "/min", t });
}
const mean = (ls: Line[]) => ls.reduce((s, l) => s + (l.v as number), 0) / ls.length;
const max = (ls: Line[]) => Math.max(...ls.map((l) => l.v as number));
const summary: Line[] = [
  { code: "x:bike/session", v: null, u: "", t: START, end: END },
  { code: "x:bike/distance", v: 4321.5, u: "m", t: START, end: END },
  { code: "x:bike/work", v: round(power.reduce((s, l) => s + (l.v as number), 0) / 1000, 2), u: "kJ", t: START, end: END },
  { code: "x:bike/power_avg", v: round(mean(power), 1), u: "W", t: START },
  { code: "x:bike/power_max", v: max(power), u: "W", t: START },
  { code: "x:bike/cadence_avg", v: round(mean(cadence), 1), u: "/min", t: START },
  { code: "x:bike/hr_avg", v: round(mean(hr), 1), u: "/min", t: START },
  { code: "x:bike/hr_max", v: max(hr), u: "/min", t: START },
];
const obs = [...summary, ...power, ...cadence, ...hr];
const doc = (id: string, lines: Line[]) => ({ v: 1, device: "kickr-01", src: "lab:kickr-01", id, at: START, tz: TZ, obs: lines });

const docs = { ride: doc(uuid7(START, "b1"), obs), ended_at_start: doc(uuid7(START, "b2"), obs.map((l) => (l.code === "x:bike/session" ? { ...l, end: START } : l))) };
const rows: Record<string, number> = {};
for (const l of obs) rows[l.code] = (rows[l.code] ?? 0) + 1;
const pick = (ls: Line[], i: number) => ({ code: (ls[i] as Line).code, t: (ls[i] as Line).t, v: (ls[i] as Line).v });

const out = {
  about:
    "A synthetic KICKR ride as the backend seals it (code table v1), made by make-bike.ts. Each case imports the named docs in order into a fresh database and expects each outcome; for a saved ride, the rows each code wrote and some values.",
  docs,
  cases: [
    {
      name: "ride: 600 s, zero power at the start and while coasting, 15 s without heart rate, samples on both edges",
      docs: ["ride"],
      outcomes: ["saved"],
      written: obs.length,
      rows,
      values: [
        ...summary.map((l) => ({ code: l.code, t: l.t, v: l.v, end: l.end ?? null })),
        { ...pick(power, 0), end: null },
        { ...pick(power, SECONDS - 1), end: null },
        { ...pick(cadence, COAST[0] as number), end: null },
        { ...pick(hr, (NO_HR[0] as number) - 1), end: null },
        { ...pick(hr, NO_HR[0] as number), end: null },
      ],
      missing: [{ code: "x:bike/hr_1s", t: START + (NO_HR[0] as number) * 1000 }],
    },
    {
      name: "review: the session ends where it starts, so the whole result waits for review and nothing is written",
      docs: ["ended_at_start"],
      outcomes: ["review"],
      written: 0,
      rows: {},
      values: [],
      missing: [],
    },
    {
      name: "seen: the same ride delivered twice is taken once",
      docs: ["ride", "ride"],
      outcomes: ["saved", "seen"],
      written: obs.length,
      rows,
      values: [],
      missing: [],
    },
  ],
};
const text = JSON.stringify(out, null, 1).replace(/\{\n\s+"code": [^}]*\}/g, (m) => JSON.stringify(JSON.parse(m)));
writeFileSync(join(import.meta.dirname, "bike-ride.json"), `${text}\n`);

// The one set of made-up data 睡眠's screens are drawn with: each screen's
// HTML is kept in this folder. Ten nights are kept on this device (the 12th
// missing), recorded in a zone eight hours ahead of UTC: the last with its
// stages, the one before with none (a source that says only asleep), the rest
// in light sleep. In the city three residents shared: 鲍勃 his last night
// (two comments on it, one of them the person's own, not sent yet), the person
// the night before last, Cat a week (not sent yet). Times are UTC; the tests
// run with the source words (zh-Hans), on NOW.

export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
export const BOB = "did:zu:q4cm5j2xk7hvn3oaz6t2wbob";
export const CAT = "did:zu:q4cm5j2xk7hvn3oaz6t2wcat";
export const CITY = "did:zu:7m3kqv2wq6xgsvf4e3c5ycity";
export const CITY_NAME = "清迈城";

/** What the city calls people: 鲍勃 has a space here; Cat and the person do not. */
export const NAMES: Readonly<Record<string, string>> = { [BOB]: "鲍勃" };

/** How a person is shown when the city has no name for them: the end of their DID (packages/device names.ts shortName). */
export const short = (did: string): string => (did.length > 10 ? `…${did.slice(-6)}` : did);

export const nameOf = (did: string): string => NAMES[did] ?? short(did);

/** The time the screens are drawn at: noon on the 18th of November 2026, UTC. */
export const NOW = Date.UTC(2026, 10, 18, 12);

const MIN = 60_000;
/** The zone the nights were recorded in, minutes ahead of UTC. */
const OFF = 480;

/** A night kept on this device, as the import works it out (packages/app-kit's SleepNight before; market/sleep's now). */
export interface Night {
  readonly day: string;
  readonly s: number;
  readonly e: number;
  readonly off: number;
  readonly src: string;
  readonly asleep: number;
  readonly awake: number;
  readonly light: number;
  readonly deep: number;
  readonly rem: number;
  readonly eff: number | null;
  readonly mid: number;
  readonly segs: readonly (readonly number[])[];
}

/** Local wall time `hm` on `day` (on the day before, for an evening: from noon on) in the zone, as milliseconds since 1970. */
function at(day: string, hm: string): number {
  const local = Date.parse(`${day}T${hm}:00Z`) - (Number(hm.slice(0, 2)) >= 12 ? 86_400_000 : 0);
  return local - OFF * MIN;
}

interface Shape {
  /** Gone to sleep at, the evening before. */
  readonly bed: string;
  /** Woke at. */
  readonly wake: string;
  /** Minutes awake in between. */
  readonly awake?: number;
  /** Stages: [deep, REM] minutes, the rest light; "none" for a source that says only asleep. */
  readonly stages?: readonly [number, number] | "none";
  readonly eff?: number | null;
}

function night(day: string, shape: Shape): Night {
  const s = at(day, shape.bed);
  const e = at(day, shape.wake);
  const total = Math.round((e - s) / MIN);
  const awake = shape.awake ?? 0;
  const asleep = total - awake;
  const mid = Math.round(((s + e) / 2 + OFF * MIN - Date.parse(`${day}T00:00:00Z`)) / MIN);
  const eff = shape.eff === undefined ? Math.round((asleep / total) * 1000) / 1000 : shape.eff;
  if (shape.stages === "none") {
    return { day, s, e, off: OFF, src: "Pixel Watch", asleep, awake, light: 0, deep: 0, rem: 0, eff, mid, segs: [[0, total, 1]] };
  }
  const [deep, rem] = shape.stages ?? [0, 0];
  const light = asleep - deep - rem;
  const segs: number[][] = [];
  if (deep + rem === 0) segs.push([0, total, 1]);
  else {
    // Light, deep, light, REM, awake, light: a night's usual shape, in that order.
    const lightA = Math.round(light / 3);
    const lightB = Math.round(light / 3);
    const lightC = light - lightA - lightB;
    let t = 0;
    for (const [len, code] of [
      [lightA, 1],
      [deep, 2],
      [lightB, 1],
      [rem, 3],
      [awake, 0],
      [lightC, 1],
    ] as const) {
      if (len > 0) segs.push([t, len, code]);
      t += len;
    }
  }
  return { day, s, e, off: OFF, src: "Apple Watch", asleep, awake, light, deep, rem, eff, mid, segs };
}

/** The nights kept on this device, oldest first. */
export const NIGHTS: readonly Night[] = [
  night("2026-11-08", { bed: "23:20", wake: "07:05" }),
  night("2026-11-09", { bed: "23:40", wake: "07:10" }),
  night("2026-11-10", { bed: "00:30", wake: "07:00" }),
  night("2026-11-11", { bed: "23:05", wake: "06:50" }),
  night("2026-11-13", { bed: "22:50", wake: "06:40" }),
  night("2026-11-14", { bed: "01:10", wake: "08:30" }),
  night("2026-11-15", { bed: "23:30", wake: "07:15", awake: 25 }),
  night("2026-11-16", { bed: "00:10", wake: "05:40" }),
  night("2026-11-17", { bed: "23:15", wake: "06:45", stages: "none", eff: null }),
  night("2026-11-18", { bed: "23:10", wake: "07:05", awake: 18, stages: [92, 104] }),
];

/** The last import: two hours before NOW, from Apple Health, holding ten nights. */
export const META = { at: NOW - 2 * 3_600_000, kind: "apple", n: 10 } as const;

export interface Say {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly body: { readonly text: string };
  readonly pending: boolean;
}

export interface Share {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly body: {
    readonly span: "night" | "week";
    readonly day: string;
    readonly score: number;
    readonly hours: number;
    readonly regular?: number;
    readonly nights?: number;
  };
  readonly says: readonly Say[];
  readonly pending: boolean;
}

export const BOB_SHARE = `${BOB}~2026-11-18`;
export const MY_SHARE = `${ME}~2026-11-17`;
export const CAT_SHARE = `${CAT}~week-2026-11-16`;

/** The residents' shares in the city, newest first, each with its comments, oldest first. */
export const FEED: readonly Share[] = [
  {
    id: BOB_SHARE,
    by: BOB,
    at: NOW - 3 * 3_600_000,
    body: { span: "night", day: "2026-11-18", score: 88, hours: 7.5, regular: 90 },
    says: [
      { id: `${CAT}~c1`, by: CAT, at: NOW - 2 * 3_600_000, body: { text: "早睡早起" }, pending: false },
      { id: `${ME}~c2`, by: ME, at: NOW - 20 * MIN, body: { text: "羡慕，我昨晚只睡了七个钟头" }, pending: true },
    ],
    pending: false,
  },
  {
    id: MY_SHARE,
    by: ME,
    at: NOW - 26 * 3_600_000,
    body: { span: "night", day: "2026-11-17", score: 81, hours: 7.5 },
    says: [],
    pending: false,
  },
  {
    id: CAT_SHARE,
    by: CAT,
    at: NOW - 40 * 3_600_000,
    body: { span: "week", day: "2026-11-16", score: 72, hours: 6.5, regular: 64, nights: 5 },
    says: [],
    pending: true,
  },
];

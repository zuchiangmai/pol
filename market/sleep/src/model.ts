// What 睡眠's two sides share (packages/ui/README.md): the object layer
// (index.ts, nights.ts, score.ts) keeps the nights on this device, works out
// each night's index, and reads and writes the shares and comments in the
// city; the interface plugin (client/) reads an export file on this device,
// in a worker, and hands the nights it finds to `keep`. Types only, and the
// one limit both sides hold a comment to; neither side imports the other's
// code.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 睡眠's model, provided by the door for the app (packages/device views.ts show). */
    "model.sleep": SleepModel;
  }
}

/** The longest comment, in code points (V0.2's SAY_MAX). */
export const SAY_MAX = 280;

/** Where the nights came from: Apple Health or Health Connect. */
export type SleepKind = "apple" | "hc";

/** A night or the week ending on a day: what a share covers. */
export type SleepSpan = "night" | "week";

/**
 * One night, as V0.2's import worked it out: `day` the local date of waking; `s`, `e` when sleep began and ended
 * (ms); `off` the zone it was recorded in (minutes); minutes asleep, awake and in each stage; `eff` the share of time
 * asleep (null when unknown); `mid` the middle of sleep in minutes from that day's midnight; `segs` the stages as
 * [minutes from the start, length, 0 awake 1 light 2 deep 3 REM].
 */
export interface SleepNight {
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

/** The last import: when, from which kind of export, how many nights it held. */
export interface SleepMeta {
  readonly at: number;
  readonly kind: SleepKind;
  readonly n: number;
}

/** A night's index (0 to 100) and its three parts; a part that cannot be worked out is null. */
export interface SleepScore {
  readonly score: number;
  readonly duration: number;
  readonly regular: number | null;
  readonly continuity: number | null;
}

/** The seven days up to `end`, with three nights or more in them. */
export interface SleepWeek {
  readonly end: string;
  readonly nights: number;
  readonly score: number;
  /** The mean time asleep in hours, to a tenth. */
  readonly hours: number;
  /** The same mean in whole minutes, written as a night's length is. */
  readonly asleep: number;
  readonly regular: number | null;
}

/** What a share says, and nothing more: the index, hours to the half hour, regularity, nights in the week. */
export interface SleepShareBody {
  readonly span: SleepSpan;
  readonly day: string;
  readonly score: number;
  readonly hours: number;
  readonly regular?: number;
  readonly nights?: number;
}

/** A night kept on this device, with what is worked out of it here. */
export interface SleepDay {
  readonly night: SleepNight;
  readonly score: SleepScore;
  /** The seven days up to this night; null with fewer than three nights in them. */
  readonly week: SleepWeek | null;
  /** What sharing this night would send, and sharing the week up to it (null with fewer than three nights). */
  readonly share: { readonly night: SleepShareBody; readonly week: SleepShareBody | null };
}

/** The person's own side, kept on this device only. */
export interface SleepMine {
  /** True once what is kept on this device has been read. */
  readonly loaded: boolean;
  /** True when what is kept could not be opened. */
  readonly broken: boolean;
  readonly meta: SleepMeta | null;
  /** The days a night is kept for, oldest first. */
  readonly days: readonly string[];
  readonly nights: ReadonlyMap<string, SleepDay>;
}

export interface SleepSay {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly body: { readonly text: string };
  /** True for a comment written on this device that the city's host has not kept yet. */
  readonly pending: boolean;
}

/** A resident's share in the city, with the comments on it, oldest first. */
export interface SleepShare {
  readonly id: string;
  readonly by: string;
  readonly at: number;
  readonly body: SleepShareBody;
  readonly says: readonly SleepSay[];
  readonly pending: boolean;
}

/** The residents' shares in a city, newest first; one per person, span and day. */
export interface SleepFeed {
  /** The city they were read in; "" until it has been read. */
  readonly city: string;
  readonly shares: readonly SleepShare[];
}

export interface SleepModel {
  readonly sources: {
    /** The nights kept on this device: the same snapshot until they change. */
    readonly mine: Source<SleepMine>;
    /** The residents' shares in the city, as last read from the records on this device. */
    readonly feed: Source<SleepFeed>;
  };
  /** Keeps the nights read from an export on this device; answers how many days were new. */
  keep(kind: SleepKind, nights: readonly SleepNight[]): Promise<number>;
  /** Forgets every night kept on this device; shares already made stay. */
  wipe(): Promise<void>;
  /** Signs the night's or the week's numbers to the city the person lives in. */
  share(span: SleepSpan, day: string): Promise<boolean>;
  /** Comments on the share the feed shows under `share`; false when there is nothing to say. */
  say(share: string, text: string): Promise<boolean>;
  /** Takes back the person's own share or comment, by the id the feed shows it under; false for one not theirs. */
  off(id: string): Promise<boolean>;
}

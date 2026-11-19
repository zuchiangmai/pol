// What 睡眠 hands to its view (ctx.slots.show("sleep", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/sleep/); this is what it reads
// and does, in the shape V0.2's view was written against (sibian-os
// src/apps/sleep/index.js). Every reader answers at once, from what the app
// has already read: the view never waits. `watch` says when the answers
// changed. Reading an export file happens on the view's side, in a worker;
// the nights it finds are handed over with `keep`.

/** Where the nights came from: Apple Health or Health Connect. */
export type SleepKind = "apple" | "hc";

/** A night or the week ending on a day: what a share covers. */
export type SleepSpan = "night" | "week";

/**
 * One night, as V0.2's import worked it out (sibian-os src/lib/sleep.js):
 * `day` the local date of waking; `s`, `e` when sleep began and ended (ms);
 * `off` the zone it was recorded in (minutes); minutes asleep, awake and in
 * each stage; `eff` the share of time asleep (null when unknown); `mid` the
 * middle of sleep in minutes from that day's midnight; `segs` the stages as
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

/** What a share says, and nothing more: the index, hours to the half hour, regularity, nights in the week. */
export interface SleepShareBody {
  readonly span: SleepSpan;
  readonly day: string;
  readonly score: number;
  readonly hours: number;
  readonly regular?: number;
  readonly nights?: number;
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

export interface SleepApi {
  /** The person on this device; "" while no identity is unlocked. */
  readonly me: string;
  /** The nights kept on this device, by day. The same map until they change. */
  nights(): ReadonlyMap<string, SleepNight>;
  /** True once what is kept on this device has been read. */
  loaded(): boolean;
  /** True when what is kept could not be opened. */
  broken(): boolean;
  meta(): SleepMeta | null;
  watch(listener: () => void): () => void;
  /** The residents' shares in the city `city`, newest first; one per person, span and day. */
  feed(city: string): readonly SleepShare[];
  /** Keeps the nights read from an export on this device; answers how many days were new. */
  keep(kind: SleepKind, nights: readonly SleepNight[]): Promise<number>;
  /** Forgets every night kept on this device; shares already made stay. */
  wipe(): Promise<void>;
  /** Signs the night's or the week's numbers to the city the person lives in. */
  share(span: SleepSpan, day: string): Promise<boolean>;
  /** Comments on a share; false when there is nothing to say. */
  say(share: string, text: string): Promise<boolean>;
  /** Takes back the person's own share or comment. */
  off(item: { readonly id: string }): Promise<boolean>;
}

/** The longest comment, in code points (V0.2's SAY_MAX). */
export const SAY_MAX = 280;

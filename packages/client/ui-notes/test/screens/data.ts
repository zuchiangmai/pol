// The one set of made-up data the screens of this row are drawn with: each
// screen's HTML is kept in this folder. Times are UTC; the tests that draw
// these run with TZ=UTC and the source words (zh-Hans).

export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const CITY_NAME = "测试城";
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

/** The moment the screens are drawn at. */
export const NOW = Date.UTC(2026, 10, 18, 12, 0);

const HOUR = 3_600_000;

/** A note as this device holds it: its text (none for a body without one), when it was signed, how it stands. */
export interface Made {
  readonly key: string;
  readonly text: string | undefined;
  readonly at: number;
  readonly pending: boolean;
  readonly unkept: boolean;
}

/** The person's notes, newest first: one on its way, one the city keeps, one it would not keep, one with no text. */
export const NOTES: readonly Made[] = [
  { key: "n2", text: "带一把伞", at: NOW - HOUR / 6, pending: true, unkept: false },
  { key: "n1", text: "明天集市照常", at: NOW - HOUR, pending: false, unkept: false },
  { key: "n3", text: "城不收的一条", at: NOW - 15 * HOUR + 10 * 60_000, pending: false, unkept: true },
  { key: "n4", text: undefined, at: NOW - 50 * HOUR, pending: false, unkept: false },
];

/** What the city says when it will not keep a note at once (packages/device records.ts). */
export const REFUSED = "本城不接受这一条。";

/** An address nothing answers to. */
export const NOWHERE = "/nowhere/at/all";

/** One of V0.2's apps, at its old address, not on this device. */
export const APP = { name: "events", title: "活动" } as const;

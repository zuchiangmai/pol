export const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
export const CITY_NAME = "测试城";
export const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";

export const NOW = Date.UTC(2026, 10, 18, 12, 0);

const HOUR = 3_600_000;

export interface Made {
  readonly key: string;
  readonly text: string | undefined;
  readonly at: number;
  readonly pending: boolean;
  readonly unkept: boolean;
}

export const NOTES: readonly Made[] = [
  { key: "n2", text: "带一把伞", at: NOW - HOUR / 6, pending: true, unkept: false },
  { key: "n1", text: "明天集市照常", at: NOW - HOUR, pending: false, unkept: false },
  { key: "n3", text: "城不收的一条", at: NOW - 15 * HOUR + 10 * 60_000, pending: false, unkept: true },
  { key: "n4", text: undefined, at: NOW - 50 * HOUR, pending: false, unkept: false },
];

export const REFUSED = "本城不接受这一条。";

export const NOWHERE = "/nowhere/at/all";

export const APP = { name: "events", title: "活动" } as const;

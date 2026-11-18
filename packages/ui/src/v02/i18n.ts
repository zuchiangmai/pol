// What V0.2's views call for their words and their dates (sibian-os
// src/lib/i18n.js). The words are the Chinese the views were written in: pol
// has no language packs yet, so `t` fills in the {names} and returns the rest
// as it is. Dates follow the browser's language, as they did.

export type Translate = (text: string, values?: Readonly<Record<string, string | number>>) => string;

/** The words of one app; V0.2 keyed its language packs by this name. */
export function domain(_name: string): Translate {
  return (text, values) => (values ? text.replace(/\{(\w+)\}/g, (whole, key: string) => String(values[key] ?? whole)) : text);
}

const locale = (): string => globalThis.navigator?.language || "zh-CN";
const DATE = { medium: { year: "numeric", month: "short", day: "numeric" } } as const;
const TIME = { short: { hour: "2-digit", minute: "2-digit" } } as const;

export const fmt = {
  date: (at: number): string => new Intl.DateTimeFormat(locale(), DATE.medium).format(new Date(at)),
  time: (at: number): string => new Intl.DateTimeFormat(locale(), TIME.short).format(new Date(at)),
  dateTime: (at: number, options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" }): string =>
    new Intl.DateTimeFormat(locale(), options).format(new Date(at)),
  dateRange: (from: number, to: number): string => new Intl.DateTimeFormat(locale(), DATE.medium).formatRange(new Date(from), new Date(to)),
  stamp: (at: number): string =>
    new Intl.DateTimeFormat(locale(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(at)),
  number: (value: number): string => new Intl.NumberFormat(locale()).format(value),
};

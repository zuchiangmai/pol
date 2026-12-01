import type { ArcEvent } from "../../model.ts";

import type { Row } from "./shelf.ts";

/** Which events the events page lists by time: all, those not over yet, or those over. */
export type EvWhen = "all" | "open" | "past";
/** How the events page orders: by the event's start, newest or oldest first; by when material was last added; by how much material. */
export type EvSort = "start" | "first" | "added" | "most";

/** An event row: a row of the city's shelf whose channel is an event. */
export type EvRow = Row & { readonly ev: ArcEvent };

/** The event rows among the city's rows. */
export const eventRows = (rows: readonly Row[]): EvRow[] => rows.flatMap((r) => (!r.topic && r.chan.ev ? [{ ...r, ev: r.chan.ev }] : []));

const over = (e: ArcEvent, now: number): boolean => Math.max(e.end, e.start) < now;

/** How many event rows each time filter keeps. */
export function whenCounts(rows: readonly EvRow[], now: number): Readonly<Record<EvWhen, number>> {
  const past = rows.filter((r) => over(r.ev, now)).length;
  return { all: rows.length, open: rows.length - past, past };
}

const byId = (a: EvRow, b: EvRow): number => (a.chan.id < b.chan.id ? -1 : 1);
const ORDER: Readonly<Record<EvSort, (a: EvRow, b: EvRow) => number>> = {
  start: (a, b) => b.ev.start - a.ev.start || byId(a, b),
  first: (a, b) => a.ev.start - b.ev.start || byId(a, b),
  added: (a, b) => b.at - a.at || byId(a, b),
  most: (a, b) => b.items.length - a.items.length || b.ev.start - a.ev.start || byId(a, b),
};

/** The event rows a time filter and a search keep, in the order asked. A search matches the title, the place, the tags, and the hosts' names as `hostName` gives them. */
export function pickEvents(
  rows: readonly EvRow[],
  {
    when,
    q,
    sort,
    now,
    hostName,
  }: { readonly when: EvWhen; readonly q: string; readonly sort: EvSort; readonly now: number; readonly hostName: (did: string) => string },
): EvRow[] {
  const k = q.trim().toLowerCase();
  const hit = (r: EvRow): boolean => {
    if (!k) return true;
    const e = r.ev;
    const hosts = [e.host, ...(e.hosts ?? [])].filter((h) => h !== "").map(hostName);
    return [r.chan.title, e.title, e.place, ...(e.tags ?? []), ...hosts].some((x) => (x || "").toLowerCase().includes(k));
  };
  return rows.filter((r) => (when === "all" ? true : when === "past" ? over(r.ev, now) : !over(r.ev, now)) && hit(r)).sort(ORDER[sort]);
}

const EV_PAGE = 30;

/** The page asked for, kept within the pages there are, and which rows it holds. */
export function pageOf(
  total: number,
  asked: number,
  size: number = EV_PAGE,
): { readonly page: number; readonly pages: number; readonly from: number; readonly to: number } {
  const pages = Math.max(1, Math.ceil(total / size));
  const page = Math.min(Math.max(0, Math.floor(asked)), pages - 1);
  return { page, pages, from: page * size, to: Math.min(total, (page + 1) * size) };
}

/** The page numbers a pager shows, counting from 0: the first, the last, and those next to the one open; the pages left out before and after the one open are a gap each. */
export function pagerOf(page: number, pages: number): (number | "before" | "after")[] {
  const out: (number | "before" | "after")[] = [];
  for (let i = 0; i < pages; i++) {
    const gap = i < page ? "before" : "after";
    if (i === 0 || i === pages - 1 || Math.abs(i - page) <= 1) out.push(i);
    else if (out.at(-1) !== gap) out.push(gap);
  }
  return out;
}

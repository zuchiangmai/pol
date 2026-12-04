import type { ActionOutcome, Ev, EventKey, EventsSnap } from "../../model.ts";
import { manageOf } from "../../select.ts";
import type { T } from "../kit.ts";
import { csvRows, gmt, inputValue } from "../lib/ev.ts";
import { STATUS } from "../parts.tsx";

export const KIND = (t: T): Readonly<Record<string, string>> => ({
  scan: t("Scan Code"),
  self: t("Self", { $ctx: "Check-in method: guests scan the on-site QR code to check in themselves" }),
  manual: t("Manual", { $ctx: "List: the host checked this person in manually" }),
  seen: t("Manual", { $ctx: "List: the host checked this person in manually" }),
});

function cell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const idCell = (id: string): string => cell(/^\d+(e\d+)?$/i.test(id) ? `'${id}` : id);

const when = (e: Ev, ts: number | ""): string => (ts === "" ? "" : `${inputValue(ts, e.tz).replace("T", " ")} ${gmt(ts, e.tz)}`);

function guestsCsv(t: T, e: Ev, name: (who: string) => string): string {
  const head = [t("Name"), t("Identity ID"), t("Status"), t("Signed up at"), t("Approved at"), t("Checked in at"), t("Check-in method")];
  const status = STATUS(t);
  const kind = KIND(t);
  const rows = csvRows(e, name).map(([who, id, st, joinAt, okAt, checkAt, how]) => [
    cell(who),
    idCell(id),
    cell(status[st] || st),
    cell(when(e, joinAt)),
    cell(when(e, okAt)),
    cell(when(e, checkAt)),
    cell(kind[how] || ""),
  ]);
  return `\uFEFF${[head.map(cell), ...rows].map((row) => `${row.join(",")}\r\n`).join("")}`;
}

/** The guest list of the event at `key` as a CSV file, for its hosts alone. */
export function exportGuests(
  t: T,
  snap: EventsSnap,
  key: EventKey,
  name: (who: string) => string,
): ActionOutcome<Readonly<{ name: string; text: string }>> {
  const got = manageOf(snap, key);
  if (!got.ok) return got;
  const e = got.data;
  const title = (e.title || t("Untitled"))
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60);
  return { ok: true, data: { name: `${t("{title} guest list", { title })}.csv`, text: guestsCsv(t, e, name) } };
}

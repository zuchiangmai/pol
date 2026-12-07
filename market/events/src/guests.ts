import { gmt, inputValue } from "./helpers.ts";
import type { ActionOutcome, Ev, EventKey, EventsSnap } from "./model.ts";
import { manageOf } from "./select.ts";

const PICK_MAX = 30;
export const SHORT_ID = 8;
const DOOR = 60e3;

export function shortlist(
  whos: readonly string[],
  {
    want = "",
    on = () => false,
    nameOf,
    handleOf,
  }: {
    want?: string;
    on?: (who: string) => boolean;
    nameOf: (who: string) => string;
    handleOf?: (who: string) => string | undefined;
  },
) {
  const raw = want.trim().toLowerCase();
  const q = raw.startsWith("@") ? raw.slice(1) : raw;
  const hits = whos.filter((who) => {
    if (!q) return true;
    const h = handleOf?.(who)?.toLowerCase() ?? "";
    return nameOf(who).toLowerCase().includes(q) || (h !== "" && h.includes(q)) || who.toLowerCase().includes(q);
  });
  const byName = (a: string, b: string) => nameOf(a).localeCompare(nameOf(b));
  const all = [...hits.filter(on).sort(byName), ...hits.filter((who) => !on(who)).sort(byName)];
  return { list: all.slice(0, PICK_MAX), more: Math.max(0, all.length - PICK_MAX) };
}

export function twins(whos: readonly string[], nameOf: (who: string) => string): Set<string> {
  const seen = new Map<string, number>();
  for (const who of whos) seen.set(nameOf(who), (seen.get(nameOf(who)) || 0) + 1);
  return new Set(whos.filter((who) => (seen.get(nameOf(who)) || 0) > 1));
}

type Step = { readonly k: string; readonly at: number; readonly by: string };
export function sourceOf(log: readonly Step[]): "self" | "host" | "door" | "" {
  let i = log.length - 1;
  while (i >= 0 && !["join", "rejoin", "add"].includes(log[i]?.k ?? "")) i--;
  const x = log[i];
  if (i < 0 || !x) return "";
  if (x.k !== "add") return "self";
  return log.slice(i + 1).some((y) => y.k === "check" && y.by === x.by && y.at - x.at < DOOR) ? "door" : "host";
}

export interface GuestExportRow {
  readonly who: string;
  readonly name: string;
  readonly shortId: string;
  readonly status: string;
  readonly joinAt?: number;
  readonly okAt?: number;
  readonly checkAt?: number;
  readonly method?: string;
  readonly source?: "self" | "host" | "door";
}

interface GuestExportLabels {
  readonly headers: readonly [string, string, string, string, string, string, string];
  readonly status: Readonly<Record<string, string>>;
  readonly kind: Readonly<Record<string, string>>;
  readonly untitled: string;
  readonly filename: (title: string) => string;
}

const DEFAULT_LABELS: GuestExportLabels = {
  headers: ["Name", "Identity ID", "Status", "Signed up at", "Approved at", "Checked in at", "Check-in method"],
  status: { checked: "Checked In", going: "Going", pending: "Pending", rejected: "Declined" },
  kind: { scan: "Scan Code", self: "Self", manual: "Manual", seen: "Manual" },
  untitled: "No name",
  filename: (title) => `${title} guest list.csv`,
};

function csvCell(v: string): string {
  const s = /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const csvIdCell = (id: string): string => csvCell(/^\d+(e\d+)?$/i.test(id) ? `'${id}` : id);

const formatCsvWhen = (e: Ev, ts: number | undefined): string =>
  ts === undefined ? "" : `${inputValue(ts, e.tz).replace("T", " ")} ${gmt(ts, e.tz)}`;

function guestRowsOf(e: Ev, nameOf: (who: string) => string): GuestExportRow[] {
  return [...e.people.values()]
    .sort((a, b) => (a.joinAt ?? a.checkAt ?? 0) - (b.joinAt ?? b.checkAt ?? 0) || (a.who < b.who ? -1 : 1))
    .map((p) => {
      const src = sourceOf(p.log);
      return {
        who: p.who,
        name: nameOf(p.who),
        shortId: p.who.slice(0, 16),
        status: p.status,
        ...(p.joinAt !== null ? { joinAt: p.joinAt } : {}),
        ...(p.okAt !== null ? { okAt: p.okAt } : {}),
        ...(p.checkAt !== null ? { checkAt: p.checkAt } : {}),
        ...(p.kind !== "" ? { method: p.kind } : {}),
        ...(src !== "" ? { source: src } : {}),
      };
    });
}

function buildGuestsCsv(e: Ev, rows: readonly GuestExportRow[], labels: GuestExportLabels = DEFAULT_LABELS): string {
  const csvRows = rows.map((row) => [
    csvCell(row.name),
    csvIdCell(row.shortId),
    csvCell(labels.status[row.status] || row.status),
    csvCell(formatCsvWhen(e, row.joinAt)),
    csvCell(formatCsvWhen(e, row.okAt)),
    csvCell(formatCsvWhen(e, row.checkAt)),
    csvCell((row.method && labels.kind[row.method]) || ""),
  ]);
  return `\uFEFF${[labels.headers.map(csvCell), ...csvRows].map((r) => `${r.join(",")}\r\n`).join("")}`;
}

interface GuestsExportOutput {
  readonly name: string;
  readonly text: string;
  readonly guests: readonly GuestExportRow[];
}

export function exportGuestsData(
  snap: EventsSnap,
  key: EventKey,
  nameOf: (who: string) => string,
  labels: GuestExportLabels = DEFAULT_LABELS,
): ActionOutcome<GuestsExportOutput> {
  const got = manageOf(snap, key);
  if (!got.ok) return got;
  const e = got.data;
  const title = (e.title || labels.untitled)
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60);
  const guests = guestRowsOf(e, nameOf);
  return {
    ok: true,
    data: {
      name: labels.filename(title),
      text: buildGuestsCsv(e, guests, labels),
      guests,
    },
  };
}

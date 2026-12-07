import { recordSlug } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type {} from "@pol/ui-widgets/model";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import type { CurateEvent, CurateFormsSnap, CurateSnap } from "../model.ts";
import { cityEvents } from "./kit.ts";
import { clock, dayLabel, placeKey, wall, wallFmt } from "./lib/ev.ts";
import "./card.css";

export interface SiblingQueues {
  readonly spaces: number;
  readonly archive: number;
  readonly embassy: number;
  readonly echo: number;
}

export const ZERO_SIBLINGS: SiblingQueues = {
  spaces: 0,
  archive: 0,
  embassy: 0,
  echo: 0,
};

export interface CurateInboxFace {
  readonly hooks: {
    readonly curate: Source<CurateSnap>;
    readonly forms: Source<CurateFormsSnap>;
    readonly siblings: Source<SiblingQueues>;
    readonly clock: Source<number>;
  };
}

export interface CurateGapsFace {
  readonly hooks: {
    readonly curate: Source<CurateSnap>;
    readonly clock: Source<number>;
  };
}

type InboxProps = EntryProps<"desk.widget", CurateInboxFace, never, "curate">;
type InboxQuickProps = EntryProps<"desk.quick", CurateInboxFace, never, "curate">;
type GapsProps = EntryProps<"desk.widget", CurateGapsFace, never, "curate">;
type GapsQuickProps = EntryProps<"desk.quick", CurateGapsFace, never, "curate">;

export type QueueSegmentId = "spaces" | "curate" | "archive" | "embassy" | "echo";

export interface QueueRow {
  readonly id: QueueSegmentId;
  readonly count: number;
  readonly label: string;
  readonly app: string;
  readonly href: string;
  readonly warn: boolean;
}

export function pendingProposalsOf(snap: Pick<CurateSnap, "world">): readonly CurateEvent[] {
  return cityEvents(snap.world)
    .filter((e) => e.review === "wait")
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
}

export function curatePendingCount(snap: Pick<CurateSnap, "world">, forms?: Pick<CurateFormsSnap, "applications" | "vetting">): number {
  const events = pendingProposalsOf(snap).length;
  const apps = (forms?.applications ?? []).filter((a) => a.status === "wait").length;
  const vet = (forms?.vetting ?? []).filter((a) => a.status === "wait").length;
  return events + apps + vet;
}

export function inboxQueuesOf(
  curateCount: number,
  siblings: SiblingQueues,
  t: InboxProps["t"],
): { readonly total: number; readonly segments: readonly QueueRow[]; readonly active: readonly QueueRow[] } {
  const segments: readonly QueueRow[] = [
    {
      id: "spaces",
      count: siblings.spaces,
      label: t("Space requests"),
      app: t("Spaces", { $ctx: "App name: the city's Spaces app" }),
      href: "/spaces/review",
      warn: siblings.spaces > 0,
    },
    {
      id: "curate",
      count: curateCount,
      label: t("Event proposals"),
      app: t("Curation"),
      href: "/curate/inbox",
      warn: curateCount >= 3,
    },
    {
      id: "archive",
      count: siblings.archive,
      label: t("Archive submissions"),
      app: t("Archive"),
      href: "/archive",
      warn: false,
    },
    {
      id: "embassy",
      count: siblings.embassy,
      label: t("Resident applications"),
      app: t("Embassy"),
      href: "/embassy",
      warn: false,
    },
    {
      id: "echo",
      count: siblings.echo,
      label: t("Resident feedback"),
      app: t("Echo"),
      href: "/echo",
      warn: false,
    },
  ];
  const total = segments.reduce((sum, s) => sum + s.count, 0);
  const active = segments.filter((s) => s.count > 0);
  return { total, segments, active };
}

function useMergedSiblings(siblings: SiblingQueues, useTile: InboxProps["useTile"]): SiblingQueues {
  const sp = useTile("spaces", (s) => s?.waiting ?? 0);
  const ar = useTile("archive", (s) => s?.waiting ?? 0);
  const em = useTile("embassy", (s) => s?.waiting ?? 0);
  const ec = useTile("echo", (s) => s?.waiting ?? 0);
  return {
    spaces: Math.max(siblings.spaces, sp),
    archive: Math.max(siblings.archive, ar),
    embassy: Math.max(siblings.embassy, em),
    echo: Math.max(siblings.echo, ec),
  };
}

export function CurateInboxCard({ size, mark, name, useCurate, useForms, useSiblings, useTile, t }: InboxProps): ReactNode {
  const loaded = useCurate((s) => s.loaded);
  const world = useCurate((s) => s.world);
  const forms = useForms((f) => f);
  const rawSiblings = useSiblings((s) => s);
  const siblings = useMergedSiblings(rawSiblings, useTile);
  const curateCount = useMemo(() => curatePendingCount({ world }, forms), [world, forms]);
  const { total, segments, active } = useMemo(() => inboxQueuesOf(curateCount, siblings, t), [curateCount, siblings, t]);

  if (!loaded && world.size === 0) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/curate/inbox" />
        <SectionSkeleton variant="rows" />
      </DeskCard>
    );
  }

  const maxRows = size === "medium" ? 2 : 5;
  const shownRows = active.slice(0, maxRows);
  const aside = total > 0 ? t("{n} waiting", { n: total }) : undefined;

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/curate/inbox" aside={aside} />
      <div className="cu-w-top">
        <span className="cu-w-total">{total}</span>
        <div className="cu-w-gauge" aria-hidden="true">
          {segments.map((seg) => {
            const grow = total === 0 ? 1 : seg.count > 0 ? seg.count : 0.22;
            const style = { flexGrow: grow, flexBasis: 0 } as CSSProperties;
            return <span key={seg.id} className="cu-w-seg" data-seg={seg.id} data-idle={seg.count === 0 ? "" : undefined} style={style} />;
          })}
        </div>
      </div>
      {total === 0 ? (
        <p className="cu-w-calm">{t("All caught up")}</p>
      ) : (
        <div className="cu-w-rows">
          {shownRows.map((row) => (
            <a key={row.id} className="cu-w-row" href={row.href}>
              <span className="cu-w-pill" data-warn={row.warn ? "" : undefined}>
                {row.count}
              </span>
              <span className="cu-w-qlabel">{row.label}</span>
              <span className="cu-w-qapp">{row.app}</span>
            </a>
          ))}
        </div>
      )}
    </DeskCard>
  );
}

export function CurateInboxQuick({ go, useCurate, useForms, useSiblings, useTile, t }: InboxQuickProps): ReactNode {
  const world = useCurate((s) => s.world);
  const forms = useForms((f) => f);
  const rawSiblings = useSiblings((s) => s);
  const siblings = useMergedSiblings(rawSiblings, useTile);
  const proposals = useMemo(() => pendingProposalsOf({ world }), [world]);
  const curateCount = useMemo(() => curatePendingCount({ world }, forms), [world, forms]);
  const { active } = useMemo(() => inboxQueuesOf(curateCount, siblings, t), [curateCount, siblings, t]);

  return (
    <div className="cu-q">
      {active.length > 0 ? (
        <div className="cu-q-sec">
          <span className="cu-q-head">{t("Active queues")}</span>
          <div className="cu-q-list">
            {active.map((row) => (
              <div key={row.id} className="cu-q-row">
                <span className="cu-w-pill" data-warn={row.warn ? "" : undefined}>
                  {row.count}
                </span>
                <div className="cu-q-main">
                  <span className="cu-q-title">{row.label}</span>
                  <span className="cu-q-meta">{row.app}</span>
                </div>
                <button type="button" className="cu-q-act" onClick={() => go(row.href)}>
                  {t("Open")}
                </button>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      <div className="cu-q-sec">
        <span className="cu-q-head">{t("Pending event proposals")}</span>
        {proposals.length > 0 ? (
          <div className="cu-q-list">
            {proposals.slice(0, 5).map((ev) => {
              const at = wall(ev.start, ev.tz);
              const slug = recordSlug(ev.id, ev.title, world.keys());
              const meta = [dayLabel(at), clock(at), ev.place].filter(Boolean).join(" · ");
              return (
                <div key={ev.id} className="cu-q-row">
                  <div className="cu-q-main">
                    <span className="cu-q-title">{ev.title || t("Untitled event")}</span>
                    <span className="cu-q-meta">{meta}</span>
                  </div>
                  <button type="button" className="cu-q-act" data-primary="" onClick={() => go(`/curate/inbox/${slug}`)}>
                    {t("Review")}
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="cu-w-calm">{t("All caught up")}</p>
        )}
      </div>

      <div className="cu-q-foot">
        <button type="button" className="cu-q-open" onClick={() => go("/curate/inbox")}>
          {t("Open Curation ↗")}
        </button>
      </div>
    </div>
  );
}

export interface GapDay {
  readonly key: string;
  readonly shortLabel: string;
  readonly fullLabel: string;
}

export interface VenueGapRow {
  readonly key: string;
  readonly name: string;
  readonly code: string;
  readonly counts: readonly number[];
  readonly emptyDays: readonly GapDay[];
}

export interface VenueGapMatrix {
  readonly days: readonly GapDay[];
  readonly venues: readonly VenueGapRow[];
  readonly gapCount: number;
}

const CJK_VENUE = /[\u3400-\u9fff]/;

export function venueShortOf(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes("library") || name.includes("图书")) return "LIB";
  if (lower.includes("commons") || name.includes("公共")) return "CMN";
  if (lower.includes("longevity") || name.includes("长寿")) return "LNG";
  const token = /\b([A-Z]{2,4})\b/.exec(name)?.[1];
  if (token) return token;
  const trimmed = name.trim();
  if (CJK_VENUE.test(trimmed)) return [...trimmed].slice(0, 4).join("");
  const words = trimmed.split(/[\s·/-]+/).filter(Boolean);
  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => (w[0] ?? "").toUpperCase())
      .join("");
  }
  return trimmed.slice(0, 6).toUpperCase() || "VEN";
}

function dominantTz(events: readonly CurateEvent[]): string {
  const counts = new Map<string, number>();
  for (const e of events) {
    if (!e.tz) continue;
    counts.set(e.tz, (counts.get(e.tz) ?? 0) + 1);
  }
  let best = "";
  let max = 0;
  for (const [tz, n] of counts) {
    if (n > max) {
      max = n;
      best = tz;
    }
  }
  return best;
}

export function heatLevelOf(count: number): "0" | "1" | "2" | "3" {
  if (count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 3) return "2";
  return "3";
}

export function venueGapMatrix(snap: Pick<CurateSnap, "world" | "city">, now: number, maxVenues = 3): VenueGapMatrix {
  const active = cityEvents(snap.world).filter((e) => e.state !== "cancelled" && e.review !== "no");
  const tz = dominantTz(active);

  const days: GapDay[] = [];
  const seenKeys = new Set<string>();
  for (let offset = 0; days.length < 7 && offset < 10; offset += 1) {
    const w = wall(now + offset * 86_400_000, tz);
    if (seenKeys.has(w.key)) continue;
    seenKeys.add(w.key);
    days.push({
      key: w.key,
      shortLabel: wallFmt(w, { weekday: "short" }),
      fullLabel: dayLabel(w),
    });
  }

  const dayIndex = new Map<string, number>();
  for (let idx = 0; idx < days.length; idx += 1) {
    const d = days[idx];
    if (d) dayIndex.set(d.key, idx);
  }

  const catalog = new Map<string, { name: string; usualOrder: number; weekTotal: number; allTotal: number; counts: number[] }>();

  const ensure = (
    rawName: string,
    usualOrder = 999,
  ): {
    name: string;
    usualOrder: number;
    weekTotal: number;
    allTotal: number;
    counts: number[];
  } | null => {
    const clean = rawName.trim().replace(/\s+/g, " ");
    const k = placeKey(clean);
    if (!k || /^https?:\/\//i.test(clean)) return null;
    let entry = catalog.get(k);
    if (!entry) {
      entry = { name: clean, usualOrder, weekTotal: 0, allTotal: 0, counts: Array<number>(days.length).fill(0) };
      catalog.set(k, entry);
    } else if (usualOrder < entry.usualOrder) {
      entry.usualOrder = usualOrder;
      entry.name = clean;
    }
    return entry;
  };

  (snap.city?.places ?? []).forEach((p, idx) => {
    ensure(p, idx);
  });

  for (const ev of active) {
    const entry = ensure(ev.place);
    if (!entry) continue;
    entry.allTotal += 1;
    const evDay = wall(ev.start, ev.tz || tz).key;
    const dIdx = dayIndex.get(evDay);
    if (dIdx !== undefined) {
      entry.counts[dIdx] = (entry.counts[dIdx] ?? 0) + 1;
      entry.weekTotal += 1;
    }
  }

  const ranked = [...catalog.entries()]
    .sort(([, a], [, b]) => {
      const aUsual = a.usualOrder < 999 ? 0 : 1;
      const bUsual = b.usualOrder < 999 ? 0 : 1;
      if (b.weekTotal !== a.weekTotal) return b.weekTotal - a.weekTotal;
      if (aUsual !== bUsual) return aUsual - bUsual;
      if (a.usualOrder !== b.usualOrder) return a.usualOrder - b.usualOrder;
      return b.allTotal - a.allTotal || a.name.localeCompare(b.name);
    })
    .slice(0, Math.max(1, maxVenues));

  let gapCount = 0;
  const venues: VenueGapRow[] = ranked.map(([key, item]) => {
    const emptyDays = days.filter((_, idx) => (item.counts[idx] ?? 0) === 0);
    gapCount += emptyDays.length;
    return {
      key,
      name: item.name,
      code: venueShortOf(item.name),
      counts: item.counts,
      emptyDays,
    };
  });

  return { days, venues, gapCount };
}

export function CurateGapsCard({ size, mark, name, useCurate, useClock, t }: GapsProps): ReactNode {
  const loaded = useCurate((s) => s.loaded);
  const world = useCurate((s) => s.world);
  const city = useCurate((s) => s.city);
  const now = useClock((n) => n);
  const maxVenues = size === "large" ? 5 : 3;
  const matrix = useMemo(() => venueGapMatrix({ world, city }, now, maxVenues), [world, city, now, maxVenues]);

  if (!loaded && world.size === 0 && !city) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/curate/places" />
        <SectionSkeleton variant="rows" />
      </DeskCard>
    );
  }

  if (matrix.venues.length === 0) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/curate/places" />
        <p className="cu-w-calm">{t("No venues yet.")}</p>
      </DeskCard>
    );
  }

  const aside = matrix.gapCount > 0 ? t("{n, plural, one {# gap} other {# gaps}}", { n: matrix.gapCount }) : t("Full week");

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/curate/calendar" aside={aside} />
      <div className="cu-w-heat">
        <span />
        {matrix.days.map((d) => (
          <span key={d.key} className="cu-w-day">
            {d.shortLabel}
          </span>
        ))}
        {matrix.venues.flatMap((v) => [
          <span key={`${v.key}:label`} className="cu-w-venue" title={v.name}>
            {v.code}
          </span>,
          ...v.counts.map((n, idx) => {
            const day = matrix.days[idx];
            return (
              <span
                key={`${v.key}:${day?.key ?? String(idx)}`}
                className="cu-w-cell"
                data-level={heatLevelOf(n)}
                title={`${v.name} · ${day?.fullLabel ?? ""}: ${n}`}
              />
            );
          }),
        ])}
      </div>
    </DeskCard>
  );
}

export function CurateGapsQuick({ go, useCurate, useClock, t }: GapsQuickProps): ReactNode {
  const world = useCurate((s) => s.world);
  const city = useCurate((s) => s.city);
  const now = useClock((n) => n);
  const matrix = useMemo(() => venueGapMatrix({ world, city }, now, 5), [world, city, now]);

  return (
    <div className="cu-q">
      <div className="cu-q-sec">
        <span className="cu-q-head">{t("Empty venue days (next 7 days)")}</span>
        {matrix.venues.length === 0 ? (
          <p className="cu-w-calm">{t("No venues yet.")}</p>
        ) : (
          <div className="cu-q-list">
            {matrix.venues.map((v) => (
              <div key={v.key} className="cu-q-row">
                <div className="cu-q-main">
                  <span className="cu-q-title">{v.name}</span>
                  <span className="cu-q-meta">{v.code}</span>
                </div>
                <div className="cu-q-chips">
                  {v.emptyDays.length > 0 ? (
                    v.emptyDays.map((d) => (
                      <span key={d.key} className="cu-q-gap-chip">
                        {d.shortLabel}
                      </span>
                    ))
                  ) : (
                    <span className="cu-q-ok-chip">{t("Scheduled")}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="cu-q-foot">
        <button type="button" className="cu-q-act" onClick={() => go("/curate/places")}>
          {t("Places")}
        </button>
        <button type="button" className="cu-q-open" onClick={() => go("/curate/calendar")}>
          {t("Open Calendar ↗")}
        </button>
      </div>
    </div>
  );
}

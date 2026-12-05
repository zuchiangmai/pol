import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskCardLead, DeskHead, DeskMore } from "@pol/ui-kit/desk-card";
import type { WidgetOption } from "@pol/ui-widgets/model";
import { type ReactNode, useMemo } from "react";
import type { Ev, EvCity, EventsSnap } from "../model.ts";
import { coverOf, evSlug } from "./kit.ts";
import { clock, dayLabel, inCity, isHost, over, phase, tally, wall, wallFmt, weekday } from "./lib/ev.ts";
import { eventsIn, seasonSpan, seasonsOf } from "./lib/season.ts";
import "./card.css";

/** What the events' widgets on the home read: the events this device knows of and the minute. */
export interface EventsCardFace {
  readonly hooks: { readonly events: Source<EventsSnap>; readonly clock: Source<number> };
}

type Props = EntryProps<"desk.widget", EventsCardFace, never, "events">;
type Say = Props["t"];

/** How many coming events 接下来 lists at most; a shorter card shows fewer. */
export const NEXT_ROWS = 5;

const listed = (e: Ev, city: EvCity | null): boolean => e.kind !== "season" && e.scope !== "link" && inCity(e, city);

/**
 * The events 接下来 lists: those on the city's calendar that are not over and not cancelled, the one starting first
 * before the others, five at most, leaving out `shown` (the one 下一场 draws). An event reached by its link alone is not
 * on the calendar. `only`, when 接下来 is set to show some (nextOnly), says which instead of the calendar.
 */
export function nextEvents(
  world: ReadonlyMap<string, Ev>,
  city: EvCity | null,
  now: number,
  shown?: Ev,
  only?: (e: Ev) => boolean,
): readonly Ev[] {
  const shows = only ?? ((e: Ev) => listed(e, city));
  return [...world.values()]
    .filter((e) => e !== shown && e.kind !== "season" && shows(e) && e.state !== "cancelled" && !over(e, now))
    .sort((a, b) => a.start - b.start || a.id.localeCompare(b.id))
    .slice(0, NEXT_ROWS);
}

/** The value of 全城, what 接下来 shows while the person chose nothing else (编辑小组件). */
export const WHOLE_CITY = "all";

/** The value of 我的活动: the events the person signed up for or hosts. */
export const MINE = "mine";

const mineOf =
  (me: string) =>
  (e: Ev): boolean =>
    me !== "" && (e.going.has(me) || isHost(e, me));

/**
 * Which events 接下来 is set to show: the person's own (MINE), or a Season's on the city's calendar, by the Season's ID;
 * none for the whole city's calendar, and none for a Season gone.
 */
export function nextOnly(
  world: ReadonlyMap<string, Ev>,
  city: EvCity | null,
  me: string,
  choice: string | undefined,
): ((e: Ev) => boolean) | undefined {
  if (choice === MINE) return mineOf(me);
  const season = choice === undefined ? undefined : world.get(choice);
  if (season?.kind !== "season" || season.state === "cancelled") return undefined;
  return (e) => e.season === season.id && listed(e, city);
}

/** What 编辑小组件 offers for 接下来: the whole city first, the person's own, then each Season on now or coming, with its days. */
export function nextOptions(
  { world, city }: Pick<EventsSnap, "world" | "city">,
  now: number,
  say: (s: string) => string,
): readonly WidgetOption[] {
  return [
    { value: WHOLE_CITY, label: say("Whole City"), note: say("What is on next across the city") },
    { value: MINE, label: say("My Events"), note: say("Ones you signed up for or host") },
    ...seasonsOf({ world, city })
      .filter((s) => !over(s, now))
      .map((s) => ({ value: s.id, label: s.title || say("No name"), note: seasonSpan(s) })),
  ];
}

/** Where the person stands with an event in a row: going, kept out by a full list, or neither. */
export type RowState = "going" | "full" | "";

/** The person's state with `e`: going when on its list, full when its list reached its cap without them. */
export function rowState(e: Pick<Ev, "going" | "cap">, me: string): RowState {
  if (me !== "" && e.going.has(me)) return "going";
  if (e.cap !== null && e.going.size >= e.cap) return "full";
  return "";
}

/**
 * The event 下一场 shows, of those on the city's calendar and those the person goes to or hosts (seasons aside), not
 * taken away, not cancelled and not over: one under way before any to come, else the one starting first. The person's
 * own comes first among those under way, and before another starting at the same time.
 */
export function featuredEvent(world: ReadonlyMap<string, Ev>, city: EvCity | null, me: string, now: number): Ev | undefined {
  const mine = (e: Ev): number => (me !== "" && (e.going.has(me) || isHost(e, me)) ? 0 : 1);
  const on = (e: Ev): number => {
    const p = phase(e, now);
    return p === "live" || p === "due" ? 0 : 1;
  };
  const rank = (e: Ev): readonly number[] => (on(e) === 0 ? [0, mine(e), e.start] : [1, e.start, mine(e)]);
  const before = (a: Ev, b: Ev): boolean => {
    const x = rank(a);
    const y = rank(b);
    const i = x.findIndex((n, k) => n !== y[k]);
    return i >= 0 ? (x[i] ?? 0) < (y[i] ?? 0) : a.id.localeCompare(b.id) < 0;
  };
  let best: Ev | undefined;
  for (const e of world.values()) {
    if (e.kind === "season" || e.removed || e.state === "cancelled" || over(e, now)) continue;
    if (mine(e) !== 0 && !listed(e, city)) continue;
    if (!best || before(e, best)) best = e;
  }
  return best;
}

/** The day an event starts on, said from `now`: today, tomorrow, else its date and weekday. */
export function dayWord(t: Say, e: Pick<Ev, "start" | "tz">, now: number): string {
  const at = wall(e.start, e.tz);
  if (at.key === wall(now, e.tz).key) return t("Today");
  if (at.key === wall(now + 86_400_000, e.tz).key) return t("Tomorrow");
  return dayLabel(at);
}

/** When an event is, in one short line: under way, else its day and its time (or all day). */
export function whenWord(t: Say, e: Ev, now: number): string {
  const p = phase(e, now);
  if (p === "live" || p === "due") return t("Happening now");
  return `${dayWord(t, e, now)} ${e.allDay ? t("All day") : clock(wall(e.start, e.tz))}`;
}

export function EventsCard({ mark, name, choice, useEvents, useClock, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const loaded = useEvents((snap) => snap.loaded);
  const now = useClock((n) => n);
  const only = useMemo(() => nextOnly(world, city, me, choice), [world, city, me, choice]);
  const next = useMemo(
    () => (only ? nextEvents(world, city, now, undefined, only) : nextEvents(world, city, now, featuredEvent(world, city, me, now))),
    [world, city, me, now, only],
  );
  const season = only && choice !== MINE && choice !== undefined ? world.get(choice) : undefined;
  const head = season ? (
    <DeskHead mark={mark} name={season.title || t("No name")} href={`/events/${evSlug({ world }, season)}`} />
  ) : (
    <DeskHead mark={mark} name={only ? t("My Events") : name} href="/events" />
  );
  const more = <DeskMore href="/events">{t("All Events")}</DeskMore>;
  if (next.length === 0) {
    return (
      <DeskCard>
        {head}
        <DeskCardLead href="/events" title={loaded ? t("No upcoming events") : undefined} />
        {more}
      </DeskCard>
    );
  }
  const today = (e: Ev): boolean => wall(e.start, e.tz).key === wall(now, e.tz).key;
  const top = (e: Ev): string => {
    const at = wall(e.start, e.tz);
    if (today(e)) return t("Today");
    const from = wall(now, e.tz);
    const days = (Date.UTC(at.y, at.mo - 1, at.d) - Date.UTC(from.y, from.mo - 1, from.d)) / 86_400_000;
    return days < 7 ? weekday(at.wd) : wallFmt(at, { month: "short" });
  };
  return (
    <DeskCard>
      {head}
      <div className="ev-w-rows">
        {next.map((e) => {
          const at = wall(e.start, e.tz);
          const state = rowState(e, me);
          const time = e.allDay ? t("All day") : clock(at);
          return (
            <a key={e.id} className="ev-w-row" href={`/events/${evSlug({ world }, e)}`}>
              <span className="ev-w-date" data-today={today(e) ? "" : undefined}>
                <span className="ev-w-wd">{top(e)}</span>
                <span className="ev-w-d">{at.d}</span>
              </span>
              <span className="ev-w-what">
                <span className="ev-w-name">{e.title || t("No name")}</span>
                <span className="ev-w-meta">{e.place ? `${time} · ${e.place}` : time}</span>
              </span>
              {state === "going" ? <span className="ev-w-state ok">{t("Signed up")}</span> : null}
              {state === "full" ? <span className="ev-w-state">{t("List full")}</span> : null}
            </a>
          );
        })}
      </div>
      {more}
    </DeskCard>
  );
}

function KeptCover({ cid, type, useFile }: { readonly cid: string; readonly type: string; readonly useFile: Props["useFile"] }): ReactNode {
  return <CoverImage src={useFile(cid, type) ?? ""} />;
}

function CoverImage({ src }: { readonly src: string }): ReactNode {
  if (!src) return <span className="ev-w-ground" />;
  return <img className="ev-w-img" src={src} alt="" draggable={false} loading="lazy" referrerPolicy="no-referrer" />;
}

function Cover({ e, useFile }: { readonly e: Ev; readonly useFile: Props["useFile"] }): ReactNode {
  const c = coverOf(e);
  if (c && "cid" in c) return <KeptCover cid={c.cid} type={c.type} useFile={useFile} />;
  return <CoverImage src={c && "url" in c ? c.url : ""} />;
}

/** How many Seasons 主题季 shows at most; a narrower card shows fewer. */
export const SEASON_TILES = 4;

/** The Seasons 主题季 shows: the city's that are not over, the one starting first before the others, four at most. */
export function shownSeasons(world: ReadonlyMap<string, Ev>, city: EvCity | null, now: number): readonly Ev[] {
  return seasonsOf({ world, city })
    .filter((e) => !over(e, now))
    .slice(0, SEASON_TILES);
}

export function EventsSeasons({ mark, name, useEvents, useClock, useFile, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const loaded = useEvents((snap) => snap.loaded);
  const now = useClock((n) => n);
  const list = useMemo(() => shownSeasons(world, city, now), [world, city, now]);
  const head = <DeskHead mark={mark} name={name} href="/events" />;
  if (list.length === 0) {
    return (
      <DeskCard>
        {head}
        <p className="ev-w-none">{loaded ? t("No Seasons on now or coming") : null}</p>
      </DeskCard>
    );
  }
  return (
    <DeskCard>
      {head}
      <div className="ev-w-seasons">
        {list.map((e) => {
          const on = phase(e, now);
          const count = t("{n, plural, one {# event} other {# events}}", { n: eventsIn({ world, city }, e.id).length });
          return (
            <a key={e.id} className="ev-w-season" href={`/events/${evSlug({ world }, e)}`}>
              <span className="ev-w-season-cover">
                <Cover e={e} useFile={useFile} />
                {on === "live" || on === "due" ? <span className="ev-w-season-on">{t("Happening now")}</span> : null}
              </span>
              <span className="ev-w-what">
                <span className="ev-w-name">{e.title || t("No name")}</span>
                <span className="ev-w-meta">{`${seasonSpan(e)} · ${count}`}</span>
              </span>
            </a>
          );
        })}
      </div>
    </DeskCard>
  );
}

function Stat({ label, n, due = false }: { readonly label: string; readonly n: number; readonly due?: boolean }): ReactNode {
  return (
    <span className="ev-w-stat" data-due={due ? "" : undefined}>
      <span className="ev-w-stat-l">{label}</span>
      <span className="ev-w-stat-n">{n}</span>
    </span>
  );
}

export function EventsFeatured({ mark, name, useEvents, useClock, useFile, t }: Props): ReactNode {
  const world = useEvents((snap) => snap.world);
  const city = useEvents((snap) => snap.city);
  const me = useEvents((snap) => snap.me);
  const loaded = useEvents((snap) => snap.loaded);
  const now = useClock((n) => n);
  const e = useMemo(() => featuredEvent(world, city, me, now), [world, city, me, now]);
  if (e === undefined) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/events" />
        <p className="ev-w-none">{loaded ? t("No upcoming events") : null}</p>
        <DeskMore href="/events">{t("All Events")}</DeskMore>
      </DeskCard>
    );
  }
  const href = `/events/${evSlug({ world }, e)}`;
  const when = whenWord(t, e, now);
  const title = e.title || t("No name");
  const going = me !== "" && e.going.has(me);
  if (isHost(e, me)) {
    const { checked, pending } = tally(e);
    return (
      <DeskCard tinted>
        <DeskHead mark={mark} name={name} href={`${href}/manage`} />
        <a className="ev-w-host" href={`${href}/manage`}>
          <span className="ev-w-kicker">{t("{when} · You host", { when })}</span>
          <span className="ev-w-title">{title}</span>
          {e.place ? <span className="ev-w-place">{e.place}</span> : null}
        </a>
        <span className="ev-w-stats">
          <Stat label={t("Signed up")} n={e.going.size} />
          <Stat label={t("Checked in")} n={checked} />
          {e.approve || pending > 0 ? <Stat label={t("Pending approval")} n={pending} due={pending > 0} /> : null}
        </span>
        <span className="ev-w-acts">
          <a className="ev-w-btn" data-on="" href={`${href}/checkin`}>
            {t("Scan Tickets", { $ctx: "Button: the host scans arriving guests' tickets on the check-in page" })}
          </a>
          <a className="ev-w-btn" href={`${href}/manage/guests${pending > 0 ? "/pending" : ""}`}>
            {t("Guests", { $ctx: "Manage page tab: the people who signed up" })}
          </a>
        </span>
      </DeskCard>
    );
  }
  return (
    <DeskCard>
      <div className="ev-w-feat">
        <a className="ev-w-cover" href={href} tabIndex={-1} aria-label={title}>
          <Cover e={e} useFile={useFile} />
        </a>
        <div className="ev-w-top">
          <DeskHead mark={mark} name={name} href="/events" light={coverOf(e) !== null} />
        </div>
        <div className="ev-w-strip">
          <a className="ev-w-said" href={href}>
            <span className="ev-w-kicker">
              <span className="ev-w-when">{when}</span>
              {going ? <span className="ev-w-chip">{t("Signed up")}</span> : null}
            </span>
            <span className="ev-w-title">{title}</span>
            {e.place ? <span className="ev-w-place">{e.place}</span> : null}
          </a>
          {going ? (
            <a className="ev-w-ticket" href={`${href}/ticket`}>
              {t("Ticket", { $ctx: "Link: view your own ticket (QR code) for this event" })}
            </a>
          ) : null}
        </div>
      </div>
    </DeskCard>
  );
}

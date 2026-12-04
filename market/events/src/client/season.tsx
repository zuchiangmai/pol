import { hostsEvent } from "@pol/app-kit";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { CalendarDays, CalendarRange, PenLine } from "lucide-react";
import type { ReactNode } from "react";
import type { Ev } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { coverOf, evSlug, type Kit, ofCity, type T } from "./kit.ts";
import { clock, dayLabel, inCity, mdLabel, over, partOf, wall } from "./lib/ev.ts";
import { Panel, Row } from "./manage/ui.tsx";
import { Mark, Poster } from "./parts.tsx";

const NONE = "none";

const byStart = (a: Ev, b: Ev): number => a.start - b.start || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** The Seasons of the page's city that are on its calendar, earliest first; every listed one with no city. */
export function seasonsOf(k: Pick<Kit, "world" | "city">): Ev[] {
  const c = k.city;
  return [...k.world.values()]
    .filter((e) => e.kind === "season" && e.state !== "cancelled" && (c ? inCity(e, c) : e.review !== "wait" && e.review !== "no"))
    .sort(byStart);
}

/** The events in the Season `id` the person may see, earliest first. */
export function eventsIn(k: Pick<Kit, "world" | "city">, id: string): Ev[] {
  const c = k.city;
  return [...k.world.values()].filter((e) => e.season === id && e.state !== "cancelled" && (!c || ofCity(e, c))).sort(byStart);
}

/** A Season's days, as "Dec 1 – Dec 31". */
export function seasonSpan(e: Pick<Ev, "start" | "end" | "tz">): string {
  const a = wall(e.start, e.tz);
  const b = wall(Math.max(e.start, (e.end ?? e.start) - 1), e.tz);
  return a.key === b.key ? mdLabel(a) : `${mdLabel(a)} – ${mdLabel(b)}`;
}

const countOf = (t: T, n: number): string => t("{n, plural, one {# event} other {# events}}", { n });

/** The city's Seasons that are on or coming, on the calendar's head. */
export function SeasonStrip({ k }: { readonly k: Kit }): ReactNode {
  const { t } = k;
  const list = seasonsOf(k).filter((e) => !over(e, k.now));
  if (!list.length) return null;
  return (
    <section className="ev-panel ev-seasons" aria-label={t("Seasons")}>
      <h3 className="ev-panel-h">{t("Seasons")}</h3>
      {list.map((e) => (
        <Row
          key={e.id}
          icon={<CalendarRange aria-hidden />}
          title={e.title}
          sub={`${seasonSpan(e)} · ${countOf(t, eventsIn(k, e.id).length)}`}
          href={`/events/${evSlug(k, e)}`}
        />
      ))}
    </section>
  );
}

/** The Season an event is in, as a link on its page. */
export function SeasonLink({ k, e }: { readonly k: Kit; readonly e: Ev }): ReactNode {
  const s = e.season ? k.world.get(e.season) : undefined;
  if (!s) return null;
  return (
    <p className="ev-season">
      <a className="chip" href={`/events/${evSlug(k, s)}`}>
        <CalendarRange aria-hidden />
        <span>{k.t("Season · {name}", { name: s.title })}</span>
      </a>
    </p>
  );
}

/** A Season's page: its days and words, and the events in it. */
export function SeasonPage({ k, e }: PageProps): ReactNode {
  const { t } = k;
  const runs = hostsEvent(partOf(e, k.me, k.city));
  const items = eventsIn(k, e.id);
  const hosts = e.hosts.length ? e.hosts : [e.host];
  let day = "";
  const rows: ReactNode[] = [];
  for (const x of items) {
    const w = wall(x.start, x.tz);
    if (w.key !== day) {
      day = w.key;
      rows.push(
        <div key={`d${day}`} className="ev-day">
          <b>{dayLabel(w)}</b>
        </div>,
      );
    }
    rows.push(
      <Row
        key={x.id}
        icon={<CalendarDays aria-hidden />}
        title={x.title}
        sub={[x.allDay ? t("All day") : clock(w), x.place].filter((s) => s !== "").join(" · ")}
        href={`/events/${evSlug(k, x)}`}
      />,
    );
  }
  return (
    <div className="ev-pub">
      <div className="ev-cover">
        <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      </div>
      <p className="ev-kicker">{`${t("Season")} · ${seasonSpan(e)}`}</p>
      <h2 className="ev-title">{e.title || t("No name")}</h2>
      {runs || k.city?.reviewer ? (
        <div className="ev-season-acts">
          {runs ? (
            <a className="chip" href={`/events/${evSlug(k, e)}/edit`}>
              <PenLine aria-hidden />
              <span>{t("Edit")}</span>
            </a>
          ) : null}
          {k.city?.reviewer ? (
            <a className="chip" href={`/curate/seasons/${evSlug(k, e)}`}>
              <CalendarRange aria-hidden />
              <span>{t("Manage in Curate")}</span>
            </a>
          ) : null}
        </div>
      ) : null}
      {e.about ? <div className="ev-about">{e.about}</div> : null}
      <h4 className="ev-sec">{`${t("Events in this Season")} · ${items.length}`}</h4>
      {rows.length ? <div className="ev-panel">{rows}</div> : <p className="empty">{t("No events in this Season yet")}</p>}
      <h4 className="ev-sec">{t("Organisers", { $ctx: "Heading: the people who run a Season" })}</h4>
      <div className="ev-people">
        {hosts.map((who) => (
          <div key={who} className="ev-who">
            <Mark who={who} size={28} />
            <span>{k.nameOf(who)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** The settings row that puts an event into a Season or takes it out. */
export function SeasonPick({ k, e, run }: PageProps): ReactNode {
  const { t } = k;
  const options = seasonsOf(k).filter((s) => s.id === e.season || !over(s, k.now));
  if (!options.length) return null;
  const set = (v: string): void => run(() => k.a.pickSeason(e, v === NONE ? "" : v))();
  return (
    <Panel title={t("Season")}>
      <div className="ev-opt">
        <CalendarRange className="ev-opt-i" aria-hidden />
        <span className="grow">{t("In a Season", { $ctx: "Settings row: which Season this event belongs to" })}</span>
        <Select value={e.season ?? NONE} onValueChange={set} disabled={k.closed !== undefined}>
          <SelectTrigger className="ev-season-sel" aria-label={t("Season")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent tone="warm" align="end" className="ev-sheet">
            <SelectItem value={NONE}>{t("None", { $ctx: "Season choice: the event is in no Season" })}</SelectItem>
            {options.map((s) => (
              <SelectItem key={s.id} value={s.id} hint={seasonSpan(s)}>
                {s.title}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </Panel>
  );
}

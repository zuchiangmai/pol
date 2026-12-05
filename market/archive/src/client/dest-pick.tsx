import "@pol/ui-kit/select.css";
import { lang } from "@pol/locale/words";
import { Calendar } from "@pol/ui-kit/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { ChevronDown, Search } from "lucide-react";
import { type ReactNode, type Ref, useMemo, useState } from "react";
import type { ArcDest } from "../model.ts";
import type { T } from "./face.ts";
import { byDay, hourOf, mdLabel, noonInZone, openDay, wall, zoneOk } from "./lib/ev.ts";

type DestPickProps = {
  readonly options: readonly ArcDest[];
  readonly value: string;
  readonly onPick: (id: string) => void;
  readonly disabled?: boolean;
  readonly invalid?: boolean;
  readonly labelledBy: string;
  readonly ref?: Ref<HTMLButtonElement>;
  readonly t: T;
};

const startOf = (d: ArcDest) => (d.start === undefined ? undefined : { start: d.start, tz: d.tz });
const dayKey = (d: ArcDest): string => (d.start === undefined ? "" : wall(d.start, d.tz).key);

function Row({
  d,
  on,
  when,
  pick,
  t,
}: {
  readonly d: ArcDest;
  readonly on: boolean;
  readonly when: string;
  readonly pick: () => void;
  readonly t: T;
}) {
  return (
    <button type="button" className={`ar-cal-ev-row${on ? " on" : ""}`} aria-pressed={on} data-dest={d.id} onClick={pick}>
      {when ? <span className="ar-cal-ev-dt aa-cal-dt">{when}</span> : null}
      <span className="ar-cal-ev-nm" dir="auto">
        {d.title || t("No name")}
      </span>
    </button>
  );
}

/** 添加至 in 添加素材: events picked by their day on a calendar, the day's events beside it in the order they start, collections below; typing finds events of any day and collections by name. */
export function DestPick({ options, value, onPick, disabled, invalid, labelledBy, ref, t }: DestPickProps): ReactNode {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [day, setDay] = useState("");
  const events = useMemo(() => options.filter((o) => o.kind === "event"), [options]);
  const topics = useMemo(() => options.filter((o) => o.kind === "topic"), [options]);
  const days = useMemo(() => byDay(events, startOf), [events]);
  const tz = events.map((e) => e.tz).find(zoneOk) ?? "UTC";
  const chosen = options.find((o) => o.id === value);
  const view = days.has(day) ? day : (openDay(days.keys(), wall(Date.now(), tz).key) ?? "");
  const viewDate = view ? noonInZone(view, tz) : undefined;
  const dated = useMemo(() => [...days.keys()].map((k) => noonInZone(k, tz)).filter((d): d is Date => d !== undefined), [days, tz]);
  const kw = q.trim().toLowerCase();
  const has = (d: ArcDest): boolean => (d.title || "").toLowerCase().includes(kw);
  const shown = kw ? events.filter(has) : (days.get(view) ?? []);
  const shelf = kw ? topics.filter(has) : topics;
  const show = (on: boolean): void => {
    setOpen(on);
    if (on) setDay(chosen?.kind === "event" ? dayKey(chosen) : "");
    else setQ("");
  };
  const pick = (id: string): void => {
    onPick(id);
    show(false);
  };
  const search = t("Search", { $ctx: "Search field" });
  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverTrigger asChild>
        <button
          ref={ref}
          type="button"
          className="ui-select aa-sel"
          disabled={disabled}
          aria-labelledby={`${labelledBy} aa-dest-v`}
          aria-invalid={invalid || undefined}
          {...(chosen ? {} : { "data-placeholder": "" })}
        >
          <span id="aa-dest-v">{chosen ? chosen.title || t("No name") : t("Choose an event or collection")}</span>
          <ChevronDown className="ui-select-chevron" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent className="ar-cal-pop ar-cal-dual aa-cal" align="start">
        {days.size ? (
          <div className="ar-cal-pane">
            <Calendar
              mode="single"
              lang={lang()}
              timeZone={tz}
              {...(viewDate ? { defaultMonth: viewDate } : {})}
              selected={kw ? undefined : viewDate}
              disabled={(d) => !days.has(wall(d.getTime(), tz).key)}
              modifiers={{ hasItems: dated }}
              modifiersClassNames={{ hasItems: "ar-cal-has" }}
              onSelect={(d) => {
                if (!d) return;
                setDay(wall(d.getTime(), tz).key);
                setQ("");
              }}
            />
          </div>
        ) : null}
        <div className="ar-cal-evs">
          <label className="ar-cal-ev-find">
            <Search size={14} aria-hidden="true" />
            <input type="search" value={q} placeholder={search} aria-label={search} onChange={(e) => setQ(e.target.value)} />
          </label>
          <div className="ar-cal-ev-list">
            {shown.map((d) => (
              <Row
                key={d.id}
                d={d}
                on={d.id === value}
                when={d.start === undefined ? "" : kw ? mdLabel(wall(d.start, d.tz)) : hourOf(wall(d.start, d.tz))}
                pick={() => pick(d.id)}
                t={t}
              />
            ))}
            {shown.length || !events.length ? null : <p className="ar-cal-ev-empty">{t("No events")}</p>}
            {shelf.length ? (
              <>
                <h4 className="aa-cal-h">{t("Collections", { $ctx: "Add items: the collections listed below the day's events" })}</h4>
                {shelf.map((d) => (
                  <Row key={d.id} d={d} on={d.id === value} when="" pick={() => pick(d.id)} t={t} />
                ))}
              </>
            ) : null}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

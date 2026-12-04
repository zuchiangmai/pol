import { lang } from "@pol/locale/words";
import { Calendar } from "@pol/ui-kit/calendar";
import { Sheet } from "@pol/ui-kit/sheet";
import { Check, Minus } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { Archive, Chan } from "../model.ts";
import type { ArchiveFace, T } from "./face.ts";
import { KindIcon } from "./home.tsx";
import { autoDaysOf, autoEventsOf, autoTagsOf, autoZoneOf, dayState, hasTag } from "./lib/auto.ts";
import { hourOf, mdLabel, noonInZone, openDay, wall } from "./lib/ev.ts";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

function EventRow({
  c,
  on,
  when,
  flip,
  t,
}: {
  readonly c: Chan;
  readonly on: boolean;
  readonly when: string;
  readonly flip: () => void;
  readonly t: T;
}): ReactNode {
  return (
    // biome-ignore lint/a11y/useSemanticElements: the whole row is one checkbox, as in 添加到 (add-to.tsx)
    <button type="button" role="checkbox" aria-checked={on} className="ar-to-row" data-chan={c.id} onClick={flip}>
      <span className="ar-to-t">
        <b>{c.title || t("No name")}</b> <small>{when}</small>
      </span>
      <span className="ar-to-box" aria-hidden="true">
        {on ? <Check /> : null}
      </span>
    </button>
  );
}

/** The sheet in which a topic's creator (a set's coordinator) chooses the events and the tags it collects from by itself: events by their day on a calendar, or by name; saved with none, it collects nothing. */
export function AutoSheet({
  w,
  chan,
  face,
  close,
  t,
}: {
  readonly w: Archive;
  readonly chan: string;
  readonly face: Pick<ArchiveFace, "autoCollect">;
  readonly close: () => void;
  readonly t: T;
}): ReactNode {
  const c = w.chans.get(chan);
  const [events, setEvents] = useState<ReadonlySet<string>>(() => new Set(c?.auto?.events ?? []));
  const [tags, setTags] = useState<readonly string[]>(() => c?.auto?.tags ?? []);
  const [q, setQ] = useState("");
  const [day, setDay] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const find = useRef<HTMLInputElement | null>(null);
  const all = useMemo(() => autoEventsOf(w, events, ""), [w, events]);
  const days = useMemo(() => autoDaysOf(all), [all]);
  const tz = autoZoneOf(all) ?? "UTC";
  if (!c) return null;
  const found = q.trim() ? autoEventsOf(w, events, q) : undefined;
  const offered = autoTagsOf(w, tags);
  const view = days.has(day) ? day : (openDay(days.keys(), wall(Date.now(), tz).key) ?? "");
  const shown = days.get(view) ?? [];
  const state = dayState(shown, events);
  const dated = (keys: Iterable<string>): Date[] => [...keys].map((k) => noonInZone(k, tz)).filter((d): d is Date => d !== undefined);
  const chosenDays = [...days].filter(([, evs]) => evs.some((x) => events.has(x.id))).map(([k]) => k);
  const viewDate = view ? noonInZone(view, tz) : undefined;
  const flip = (id: string): void =>
    setEvents((was) => {
      const next = new Set(was);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pickDay = (): void =>
    setEvents((was) => {
      const next = new Set(was);
      for (const x of shown) {
        if (state === "true") next.delete(x.id);
        else next.add(x.id);
      }
      return next;
    });
  const pick = (tag: string): void =>
    setTags((was) => (hasTag(was, tag) ? was.filter((x) => x.toLowerCase() !== tag.toLowerCase()) : [...was, tag]));
  const save = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await face.autoCollect(c.id, [...events], tags);
      close();
    } catch (x) {
      setErr(said(x));
      setBusy(false);
    }
  };
  const search = t("Search", { $ctx: "Search field" });
  const tagsLabel = t("Tags", { $ctx: "Auto-collect sheet: the tags of the city's events" });
  const first = shown[0]?.ev;
  return (
    <Sheet
      open
      onOpenChange={(on) => {
        if (!on) close();
      }}
      title={t("Auto-Collect", { $ctx: "Sheet title: choose the events and tags a collection collects from by itself" })}
      closeLabel={t("Cancel")}
      closable={false}
      className="ar-sheet"
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        find.current?.focus();
      }}
      {...(err ? { error: err } : {})}
      actions={
        <div className="ar-sheet-acts">
          <button type="button" className="ar-sbtn primary" data-yes disabled={busy} onClick={() => void save()}>
            {t("Save")}
          </button>
          <button type="button" className="ar-slink" onClick={close}>
            {t("Cancel")}
          </button>
        </div>
      }
    >
      <div className="ar-auto">
        <section className="ar-to-g ar-auto-evs">
          <h3>{t("Events", { $ctx: "Channel type tag" })}</h3>
          <label className="ar-to-find">
            <KindIcon k="search" />
            <input
              ref={find}
              placeholder={search}
              autoComplete="off"
              aria-label={search}
              value={q}
              onChange={(e) => setQ(e.target.value)}
            />
          </label>
          {all.length === 0 ? (
            <p className="ar-sheet-meta">{t("No events")}</p>
          ) : (
            <div className="ar-auto-box">
              <div className="ar-auto-cal">
                <Calendar
                  mode="single"
                  lang={lang()}
                  timeZone={tz}
                  {...(viewDate ? { defaultMonth: viewDate } : {})}
                  selected={viewDate}
                  disabled={(d) => !days.has(wall(d.getTime(), tz).key)}
                  modifiers={{ hasItems: dated(days.keys()), chosen: dated(chosenDays) }}
                  modifiersClassNames={{ hasItems: "ar-cal-has", chosen: "ar-cal-chosen" }}
                  onSelect={(d) => {
                    if (d) setDay(wall(d.getTime(), tz).key);
                  }}
                />
                <p className="ar-auto-key">
                  <span>
                    <i className="ar-auto-dot" aria-hidden="true" />
                    {t("Has events", { $ctx: "Auto-collect calendar key: a dot under a day" })}
                  </span>
                  <span>
                    <i className="ar-auto-ring" aria-hidden="true" />
                    {t("Has chosen events", { $ctx: "Auto-collect calendar key: a ring round a day" })}
                  </span>
                </p>
              </div>
              <div className="ar-auto-day">
                {found ? null : (
                  // biome-ignore lint/a11y/useSemanticElements: one checkbox for the whole day, mixed when some of its events are chosen
                  <button type="button" role="checkbox" aria-checked={state} className="ar-to-row ar-auto-all" onClick={pickDay}>
                    <span className="ar-to-t">
                      <b>{first ? mdLabel(wall(first.start, first.tz)) : ""}</b>{" "}
                      <small>{t("Select the whole day", { $ctx: "Auto-collect sheet: choose every event of the day shown" })}</small>
                    </span>
                    <span className="ar-to-box" aria-hidden="true">
                      {state === "true" ? <Check /> : state === "mixed" ? <Minus /> : null}
                    </span>
                  </button>
                )}
                <div className="ar-auto-list">
                  {found ? (
                    found.length ? (
                      found.map((x) => (
                        <EventRow
                          key={x.id}
                          c={x}
                          on={events.has(x.id)}
                          when={x.ev ? `${mdLabel(wall(x.ev.start, x.ev.tz))} ${hourOf(wall(x.ev.start, x.ev.tz))}` : ""}
                          flip={() => flip(x.id)}
                          t={t}
                        />
                      ))
                    ) : (
                      <p className="ar-sheet-meta">{t("No events")}</p>
                    )
                  ) : (
                    shown.map((x) => (
                      <EventRow
                        key={x.id}
                        c={x}
                        on={events.has(x.id)}
                        when={x.ev ? hourOf(wall(x.ev.start, x.ev.tz)) : ""}
                        flip={() => flip(x.id)}
                        t={t}
                      />
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </section>
        <section className="ar-to-g ar-auto-tags">
          <h3>{tagsLabel}</h3>
          {offered.length ? (
            <fieldset className="ar-tag-chips" aria-label={tagsLabel}>
              {offered.map((tag) => {
                const on = hasTag(tags, tag);
                return (
                  <button key={tag} type="button" className={`ar-tag-chip${on ? " on" : ""}`} aria-pressed={on} onClick={() => pick(tag)}>
                    #{tag}
                  </button>
                );
              })}
            </fieldset>
          ) : (
            <p className="ar-sheet-meta">{t("No event has a tag yet")}</p>
          )}
        </section>
      </div>
    </Sheet>
  );
}

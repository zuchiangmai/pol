import { lang } from "@pol/locale/words";
import { Icon } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { useMemo, useState } from "react";
import { calendarAt } from "../event-calendar.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import {
  type Calendar,
  type EventInbox,
  type EventRow,
  inboxFor,
  matches,
  type Preference,
  remindersFor,
  respondToEvent,
} from "./event-rules.ts";
import type { DemosProps, DemosTranslator, EventMaterials } from "./shared.ts";

export function useEventCalendar(
  { useCalendar, useMinute }: Pick<DemosProps, "useCalendar" | "useMinute">,
  enabled: boolean,
  archive: boolean,
) {
  const entries = useCalendar((s) => s);
  const at = useMinute((s) => s);
  return useMemo(() => (enabled ? calendarAt(at, entries, archive) : undefined), [at, enabled, entries, archive]);
}

export function useReminders(city: string | null, me: string, saved: EventInbox | null, save: (next: EventInbox) => void) {
  const owner = JSON.stringify([city, me]);
  const [opened, setOpened] = useState("");
  const inbox = useMemo(() => (saved?.owner === owner ? saved : inboxFor(owner)), [owner, saved]);
  return {
    inbox,
    prefs: inbox.prefs,
    opened: opened === owner,
    open: () => setOpened(owner),
    close: () => setOpened(""),
    save: (next: Preference) => {
      if (next.focus !== inbox.prefs.focus || next.topic !== inbox.prefs.topic || next.hidden !== inbox.prefs.hidden)
        save(inboxFor(owner, next));
      setOpened("");
    },
    respond: (key: string, action: Parameters<typeof respondToEvent>[2]) => save(respondToEvent(inbox, key, action)),
  };
}
export type HomeContext = Pick<DemosProps, "renderSlot"> & {
  archive: boolean;
  calendar: Calendar;
  materials: EventMaterials;
  reminders: ReturnType<typeof useReminders>;
};

function timeLabel(e: EventRow) {
  return new Intl.DateTimeFormat(lang(), { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(e.start);
}
function relationLabel(e: EventRow, t: DemosTranslator) {
  switch (e.relation) {
    case "host":
      return t("Hosting");
    case "going":
      return t("Going");
    case "pending":
      return t("Awaiting approval");
    case "public":
      return t("Discover");
  }
}
function when(e: EventRow, at: number, t: DemosTranslator) {
  if (e.ended && at - e.end < 3600000 && at >= e.end)
    return t("Ended {time}", {
      time: new Intl.RelativeTimeFormat(lang()).format(-Math.max(1, Math.floor((at - e.end) / 60000)), "minute"),
    });
  if (e.ended) return t("Ended");
  if (e.start <= at) return t("Happening now");
  if (e.start - at <= 3600000)
    return t("Starts {time}", { time: new Intl.RelativeTimeFormat(lang()).format(Math.ceil((e.start - at) / 60000), "minute") });
  return timeLabel(e);
}

export function ReminderOptions({ context, t, go }: { context: HomeContext; t: DemosTranslator; go: DemosProps["go"] }) {
  const { reminders, calendar } = context;
  const [draft, set] = useState(reminders.prefs);
  const list = remindersFor(calendar, draft);
  return (
    <Sheet
      open
      title={t("Event Reminders")}
      closeLabel={t("Close")}
      className="dm-event-sheet"
      description={t("Pol sends reminders in this chat while it’s open.")}
      onOpenChange={(open) => {
        if (!open) reminders.close();
      }}
      actions={
        <button className="dm-event-save" type="button" onClick={() => reminders.save(draft)}>
          {t("Save")}
        </button>
      }
    >
      <div className="dm-event-filters">
        {(
          [
            ["personal", t("My Events")],
            ["host", t("Hosting")],
            ["discover", t("Discover")],
            ["off", t("Mute")],
          ] as const
        ).map(([focus, label]) => (
          <button
            type="button"
            key={focus}
            data-focus={focus}
            aria-pressed={draft.focus === focus}
            onClick={() => set({ ...draft, focus })}
          >
            {label}
          </button>
        ))}
      </div>
      {draft.focus !== "off" && (
        <>
          <input
            type="search"
            value={draft.topic}
            placeholder={t("Topic or venue")}
            aria-label={t("Topic or venue")}
            onChange={(e) => set({ ...draft, topic: e.target.value })}
          />
          <p>
            {draft.focus === "discover"
              ? t("Upcoming events in the next seven days.")
              : t("Events in the next 24 hours and events you hosted in the last 24 hours.")}
          </p>
          {list.slice(0, 12).map((e) => (
            <button type="button" className="dm-event-row" key={e.ref} onClick={() => go(e.href)}>
              <span>
                <strong dir="auto">{e.title}</strong>
                <small>
                  {relationLabel(e, t)} · {when(e, calendar.at, t)}
                </small>
              </span>
              <DrawerIcon icon="chevron" />
            </button>
          ))}
          {list.length === 0 && <p>{t("No matching reminders.")}</p>}
          {draft.hidden.length > 0 && (
            <button type="button" className="dm-event-restore" onClick={() => set({ ...draft, hidden: [] })}>
              {t("Show Dismissed Events")}
            </button>
          )}
        </>
      )}
    </Sheet>
  );
}

export function EventPicker({
  context,
  upload,
  selected,
  choose,
  close,
  t,
}: {
  context: HomeContext;
  upload: boolean;
  selected: EventRow | undefined;
  choose: (e: EventRow) => void;
  close: () => void;
  t: DemosTranslator;
}) {
  const { calendar, renderSlot } = context;
  const [query, setQuery] = useState("");
  const [destination, setDestination] = useState(selected?.ref);
  const target = upload && destination ? calendar.events.find((e) => e.ref === destination) : undefined;
  const distance = (e: EventRow) => (e.ended ? Math.abs(calendar.at - e.end) : Math.max(0, e.start - calendar.at));
  const rows = calendar.events.filter((e) => matches(e, query)).sort((a, b) => distance(a) - distance(b));
  const [limit, setLimit] = useState(20);
  return (
    <Sheet
      open
      title={upload ? t("Upload Materials") : t("Link Event")}
      closeLabel={t("Close")}
      className="dm-event-sheet"
      onOpenChange={(open) => {
        if (!open) close();
      }}
      {...(upload ? { description: t("Materials go to the event archive and may need host approval.") } : {})}
    >
      {target ? (
        <>
          <button type="button" className="dm-event-row" onClick={() => setDestination(undefined)}>
            <Icon name="a-cal" />
            <span>
              <strong dir="auto">{target.title}</strong>
              <small>{timeLabel(target)}</small>
            </span>
            {t("Change")}
          </button>
          <div className="dm-upload-destination">{renderSlot("demos.materials", { sub: target.ref }, { entryKey: "archive" })}</div>
          <p className="dm-upload-empty">{t("Event uploads are unavailable.")}</p>
        </>
      ) : (
        <>
          <input
            type="search"
            value={query}
            placeholder={t("Search events or venues")}
            aria-label={t("Search events or venues")}
            onChange={(e) => {
              setQuery(e.target.value);
              setLimit(20);
            }}
          />
          {rows.slice(0, limit).map((e) => (
            <button
              type="button"
              className="dm-event-row"
              data-selected={e.ref === selected?.ref || undefined}
              key={e.ref}
              onClick={() => {
                if (upload) setDestination(e.ref);
                else choose(e);
              }}
            >
              <Icon name="a-cal" />
              <span>
                <strong dir="auto">{e.title}</strong>
                <small>
                  {timeLabel(e)} · {e.ended ? t("Ended") : relationLabel(e, t)}
                  {e.place ? ` · ${e.place}` : ""}
                </small>
              </span>
              <DrawerIcon icon="chevron" />
            </button>
          ))}
          {rows.length === 0 && <p>{calendar.ready ? t("No matching events.") : t("No events available yet.")}</p>}
          {rows.length > limit && (
            <button type="button" className="dm-event-restore" onClick={() => setLimit(limit + 20)}>
              {t("Show More")}
            </button>
          )}
        </>
      )}
    </Sheet>
  );
}

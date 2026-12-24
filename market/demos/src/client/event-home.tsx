import { lang } from "@pol/locale/words";
import { Icon } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { useMemo, useState } from "react";
import { calendarAt } from "../event-calendar.ts";
import type { DemosSnapshot } from "../model.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import {
  type Calendar,
  defaults,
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

export function useReminders(
  { city, me, eventReminders }: Pick<DemosSnapshot, "city" | "me" | "eventReminders">,
  saved: EventInbox | null,
  save: (next: EventInbox) => void,
  { configure, t, toast }: Pick<DemosProps, "configure" | "t" | "toast">,
) {
  const owner = JSON.stringify([city, me]);
  const [opened, setOpened] = useState("");
  const [saving, setSaving] = useState(false);
  const { focus, topic } = eventReminders ?? defaults;
  const inbox = useMemo(
    () =>
      saved?.owner === owner && saved.prefs.focus === focus && saved.prefs.topic === topic
        ? saved
        : inboxFor(owner, { focus, topic, hidden: [] }),
    [owner, saved, focus, topic],
  );
  return {
    inbox,
    prefs: inbox.prefs,
    opened: opened === owner,
    open: () => setOpened(owner),
    close: () => setOpened(""),
    saving,
    save: async (next: Preference) => {
      if (!city || !me || saving) return;
      const changed = next.focus !== focus || next.topic !== topic;
      if (changed) {
        setSaving(true);
        try {
          const result = await configure({ eventReminders: { city, me, focus: next.focus, topic: next.topic } });
          if (!result.ok) {
            toast(t("Couldn’t save Agent settings. Try again."), true);
            return;
          }
        } catch {
          toast(t("Couldn’t save Agent settings. Try again."), true);
          return;
        } finally {
          setSaving(false);
        }
      }
      if (changed || next.hidden !== inbox.prefs.hidden) save(inboxFor(owner, next));
      setOpened((current) => (current === owner ? "" : current));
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
      description={t("Demos sends reminders in this chat while it’s open.")}
      onOpenChange={(open) => {
        if (!open) reminders.close();
      }}
      actions={
        <button className="dm-event-save" type="button" disabled={reminders.saving} onClick={() => void reminders.save(draft)}>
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
            disabled={reminders.saving}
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
            disabled={reminders.saving}
            maxLength={256}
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

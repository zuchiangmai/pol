import type { EventReminderSettings } from "../commands.ts";
import type { AgentCalendar as Calendar, AgentCalendarEvent as EventRow } from "../event-calendar.ts";

export type { Calendar, EventRow };

export type Preference = EventReminderSettings & { hidden: readonly string[] };
export const defaults: Preference = { focus: "personal", topic: "", hidden: [] };
const hour = 3_600_000;

export function matches(event: EventRow, term: string) {
  return [event.title, event.place].some((value) => value.toLocaleLowerCase().includes(term.trim().toLocaleLowerCase()));
}

export function remindersFor({ at, events }: Calendar, { focus, topic, hidden }: Preference): EventRow[] {
  if (focus === "off") return [];
  const score = (event: EventRow) => {
    if (!event.ended && event.start <= at + hour) return 0;
    if (event.ended) return 1;
    return 2;
  };
  return events
    .filter((e) => {
      if (hidden.includes(e.ref) || !matches(e, topic) || e.relation === "pending") return false;
      if (focus === "host" && e.relation !== "host") return false;
      if (focus === "discover") return !e.ended && e.relation === "public" && e.start <= at + 7 * 24 * hour;
      if (e.ended) return e.relation === "host" && e.end <= at && at - e.end < 24 * hour;
      return e.relation !== "public" && e.start <= at + 24 * hour;
    })
    .sort((a, b) => score(a) - score(b) || (a.ended ? b.end - a.end : a.start - b.start));
}

export function linkedMessage(text: string, events: ReadonlyMap<string, EventRow> | undefined) {
  const at = text.lastIndexOf("\n/");
  if (at < 1) return { text };
  const event = events?.get(text.slice(at + 1));
  return event ? { text: text.slice(0, at), event } : { text };
}

export type EventNotice = {
  readonly ref: string;
  readonly at: number;
  readonly key: string;
  readonly after?: string;
  readonly state: "new" | "accepted" | "snoozed";
  readonly until?: number;
};
export type EventInbox = {
  readonly owner: string;
  readonly prefs: Preference;
  readonly messages: readonly EventNotice[];
  readonly seen: readonly string[];
};

export function inboxFor(owner: string, prefs: Preference = defaults): EventInbox {
  return { owner, prefs, messages: [], seen: [] };
}

function topicKey(e: EventRow) {
  return JSON.stringify([e.ref, e.start, e.relation, e.ended]);
}

function deliveryKey(e: EventRow, at: number) {
  return topicKey(e) + (!e.ended && e.start <= at + hour ? ":soon" : "");
}

export function deliverEvent(
  inbox: EventInbox,
  calendar: Calendar,
  after: string | undefined,
  idle = true,
  assigned?: ReadonlySet<string>,
): EventInbox {
  if (!calendar.ready) return inbox;
  const { at } = calendar;
  const list = remindersFor(calendar, inbox.prefs).filter((e) => !(e.ended && e.relation === "host" && assigned?.has(e.ref)));
  const available = new Map(list.map((e) => [topicKey(e), e]));
  const kept = inbox.messages.filter((m) => available.has(m.key));
  if (!idle) return kept.length === inbox.messages.length ? inbox : { ...inbox, messages: kept };
  const due = kept.find((m) => m.state === "snoozed" && m.until !== undefined && m.until <= at);
  const next = due ? available.get(due.key) : list[0];
  const seen = list.map((e) => deliveryKey(e, at));
  const send = next && (due || (!inbox.seen.includes(deliveryKey(next, at)) && !kept.some((m) => m.key === topicKey(next))));
  if (!send || !next) {
    if (kept.length === inbox.messages.length && seen.length === inbox.seen.length && seen.every((key, i) => key === inbox.seen[i]))
      return inbox;
    return { ...inbox, messages: kept, seen };
  }
  const message: EventNotice = { key: topicKey(next), ref: next.ref, at, state: "new", ...(after ? { after } : {}) };
  return { ...inbox, seen, messages: [...kept.filter((m) => m.key !== message.key).slice(-5), message] };
}

export function respondToEvent(inbox: EventInbox, key: string, action: "dismiss" | "accept" | number): EventInbox {
  const message = inbox.messages.find((m) => m.key === key);
  if (!message) return inbox;
  if (action === "dismiss")
    return {
      ...inbox,
      prefs: { ...inbox.prefs, hidden: [...inbox.prefs.hidden, message.ref] },
      messages: inbox.messages.filter((m) => m.key !== key),
    };
  return {
    ...inbox,
    messages: inbox.messages.map((m) =>
      m.key !== key ? m : typeof action === "number" ? { ...m, state: "snoozed", until: action } : { ...m, state: "accepted" },
    ),
  };
}

export function chatWithEvents<Row extends { key: string; order: number }>(rows: readonly Row[], messages: readonly EventNotice[]) {
  const result: (Row | { notice: EventNotice })[] = [...rows];
  for (const notice of messages) {
    const anchor = notice.after ? result.findLastIndex((row) => !("notice" in row) && row.key === notice.after) : -1;
    let index =
      notice.after && anchor < 0 ? result.findLastIndex((row) => ("notice" in row ? row.notice.at : row.order) <= notice.at) : anchor;
    while (result[index + 1] && "notice" in (result[index + 1] ?? {})) index++;
    result.splice(index + 1, 0, { notice });
  }
  return result;
}

type ChatItem = { task: { job: string }; turn: { kind: string; deliverable?: { kind: string } } } | { notice: EventNotice };
export function promptsBeforeActions<Row extends ChatItem>(rows: readonly Row[]) {
  const ordered: Row[] = [];
  for (const row of rows) {
    let index = ordered.length;
    if ("turn" in row && row.turn.kind === "assistant") {
      while (index > 0) {
        const prev = ordered[index - 1];
        if (
          !prev ||
          !("turn" in prev) ||
          prev.task.job !== row.task.job ||
          prev.turn.kind !== "deliverable" ||
          prev.turn.deliverable?.kind !== "plugin_actions"
        )
          break;
        index--;
      }
    }
    ordered.splice(index, 0, row);
  }
  return ordered;
}

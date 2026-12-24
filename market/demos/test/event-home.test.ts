import { expect, test } from "vitest";
import {
  chatWithEvents,
  defaults,
  deliverEvent,
  type EventRow,
  inboxFor,
  linkedMessage,
  type Preference,
  promptsBeforeActions,
  remindersFor,
  respondToEvent,
} from "../src/client/event-rules.ts";
import { demosUiStore, draftFor, outgoingDraft } from "../src/client/store.ts";

const hour = 3_600_000;
const at = 100 * hour;
function event(ref: string, relation: EventRow["relation"], inHours: number): EventRow {
  const start = at + inHours * hour;
  return {
    ref,
    title: ref,
    place: "Hall",
    start,
    end: start + hour,
    ended: start + hour <= at,
    relation,
    href: `/events/${ref}`,
    archive: `/archive/e/${ref}`,
  };
}
const calendar = {
  ready: true,
  at,
  events: [
    event("market", "public", 14),
    event("talk", "going", 4),
    event("pending", "pending", 0.1),
    event("older", "host", -25),
    event("unrelated", "going", -2),
    event("gardening", "host", -2),
    event("far", "going", 25),
    event("future", "public", 7 * 24 + 1),
    event("soon", "going", 0.5),
  ],
};
function refs(prefs: Partial<Preference> = {}) {
  return remindersFor(calendar, { ...defaults, ...prefs }).map((e) => e.ref);
}

test("an imminent RSVP comes first, followed by a recent hosted event and later plans", () => {
  expect(refs()).toEqual(["soon", "gardening", "talk"]);
  expect(refs({ focus: "host" })).toEqual(["gardening"]);
  expect(refs({ hidden: ["soon"] })).toEqual(["gardening", "talk"]);
  expect(refs({ focus: "off" })).toEqual([]);
  expect(refs({ topic: " Garden " })).toEqual(["gardening"]);
  expect(refs({ focus: "discover", topic: "HALL" })).toEqual(["market"]);
  expect(refs({ focus: "discover", topic: "talk" })).toEqual([]);
});

test("a time update moves a hosted event from upcoming to material collection to expired", () => {
  const e = event("talk", "host", 2);
  expect(remindersFor({ at, ready: true, events: [e] }, defaults)[0]?.ended).toBe(false);
  expect(remindersFor({ at: e.end, ready: true, events: [{ ...e, ended: true }] }, defaults)[0]?.ended).toBe(true);
  expect(remindersFor({ at: e.end + 24 * hour, ready: true, events: [{ ...e, ended: true }] }, defaults)).toEqual([]);
});

test("only an exact trailing event path the user still has access to resolves to an event chip", () => {
  const row = event("talk", "host", -1);
  const map = new Map([[row.href, row]]);
  expect(linkedMessage("Draft\n/events/talk", map)).toEqual({ text: "Draft", event: row });
  for (const text of ["Draft /events/talk", "Draft\n/events/talks", "Draft\n/events/talk\nThanks"]) {
    expect(linkedMessage(text, map)).toEqual({ text });
  }
  expect(linkedMessage("Draft\n/events/talk", undefined)).toEqual({ text: "Draft\n/events/talk" });
});

test("an event belongs to this Bot's next message and acknowledgements preserve a newer selection", () => {
  const { getSnapshot, actions } = demosUiStore().create();
  const draft = () => draftFor(getSnapshot(), "demos");
  actions.selectEvent("demos", "first");
  actions.setDraft("demos", "Check the slides");
  const sent = outgoingDraft(getSnapshot(), "demos");
  expect(draftFor(getSnapshot(), "content").eventRef).toBe("");
  actions.selectEvent("demos", "second");
  actions.markSent("demos", sent);
  expect(draft().eventRef).toBe("second");
  actions.markSent("demos", outgoingDraft(getSnapshot(), "demos"));
  expect(draft().eventRef).toBe("");
});

test("Demos sends one suggestion in the current thread and leaves it in place when I reply", () => {
  const initial = inboxFor("city:me");
  expect(deliverEvent(initial, { ...calendar, ready: false }, "last")).toBe(initial);
  const arrived = deliverEvent(initial, calendar, "last");
  expect(arrived.messages).toMatchObject([{ ref: "soon", after: "last", at, state: "new" }]);
  const history = [
    { key: "first", order: at - 300_000 },
    { key: "last", order: at + 10 },
    { key: "reply", order: at + 50 },
  ];
  const tick = deliverEvent(arrived, { ...calendar, at: at + 60_000 }, "reply");
  expect(tick).toBe(arrived);
  expect(chatWithEvents(history, tick.messages)).toEqual([history[0], history[1], { notice: arrived.messages[0] }, history[2]]);
  expect(chatWithEvents(history.slice(2), tick.messages)[0]).toEqual({ notice: arrived.messages[0] });
});

test("dismissal doesn't immediately replace one card with another, while newly imminent events can still arrive", () => {
  const before = deliverEvent(inboxFor("city:me"), calendar, undefined);
  const hidden = respondToEvent(before, before.messages[0]?.key ?? "", "dismiss");
  expect(deliverEvent(hidden, calendar, undefined).messages).toEqual([]);
  const next = deliverEvent(hidden, { ...calendar, at: at + 3 * hour }, "reply");
  expect(next.messages).toMatchObject([{ ref: "talk", after: "reply" }]);
  expect(deliverEvent(next, { ...calendar, events: [] }, "reply").messages).toEqual([]);
  expect(deliverEvent(inboxFor("city:me", { ...defaults, focus: "off" }), calendar, undefined).messages).toEqual([]);
});

test("a snoozed card returns once after the promised time and can't survive a revoked event", () => {
  const received = deliverEvent(inboxFor("city:me"), calendar, undefined);
  const key = received.messages[0]?.key ?? "";
  const until = at + 15 * 60_000;
  const later = respondToEvent(received, key, until);
  expect(deliverEvent(later, { ...calendar, at: until - 1 }, "task")).toBe(later);
  const returned = deliverEvent(later, { ...calendar, at: until }, "task");
  expect(returned.messages).toMatchObject([{ ref: "soon", state: "new", at: until, after: "task" }]);
  const done = respondToEvent(returned, key, "accept");
  expect(deliverEvent(done, { ...calendar, at: until + 60_000 }, "newer")).toBe(done);
  expect(deliverEvent(later, { ...calendar, at: until, events: calendar.events.filter((e) => e.ref !== "soon") }, "task").messages).toEqual(
    [],
  );
});

test("the same host gets a fresh message when their event ends, and only their own inbox can acknowledge it", () => {
  const talk = event("talk", "host", 0.5);
  const early = deliverEvent(inboxFor("a"), { ready: true, events: [talk], at }, undefined);
  const late = deliverEvent(early, { ready: true, events: [{ ...talk, ended: true }], at: talk.end }, "previous");
  const notice = late.messages[0];
  if (!notice) throw Error("Expected upload reminder");
  expect(late.messages).toHaveLength(1);
  expect(notice.key).not.toEqual(early.messages[0]?.key);
  const { actions, getSnapshot } = demosUiStore().create();
  actions.setEventInbox(late);
  actions.respondToEvent("other", notice.key, "accept");
  expect(getSnapshot().eventInbox?.messages[0]?.state).toBe("new");
  actions.respondToEvent("a", notice.key, "accept");
  expect(getSnapshot().eventInbox?.messages[0]?.state).toBe("accepted");
});

test("a new chat starts with the Bot even when the remote clock trails the calendar", () => {
  const inbox = inboxFor("a");
  expect(deliverEvent(inbox, calendar, undefined, false)).toBe(inbox);
  const arrived = deliverEvent(inbox, calendar, undefined);
  const reply = { key: "reply", order: at - 60_000 };
  expect(chatWithEvents([reply], arrived.messages)).toEqual([{ notice: arrived.messages[0] }, reply]);
  expect(deliverEvent(arrived, { ...calendar, events: [] }, "reply", false).messages).toEqual([]);
});

test("a city assignment retires the old host prompt without hiding another event or an upcoming reminder", () => {
  const inbox = inboxFor("host", { ...defaults, focus: "host" });
  const old = deliverEvent(inbox, calendar, undefined);
  expect(old.messages.map((m) => m.ref)).toEqual(["gardening"]);
  const next = { ...calendar, events: [...calendar.events, event("talk-home", "host", 3)] };
  const shown = deliverEvent(old, next, undefined, true, new Set(["gardening", "talk-home"]));
  expect(shown.messages.map((m) => m.ref)).toEqual(["talk-home"]);
  expect(refs({ focus: "host" })).toEqual(["gardening"]);
});

test("replying quotes Demos’s question, while ordinary links and later selections stay independent", () => {
  const { getSnapshot, actions } = demosUiStore().create();
  const draft = () => draftFor(getSnapshot(), "demos");
  actions.setDraft("demos", "Yes");
  actions.selectEvent("demos", "first", "Would you like to upload more materials?");
  const sent = outgoingDraft(getSnapshot(), "demos");
  expect(sent).toMatchObject({ eventRef: "first", eventQuestion: "Would you like to upload more materials?", draft: "Yes" });
  actions.selectEvent("demos", "second", "Would you like to upload more materials?");
  actions.markSent("demos", sent);
  expect(draft()).toMatchObject({ eventRef: "second", eventQuestion: "Would you like to upload more materials?" });
  actions.selectEvent("demos", "third");
  expect(draft().eventQuestion).toBe("");
  actions.selectEvent("demos", "third", "Are you going?");
  actions.setReplyQuote("demos", "");
  expect(draft()).toMatchObject({ eventRef: "third", eventQuestion: "" });
  actions.setReplyQuote("demos", "A different message");
  actions.selectEvent("demos", "");
  expect(draft()).toMatchObject({ eventRef: "", eventQuestion: "", replyQuote: "A different message" });
});

test("put the prompt above adjacent actions without moving other jobs, articles or later replies", () => {
  const task = { job: "chat" };
  const action = { task, turn: { kind: "deliverable", deliverable: { kind: "plugin_actions" } } };
  const article = { task, turn: { kind: "deliverable", deliverable: { kind: "post_article" } } };
  const user = { task, turn: { kind: "user" } };
  const answer = { task, turn: { kind: "assistant" } };
  const other = { ...answer, task: { job: "other" } };
  expect(promptsBeforeActions([user, action, answer])).toEqual([user, answer, action]);
  const history = [user, action, other, article, answer, action, user, answer];
  expect(promptsBeforeActions(history)).toEqual(history);
});

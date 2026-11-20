// What 助手 hands to its view (V0.2's aide, packages/ui/src/views/aide): the
// city's events from the shared calendar (kinds/events.ts), and the reminders
// and the conversation, kept on this device only with ctx.data (never signed,
// never sent). The model is the city's AI service (svc.ai, optional): one
// round is the page's conversation and tools with V0.2's rules as the system
// message (model.ts). Calling another app's ability is the kernel's and is
// not given to apps yet, so `act` throws.
//
// The compartment has no timer and no clock of its own: reminders come due on
// the view's side, and the time is ctx.clock's.

import { type AppContext, type CallInput, type Happening, local, notYet, type PAGE_SERVICES, readCalendar, s } from "@pol/app-kit";
import { AIDE_KEEP, AIDE_REMINDERS, type AideApi, type AideEvent, type AideReminder, type AideThread } from "@pol/app-kit/views/aide";
import { ANSWER_TOKENS, clean, messageOf, roleOf, system } from "./model.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number] | "data", "svc.ai">;
/** What the ai service's chat call takes; the aide's messages carry fields it does not describe, which it ignores. */
type Chat = CallInput<"svc.ai", "chat">;

/** Said when the city does not run its AI (V0.2's words: 本城尚未启用助手). */
export const NO_AI = "本城尚未启用助手";
/** The city's service takes at most 60 messages; the rules are one of them. */
const ROUND_MSGS = 59;

/** The longest conversation kept, as JSON text. */
export const THREAD_MAX = 400_000;

const Reminder = s.object({ id: s.string(40), at: s.int(), text: s.string(60) });
export const Reminders = local("aide/reminders", s.object({ list: s.array(Reminder, AIDE_REMINDERS) }));
/** One conversation per city, by the city's DID; its text is the JSON of an AideThread. */
export const Threads = local("aide/thread", s.object({ text: s.string(THREAD_MAX) }));
const ALL = "all";

/** A calendar event in the words V0.2's view reads. */
export function eventOf(e: Happening, city: string): AideEvent {
  return {
    id: e.ref,
    title: e.body.title,
    start: e.body.start,
    end: e.body.end,
    place: e.body.place,
    host: e.host,
    state: e.standing === "cancelled" ? "cancelled" : "",
    review: e.standing === "pending" ? "wait" : e.standing === "declined" ? "no" : "ok",
    polis: city,
    going: e.joined,
    seen: e.seen,
  };
}

/** The reminder in `value`, when it is one. */
export function reminderOf(value: unknown): AideReminder | undefined {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined;
  const { id, at, text } = value as { id?: unknown; at?: unknown; text?: unknown };
  if (typeof id !== "string" || id === "" || id.length > 40) return undefined;
  if (typeof at !== "number" || !Number.isSafeInteger(at)) return undefined;
  if (typeof text !== "string" || text.trim() === "") return undefined;
  return { id, at, text: text.slice(0, 60) };
}

/** The conversation in `text`, when it is one; the oldest go past AIDE_KEEP. */
export function threadOf(text: string): AideThread | undefined {
  try {
    const value = JSON.parse(text) as { day?: unknown; msgs?: unknown; hist?: unknown };
    if (value === null || typeof value !== "object") return undefined;
    if (typeof value.day !== "string" || !Array.isArray(value.msgs) || !Array.isArray(value.hist)) return undefined;
    return { day: value.day, msgs: value.msgs.slice(-AIDE_KEEP), hist: value.hist.slice(-AIDE_KEEP) };
  } catch {
    return undefined;
  }
}

export function assistOf(ctx: Ctx): AideApi {
  const listeners = new Set<() => void>();
  let events: readonly AideEvent[] = [];
  let reminders: readonly AideReminder[] = [];
  const threads = new Map<string, AideThread>();
  let reading = false;
  let again = false;
  let ready = false;

  const say = (): void => {
    for (const listener of [...listeners]) listener();
  };

  // The calendar: one reading at a time; a change that comes meanwhile is read once more after it.
  const load = async (): Promise<void> => {
    if (reading) {
      again = true;
      return;
    }
    reading = true;
    try {
      const city = await ctx.city.refresh();
      events = (await readCalendar(ctx.store, city)).map((e) => eventOf(e, city.did));
    } finally {
      reading = false;
    }
    say();
    if (again) {
      again = false;
      await load();
    }
  };
  const reload = (): void => void load().catch(() => undefined);
  const stop = ctx.store.watch({}, reload);
  reload();

  // This device's own: read once, then changed only here, one change at a time.
  let queue: Promise<unknown> = (async () => {
    const [kept, talks] = await Promise.all([Reminders.list(ctx.data), Threads.list(ctx.data)]);
    const found = kept.find((item) => item.key === ALL);
    reminders = found ? sorted(found.value.list) : [];
    for (const item of talks) {
      const thread = threadOf(item.value.text);
      if (thread) threads.set(item.key, thread);
    }
  })()
    .catch(() => undefined)
    .then(() => {
      ready = true;
      say();
    });
  const turn = <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work);
    queue = next.catch(() => undefined);
    return next;
  };

  ctx.effect(() => {
    return () => {
      stop();
      listeners.clear();
    };
  }, "aide.assist");

  return {
    events: () => events,
    reminders: () => reminders,
    setReminders: (list) =>
      turn(async () => {
        const next = sorted(list.map(reminderOf).filter((r): r is AideReminder => r !== undefined)).slice(-AIDE_REMINDERS);
        await Reminders.put(ctx.data, ALL, { list: next });
        reminders = next;
        say();
      }),
    ready: () => ready,
    thread: (city) => threads.get(city),
    keepThread: (city, given) =>
      turn(async () => {
        const thread: AideThread = { day: given.day, msgs: given.msgs.slice(-AIDE_KEEP), hist: given.hist.slice(-AIDE_KEEP) };
        let text = JSON.stringify(thread);
        // Too long: the oldest half goes, until it fits.
        let cut = thread;
        while (text.length > THREAD_MAX && (cut.msgs.length > 1 || cut.hist.length > 1)) {
          cut = {
            day: cut.day,
            msgs: cut.msgs.slice(Math.ceil(cut.msgs.length / 2)),
            hist: cut.hist.slice(Math.ceil(cut.hist.length / 2)),
          };
          text = JSON.stringify(cut);
        }
        if (text.length > THREAD_MAX) throw new Error("对话过长，无法保存");
        await Threads.put(ctx.data, city, { text });
        threads.set(city, cut);
      }),
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    abilities: () => [],
    // Whether the city runs its AI; whether it lets this person use it is the host's to say when asked. A coordinator
    // is shown the service while its key is missing (packages/host svc-kit.ts), and its `state` call says so: off,
    // with a key to set in 大使馆. Without the service the host runs none: there is nothing to set.
    async policy() {
      const ai = ctx["svc.ai"];
      if (!ai) return { on: false, runs: false };
      const city = ctx.city.now();
      if (city.me !== undefined && city.holders.coordinator.includes(city.me)) {
        try {
          if ((await ai.call("state", {})).key === "missing") return { on: false, runs: true };
        } catch {
          // A host that cannot be asked now: the model is asked when the person asks, and says why it cannot answer.
        }
      }
      return { on: true, runs: true };
    },
    async ask(request) {
      const ai = ctx["svc.ai"];
      if (!ai) throw new Error(NO_AI);
      const { messages, tools } = clean(request, ROUND_MSGS);
      const city = ctx.city.now();
      const role = roleOf(
        city.me === undefined ? undefined : { coordinator: city.holders.coordinator.includes(city.me), resident: city.resident },
      );
      const answer = await ai.call("chat", {
        messages: [{ role: "system", content: system(request, city.label, role) }, ...messages] as unknown as Chat["messages"],
        ...(tools.length > 0 ? { tools: tools as unknown as NonNullable<Chat["tools"]> } : {}),
        max: ANSWER_TOKENS,
        think: false,
      });
      return messageOf(answer);
    },
    act: async (name) => {
      throw notYet(`calling another app's ability (${name}) is not given to apps yet`);
    },
  };
}

const sorted = (list: readonly AideReminder[]): AideReminder[] => [...list].sort((a, b) => a.at - b.at);

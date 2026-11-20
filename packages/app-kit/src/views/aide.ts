// What 助手 hands to its view (ctx.views.show("aide", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/aide): a conversation with the
// city's model, which looks things up on this device and lays cards in the
// conversation. What is records or this device's own is here and works: the
// city's events, the reminders and the conversation, both kept on this device
// only. The city's model (`ask`, `policy`) is its AI service, when it runs
// one. What pol does not give apps yet is here too, with the shape V0.2's
// view called it with, and throws: other apps' abilities (`act`).
//
// Readers answer at once from what the app has already read; `subscribe`
// says when the answers changed.

/** One event of the city, in the words V0.2's view reads it with. */
export interface AideEvent {
  /** The event's ref, `<host DID>~<key>`: also where the events app opens it ("events/<id>"). */
  readonly id: string;
  readonly title: string;
  /** Milliseconds since 1970. */
  readonly start: number;
  readonly end: number;
  readonly place: string;
  /** Who hosts it. pol's events have one host. */
  readonly host: string;
  /** "cancelled" once the host called it off; "" otherwise (V0.2's state). */
  readonly state: "" | "cancelled";
  /** Where it stands with the city's reviewers (V0.2's review): "ok" on the calendar, "wait" not reviewed yet, "no" declined. */
  readonly review: "ok" | "wait" | "no";
  /** The city it belongs to. */
  readonly polis: string;
  /** Who said they are coming. */
  readonly going: readonly string[];
  /** Who the host saw there. */
  readonly seen: readonly string[];
}

/** A reminder: on this device only (V0.2 kept them in its scratch area). */
export interface AideReminder {
  readonly id: string;
  /** When to remind, milliseconds since 1970. */
  readonly at: number;
  readonly text: string;
}

/**
 * The conversation with one city, as the view left it: what is drawn and
 * what the model was told. Kept on this device as it was given; the app
 * does not read into it.
 */
export interface AideThread {
  /** The day the conversation last opened on (V0.2's S.day). */
  readonly day: string;
  readonly msgs: readonly unknown[];
  readonly hist: readonly unknown[];
}

/** A tool the model may call, in the shape of the chat-completions API. */
export interface AideTool {
  readonly type: "function";
  readonly function: { readonly name: string; readonly description: string; readonly parameters: unknown };
}

/** One message of the conversation the model is given, in the shape of the chat-completions API. */
export interface AideMessage {
  readonly role: "user" | "assistant" | "tool" | "system";
  readonly content: string;
  readonly tool_calls?: readonly AideToolCall[];
  readonly tool_call_id?: string;
  readonly reasoning_content?: string;
}

export interface AideToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
}

/** One round with the model (V0.2's payload to /ai/aide). */
export interface AideRequest {
  /** The city the person is in. */
  readonly polis: string;
  /** The person's wall time, as the model is told it. */
  readonly now: string;
  /** What is on the person's screen, a line. */
  readonly screen: string;
  /** The page's language: the model answers in it when the person's words do not say. */
  readonly lang: string;
  readonly messages: readonly AideMessage[];
  readonly tools: readonly AideTool[];
}

/** An ability another app offers (V0.2's os.abilities): the model may call it as a tool. */
export interface AideAbility {
  readonly name: string;
  readonly label: string;
  readonly about: string;
  /** "query" reads; "do" acts at once; "confirm" and "cost" ask the person first; "route" only says where to go. */
  readonly level: "query" | "do" | "confirm" | "cost" | "route";
  readonly input: { readonly properties?: Readonly<Record<string, unknown>>; readonly required?: readonly string[] };
}

/** What calling an ability came to (V0.2's os.act). */
export type AideActResult =
  | { readonly status: "done"; readonly result?: unknown; readonly undo?: () => Promise<void> }
  | { readonly status: "route"; readonly path: string }
  | { readonly status: "cancelled" }
  | { readonly status: "denied" | "failed"; readonly why: string };

export interface AideApi {
  /** The city's events, as the app last read them. */
  events(): readonly AideEvent[];
  /** The reminders on this device, soonest first. */
  reminders(): readonly AideReminder[];
  /** Keeps `list` as the reminders on this device, in place of those kept (V0.2's os.scratch.set("reminders", …)). */
  setReminders(list: readonly AideReminder[]): Promise<void>;
  /** Whether the device's copy of the reminders and the conversations has been read. */
  ready(): boolean;
  /** The conversation kept on this device with the city `city`; undefined when there is none, or before the device's copy has been read. */
  thread(city: string): AideThread | undefined;
  /** Keeps the conversation with the city `city` on this device. */
  keepThread(city: string, thread: AideThread): Promise<void>;
  /** Calls `listener` when any answer above changed; what it returns stops it. */
  subscribe(listener: () => void): () => void;
  /** The abilities other apps offer in the city `city`. pol has none to offer yet: empty. */
  abilities(query: { readonly city: string }): readonly AideAbility[];

  /**
   * Whether the city runs its model (V0.2's ai.policy); whether it lets this person use it, the host says when asked.
   * `runs`: whether the city's host runs the AI service at all, so that a coordinator can set its key in 大使馆 (off
   * with `runs`: the key is missing).
   */
  policy(): Promise<{ readonly on: boolean; readonly runs?: boolean }>;
  /**
   * One round with the city's model: the messages so far and the tools in, the model's next message out. The app
   * adds V0.2's rules as the system message. Rejects with the service's failure, or 本城尚未启用助手 without it.
   */
  ask(request: AideRequest): Promise<AideMessage>;
  /** Calls an ability another app offers, by name (V0.2's os.act, as "events.join" with { event }). Waits for calls between apps: throws. */
  act(name: string, args: Readonly<Record<string, unknown>>): Promise<AideActResult>;
}

/** The most messages and model turns kept of one conversation. */
export const AIDE_KEEP = 200;
/** The most reminders kept (V0.2's). */
export const AIDE_REMINDERS = 100;

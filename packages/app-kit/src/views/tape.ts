// What 录制 hands to its view (ctx.slots.show("tape", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/tape/); this is what V0.2's
// index.js gave it, less what only the page can do (the microphone, the
// recorder, the connection to the speech-to-text provider), which the view
// does itself and records through the actions here. Every reader answers at
// once, from what the app has already read; `watch` says when the answers
// changed.

/** One step of an event's running order (V0.2's agenda). pol's events have none yet. */
export interface TapeStep {
  readonly at: number;
  readonly title: string;
  readonly who: string;
}

/** An event, in the shape V0.2's views read (lib/ev.js), filled from pol's calendar. */
export interface TapeEvent {
  /** The event's ref (`<host>~<key>`). */
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly place: string;
  /** V0.2's time zone name; pol's events carry none, so the viewer's own zone is used. */
  readonly tz: string | undefined;
  readonly host: string;
  readonly hosts: readonly string[];
  /** Recorders and moderators the host named. pol's events name none yet. */
  readonly crew: readonly string[];
  readonly mods: readonly string[];
  readonly agenda: readonly TapeStep[];
  readonly steps: readonly { readonly i: number; readonly at: number }[];
  /** "cancelled" when the host called it off; otherwise "". */
  readonly state: "" | "cancelled";
  readonly stateAt: number;
  /** The city it belongs to. */
  readonly polis: string;
}

/** A take as the list of what this person recorded shows it. */
export interface TapeTake {
  /** The take's ref (`<recorder>~<key>`). */
  readonly id: string;
  /** The event's ref. */
  readonly event: string;
  readonly at: number;
  /** How long it runs, in milliseconds. */
  readonly dur: number;
  /** Parts whose file has not reached the city. */
  readonly left: number;
  /** The archive item it was put in as, by ref; "" before it was. */
  readonly block: string;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** One file of a take: V0.2 cuts a take every five minutes into files that play on their own. */
export interface TapePart {
  readonly n: number;
  /** The file's SHA-256, hex. */
  readonly file: string;
  readonly size: number;
  /** Where it starts in the take, and how long it is, in milliseconds. */
  readonly t0: number;
  readonly dur: number;
  readonly mime: string;
  /** A loudness from 0 to 9 for each second. */
  readonly lv: string;
}

/** One sentence of a transcript: when it starts in the take, how long it is, who spoke ("" unknown). */
export interface TapeSeg {
  readonly t: number;
  readonly d: number;
  readonly sp: string;
  readonly text: string;
}

/** What the city's speech-to-text service gives for one connection to the provider (V0.2: a temporary Soniox key). */
export interface SttKey {
  readonly api_key: string;
  readonly model?: string;
}

export interface TapeApi {
  /** The person on this device; "" when no identity is unlocked. */
  readonly me: string;
  /** Every event on the city's calendar, by ref. */
  world(): ReadonlyMap<string, TapeEvent>;
  /** The events this person may record: their own first, then those nearest now. */
  candidates(): readonly TapeEvent[];
  /** This person's takes, newest first, at most twenty. */
  takes(): readonly TapeTake[];
  /** Whether the city's host keeps this event's recordings (it belongs to the city and the person lives there). */
  storable(event: TapeEvent): boolean;
  /** Whether the person runs the event's live page (its host or a moderator). */
  moderates(event: TapeEvent): boolean;
  /** Whether speech-to-text is on for this event. */
  sttOn(event: TapeEvent): boolean;
  /** The language the captions are translated into; "" for none. Kept on this device. */
  trTo(): string;
  setTr(lang: string): Promise<void>;
  watch(listener: () => void): () => void;

  /** Starts a take of the event; resolves to the take's ref. */
  begin(event: string, take: { readonly mime: string; readonly tr?: string }): Promise<string>;
  /** Records one file of the take. The bytes go by `keep`. */
  part(take: string, part: TapePart): Promise<void>;
  /** Keeps a file's bytes with the city; resolves to its SHA-256. Waits for the city's file service. */
  keep(bytes: Uint8Array, type: string): Promise<string>;
  /** Marks a moment, `t` milliseconds into the take. */
  mark(take: string, t: number): Promise<void>;
  /** Records sentences of the take's transcript, and their translation when the captions are translated. */
  text(take: string, segs: readonly TapeSeg[], tr?: string): Promise<void>;
  /** Asks the city's speech-to-text service for one connection's key. Waits for that service. */
  transcribe(take: string): Promise<SttKey>;
  /** Puts a photo taken during the take into the event's channel. Waits for the city's file service. */
  photo(
    take: string,
    picture: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number; readonly title: string },
  ): Promise<string>;
  /** Ends the take, `dur` milliseconds long, and puts it into the archive; resolves to the archive item's ref. */
  end(take: string, dur: number): Promise<string>;
}

/** The languages the captions can be translated into (V0.2's TR_LANGS). */
export const TR_LANGS: readonly string[] = ["en", "zh", "ja", "ko", "th", "vi", "id", "hi", "es", "fr", "de", "pt", "ru"];

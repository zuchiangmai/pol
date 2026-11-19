// What 录制 hands to its view (ctx.slots.show("tape", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/tape/); this is what V0.2's
// index.js gave it, less what only the page can do (the microphone, the
// recorder, the connection to the speech-to-text provider), which the view
// does itself and records through the actions here. Every reader answers at
// once, from what the app has already read; `watch` says when the answers
// changed.

/** One step of an event's running order (V0.2's agenda, the shared events kind's `agenda`). */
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
  /** The IANA zone the event's times are written in; undefined when its host named none (the viewer's own zone is used). */
  readonly tz: string | undefined;
  readonly host: string;
  readonly hosts: readonly string[];
  /** Recorders and moderators the hosts named. */
  readonly crew: readonly string[];
  readonly mods: readonly string[];
  readonly agenda: readonly TapeStep[];
  readonly steps: readonly { readonly i: number; readonly at: number }[];
  /** Started, ended or cancelled by a host; otherwise "". */
  readonly state: "" | "live" | "ended" | "cancelled";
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
  /** Parts whose file has not reached the city's host (ctx.files' state). */
  readonly left: number;
  /** The archive item it was put in as, by ref; "" before it was. */
  readonly block: string;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** One file of a take, as the page hands it over: V0.2 cuts a take every five minutes into files that play on their own. */
export interface TapePart {
  readonly n: number;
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

/** How far the city's speech-to-text service has come with one part: when done, the sentences it recorded (none when it failed). */
export interface TapeHeard {
  readonly done: boolean;
  /** Why it failed, in the service's words; then `done` is true. */
  readonly failed?: string;
  readonly segs: readonly TapeSeg[];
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
  /**
   * Whether the city's speech-to-text service writes this event's parts down: the city runs it and keeps the files.
   * It transcribes a kept file; it gives no key for live captions, so captions come a part at a time.
   */
  sttOn(event: TapeEvent): boolean;
  /** Whether the transcript can be translated. The city's service does not translate: false. */
  translates(): boolean;
  /** The language the captions are translated into; "" for none. Kept on this device. */
  trTo(): string;
  setTr(lang: string): Promise<void>;
  watch(listener: () => void): () => void;

  /** Starts a take of the event; resolves to the take's ref. */
  begin(event: string, take: { readonly mime: string; readonly tr?: string }): Promise<string>;
  /**
   * Keeps one file of the take on this device at once and records it, its blob reference in the tape/part record;
   * the file goes to the city's host after the record. Resolves to the file's CID.
   */
  part(take: string, part: TapePart, bytes: Uint8Array): Promise<string>;
  /** How much of the take, in milliseconds, is in files the city's host holds. */
  sent(take: string): number;
  /** Marks a moment, `t` milliseconds into the take. */
  mark(take: string, t: number): Promise<void>;
  /**
   * Hands part `n` of the take to the city's speech-to-text service; resolves to the job. Rejects with the
   * service's failure: `gone` while the host does not hold the file yet (it goes after the record), `none`
   * when the city does not run the service.
   */
  transcribe(take: string, n: number): Promise<string>;
  /** Asks once how far the job has come; when it is done, records the part's sentences (tape/text) and gives them. */
  heard(take: string, n: number, job: string): Promise<TapeHeard>;
  /** Keeps a photo taken during the take on this device and puts it into the archive, with the event; resolves to its ref. */
  photo(
    take: string,
    picture: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number; readonly title: string },
  ): Promise<string>;
  /** Ends the take, `dur` milliseconds long, and puts it into the archive; resolves to the archive item's ref. */
  end(take: string, dur: number): Promise<string>;
}

/** The languages the captions can be translated into (V0.2's TR_LANGS). */
export const TR_LANGS: readonly string[] = ["en", "zh", "ja", "ko", "th", "vi", "id", "hi", "es", "fr", "de", "pt", "ru"];

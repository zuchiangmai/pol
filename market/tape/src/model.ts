// What 录制's two sides share (packages/ui/README.md): the object layer
// (index.ts, desk.ts) reads the city's calendar and the person's takes into
// one source and records what the recorder hands it; the interface plugin
// (client/) holds the microphone, the recorder, the meter and the camera, all
// of which touch the page, and draws. Types only; neither side imports the
// other's code.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 录制's model, provided by the door for the app (packages/device views.ts show). */
    "model.tape": TapeModel;
  }
}

/** One step of an event's running order (the shared events kind's `agenda`). */
export interface TapeStep {
  readonly at: number;
  readonly title: string;
  readonly who: string;
}

/** An event on the city's calendar, as the recorder reads it. */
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
  /** Started, ended or cancelled by a host; otherwise "". */
  readonly state: "" | "live" | "ended" | "cancelled";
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
  /** How much of it, in milliseconds, is in files the city's host holds. */
  readonly sent: number;
  /** The archive item it was put in as, by ref; "" before it was. */
  readonly block: string;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** The recorder's desk, as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface TapeDesk {
  /** The person on this device; "" when no identity is unlocked. */
  readonly me: string;
  /** The city this page is in, by DID; "" for none. */
  readonly city: string;
  /** Whether the person lives there. */
  readonly resident: boolean;
  /** Whether the city runs speech-to-text (svc.stt): it writes down the files its host keeps. */
  readonly stt: boolean;
  /** Every event on the city's calendar, by ref. */
  readonly events: ReadonlyMap<string, TapeEvent>;
  /**
   * The events this person may record, in the calendar's order: those they host or record, whenever they like,
   * and any on the calendar once they live in the city; none cancelled.
   */
  readonly candidates: readonly TapeEvent[];
  /** This person's takes, newest first, at most twenty. */
  readonly takes: readonly TapeTake[];
}

/** One file of a take, as the recorder hands it over: it cuts a take every five minutes into files that play on their own. */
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

/** A photo taken during a take, made small on the page. */
export interface TapePicture {
  readonly bytes: Uint8Array;
  readonly type: string;
  readonly w: number;
  readonly h: number;
  readonly title: string;
}

export interface TapeModel {
  readonly sources: { readonly desk: Source<TapeDesk> };
  /** Starts a take of the event; resolves to the take's ref. */
  begin(event: string, take: { readonly mime: string }): Promise<string>;
  /**
   * Keeps one file of the take on this device at once and writes the take's record again with it in its parts, its
   * blob reference with it; the file goes to the city's host after the record. Resolves to the file's CID.
   */
  part(take: string, part: TapePart, bytes: Uint8Array): Promise<string>;
  /** Marks a moment, `t` milliseconds into the take: the take's record is written again with it. */
  mark(take: string, t: number): Promise<void>;
  /**
   * Hands part `n` of the take to the city's speech-to-text service; resolves to the job. Rejects with the
   * service's failure: `gone` while the host does not hold the file yet (it goes after the record), `none`
   * when the city does not run the service.
   */
  transcribe(take: string, n: number): Promise<string>;
  /**
   * Asks once how far the job has come; when it is done, puts the part's sentences into the take's transcript (a file
   * the take's record names) and gives them.
   */
  heard(take: string, n: number, job: string): Promise<TapeHeard>;
  /** Keeps a photo taken during the take on this device and puts it into the archive, with the event; resolves to its ref. */
  photo(take: string, picture: TapePicture): Promise<string>;
  /** Ends the take, `dur` milliseconds long, and puts it into the archive; resolves to the archive item's ref. */
  end(take: string, dur: number): Promise<string>;
}

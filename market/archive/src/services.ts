// The city's services the archive asks of its host: a link's card (title,
// summary, site, picture of a pasted link), the design assistant (AI tidy,
// posters, minutes; transcript translation) and speech to text (filling a
// recording's transcript). They are being built; until the host offers them,
// each call says so. Wiring them is a change to this one file.

/** What the page at a link says of itself; `picture` is the bytes of its preview, made small by the host. */
export interface LinkCard {
  readonly title?: string;
  readonly desc?: string;
  readonly site?: string;
  readonly picture?: { readonly bytes: Uint8Array; readonly type: string; readonly w: number; readonly h: number };
}

/** Whether the city's design assistant is on for the person, and whether it can look at pictures. */
export interface DesignPolicy {
  readonly on: boolean;
  readonly vision: boolean;
}

/** One finished part of a long job (a file transcribed, a batch translated). */
export interface JobPart {
  readonly file?: string;
  readonly items?: Readonly<Record<string, string>>;
  readonly tokens?: readonly unknown[];
  readonly err?: string;
}

export interface JobEnd {
  readonly state: "done" | "failed";
  readonly error?: string;
}

export interface ArchiveServices {
  /** The card of a link, fetched by the city's host (it sees the host, not the person). */
  card(url: string): Promise<LinkCard | null>;
  /** The design assistant's policy for the person in a city. */
  policy(city: string): Promise<DesignPolicy>;
  /** Hands a request to the design assistant: { v: 1, mode: "tidy" | "poster" | "minutes", ... }; its answer, unchecked. */
  design(payload: unknown): Promise<unknown>;
  /** Translates a transcript's lines, part by part. */
  translate(payload: unknown, part: (got: JobPart) => Promise<void>): Promise<JobEnd>;
  /** Whether the city transcribes for the person. */
  transcribing(city: string): Promise<boolean>;
  /** Transcribes a recording's files, file by file. */
  transcribe(files: readonly string[], part: (got: JobPart) => Promise<void>): Promise<JobEnd>;
}

const NOT_YET = "the city's services are not carried yet";

/** The archive's way to the city's services. `host` is the host service once it exists. */
export function servicesOf(_host?: unknown): ArchiveServices {
  const no = async (): Promise<never> => {
    throw new Error(NOT_YET);
  };
  return { card: no, policy: no, design: no, translate: no, transcribing: no, transcribe: no };
}

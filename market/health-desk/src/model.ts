import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.health-desk": HealthDeskModel;
  }
}

/** The longest note, in characters (V0.2's NOTE_MAX). */
export const NOTE_MAX = 30;
/** How long, and how many, people stay in the list of codes read lately (V0.2's RECENT_MS, RECENT_MAX). */
export const RECENT_MS = 24 * 3_600_000;
export const RECENT_MAX = 20;

/** A person whose code this device read lately. */
export interface DeskSeen {
  readonly uid: string;
  /** The code as it was read (SBH1:…). */
  readonly qr: string;
  readonly at: number;
}

/** A request signed by the staff member's desk account: a compact JWS (protocol 0.1), sent as `{ jws }`. */
export interface Signed {
  readonly jws: string;
}

export interface HealthDeskModel {
  readonly sources: {
    /** This device's desk account id (64 hex digits), once read or made; the staff member's identity at the backend. */
    readonly account: Source<string | null>;
    /** The staff's own names for people, by UID; empty until this device's copy has been read. */
    readonly notes: Source<Readonly<Record<string, string>>>;
    /** People whose code was read here in the last 24 hours, newest first (at most RECENT_MAX). */
    readonly recent: Source<readonly DeskSeen[]>;
  };
  /**
   * Signed by the staff member's desk account and never written: a JWS of `typ` health-desk for each request to the
   * backend (`body` carries its `aud`), health-pass for the code a new staff member shows an admin. Rejects for
   * another typ.
   */
  sign(typ: string, body: Record<string, unknown>): Promise<Signed>;
  /** Keeps the staff's own name for a person, cut to NOTE_MAX; a blank one takes the note away. */
  setNote(uid: string, text: string): Promise<void>;
  /** Keeps a code read now; another for the same person takes its place. One that is not a person's code is not kept. */
  addRecent(qr: string): Promise<void>;
  /** Takes a person out of the codes read lately (their code is not valid any more). */
  dropRecent(uid: string): Promise<void>;
}

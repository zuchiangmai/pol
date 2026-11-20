// What 健康服务台's two sides share (packages/ui/README.md). The desk itself
// is the health backend's, as in V0.2 (protocol 4): who is staff, the test
// room's devices and rooms, the sessions, the results waiting to be claimed.
// The object layer (index.ts, desk.ts) signs for the staff member and keeps,
// on this device only, what V0.2 kept only on the staff's device: their own
// names for people and the codes read lately. The interface plugin (client/)
// talks to the backend with those signatures, opens the camera, seals a
// result entered by hand to the person's key and prints, all of which touch
// the page. Types only, and the limits both sides hold to; neither side
// imports the other's code.
//
// The person's code is V0.2's: `SBH1:<UID>:<PK>`, UID the 64 hex digits of
// SHA-256 over the UTF-8 bytes of the person's DID, upper case; PK their
// X25519 public key, 52 characters of RFC 4648 base32 without padding.

import type { Source } from "@pol/app-kit";
import type { Envelope } from "@pol/app-kit/envelope";

declare module "cordis" {
  interface Context {
    /** 健康服务台's model, provided by the door for the app (packages/device views.ts show). */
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

export interface HealthDeskModel {
  readonly sources: {
    /** The staff's own names for people, by UID; empty until this device's copy has been read. */
    readonly notes: Source<Readonly<Record<string, string>>>;
    /** People whose code was read here in the last 24 hours, newest first (at most RECENT_MAX). */
    readonly recent: Source<readonly DeskSeen[]>;
  };
  /**
   * Signed as the staff member and never written: an envelope of `type` over `body`, health/desk for each request to
   * the backend, health/result for the statement inside a result they enter. Rejects for another type, and while
   * this device holds no identity.
   */
  sign(type: string, body: Record<string, unknown>): Promise<Envelope>;
  /** Keeps the staff's own name for a person, cut to NOTE_MAX; a blank one takes the note away. */
  setNote(uid: string, text: string): Promise<void>;
  /** Keeps a code read now; another for the same person takes its place. One that is not a person's code is not kept. */
  addRecent(qr: string): Promise<void>;
  /** Takes a person out of the codes read lately (their code is not valid any more). */
  dropRecent(uid: string): Promise<void>;
}

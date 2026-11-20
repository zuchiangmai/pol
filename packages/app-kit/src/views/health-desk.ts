// What 健康服务台 hands to its view (ctx.views.show("health-desk", desk)). The
// view came with pol and is V0.2's (packages/ui/src/views/health-desk/), and
// as in V0.2 it talks to the health backend for the desk itself (protocol 4:
// who, board, start, stop, submit, claim, reissue, staff; a staff member is
// added by the 身份码 they show, which the backend checks). From the app it
// takes the staff member's signatures for those requests, and what V0.2 kept
// only on the staff's device: notes and the codes read lately.
//
// The person's code is V0.2's: `SBH1:<UID>:<PK>`, UID the 64 hex digits of
// SHA-256 over the UTF-8 bytes of the person's DID, upper case; PK their
// X25519 public key, 52 characters of RFC 4648 base32 without padding.

import type { Envelope } from "./envelope.ts";

/** A person whose code this device read lately (kept on this device only). */
export interface DeskSeen {
  readonly uid: string;
  /** The code as it was read (SBH1:…). */
  readonly qr: string;
  readonly at: number;
}

export interface HealthDeskApi {
  readonly me: string | undefined;
  /**
   * V0.2's os.detach: signed as the staff member and never written, a signed
   * envelope of `type` over `body`: health/desk for each request to the
   * backend, health/result for the statement inside a result they enter.
   */
  detach(type: string, body: Record<string, unknown>): Promise<Envelope>;
  /** The staff's own name for a person, kept on this device only; "" when none. */
  note(uid: string): string;
  setNote(uid: string, text: string): Promise<void>;
  /** People whose code was read here in the last 24 hours, newest first (at most 20). */
  recent(): readonly DeskSeen[];
  addRecent(qr: string): Promise<void>;
  dropRecent(uid: string): Promise<void>;
  /** Says when the notes or the recent list changed. */
  watch(listener: () => void): () => void;
}

/** The longest note, in characters (V0.2's NOTE_MAX). */
export const NOTE_MAX = 30;
/** How long, and how many, people stay in the recent list (V0.2's RECENT_MS, RECENT_MAX). */
export const RECENT_MS = 24 * 3_600_000;
export const RECENT_MAX = 20;

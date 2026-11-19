// What 健康服务台 hands to its view (ctx.slots.show("health-desk", desk)). The
// view came with pol and is V0.2's (packages/ui/src/views/health-desk/); this
// is what it reads and does, in the shape V0.2's desk client (sibian-os
// src/lib/health/desk/desk.ts) answered it. Readers answer at once from what
// the app has already read; actions answer V0.2's result codes. `watch` says
// when the answers changed.
//
// The person's code is V0.2's: `SBH1:<UID>:<PK>`, UID the 64 hex digits of
// SHA-256 over the UTF-8 bytes of the person's DID, upper case; PK their
// X25519 public key, 52 characters of RFC 4648 base32 without padding.

/** V0.2's result codes (protocol 0 and the three local ones). */
export type DeskCode = "bad" | "auth" | "unknown" | "busy" | "gone" | "clock" | "slow" | "network" | "server" | "denied" | "toobig";

export type DeskResult<T> = { readonly ok: true; readonly body: T } | { readonly ok: false; readonly code: DeskCode };

/** A test on a device, or a stay in a room. */
export interface DeskSession {
  /** The record's reference: its signer and key. */
  readonly session: string;
  /** A device's session has `device`, a room's has `room`. */
  readonly device?: string;
  readonly room?: string;
  /**
   * The person's UID when this device has seen their code (or a stand-in made
   * from the session's blinded mark otherwise): the records never name them.
   */
  readonly uid: string;
  readonly from: number;
  readonly until: number;
  /** Six digits a device's software takes as the patient number; rooms have none. */
  readonly code?: string;
  /** True while the record is kept on this device and the city's host has not kept it yet. */
  readonly pending: boolean;
}

/** A device or a room of the test room. */
export interface DeskLine {
  readonly id: string;
  readonly name: string;
  /** The session holding it; none when it is free. */
  readonly open?: DeskSession;
  /** Open for self-service. */
  readonly self?: boolean;
}

/** A result a device produced that no one has claimed yet. */
export interface DeskPending {
  readonly id: string;
  readonly device: string;
  readonly at: number;
  readonly hint: string;
}

export interface DeskBoard {
  readonly devices: readonly DeskLine[];
  readonly rooms: readonly DeskLine[];
  readonly pending: readonly DeskPending[];
}

/** A person, after their code was read. */
export interface DeskWho {
  readonly uid: string;
  /** Devices they used, by day (YYYY-MM-DD in the desk's zone). */
  readonly history: readonly { readonly device: string; readonly day: string }[];
  readonly open: readonly DeskSession[];
}

export interface DeskStaff {
  /** The city's coordinators: they keep the list. */
  readonly admins: readonly string[];
  /** Those a coordinator let use the desk. */
  readonly staff: readonly string[];
}

/** A person whose code this device read lately (kept on this device only). */
export interface DeskSeen {
  readonly uid: string;
  /** The code as it was read (SBH1:…). */
  readonly qr: string;
  readonly at: number;
}

/** Whether the person may use the desk: V0.2's gate, without a backend to configure. */
export type DeskGate = { readonly k: "loading" } | { readonly k: "noaccess" } | { readonly k: "ready"; readonly admin: boolean };

export interface DeskSubmission {
  readonly qr: string;
  readonly device: string;
  /** The submission's id (a UUIDv7), also the record's key. */
  readonly id: string;
  /** The sealed bytes: HPKE's enc (32 bytes) followed by the AES-GCM ciphertext. */
  readonly ct: Uint8Array;
}

export interface HealthDeskApi {
  readonly me: string | undefined;
  gate(): DeskGate;
  /** Null until it has been read. */
  board(): DeskBoard | null;
  /** When the board was last read, in ms; 0 before. */
  boardAt(): number;
  /** The largest sealed submission the desk hands on, in bytes. */
  readonly maxCt: number;
  /** Reads again. */
  load(): void;
  watch(listener: () => void): () => void;

  who(qr: string): Promise<DeskResult<DeskWho>>;
  start(
    qr: string,
    target: { readonly device: string } | { readonly room: string; readonly until: number },
  ): Promise<DeskResult<DeskSession>>;
  stop(session: string): Promise<DeskResult<Record<string, never>>>;
  /** Hands the sealed bytes to the person, as a record addressed to them that holds nothing else. */
  submit(submission: DeskSubmission): Promise<DeskResult<Record<string, never>>>;
  claim(pending: string, qr: string): Promise<DeskResult<Record<string, never>>>;
  /** The person shows a new code (a new phone): their open sessions follow it. */
  reissue(qr: string): Promise<DeskResult<Record<string, never>>>;
  staff(): Promise<DeskResult<DeskStaff>>;
  staffAdd(uid: string): Promise<DeskResult<DeskStaff>>;
  staffRemove(uid: string): Promise<DeskResult<DeskStaff>>;

  /** The staff's own name for a person, kept on this device only; "" when none. */
  note(uid: string): string;
  setNote(uid: string, text: string): Promise<void>;
  /** People whose code was read here in the last 24 hours, newest first (at most 20). */
  recent(): readonly DeskSeen[];
  addRecent(qr: string): Promise<void>;
  dropRecent(uid: string): Promise<void>;
}

/** The longest note, in characters (V0.2's NOTE_MAX). */
export const NOTE_MAX = 30;
/** How long, and how many, people stay in the recent list (V0.2's RECENT_MS, RECENT_MAX). */
export const RECENT_MS = 24 * 3_600_000;
export const RECENT_MAX = 20;

/* V0.2's desk client (sibian-os src/lib/health/desk/desk.ts) had one function per backend op. In pol the app
   (market/health-desk) does those ops with records and hands them over as its api; this keeps V0.2's names and
   shapes over that api, so the screens read as they did. The trailing retry argument V0.2 passed is taken and
   not used: a record is kept on this device at once and is sent by the kernel, so there is nothing to resend. */
import type { DeskBoard, DeskLine, DeskPending, DeskResult, DeskSession, DeskStaff, DeskWho, HealthDeskApi } from "@pol/app-kit/views/health-desk";

export type Session = DeskSession;
export type BoardLine = DeskLine;
export type Pending = DeskPending;
export type Board = DeskBoard;
export type Who = DeskWho;
export type Staff = DeskStaff;
export type Result<T> = DeskResult<T>;

export interface Retry {
  signed?: unknown;
}

export interface Desk {
  who(qr: string, o?: Retry): Promise<Result<Who>>;
  start(qr: string, target: { device: string } | { room: string; until: number }, o?: Retry): Promise<Result<Session>>;
  stop(session: string, o?: Retry): Promise<Result<Record<string, never>>>;
  /** `ct` is the sealed bytes: enc followed by the AES-GCM ciphertext. */
  submit(a: { qr: string; device: string; id: string; ct: Uint8Array }, o?: Retry): Promise<Result<Record<string, never>>>;
  claim(pending: string, qr: string, o?: Retry): Promise<Result<Record<string, never>>>;
  reissue(qr: string, o?: Retry): Promise<Result<Record<string, never>>>;
  /** The list; someone not on staff gets auth */
  staff(): Promise<Result<Staff>>;
  staffAdd(uid: string, o?: Retry): Promise<Result<Staff>>;
  staffRemove(uid: string, o?: Retry): Promise<Result<Staff>>;
}

export function deskOver(api: HealthDeskApi): Desk {
  return {
    who: (qr) => api.who(qr),
    start: (qr, target) => api.start(qr, target),
    stop: (session) => api.stop(session),
    submit: (a) => api.submit(a),
    claim: (pending, qr) => api.claim(pending, qr),
    reissue: (qr) => api.reissue(qr),
    staff: () => api.staff(),
    staffAdd: (uid) => api.staffAdd(uid),
    staffRemove: (uid) => api.staffRemove(uid),
  };
}

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.health-desk": HealthDeskModel;
  }
}

export const NOTE_MAX = 30;
export const RECENT_MS = 24 * 3_600_000;
export const RECENT_MAX = 20;

export interface DeskSeen {
  readonly uid: string;
  readonly qr: string;
  readonly at: number;
}

export interface Signed {
  readonly jws: string;
}

export interface HealthDeskModel {
  readonly sources: {
    readonly account: Source<string | null>;
    readonly notes: Source<Readonly<Record<string, string>>>;
    readonly recent: Source<readonly DeskSeen[]>;
  };
  sign(typ: string, body: Record<string, unknown>): Promise<Signed>;
  setNote(uid: string, text: string): Promise<void>;
  addRecent(qr: string): Promise<void>;
  dropRecent(uid: string): Promise<void>;
}

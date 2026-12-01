import type { Source } from "@pol/app-kit";
import type { PoapFrame, PoapMode } from "./records.ts";

export type { PoapFrame, PoapMode } from "./records.ts";

/** Maximum title length for a POAP drop. */
export const POAP_TITLE_MAX = 80;

/** Maximum description length for a POAP drop. */
export const POAP_ABOUT_MAX = 500;

/** Maximum secret code length for a secret-mode POAP drop. */
export const POAP_SECRET_MAX = 64;

/** Maximum art generation prompt length. */
export const POAP_PROMPT_MAX = 600;

/** Image bytes handed from the client plugin to the model for blob storage. */
export interface PoapPictureInput {
  readonly bytes: Uint8Array;
  readonly type: string;
}

/** Reference to a stored POAP artwork blob. */
export interface PoapImage {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
}

/** How a holder obtained a POAP keepsake. */
export type PoapOrigin = "checkin" | "secret" | "grant";

/** One verified holder of a POAP drop. */
export interface PoapHolder {
  readonly who: string;
  readonly at: number;
  readonly via: PoapOrigin;
  readonly by: string;
  readonly pending: boolean;
}

/** Summary of an event available for linking a POAP drop. */
export interface PoapEventOption {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly tz: string;
  readonly canManage: boolean;
  readonly checkedIn: boolean;
  /** Whether the event's hosts have POAP on for it (its `ev/capability`, or its history when it has none). */
  readonly poapOn: boolean;
}

/** Folded, authority-checked view of a POAP drop. */
export interface PoapDrop {
  readonly id: string;
  readonly key: string;
  readonly by: string;
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly event: string;
  readonly eventTitle: string;
  readonly eventStart: number;
  readonly eventTz: string;
  readonly frame: PoapFrame;
  readonly image: PoapImage | null;
  readonly mode: PoapMode;
  readonly secret: string;
  readonly active: boolean;
  readonly pending: boolean;
  readonly canManage: boolean;
  readonly owned: boolean;
  readonly ownedAt: number | null;
  readonly ownedVia: PoapOrigin | null;
  readonly eligible: boolean;
  /** Whether new claims and grants may happen: always for a city drop, the event's POAP capability for an event drop. */
  readonly capabilityOn: boolean;
  /** Whether a manager explicitly revoked the signed-in person's keepsake; a later claim of theirs then counts for nothing. */
  readonly revoked: boolean;
  /** How many hold it. */
  readonly count: number;
  /** Who holds it, newest first: everyone for those who manage it (`canManage`), only the signed-in person for anyone else. */
  readonly holders: readonly PoapHolder[];
}

/** Whether someone holds an event's keepsake, as its managers see it: signed and sent, or only on this device yet. */
export type PoapMark = "held" | "pending";

interface PoapCity {
  readonly id: string;
  readonly name: string;
  readonly residents: readonly string[];
  readonly canIssueCity: boolean;
}

/** Reactive snapshot exposed by the POAP model. */
export interface PoapSnap {
  readonly loaded: boolean;
  readonly me: string;
  readonly city: PoapCity | null;
  readonly artAvailable: boolean;
  readonly drops: readonly PoapDrop[];
  readonly events: readonly PoapEventOption[];
  /** `${eventRef}\u0000${who}` for each holder of an event's keepsake whose drop the signed-in person manages and POAP is on. */
  readonly marks: ReadonlyMap<string, PoapMark>;
}

/** Input payload for creating or updating a POAP drop. */
export interface PoapDropDraft {
  readonly title: string;
  readonly about?: string;
  readonly event?: string;
  readonly frame: PoapFrame;
  readonly image?: PoapImage | null;
  readonly mode: PoapMode;
  readonly secret?: string;
  readonly active?: boolean;
}

/** Domain model exposed by `@pol-market/poap` to its client interface plugin. */
export interface PoapModel {
  readonly sources: { readonly poap: Source<PoapSnap> };
  createDrop(draft: PoapDropDraft): Promise<string>;
  updateDrop(dropId: string, draft: PoapDropDraft): Promise<boolean>;
  deleteDrop(dropId: string): Promise<boolean>;
  claim(dropId: string, secret?: string): Promise<boolean>;
  grant(dropId: string, who: string, note?: string): Promise<boolean>;
  revoke(dropId: string, who: string): Promise<boolean>;
  uploadImage(picture: PoapPictureInput): Promise<PoapImage>;
  drawArt(prompt: string): Promise<readonly PoapImage[]>;
}

declare module "cordis" {
  interface Context {
    "model.poap": PoapModel;
  }
}

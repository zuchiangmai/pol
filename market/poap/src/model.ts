import type { Source } from "@pol/app-kit";
import type { PoapCommands } from "./commands.ts";
import type { PoapFrame, PoapMode } from "./records.ts";

export type { PoapFrame, PoapMode } from "./records.ts";

export const POAP_TITLE_MAX = 80;

export const POAP_ABOUT_MAX = 500;

export const POAP_SECRET_MAX = 64;

export const POAP_PROMPT_MAX = 600;

export interface PoapPictureInput {
  readonly bytes: Uint8Array;
  readonly type: string;
}

export interface PoapImage {
  readonly cid: string;
  readonly type: string;
  readonly size: number;
}

export type PoapOrigin = "checkin" | "secret" | "grant";

export interface PoapHolder {
  readonly who: string;
  readonly at: number;
  readonly via: PoapOrigin;
  readonly by: string;
  readonly pending: boolean;
}

export interface PoapEventOption {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly tz: string;
  readonly canManage: boolean;
  readonly checkedIn: boolean;
}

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
  readonly revoked: boolean;
  readonly count: number;
  readonly holders: readonly PoapHolder[];
}

export type PoapMark = "held" | "pending";

interface PoapCity {
  readonly id: string;
  readonly name: string;
  readonly residents: readonly string[];
  readonly canIssueCity: boolean;
}

export interface PoapSnap {
  readonly loaded: boolean;
  readonly me: string;
  readonly city: PoapCity | null;
  readonly artAvailable: boolean;
  readonly drops: readonly PoapDrop[];
  readonly events: readonly PoapEventOption[];
  readonly marks: ReadonlyMap<string, PoapMark>;
}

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

export interface PoapModel {
  readonly sources: { readonly poap: Source<PoapSnap> };
  readonly commands: PoapCommands;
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

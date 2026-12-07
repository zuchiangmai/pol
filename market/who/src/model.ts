import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.who": WhoModel;
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "who.page": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
    "who.hosted": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
  }
}

interface WhoGardenOwner {
  readonly did: string;
  readonly handle: string;
  readonly seat?: string;
}

export interface WhoPlaces {
  "who.page": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
  "who.hosted": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
}

export type WhoRole = "coordinator" | "curator" | "inviter";

export interface WhoResident {
  readonly did: string;
  readonly roles: readonly WhoRole[];
  readonly since?: number;
  readonly handle: string;
}

export interface WhoSeat {
  readonly cid: string;
  readonly name: string;
  readonly by: string;
  readonly at: number;
  readonly until: number;
  readonly state: "open" | "claimed" | "expired";
  readonly claim?: { readonly by: string; readonly at: number; readonly assigned?: string };
  readonly pending: boolean;
}

export interface WhoGuest {
  readonly did: string;
  readonly handle: string;
  readonly garden: boolean;
  readonly services: readonly string[];
  readonly full: readonly string[];
  readonly monthMicros: number;
  readonly at?: number;
}

export interface WhoOld {
  readonly did: string;
  readonly handle: string;
}

export interface WhoBoard {
  readonly loaded: boolean;
  readonly cityReady: boolean;
  readonly can: boolean;
  readonly closed: number;
  readonly me: string;
  readonly residents: readonly WhoResident[];
  readonly guests: readonly WhoGuest[];
  readonly seats: readonly WhoSeat[];
  readonly old: readonly WhoOld[];
}

export interface WhoModel {
  readonly sources: { readonly board: Source<WhoBoard> };
  issue(name: string, until: number): Promise<{ readonly cid: string; readonly code: string }>;
  codeOf(cid: string): Promise<string | undefined>;
  linkOf(cid: string): Promise<string>;
  assign(cid: string, did: string): Promise<void>;
  withdraw(cid: string): Promise<void>;
  revokeGarden(did: string, reason?: string): Promise<void>;
}

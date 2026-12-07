import type { Source } from "@pol/app-kit";
import type { HallCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.hall": HallModel;
  }
}

export interface HallData {
  readonly records: number;
  readonly mine: number;
  readonly pending: number;
  readonly refused: number;
}

export interface HallFiles {
  readonly kept: number;
  readonly pending: number;
}

interface HallRecovered {
  readonly before: number;
  readonly after: number;
}

export interface HallSpace {
  readonly used: number;
  readonly quota: number;
}

export interface HallSigned {
  readonly type: string;
  readonly at: number;
  readonly app?: string;
  readonly appName?: string;
}

export type HallStanding = "coordinator" | "curator" | "resident" | "waiting" | "visitor";

export interface HallCity {
  readonly did: string;
  readonly name: string;
  readonly handle?: string;
  readonly about?: string;
  readonly host?: string;
  readonly standing?: HallStanding;
  readonly own: boolean;
  readonly shown: boolean;
  readonly quiet: boolean;
  readonly records: number;
  readonly lastCoordinator: boolean;
  readonly closed?: number;
  readonly days?: number;
}

interface HallAppWaiting {
  readonly version: string;
  readonly grants: Readonly<Record<string, unknown>>;
  readonly services: readonly string[];
}

export interface HallApp {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly version: string;
  readonly publisher: string;
  readonly city: string;
  readonly icon: string;
  readonly color: string;
  readonly byDefault: boolean;
  readonly enabled: boolean;
  readonly grants: Readonly<Record<string, unknown>>;
  readonly services: readonly string[];
  readonly error?: string;
  readonly waiting?: HallAppWaiting;
}

export const HOME = "/settings/hall";

export const OFFLINE = "Couldn’t connect to this city. Try again when you’re online.";

export const NOT_CLOSED = "Only a closed city can do this.";

export const NO_POD = "There’s no Vault on this device.";

export const NOT_RESIDENT_SYNC = "Choose an open city where you’re a resident for Sync.";

export const SWITCH_SYNC_FIRST = "Change your Sync city first, then remove this city from this device.";

export function isSyncCandidate(c: { readonly closed?: number; readonly standing?: HallStanding }): boolean {
  return c.closed === undefined && (c.standing === "coordinator" || c.standing === "curator" || c.standing === "resident");
}

export const SIGNED_SHOWN = 3;

export interface Hall {
  readonly settled: boolean;
  readonly data: HallData;
  readonly files: HallFiles | undefined;
  readonly signed: readonly HallSigned[];
  readonly space: HallSpace | undefined;
  readonly city: string;
  readonly host: string;
  readonly syncCity?: string;
  readonly cities: readonly HallCity[];
  readonly apps: readonly HallApp[];
  readonly services: readonly string[];
}

export interface HallModel {
  readonly sources: { readonly hall: Source<Hall> };
  readonly commands: HallCommands;
  recover(): Promise<HallRecovered>;
  readSpace(): Promise<void>;
  quiet(did: string, on: boolean): Promise<void>;
  forgetCity(did: string): Promise<boolean>;
  leave(did: string): Promise<void>;
  setSyncCity(did: string): Promise<void>;
  exportCity(did: string): Promise<readonly Uint8Array[]>;
  removeCity(did: string): Promise<number>;
  setAppEnabled(id: string, on: boolean): Promise<void>;
  updateApp(id: string): Promise<void>;
  uninstallApp(id: string): Promise<void>;
}

export interface HallSectionOwner {
  readonly section: string;
  readonly place: "nav" | "pane";
  readonly sub?: string;
  readonly home: string;
}

interface HallPlaces {
  readonly "hall.section": HallSectionOwner;
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "hall.section": { kind: "list"; scope: "root"; owner: HallPlaces["hall.section"] };
  }
}

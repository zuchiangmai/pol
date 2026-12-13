import type { Source } from "@pol/app-kit";
import type { HallCommands, Preferences } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.hall": HallModel;
    hallPreferences: HallPreferences;
  }
}

export interface HallPreferences {
  read(): Preferences | Promise<Preferences>;
  chooseLanguage(tag: string): boolean | Promise<boolean>;
  chooseTheme(id: string): string | undefined;
  setDeveloperMode?(on: boolean): void;
  keepStorage?(): Promise<boolean>;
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

export interface HallRecovered {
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

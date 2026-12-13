import type { Coverage, DomainCoverage } from "@pol/locale/languages";
import { appWords, domain } from "@pol/locale/words";
import type { EntryProps, MainProps, RenderSlotOf, Source } from "@pol/ui";
import type { Sketch } from "@pol/ui-theme";
import {
  type Hall,
  type HallRecovered,
  type HallSigned,
  NO_POD,
  NOT_CLOSED,
  NOT_RESIDENT_SYNC,
  OFFLINE,
  SWITCH_SYNC_FIRST,
} from "../model.ts";

export const tHall = appWords("hall");

const tPol = domain("pol-hall");

export const SAID = (): readonly string[] => [
  tPol(OFFLINE),
  tPol(NOT_CLOSED),
  tPol(NO_POD),
  tPol(NOT_RESIDENT_SYNC),
  tPol(SWITCH_SYNC_FIRST),
];

export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

export interface Languages {
  readonly cur: string;
  readonly list: readonly (readonly [tag: string, name: string])[];
  readonly auto: string;
  readonly here: string;
  readonly names: string;
  readonly order: string;
  readonly source: string;
}

export interface LangRow extends Omit<Coverage, "domains"> {
  readonly pct: number;
  readonly domains: readonly (DomainCoverage & { readonly pct: number })[];
}

export interface Kept {
  readonly persisted: boolean | null;
  readonly can: boolean;
}

export interface Dump {
  readonly name: string;
  readonly text: string;
}

interface ThemeRow {
  readonly id: string;
  readonly title: string;
  readonly sketch?: Sketch;
}

export interface Themes {
  readonly list: readonly ThemeRow[];
  readonly chosen: string;
  readonly devMode?: boolean;
}

export interface HallFace {
  readonly hooks: {
    readonly hall: Source<Hall>;
    readonly languages: Source<Languages>;
    readonly kept: Source<Kept | null>;
    readonly themes: Source<Themes>;
  };
  readonly words: { readonly os: Say; readonly kiln: Say; readonly "pol-services": Say; readonly "pol-hall": Say };
  readonly named: (record: HallSigned) => string;
  readonly recover: () => Promise<HallRecovered>;
  readonly readSpace: () => Promise<void>;
  readonly quiet: (did: string, on: boolean) => Promise<void>;
  readonly forgetCity: (did: string) => Promise<boolean>;
  readonly leave: (did: string) => Promise<void>;
  readonly setSyncCity: (did: string) => Promise<void>;
  readonly exportCity: (did: string) => Promise<boolean>;
  readonly removeCity: (did: string) => Promise<number>;
  readonly setAppEnabled: (id: string, on: boolean) => Promise<void>;
  readonly updateApp: (id: string) => Promise<void>;
  readonly uninstallApp: (id: string) => Promise<void>;
  readonly keep: () => Promise<boolean>;
  readonly chooseTheme: (id: string) => void | Promise<void>;
  readonly setDeveloperMode?: (on: boolean) => void | Promise<void>;
  readonly choose: (tag: string) => void | Promise<void>;
  readonly coverage: () => Promise<readonly LangRow[]>;
  readonly exportPack: (locale: string) => Promise<Dump | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
}

declare module "cordis" {
  interface Context {
    hallClient: HallFace;
  }
}

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "hall.controls": { kind: "list"; scope: "root" };
  }
}

export const PROFILE = "me";
export type Sections = ReadonlyMap<string, string | undefined>;

export interface ShellFace {
  readonly words: Pick<HallFace["words"], "os" | "kiln">;
  readonly hooks: { readonly sections: Source<Sections> };
}

export type ShellProps = Omit<MainProps<ShellFace, "hall">, "renderSlot"> & {
  readonly renderSlot: RenderSlotOf<"hall.section" | "hall.controls">;
};
export type HallProps = EntryProps<"hall.section", HallFace, never, "hall">;
export type ControlProps = EntryProps<"hall.controls", HallFace, never, "hall">;
export type T = HallProps["t"];

export function savePreference(change: void | Promise<void>, toast: HallProps["toast"]): void {
  change?.catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), true));
}

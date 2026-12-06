import type { Coverage, DomainCoverage } from "@pol/locale/languages";
import { domain } from "@pol/locale/words";
import type { MainProps, RenderSlotOf, Source } from "@pol/ui";
import type { Sketch } from "@pol/ui-theme";
import { type Hall, type HallModel, type HallSigned, NO_POD, NOT_CLOSED, NOT_RESIDENT_SYNC, OFFLINE, SWITCH_SYNC_FIRST } from "../model.ts";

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
  readonly recover: HallModel["recover"];
  readonly readSpace: HallModel["readSpace"];
  readonly quiet: HallModel["quiet"];
  readonly forgetCity: HallModel["forgetCity"];
  readonly leave: HallModel["leave"];
  readonly setSyncCity: HallModel["setSyncCity"];
  readonly exportCity: (did: string) => Promise<boolean>;
  readonly removeCity: HallModel["removeCity"];
  readonly setAppEnabled: HallModel["setAppEnabled"];
  readonly updateApp: HallModel["updateApp"];
  readonly uninstallApp: HallModel["uninstallApp"];
  readonly keep: () => Promise<boolean>;
  readonly chooseTheme: (id: string) => void;
  readonly setDeveloperMode?: (on: boolean) => void;
  readonly choose: (tag: string) => void;
  readonly coverage: () => Promise<readonly LangRow[]>;
  readonly exportPack: (locale: string) => Promise<Dump | undefined>;
  readonly copy: (text: string) => Promise<boolean>;
}

export type HallProps = Omit<MainProps<HallFace, "hall">, "renderSlot"> & { readonly renderSlot: RenderSlotOf<"hall.section"> };
export type T = HallProps["t"];

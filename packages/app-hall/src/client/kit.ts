// What 设置's registration hands its page (index.ts), and the props the page
// is drawn with: the model's source and actions; what the interface plugin
// does with the browser and the page's language state (the languages, the
// browser's word on keeping this origin's data, saving a file, the
// clipboard); the words of the domains whose sentences the page says beside
// its own (V0.2's hall); and the place hall.section it draws.

import type { Coverage, DomainCoverage } from "@pol/locale/languages";
import { domain } from "@pol/locale/words";
import type { MainProps, RenderSlotOf, Source } from "@pol/ui";
import { type Hall, type HallModel, type HallSigned, NO_POD, NOT_CLOSED, NOT_RESIDENT_SYNC, OFFLINE, SWITCH_SYNC_FIRST } from "../model.ts";

/** pol's own sentences of 设置, the domain an action's refusal is looked up in first (index.ts withSaid). */
const tPol = domain("pol-hall");

/**
 * What the model throws in source words (model.ts), as the person reads it once withSaid has said it: written out
 * here, through the domain it is looked up in, so that its translations are made (scripts/shell-words.ts reads them).
 */
export const SAID = (): readonly string[] => [
  tPol(OFFLINE),
  tPol(NOT_CLOSED),
  tPol(NO_POD),
  tPol(NOT_RESIDENT_SYNC),
  tPol(SWITCH_SYNC_FIRST),
];

/** One domain's words, as the locale binds it: a source sentence in, the person's words out. */
export type Say = (key: string, params?: Readonly<Record<string, unknown>>) => string;

/** The page's languages, as 语言 lists them. */
export interface Languages {
  /** The language in use: the one picked on this device, else English; empty while the browser's is followed. */
  readonly cur: string;
  /** Each language that can be picked: its tag, and its name in itself. */
  readonly list: readonly (readonly [tag: string, name: string])[];
  /** What following the browser is called, with the browser's language. */
  readonly auto: string;
  /** The language the page is in now. */
  readonly here: string;
  /** The language other languages are named in: the page's, or English under the pseudo-language. */
  readonly names: string;
  /** The languages words are looked for in, in order, by their names. */
  readonly order: string;
  /** The language pol is written in. */
  readonly source: string;
}

/** How far a language that came with pol is translated, with the share as one number (a stale sentence counts half). */
export interface LangRow extends Omit<Coverage, "domains"> {
  readonly pct: number;
  readonly domains: readonly (DomainCoverage & { readonly pct: number })[];
}

/** The browser's word on keeping this origin's data when space runs short; null until it has been asked. */
export interface Kept {
  /** Whether it keeps it; null when the browser does not say. */
  readonly persisted: boolean | null;
  /** Whether it can be asked to. */
  readonly can: boolean;
}

/** A file to save, shown to copy instead where the page may not download (it is in a frame). */
export interface Dump {
  readonly name: string;
  readonly text: string;
}

export interface HallFace {
  readonly hooks: { readonly hall: Source<Hall>; readonly languages: Source<Languages>; readonly kept: Source<Kept | null> };
  /** V0.2's shared words (城, the standings, the copy sheet), 工坊's (设置), 服务's (服务) and pol's own 设置 words. */
  readonly words: { readonly os: Say; readonly kiln: Say; readonly "pol-services": Say; readonly "pol-hall": Say };
  /** A signed record's name: the app that signs its kind, in the person's language; else its kind's word. */
  readonly named: (record: HallSigned) => string;
  readonly recover: HallModel["recover"];
  readonly readSpace: HallModel["readSpace"];
  readonly quiet: HallModel["quiet"];
  readonly forgetCity: HallModel["forgetCity"];
  readonly leave: HallModel["leave"];
  readonly setSyncCity: HallModel["setSyncCity"];
  /** Saves a closed city's data on this device as a .car file; false where the page may not download (it is in a frame). */
  readonly exportCity: (did: string) => Promise<boolean>;
  readonly removeCity: HallModel["removeCity"];
  readonly setAppEnabled: HallModel["setAppEnabled"];
  readonly updateApp: HallModel["updateApp"];
  readonly uninstallApp: HallModel["uninstallApp"];
  /** Asks the browser to keep this origin's data; whether it agreed. */
  readonly keep: () => Promise<boolean>;
  /** Picks the interface language (empty: following the browser's); it applies at once. */
  readonly choose: (tag: string) => void;
  /** How far each built-in language is translated (it loads every pack: asked for only when 语言 is shown). */
  readonly coverage: () => Promise<readonly LangRow[]>;
  /** Saves a language's text still to translate; the file to show instead where the page may not download. */
  readonly exportPack: (locale: string) => Promise<Dump | undefined>;
  /** Writes the clipboard; false where the browser will not. */
  readonly copy: (text: string) => Promise<boolean>;
}

/** What the page is given: the standard kit, its face's hooks and actions, `t` for V0.2's hall, and the place it leaves. */
export type HallProps = Omit<MainProps<HallFace, "hall">, "renderSlot"> & { readonly renderSlot: RenderSlotOf<"hall.section"> };
export type T = HallProps["t"];

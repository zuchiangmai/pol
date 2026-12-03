import { type FormReviewStatus, isAccountHost, isStandIn, type ResolvedFormDef } from "@pol/app-kit";
import type { EntryProps, MainProps, RenderSlotOf, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type {} from "@pol-market/events";
import type { CurateCity, CurateEvent, CurateFormsSnap, CurateModel, CuratePlace, CurateSnap } from "../model.ts";
import type { SheetSpec } from "./sheets.tsx";
import type { CurateStoreProps } from "./store.ts";

export { isAccountHost };

/** What a person is called: their name, or the end of their DID while none is known; with optional local `@handle` and known DIDs. */
export interface NameOf {
  (did: string): string;
  readonly handle?: (did: string) => string | undefined;
  readonly known?: readonly string[];
}

/** The `@handle` (`/@name`) known for `did` on this device, without a leading `@`. */
export const handleOf = (k: Pick<Kit, "nameOf">, did: string): string | undefined => k.nameOf.handle?.(did);

/** All real account DIDs known on this device who may host an event in 策展. */
export function hostCandidates(k: Kit, e: CurateEvent): string[] {
  const worldPeople = k.evs.flatMap((ev) => [ev.by, ...ev.hosts, ...ev.going.keys()]);
  return [...new Set([...k.c.members, ...(k.nameOf.known ?? []), ...e.going.keys(), ...worldPeople])].filter(
    (who) => isAccountHost(who) && !isStandIn(who),
  );
}

/** What the page asks of the browser, answered in the interface plugin's apply (dsh's interface adapter). */
export interface CurateDevice {
  /** The address to give others for a path of the city's site. */
  publicUrl(path: string): string;
  /** Copies `text`; false when the browser would not. */
  copyText(text: string): Promise<boolean>;
  /** Renders a scannable QR poster PNG for `url` and triggers a browser download. */
  saveQrImage(title: string, label: string, url: string): Promise<boolean>;
}

/** The model's actions, each saying what it throws in the person's words. */
export interface CurateActions extends Omit<CurateModel, "sources" | "tile" | "reviewApplication" | "setFormOpen"> {
  reviewApplication(entryId: string, status: FormReviewStatus, note?: string): Promise<boolean>;
  setFormOpen(def: Pick<ResolvedFormDef, "scope" | "target" | "title" | "fields">, open: boolean): Promise<boolean>;
}

/** What 策展's registration in `main` hands its page (index.ts). */
export interface CurateFace extends CurateActions, CurateDevice {
  readonly hooks: {
    readonly curate: Source<CurateSnap>;
    readonly forms: Source<CurateFormsSnap>;
    /** Names of people, all at once: the page sorts and searches by them. */
    readonly names: Source<NameOf>;
    /** The time, once a minute: what is over. */
    readonly clock: Source<number>;
  };
}

export type CurateProps = Omit<MainProps<CurateFace, "curate">, "renderSlot"> & {
  readonly renderSlot: RenderSlotOf<CuratePlace>;
} & CurateStoreProps;
export type T = CurateProps["t"];

/** What 策展's fills on other apps' pages are handed (index.ts): what it read, and the time. */
export interface FillFace {
  readonly hooks: { readonly curate: Source<CurateSnap>; readonly clock: Source<number> };
}

/** What a fill is given in the place it fills: the owner's `sub` (a city's on 大使馆's today), its face and `t`. */
export type FillProps = MainProps<FillFace, "curate">;
/** What 策展's lines on 活动's pages are handed: what it read, the time, and the way to review one event. */
export interface EventsFace extends FillFace {
  readonly reviewEvent: CurateModel["reviewEvent"];
}
/** What the review line on an event's role bar is given; React keeps the owner's `key` to itself, so the event is `sub`. */
export type BannerProps = EntryProps<"events.banner", EventsFace, never, "curate">;
/** What the row on 活动's home is given: the city and the person's role there. */
export type DutyProps = EntryProps<"events.duties", EventsFace, never, "curate">;

/** What every part of the page is handed: the words, the city and its events, the time, and the ways to act. */
export interface Kit {
  readonly t: T;
  readonly me: string;
  readonly c: CurateCity;
  /** The city has closed (zumind 0184): it is only viewed, and nothing is reviewed, deleted or changed in it. */
  readonly closed: boolean;
  /** The address of the city's 策展: /curate/<city>. */
  readonly base: string;
  /** The city's events, not those taken off. */
  readonly evs: readonly CurateEvent[];
  readonly forms: CurateFormsSnap;
  readonly now: number;
  readonly nameOf: NameOf;
  readonly useFile: CurateProps["useFile"];
  readonly useStore: CurateStoreProps["useStore"];
  readonly ui: CurateStoreProps["actions"];
  readonly go: (address: string) => void;
  readonly up?: CurateProps["up"];
  readonly toast: (text: string, bad?: boolean) => void;
  readonly renderSlot: RenderSlotOf<CuratePlace>;
  /** The actions and the browser's. */
  readonly a: CurateActions & CurateDevice;
  /** Opens one of the page's sheets (sheets.tsx). */
  readonly open: (sheet: SheetSpec) => void;
  /** Runs an action from a press, saying what it throws at the foot of the page. */
  readonly run: (fn: () => unknown) => () => Promise<void>;
  /** The same object for the same key while the page lives: what a place is given stays the same, so what fills it is not drawn again. */
  readonly owner: <O extends object>(key: string, make: () => O) => O;
}

/** The city's events, not those taken off, nor those only a link opens. */
export const cityEvents = (world: ReadonlyMap<string, CurateEvent>): CurateEvent[] =>
  [...world.values()].filter((e) => e.trash === null && e.scope !== "link");

/** The events taken off, latest first. */
export const binned = (world: ReadonlyMap<string, CurateEvent>): CurateEvent[] =>
  [...world.values()].filter((e) => e.trash !== null).sort((a, b) => (b.trash?.at ?? 0) - (a.trash?.at ?? 0));

/** The city, to someone who reviews its events; null to anyone else. */
export const reviewed = (s: CurateSnap): CurateCity | null => (s.office === "" ? null : s.city);

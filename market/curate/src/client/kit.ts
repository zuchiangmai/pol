import { type ActionOutcome, type FormReviewStatus, isAccountHost, isStandIn, type ResolvedFormDef } from "@pol/app-kit";
import type { EntryProps, MainProps, RenderSlotOf, Source } from "@pol/ui";
import type {} from "@pol/ui-city";
import type { ReviewEventInput } from "@pol-market/events";
import type { CurateCity, CurateEvent, CurateFormsSnap, CuratePlace, CurateSnap } from "../model.ts";
import type { SheetSpec } from "./sheets.tsx";
import type { CurateStoreProps } from "./store.ts";

export { isAccountHost };

export interface NameOf {
  (did: string): string;
  readonly handle?: (did: string) => string | undefined;
  readonly known?: readonly string[];
}

export const handleOf = (k: Pick<Kit, "nameOf">, did: string): string | undefined => k.nameOf.handle?.(did);

export function hostCandidates(k: Kit, e: CurateEvent): string[] {
  const cityId = k.c.id;
  const worldPeople = k.evs.flatMap((ev) => [ev.by, ...ev.hosts, ...ev.going.keys()]);
  return [...new Set([...k.c.members, ...(k.nameOf.known ?? []), ...e.going.keys(), ...worldPeople])].filter(
    (who) => who !== cityId && isAccountHost(who) && !isStandIn(who),
  );
}

export interface CurateDevice {
  publicUrl(path: string): string;
  copyText(text: string): Promise<boolean>;
  saveQrImage(title: string, label: string, url: string): Promise<boolean>;
}

export interface CurateActions {
  pass(list: readonly CurateEvent[], note?: string): Promise<boolean>;
  decline(list: readonly CurateEvent[], why: string, note?: string): Promise<boolean>;
  bin(e: CurateEvent, on: boolean): Promise<boolean>;
  setHosts(e: CurateEvent, hosts: readonly string[]): Promise<boolean>;
  addPlace(name: string): Promise<boolean>;
  removePlace(name: string): Promise<boolean>;
  setAllowVisitors(on: boolean): Promise<boolean>;
  reviewEvent(input: ReviewEventInput): Promise<ActionOutcome>;
  reviewApplication(entryId: string, status: FormReviewStatus, note?: string): Promise<boolean>;
  setFormOpen(def: Pick<ResolvedFormDef, "scope" | "target" | "title" | "fields">, open: boolean): Promise<boolean>;
}

export interface CurateFace extends CurateActions, CurateDevice {
  readonly hooks: {
    readonly curate: Source<CurateSnap>;
    readonly forms: Source<CurateFormsSnap>;
    readonly names: Source<NameOf>;
    readonly clock: Source<number>;
  };
}

export type CurateProps = Omit<MainProps<CurateFace, "curate">, "renderSlot"> & {
  readonly renderSlot: RenderSlotOf<CuratePlace>;
} & CurateStoreProps;
export type T = CurateProps["t"];

export interface FillFace {
  readonly hooks: { readonly curate: Source<CurateSnap>; readonly clock: Source<number> };
}

export type FillProps = MainProps<FillFace, "curate">;
export interface EventsFace extends FillFace {
  readonly reviewEvent: CurateActions["reviewEvent"];
}
export type BannerProps = EntryProps<"events.banner", EventsFace, never, "curate">;
export type DutyProps = EntryProps<"events.duties", EventsFace, never, "curate">;

export interface Kit {
  readonly t: T;
  readonly me: string;
  readonly c: CurateCity;
  readonly closed: boolean;
  readonly base: string;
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
  readonly a: CurateActions & CurateDevice;
  readonly open: (sheet: SheetSpec) => void;
  readonly run: (fn: () => unknown) => () => Promise<void>;
  readonly owner: <O extends object>(key: string, make: () => O) => O;
}

export const cityEvents = (world: ReadonlyMap<string, CurateEvent>): CurateEvent[] =>
  [...world.values()].filter((e) => e.trash === null && e.scope !== "link");

export const binned = (world: ReadonlyMap<string, CurateEvent>): CurateEvent[] =>
  [...world.values()].filter((e) => e.trash !== null).sort((a, b) => (b.trash?.at ?? 0) - (a.trash?.at ?? 0));

export const reviewed = (s: CurateSnap): CurateCity | null => (s.office === "" ? null : s.city);

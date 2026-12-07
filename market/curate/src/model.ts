import type { EventFeedbackSummary, FoldedFormEntry, FormReviewStatus, ResolvedFormDef, Source, Tile } from "@pol/app-kit";
import type { ActionOutcome } from "@pol/contract/outcome";
import type { ReviewEventInput } from "@pol-market/events";
import type { CurateCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.curate": CurateModel;
  }
}

interface CuratePlaces {
  readonly "curate.review": { readonly sub: string; readonly city: string };
  readonly "curate.row": { readonly sub: string };
  readonly "curate.place": { readonly sub: string; readonly city: string };
  readonly "curate.section": {
    readonly sub: string;
    readonly place: "nav" | "tab" | "pane";
    readonly city: string;
    readonly base: string;
    readonly item?: string;
  };
}

export type CuratePlace = keyof CuratePlaces;

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "curate.review": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.review"] };
    "curate.row": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.row"] };
    "curate.place": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.place"] };
    "curate.section": { kind: "list"; scope: "root"; owner: CuratePlaces["curate.section"] };
  }
}

type CurateReview = "wait" | "ok" | "no" | "";

type CurateScope = "public" | "polis" | "link";

export type PictureRef = { readonly cid: string; readonly type: string } | { readonly url: string };

export interface CurateEvent {
  readonly id: string;
  readonly host: string;
  readonly by: string;
  readonly at: number;
  readonly title: string;
  readonly about: string;
  readonly place: string;
  readonly start: number;
  readonly end: number | null;
  readonly tz: string;
  readonly scope: CurateScope;
  readonly polis: string;
  readonly state: "" | "cancelled";
  readonly cover: string;
  readonly coverType: string;
  readonly image: string;
  readonly tint: string;
  readonly review: CurateReview;
  readonly why: string;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly everListed: boolean;
  readonly trash: { readonly by: string; readonly at: number } | null;
  readonly src: CurateSource | null;
  readonly autoBy: string;
  readonly hosts: readonly string[];
  readonly going: ReadonlyMap<string, number>;
  readonly pending: boolean;
  readonly archived?: boolean;
}

export interface CurateSource {
  readonly from: string;
  readonly id: string;
  readonly url: string;
  readonly group: string;
  readonly host: string;
  readonly series: string;
}

export interface CurateCity {
  readonly id: string;
  readonly name: string;
  readonly logo: string;
  readonly places: readonly string[];
  readonly members: ReadonlySet<string>;
  readonly allowVisitors: boolean;
}

export type CurateLog =
  | {
      readonly kind: "review";
      readonly id: string;
      readonly at: number;
      readonly by: string;
      readonly ok: boolean;
      readonly off: boolean;
      readonly ev: string;
      readonly title: string;
      readonly why: string;
    }
  | {
      readonly kind: "trash";
      readonly id: string;
      readonly at: number;
      readonly by: string;
      readonly on: boolean;
      readonly ev: string;
      readonly title: string;
    }
  | { readonly kind: "place"; readonly id: string; readonly at: number; readonly by: string; readonly n: number };

export type CurateOffice = "coordinator" | "curator" | "";

export interface CurateSnap {
  readonly loaded: boolean;
  readonly me: string;
  readonly city: CurateCity | null;
  readonly office: CurateOffice;
  readonly world: ReadonlyMap<string, CurateEvent>;
  readonly log: readonly CurateLog[];
  readonly online: boolean;
}

export interface CurateFormsSnap {
  readonly loaded: boolean;
  readonly online: boolean;
  readonly defs: ReadonlyMap<string, ResolvedFormDef>;
  readonly feedback: readonly EventFeedbackSummary[];
  readonly applications: readonly FoldedFormEntry[];
  readonly vetting?: readonly FoldedFormEntry[];
}

export interface CurateModel {
  readonly sources: { readonly curate: Source<CurateSnap>; readonly forms?: Source<CurateFormsSnap> };
  readonly commands: CurateCommands;
  readonly tile: Source<Tile>;
  pass(list: readonly CurateEvent[], note?: string): Promise<boolean>;
  decline(list: readonly CurateEvent[], why: string, note?: string): Promise<boolean>;
  bin(e: CurateEvent, on: boolean): Promise<boolean>;
  setHosts(e: CurateEvent, hosts: readonly string[]): Promise<boolean>;
  addPlace(name: string): Promise<boolean>;
  removePlace(name: string): Promise<boolean>;
  setAllowVisitors(on: boolean): Promise<boolean>;
  reviewEvent(input: ReviewEventInput): Promise<ActionOutcome>;
  reviewApplication?(entryId: string, status: FormReviewStatus, note?: string): Promise<boolean>;
  setFormOpen?(def: Pick<ResolvedFormDef, "scope" | "target" | "title" | "fields">, open: boolean): Promise<boolean>;
}

export const PLACE_MAX = 80;
export const PLACES_MAX = 30;
export const WHY_MAX = 200;

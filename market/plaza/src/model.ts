import type { ArchiveTextKind, CreatorCredits, Manuscript, Source } from "@pol/app-kit";
import type { PlazaCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.plaza": PlazaModel;
  }
}

export type Pressed = "" | "live" | "ended" | "cancelled" | "removed";

type AutoMode = "smart" | "manual";

type AutoMedia = "photos" | "covers";

export type RuleKind = "topic" | "organizer" | "group" | "tag" | "resident" | "person";

export interface PlazaRule {
  readonly id: string;
  readonly label: string;
  readonly kind: RuleKind;
  readonly value: string;
  readonly on: boolean;
}

export const DEFAULT_RULES: readonly PlazaRule[] = [
  { id: "ethchiangmai", label: "ETHChiangmai", kind: "topic", value: "ETHChiangmai", on: true },
  { id: "longevity", label: "Longevity", kind: "topic", value: "Longevity,Sleep,Supplement", on: true },
  { id: "qtm", label: "Questions That Matter", kind: "organizer", value: "Questions That Matter", on: true },
  { id: "resident", label: "Hosted by individuals", kind: "resident", value: "", on: false },
];

export interface PlazaConfig {
  readonly mode: AutoMode;
  readonly media: AutoMedia;
  readonly dedup: boolean;
  readonly showResidents: boolean;
  readonly showSoon: boolean;
  readonly showStats: boolean;
  readonly rules?: readonly PlazaRule[];
}

export const DEFAULT_CONFIG: PlazaConfig = {
  mode: "smart",
  media: "photos",
  dedup: true,
  showResidents: true,
  showSoon: true,
  showStats: true,
  rules: DEFAULT_RULES,
};

export type ExplicitChoice = "shown" | "hidden" | "series-hidden" | "auto";

export interface ShowcasePhoto {
  readonly id: string;
  readonly cid: string;
  readonly mime: string;
  readonly url: string;
  readonly w: number;
  readonly h: number;
  readonly title?: string;
  readonly real?: boolean;
  readonly who?: string;
}

export type ShowcaseMaterialKind = "audio" | "deck" | ArchiveTextKind | "link";

export interface ShowcaseMaterial {
  readonly id: string;
  readonly kind: ShowcaseMaterialKind;
  readonly title: string;
  readonly meta: string;
  readonly href: string;
  readonly who?: string;
}

export interface PlazaEvent {
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly place: string;
  readonly state: Pressed;
  readonly seriesKey: string;
  readonly href: string;
  readonly host?: string;
  readonly organizer?: string;
  readonly group?: string;
  readonly residentHosted?: boolean;
  readonly tags?: readonly string[];
}

export interface ShowcaseEvent extends PlazaEvent {
  readonly photos: readonly ShowcasePhoto[];
  readonly materials?: readonly ShowcaseMaterial[];
  readonly realPhotos: number;
  readonly count: number;
  readonly recordings?: number;
  readonly people: number;
  readonly pinned: boolean;
  readonly pinOrder: number;
  readonly explicit: ExplicitChoice;
  readonly shown: boolean;
  readonly ruleId?: string;
  readonly searchText?: string;
}

export type ResidentAvatar =
  | { readonly kind: "art"; readonly style: string; readonly seed: string }
  | { readonly kind: "file"; readonly cid: string; readonly mime: string };

export interface ShowcaseResident {
  readonly did: string;
  readonly name: string;
  readonly role: string;
  readonly href: string;
  readonly avatar?: ResidentAvatar;
  readonly at: number;
}

export interface PlazaCity {
  readonly id: string;
  readonly name: string;
  readonly count: number;
  readonly eventsTotal: number;
  readonly worksTotal: number;
}

export interface PlazaEdition extends CreatorCredits {
  readonly about?: string;
  readonly key: string;
  readonly lang: string;
  readonly title: string;
  readonly cid?: string;
}

export interface PlazaArticlePreview {
  readonly subtitle?: string;
  readonly title?: string;
  readonly excerpt: string;
  readonly sections: number;
  readonly minutes: number;
}

export interface PlazaSlideSource {
  readonly cid: string;
  readonly mime: string;
  readonly size?: number;
  readonly pages: number;
}

export interface PlazaWorkPhoto {
  readonly id: string;
  readonly cid: string;
  readonly mime: string;
  readonly w?: number;
  readonly h?: number;
}

export type PlazaWorkKind = "photo" | "recap" | "article" | "video";

export interface PlazaWork extends CreatorCredits {
  readonly starred?: boolean;
  readonly id: string;
  readonly blockId: string;
  readonly kind: PlazaWorkKind;
  readonly at: number;
  readonly title: string;
  readonly eventId?: string;
  readonly cover?: { readonly cid: string; readonly mime: string; readonly w: number; readonly h: number };
  readonly video?: { readonly cid: string; readonly mime: string; readonly durationMs: number; readonly size?: number };
  readonly editions?: readonly PlazaEdition[];
  readonly slides?: PlazaSlideSource;
  readonly photos?: readonly PlazaWorkPhoto[];
}

export interface Plaza {
  readonly works?: readonly PlazaWork[];
  readonly loaded?: boolean;
  readonly syncing?: boolean;
  readonly seatDids?: Readonly<Record<string, string>>;
  readonly city: PlazaCity | null;
  readonly config: PlazaConfig;
  readonly coming: readonly PlazaEvent[];
  readonly events: readonly ShowcaseEvent[];
  readonly residents: readonly ShowcaseResident[];
  readonly mine: boolean;
  readonly hidden?: readonly PlazaHidden[];
}

export interface PlazaHidden {
  readonly id: string;
  readonly series: boolean;
}

export interface PlazaModel {
  readonly sources: { readonly plaza: Source<Plaza> };
  readonly commands: PlazaCommands;
  readonly readArticlePreview?: (cid: string) => Promise<PlazaArticlePreview | null>;
  readonly readArticle?: (cid: string, maxPages?: number) => Promise<Manuscript | null>;
  readonly onArticleAvailable?: (cid: string, ready: () => void) => () => void;
  readonly readSlideBytes?: (cid: string) => Promise<Uint8Array | null>;
}

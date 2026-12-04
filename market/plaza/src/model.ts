import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.plaza": PlazaModel;
  }
}

/** What a host pressed on an event (ev/event's state): started, ended, cancelled, removed; "" for nothing. */
export type Pressed = "" | "live" | "ended" | "cancelled" | "removed";

type AutoMode = "smart" | "manual";

type AutoMedia = "photos" | "covers";

/** Dimension matched by an operator priority rule. */
export type RuleKind = "topic" | "organizer" | "group" | "tag" | "resident" | "person";

/** One operator-configured priority rule ordering matching events toward the front of the showcase. */
export interface PlazaRule {
  readonly id: string;
  readonly label: string;
  readonly kind: RuleKind;
  /** Comma-separated keywords for "topic", exact/substring match for "organizer"/"group"/"tag", DID for "person", "" for "resident". */
  readonly value: string;
  readonly on: boolean;
}

export const DEFAULT_RULES: readonly PlazaRule[] = [
  { id: "ethchiangmai", label: "ETHChiangmai", kind: "topic", value: "ETHChiangmai", on: true },
  { id: "longevity", label: "Longevity", kind: "topic", value: "Longevity,Sleep,Supplement", on: true },
  { id: "qtm", label: "Questions That Matter", kind: "organizer", value: "Questions That Matter", on: true },
  { id: "resident", label: "Hosted by individuals", kind: "resident", value: "", on: false },
];

/** City-wide showcase configuration signed by a coordinator or curator at `plaza/show` key `_config`. */
export interface PlazaConfig {
  readonly mode: AutoMode;
  readonly media: AutoMedia;
  /** Collapse recurring series / duplicate titles / identical cover images so at most 1 appears. */
  readonly dedup: boolean;
  readonly showResidents: boolean;
  readonly showSoon: boolean;
  readonly showStats: boolean;
  /** Ordered priority rules grouping matching themes, series, or resident events ahead of generic items. */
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

/** Explicit curator decision on an event, or "auto" when governed by `PlazaConfig`. */
export type ExplicitChoice = "shown" | "hidden" | "series-hidden" | "auto";

/** One clean visual frame for an event on the showcase. */
export interface ShowcasePhoto {
  readonly id: string;
  /** Content ID in ctx.files when stored as a city blob; "" when `url` is an external https cover. */
  readonly cid: string;
  readonly mime: string;
  /** Safe external https cover URL (such as Social Layer automatic intake), "" otherwise. */
  readonly url: string;
  readonly w: number;
  readonly h: number;
  /** Optional Archive image or deck title (`arc/file` / `arc/deck` `title`). */
  readonly title?: string;
  /** True when this frame is a genuine Archive scene photo (`arc/file` `image`), false/omitted for deck or event covers. */
  readonly real?: boolean;
  /** Who shared it: their card's name, else their handle; absent for an event's own cover or when unknown. */
  readonly who?: string;
}

/** Non-photo archive material kind linked under an event. */
export type ShowcaseMaterialKind = "audio" | "deck" | "note" | "link";

/** One non-photo archive piece (recording, presentation deck, note, or link) attached to an event. */
export interface ShowcaseMaterial {
  readonly id: string;
  readonly kind: ShowcaseMaterialKind;
  readonly title: string;
  /** Duration (`15:20`), page count (`15p`), or host domain. */
  readonly meta: string;
  readonly href: string;
  /** Who shared it: their card's name, else their handle; absent when unknown. */
  readonly who?: string;
}

/** One event on the city's calendar that is approved and public. */
export interface PlazaEvent {
  /** The event's ref (`<did>~<key>`), the key a plaza/show record names. */
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  /** The event's own IANA time zone; "" when its host named none. */
  readonly tz: string;
  readonly place: string;
  readonly state: Pressed;
  /** Recurring series / normalized title key for deduplication and series-level hiding. */
  readonly seriesKey: string;
  /** Route to the event page (`/events/<ref>`). */
  readonly href: string;
  /** Event creator DID (`ev/event` author). */
  readonly host?: string;
  /** Display name of the organizer / series host (Social Layer `src.host` or resident name). */
  readonly organizer?: string;
  /** External group name or id when imported from Social Layer (`src.group` / `src.gid`). */
  readonly group?: string;
  /** True when created natively in the city (`!src`), false when synced from an external platform. */
  readonly residentHosted?: boolean;
  /** Event topic tags (`ev/event` `tags`). */
  readonly tags?: readonly string[];
}

/** One candidate event held by the showcase model, with extracted visuals and curation metadata. */
export interface ShowcaseEvent extends PlazaEvent {
  /** Visual frames: archive photos first, then deck/PDF covers, then event coverFile / synced cover image. */
  readonly photos: readonly ShowcasePhoto[];
  /** Non-photo archive materials (recordings, presentation decks, notes, links) for detail inspection and audio-only events. */
  readonly materials?: readonly ShowcaseMaterial[];
  /** Number of genuine Archive image files (`arc/file` `image`), excluding generic event posters. */
  readonly realPhotos: number;
  /** Total archive pieces (photos, documents, recordings, notes, links) attached to this event. */
  readonly count: number;
  /** Number of recordings attached to this event; absent when none. */
  readonly recordings?: number;
  /** Attendance / registration signal (`max(seen, joined)`). */
  readonly people: number;
  /** Whether a curator or coordinator pinned this event to lead the top Bento. */
  readonly pinned: boolean;
  /** Explicit sort rank among pinned top Bento items (`1..N`; `0` when unpinned). */
  readonly pinOrder: number;
  /** Explicit curator verdict on this event (`"auto"` when untouched). */
  readonly explicit: ExplicitChoice;
  /** Whether this event passes non-time curation rules (`shown` before live-minute `start <= now` check). */
  readonly shown: boolean;
  /** ID of the highest-priority active `PlazaRule` matched by this event, or `""` when unmatched. */
  readonly ruleId?: string;
  /** Newline-joined co-occurrence search lines from recordings, speakers, decks, archive notes, and event details. */
  readonly searchText?: string;
}

/** How a resident's avatar is drawn on the showcase. */
export type ResidentAvatar =
  | { readonly kind: "art"; readonly style: string; readonly seed: string }
  | { readonly kind: "file"; readonly cid: string; readonly mime: string };

/** One resident scholar, builder, or creator who published a card in the city. */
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

/** Snapshot of the city's live showcase read from local records. Unchanged parts keep their reference. */
export interface Plaza {
  /** False while the local projection has not completed its first fold. */
  readonly loaded?: boolean;
  readonly city: PlazaCity | null;
  readonly config: PlazaConfig;
  /** Approved public events that had not ended when read, soonest first (excluding hidden events/series). */
  readonly coming: readonly PlazaEvent[];
  /** Candidate showcase events for presentation and coordinator curation. */
  readonly events: readonly ShowcaseEvent[];
  /** Resident creators and scholars with published cards in the city. */
  readonly residents: readonly ShowcaseResident[];
  /** Whether the viewer holds curator or coordinator office and may configure/curate the showcase. */
  readonly mine: boolean;
  /** Public events a curator hid from the plaza, by itself or by its series, sorted by id; absent before the first fold. */
  readonly hidden?: readonly PlazaHidden[];
}

/** A public event a curator took off the plaza: `series` when it went with its whole series. */
export interface PlazaHidden {
  readonly id: string;
  readonly series: boolean;
}

export interface PlazaModel {
  readonly sources: { readonly plaza: Source<Plaza> };
  /** Shows or hides an event (`hideSeries` also blocks recurring instances sharing `seriesKey`). */
  show(id: string, on: boolean, hideSeries?: boolean): Promise<boolean>;
  /** Pins or unpins an event to the top Bento. */
  pin(id: string, on: boolean): Promise<boolean>;
  /** Moves a pinned top Bento event earlier (`-1`) or later (`1`) in the top order. */
  movePin(id: string, dir: -1 | 1): Promise<boolean>;
  /** Chooses which visual frame (`cid`, `url`, or `id`) leads as an event's cover on the showcase. */
  setCover(id: string, cover: string): Promise<boolean>;
  /** Updates city-wide showcase policy (`mode`, `media`, `dedup`, `rules`, section toggles). */
  configure(patch: Partial<PlazaConfig>): Promise<boolean>;
}

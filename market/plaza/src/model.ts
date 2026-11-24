// Shared types between 广场's object layer (src/) and interface plugin (src/client/).
// Pure TypeScript types only; neither side imports the other's runtime code.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 广场's model, provided by the door for the app (packages/views show). */
    "model.plaza": PlazaModel;
  }
}

/** What a host pressed on an event (ev/event's state): started, ended, cancelled, removed; "" for nothing. */
export type Pressed = "" | "live" | "ended" | "cancelled" | "removed";

/** Showcase curation policy: smart auto-fill + featured pins, or strictly manual whitelist. */
export type AutoMode = "smart" | "manual";

/** Which uncurated past/live events auto-enter the visual showcase in "smart" mode. */
export type AutoMedia = "photos" | "covers";

/** City-wide showcase configuration signed by a coordinator or curator at `plaza/show` key `_config`. */
export interface PlazaConfig {
  readonly mode: AutoMode;
  readonly media: AutoMedia;
  /** Collapse recurring series / duplicate titles / identical cover images so at most 1 appears. */
  readonly dedup: boolean;
  readonly showResidents: boolean;
  readonly showSoon: boolean;
  readonly showStats: boolean;
}

export const DEFAULT_CONFIG: PlazaConfig = {
  mode: "smart",
  media: "photos",
  dedup: true,
  showResidents: true,
  showSoon: true,
  showStats: true,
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
}

/** One candidate event held by the showcase model, with extracted visuals and curation metadata. */
export interface ShowcaseEvent extends PlazaEvent {
  /** Visual frames: archive photos first, then event coverFile / synced cover image, then document covers. */
  readonly photos: readonly ShowcasePhoto[];
  /** Number of genuine Archive image files (`arc/file` `image`), excluding generic event posters. */
  readonly realPhotos: number;
  /** Total archive pieces (photos, documents, recordings, notes, links) attached to this event. */
  readonly count: number;
  /** Attendance / registration signal (`max(seen, joined)`). */
  readonly people: number;
  /** Whether a curator or coordinator pinned this event to lead the Hero Bento. */
  readonly pinned: boolean;
  /** Explicit sort rank among pinned Hero Bento items (`1..N`; `0` when unpinned). */
  readonly pinOrder: number;
  /** Explicit curator verdict on this event (`"auto"` when untouched). */
  readonly explicit: ExplicitChoice;
  /** Whether this event passes non-time curation rules (`shown` before live-minute `start <= now` check). */
  readonly shown: boolean;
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
}

export interface PlazaModel {
  readonly sources: { readonly plaza: Source<Plaza> };
  /** Shows or hides an event (`hideSeries` also blocks recurring instances sharing `seriesKey`). */
  show(id: string, on: boolean, hideSeries?: boolean): Promise<boolean>;
  /** Pins or unpins an event to the top Hero Bento. */
  pin(id: string, on: boolean): Promise<boolean>;
  /** Moves a pinned Hero Bento event earlier (`-1`) or later (`1`) in the Hero order. */
  movePin(id: string, dir: -1 | 1): Promise<boolean>;
  /** Chooses which visual frame (`cid`, `url`, or `id`) leads as an event's cover on the showcase. */
  setCover(id: string, cover: string): Promise<boolean>;
  /** Updates city-wide showcase policy (`mode`, `media`, `dedup`, section toggles). */
  configure(patch: Partial<PlazaConfig>): Promise<boolean>;
}

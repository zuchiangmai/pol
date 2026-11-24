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
  /** Route to the event page (`/events/<ref>`). */
  readonly href: string;
}

/** One event as the showcase holds it, with its extracted visual frames and curation state. */
export interface ShowcaseEvent extends PlazaEvent {
  /** Visual frames: archive photos first, then event coverFile / synced cover image, then document covers. */
  readonly photos: readonly ShowcasePhoto[];
  /** Total archive pieces (photos, documents, recordings, notes, links) attached to this event. */
  readonly count: number;
  /** Attendance / registration signal (`max(seen, joined)`). */
  readonly people: number;
  /** Whether a curator or coordinator pinned this event to lead the Hero Bento. */
  readonly pinned: boolean;
  /** Whether this event is visible on the showcase (`true` automatically unless hidden by someone in office). */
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
  /** Concise one-line role or research direction from their card. */
  readonly role: string;
  /** Address of their personal garden (`/@name`) when they hold a name, else "". */
  readonly href: string;
  readonly avatar?: ResidentAvatar;
  readonly at: number;
}

export interface PlazaCity {
  readonly id: string;
  readonly name: string;
  /** Number of residents in the city. */
  readonly count: number;
  /** Total approved public events on the city's calendar. */
  readonly eventsTotal: number;
  /** Total public archive works and published resident cards in the city. */
  readonly worksTotal: number;
}

/** Snapshot of the city's live showcase read from local records. Unchanged parts keep their reference. */
export interface Plaza {
  /** The city the viewer is in; null until read. */
  readonly city: PlazaCity | null;
  /** Approved public events that had not ended when read, soonest first. */
  readonly coming: readonly PlazaEvent[];
  /** Showcase events (those with visuals or archive material), ordered for presentation and curation. */
  readonly events: readonly ShowcaseEvent[];
  /** Resident creators and scholars with published cards in the city. */
  readonly residents: readonly ShowcaseResident[];
  /** Whether the viewer holds curator or coordinator office and may curate the showcase. */
  readonly mine: boolean;
}

export interface PlazaModel {
  readonly sources: { readonly plaza: Source<Plaza> };
  /** Shows or hides an event on the showcase (`plaza/show` `{ on }`). Returns true once saved locally. */
  show(id: string, on: boolean): Promise<boolean>;
  /** Pins or unpins an event to the top Hero Bento (`plaza/show` `{ on: true, pin }`). Returns true once saved locally. */
  pin(id: string, on: boolean): Promise<boolean>;
}

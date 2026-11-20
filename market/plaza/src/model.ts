// What 广场's two sides share (packages/ui/README.md): the object layer
// (index.ts, feed.ts) reads the city's events and what they left behind into
// one source and hands the page this model; the interface plugin (client/)
// draws it. Types only; neither side imports the other's code.
//
// What the time decides (whether an event is under way, which come in the
// next weeks) is the page's to work out: it has the clock and draws again as
// the minute passes, while the snapshot changes only when records do.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 广场's model, provided by the door for the app (packages/device views.ts show). */
    "model.plaza": PlazaModel;
  }
}

/** How one piece of material is drawn on the wall: a picture, a document, a recording (录制's note for a take), a link, a note. */
export type MatKind = "image" | "file" | "audio" | "link" | "text";

/** One piece of material an event left behind. */
export interface Material {
  /** The archive item's ref (`<did>~<key>`): the page opens it at archive/c/<event>/b/<id>. */
  readonly id: string;
  readonly kind: MatKind;
  readonly title: string;
  /** For a note: its first stretch of text. Empty otherwise. */
  readonly body: string;
  /** The CID of its picture (a picture itself, a document's first page, a link's card picture); "" for none. */
  readonly pic: string;
  /** The picture's media type. */
  readonly picType: string;
  /** The picture's own size; 0 when unknown. */
  readonly w: number;
  readonly h: number;
  /** A recording's length in milliseconds. */
  readonly dur: number;
  /** How many pages a document has. */
  readonly pages: number;
  /** For a link: the site's name, when known. */
  readonly site: string;
  /** For a link: its address. Empty otherwise. */
  readonly url: string;
  /** For a link: how many identical links were folded into this one. */
  readonly n: number;
  /** When it was added. */
  readonly at: number;
}

/** What a host pressed on an event (ev/event's state): started, ended, cancelled, removed; "" for nothing. */
export type Pressed = "" | "live" | "ended" | "cancelled" | "removed";

/** One event on the city's calendar that is on. */
export interface PlazaEvent {
  /** The event's ref (`<did>~<key>`), the key a plaza/show names. */
  readonly id: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  /** The event's own time zone (IANA); empty when its host named none, and the viewer's zone is used. */
  readonly tz: string;
  readonly place: string;
  readonly state: Pressed;
  /** Where the event is. */
  readonly href: string;
}

/** One event with the material it left behind: one band on the wall. */
export interface Band extends PlazaEvent {
  /** How many pieces of material the event has; `mats` holds at most a few dozen of them. */
  readonly count: number;
  readonly mats: readonly Material[];
  /** Whether it is presented: once anyone in office has shown an event, only the shown ones are; until then, all. */
  readonly shown: boolean;
}

export interface PlazaCity {
  readonly id: string;
  readonly name: string;
  /** How many residents it has. */
  readonly count: number;
}

/** The plaza as the app last read it from the records on this device. A part that did not change keeps its reference. */
export interface Plaza {
  /** The city the person is in; null until it has been read. */
  readonly city: PlazaCity | null;
  /** The events that are on and had not ended when read, soonest first: what comes next is picked from them. */
  readonly coming: readonly PlazaEvent[];
  /** The events with material, one band each, latest start first. */
  readonly bands: readonly Band[];
  /** Whether the person may choose what is presented (a curator or a coordinator). */
  readonly mine: boolean;
}

export interface PlazaModel {
  readonly sources: { readonly plaza: Source<Plaza> };
  /**
   * Presents an event or stops presenting it: true once that is kept on this device; false for someone who may not
   * choose, for the last band left out of all, and for a show that someone else in office signed.
   */
  show(id: string, on: boolean): Promise<boolean>;
}

// What 广场 hands to its view (ctx.views.show("plaza", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/plaza/view.tsx); this is what
// it reads and does, in the shape V0.2's app handed it (sibian-os
// src/apps/plaza/index.ts, PlazaApi, and src/lib/plaza-core.ts). `view()`
// answers at once, from what the app has already read: the view never waits.
// `watch` says when the answer changed.

/** How one piece of material is drawn on the wall. A note is drawn as V0.2's "text"; a picture as "image", a document as "file". */
export type MatKind = "image" | "deck" | "file" | "audio" | "link" | "qa" | "text";

/** One piece of material an event left behind. */
export interface Material {
  /** The archive item's ref (`<did>~<key>`): the view opens it at archive/c/<event>/b/<id>. */
  id: string;
  kind: MatKind;
  title: string;
  /** For a note: its first stretch of text. Empty otherwise. */
  body: string;
  /** The CID of its picture (a picture itself, a document's first page, a link's card picture), to show through os.file; "" for none. */
  pic: string;
  /** The picture's media type. */
  picType: string;
  /** The picture's own size; 0 when unknown. */
  w: number;
  h: number;
  /** A recording's length in milliseconds. */
  dur: number;
  /** How many pages a deck or a file has. */
  pages: number;
  /** For a link: the site's name, when known. */
  site: string;
  /** For a link: its address (a link with no card picture is drawn as its title and host). Empty otherwise. */
  url: string;
  /** For a link: how many identical links were folded into this one. */
  n: number;
  /** For a question: whether it was answered. */
  done: boolean;
  /** When it was added. */
  at: number;
}

/** One event with the material it left behind: one band on the wall. */
export interface Band {
  /** The event's ref (`<did>~<key>`), the key a plaza/show names. */
  id: string;
  title: string;
  start: number;
  end: number;
  /** The event's own time zone (IANA); empty when its host named none, and the viewer's zone is used. */
  tz: string;
  place: string;
  /** V0.2's phase: "upcoming", "due" (begun, not ended), "past", "cancelled". */
  phase: string;
  /** How many pieces of material the event has; `mats` holds at most a few dozen of them. */
  count: number;
  mats: Material[];
  /** Where the event is, as a V0.2 address. */
  href: string;
}

/** One event that has not ended yet, for the row at the top. */
export interface Soon {
  id: string;
  title: string;
  start: number;
  tz: string;
  place: string;
  phase: string;
  href: string;
}

/** Everything the screen draws, read in one go. */
export interface PlazaState {
  /** The city the person is in; null until it has been read. */
  city: { id: string; name: string; count: number } | null;
  /** The events coming up or going on, nearest first. */
  soon: Soon[];
  /** The events with material, one band each, latest start first. */
  bands: Band[];
  /** Whether each band is presented. Every band is in it. */
  marks: Map<string, boolean>;
  /** Whether the person may choose what is presented (a curator or a coordinator). */
  mine: boolean;
}

export interface PlazaApi {
  /** The person on this device; empty when no one is. */
  readonly me: string;
  view(): PlazaState;
  /** Presents an event or stops presenting it; true once that is kept on this device. */
  show(id: string, on: boolean): Promise<boolean>;
  /** The view is open: read now. What it returns is called when the view closes. */
  open(): () => void;
  watch(listener: () => void): () => void;
}

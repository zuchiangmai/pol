// What 花园's two sides share (packages/ui/README.md): the object layer
// (index.ts, site.ts) hands the page this model, and the interface plugin
// (client/) draws it. Types only; neither side imports the other's code.
//
// The model's sources: the person's draft, kept on this device until they
// publish (a page editor in the manner of Notion: a tree of pages, each a list
// of blocks); what they and others published, read from the records on this
// device; and which parts of the guided tour this device has not shown yet.
// Its actions change the draft, publish it, take it down, show a version
// again, take a name in the city, keep a file, ask the city's link service
// for a link's card, and open someone's site by their name for the visitor's
// page at /@name.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 花园's model, provided by the door for the app (packages/device views.ts show). */
    "model.garden": GardenModel;
  }
}

// ---- the draft: V0.2's page tree, kept on this device until it is signed ----

/** A run of text with one style (V0.2 lib/garden.js). Styles are written only when true. */
export interface Run {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly strike?: true;
  readonly code?: true;
  readonly href?: string;
}

/**
 * One block of a page. `type` is one of V0.2's kinds: paragraph, heading,
 * bulletListItem, numberedListItem, checkListItem, quote, toggle, codeBlock,
 * image, video, pageLink, divider, bookmark, table, stamps, cities,
 * channels, programs. Text blocks have `content`; the rest have `props`.
 * An image in a draft has `src` (a data: URL on this device); once published
 * it has `media`, the CID the file service gave for it.
 */
export interface Block {
  readonly id: string;
  readonly type: string;
  readonly indent?: number;
  readonly content?: readonly Run[];
  readonly props?: Readonly<Record<string, unknown>>;
}

export interface Page {
  readonly title: string;
  readonly blocks: readonly Block[];
}

/** A picture by where it is: on this device (`src`) or kept by the file service (`media`). */
export interface Picture {
  readonly src?: string;
  readonly media?: string;
  readonly w: number;
  readonly h: number;
}

/** How a site looks: one of five themes, three colours, a heading font, a cover on the home page. */
export interface SiteStyle {
  readonly theme?: string;
  readonly accent?: string;
  readonly colors?: { readonly bg?: string; readonly ink?: string; readonly accent?: string };
  readonly font?: string;
  readonly cover?: Picture;
}

/** A drawn avatar (a DiceBear style and seed) or a picture of the person's own. */
export type Avatar =
  | { readonly style: string; readonly seed: string }
  | { readonly file: { readonly hash: string; readonly mime: string; readonly size: number } };

/** An external link on a person's card. */
export interface CardLink {
  readonly label: string;
  readonly url: string;
}

/** The person's card as drafted: avatar and links are drafted here; what else V0.2's card had stays as the card record has it. */
export interface CardDraft {
  readonly avatar?: Avatar;
  readonly links?: readonly CardLink[];
  readonly direction?: string;
  readonly blocks?: readonly unknown[];
  readonly show?: number | readonly number[];
}

export interface Profile {
  readonly name: string;
  readonly bio: string;
}

/** The words a new site starts with: the heading of what the person is doing now, and the title of its second page. */
export interface TemplateWords {
  readonly doing: string;
  readonly about: string;
}

/** V0.2's draft v2 (lib/draft-core.ts). Kept with ctx.data on this device only; publishing signs it. */
export interface Draft {
  readonly v: 2;
  readonly root: string;
  readonly pages: Readonly<Record<string, Page>>;
  readonly style: SiteStyle;
  /** How many times it was changed. */
  readonly rev: number;
  /** `rev` when it was last published; null: never. */
  readonly pubRev: number | null;
  /** The published version (`Published.id`) this draft goes on from. */
  readonly based: string | null;
  readonly profile: Profile;
  readonly card: CardDraft;
  readonly meta: {
    readonly ghost?: true;
    readonly converted?: true;
    readonly base: { readonly tree?: string; readonly card?: string; readonly profile?: string };
  };
}

/** Where the caret was, as the page reports it (setHere) and is given back on undo. */
export type Where = unknown;

// ---- what is published ----

export interface Proofs {
  readonly stamps: readonly {
    readonly id: string;
    readonly title: string;
    readonly start: number;
    readonly tz?: string;
    readonly host: string;
    readonly hostName: string;
  }[];
  readonly cities: readonly { readonly id: string; readonly name: string }[];
  readonly channels: readonly { readonly id: string; readonly title: string }[];
  readonly programs: readonly {
    readonly id: string;
    readonly title: string;
    readonly city: string;
    readonly from: number;
    readonly to: number;
  }[];
}

/** A file a published version lists. */
export interface FileRef {
  readonly hash: string;
  readonly mime: string;
  readonly size: number;
}

/** One published version of a site, as V0.2's lib/garden.js siteOf gave it. */
export interface Published {
  /** The version: the CID of its site/index record. */
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly plot: "";
  readonly prev: string;
  readonly off?: false;
  readonly root: string;
  readonly pages: Readonly<Record<string, Page>>;
  readonly style: SiteStyle;
  readonly cites: readonly string[];
  readonly files: Readonly<Record<string, FileRef>>;
  /** The name on its owner's card. */
  readonly name: string;
  readonly proofs: Proofs;
  readonly versions: number;
  readonly forks: number;
  /** Written on this device and not yet kept by the city's host. */
  readonly pending: boolean;
}

/** A version taken down: only its owner still sees what it was. */
export interface Unpublished {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly off: true;
  readonly pending: boolean;
}

/** A version as the history sheet lists it. */
export interface Version {
  readonly id: string;
  readonly at: number;
  readonly kind: "garden" | "static";
  readonly off: boolean;
  readonly title: string;
}

/** A person's space quota on the city's host. */
export interface SpaceInfo {
  readonly used: number;
  readonly quota: number;
  readonly resident: boolean;
}

/** One published personal webpage hanging in the Garden exhibition hall. */
export interface Exhibit {
  readonly owner: string;
  readonly handle: string;
  readonly name: string;
  readonly bio: string;
  readonly avatar?: Avatar;
  readonly kind: "garden" | "static";
  readonly at: number;
  /** The live published page tree when kind === "garden". */
  readonly site: Published | null;
  /** Sandboxed static webpage entry URL when kind === "static". */
  readonly uploadSrc?: string;
  readonly resident: boolean;
}

/** A site/index record as V0.2's views know a version (`site/tree`): enough to tell which form is shown and to show it again. */
export interface Tree {
  readonly id: string;
  readonly at: number;
  readonly body: { readonly kind: "garden" | "static"; readonly off?: boolean; readonly files?: Readonly<Record<string, FileRef>> };
}

/** Which form is shown to visitors, and, taken down, the version shown before. */
export interface Shown {
  readonly kind: "" | "garden" | "static";
  readonly off: boolean;
  readonly hidden: Tree | null;
}

/** Someone's garden as the person's page reads it. */
export interface GardenView {
  readonly status: "loading" | "ok";
  readonly owner: string;
  readonly site: Published | Unpublished | null;
  readonly card: {
    readonly id: string;
    readonly body: { readonly name: string; readonly bio: string; readonly links?: readonly CardLink[]; readonly avatar?: Avatar };
  } | null;
  readonly profile: { readonly name?: string; readonly bio?: string };
  /** Plots (sites) under the person and the kind of each; "" is the garden itself. */
  readonly plots: ReadonlyMap<string, "garden" | "static">;
  readonly hidden?: Tree | null;
}

/** Who a name in /@name is. */
export interface Named {
  readonly kind: "person" | "offline" | "";
  readonly id: string;
}

/** What publishing came to (V0.2 publish.ts). */
export interface PublishResult {
  readonly status: "done" | "partial" | "refused";
  readonly reason?: string;
}

/** The site at /@name, as a visitor's page opens it. */
export interface Opened {
  /** Who holds the name; undefined when no one does. */
  readonly owner: string | undefined;
  readonly site: Published | Unpublished | null;
  /** An uploaded site (V0.2's 上传网页): where the city's host serves its files, and the name on its owner's card. */
  readonly upload?: { readonly src: string; readonly name: string };
}

/** A file of an uploaded site: its path in the site, its bytes, its type. */
export interface SiteFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly type: string;
}

/** The parts of the guided tour: one for the editor, one for the uploaded page. */
export type GuideMode = "editor" | "upload";

/** What the person and the city's garden are now, as the app last read them from this device. A part that did not change keeps its reference. */
export interface Garden {
  /** The person on this device (a DID); empty with no identity unlocked. */
  readonly me: string;
  /** What the person's site is called in addresses when they have no name: their DID. */
  readonly short: string;
  /** Whether the person's records have been read once. */
  readonly read: boolean;
  /** The person's name in the city (/@name); "" with none. A person publishes only with one: it is the site's address. */
  readonly handle: string;
  /** Whether the person may publish here: residents and visitors with a claimed @name may both publish. */
  readonly hosted: boolean;
  /** The person's host storage quota and usage, when known. */
  readonly space: SpaceInfo | null;
  /** Publishing is under way. */
  readonly busy: boolean;
  readonly shown: Shown;
  /** The last version published from the editor, not taken down. */
  readonly pub: Published | null;
  /** The newest version the person signed. */
  readonly mine: Published | Unpublished | null;
  /** Every version, newest first. */
  readonly versions: readonly Version[];
  /** The uploaded sites the person published, newest first, and the newest. */
  readonly uploads: readonly Tree[];
  readonly lastUpload: Tree | null;
  /** Whether publishing would sign a new card. */
  readonly cardChanged: boolean;
  /** The versions signed (every one: pol delivers what was written here by itself; one not delivered says so, Published.pending). */
  readonly sent: ReadonlySet<string>;
  /** What the proof blocks show for the person. */
  readonly proofs: Proofs;
  /** Each person whose garden was read, the person on this device among them. */
  readonly people: ReadonlyMap<string, GardenView>;
  /** Every active published webpage in the city (residents and visitors alike), newest first, for the exhibition hall. */
  readonly exhibits: readonly Exhibit[];
  /** The media type of each file known, by CID. */
  readonly types: ReadonlyMap<string, string>;
  /** Bookmark blocks whose card is being asked for. */
  readonly looking: ReadonlySet<string>;
  /** Whether a link's card can be asked for: a resident, in a city that runs the link service. */
  readonly canLook: boolean;
  /** This device's settings (folded blocks, opened pages, hints closed, the AI tool picked). */
  readonly pref: Readonly<Record<string, unknown>>;
}

export interface GardenModel {
  readonly sources: {
    readonly draft: Source<Draft>;
    readonly garden: Source<Garden>;
    /** The parts of the tour still to be shown on this device, space-separated ("editor upload"). */
    readonly guide: Source<string>;
  };
  /** Changes the draft at once; changes with the same `key` within a second are one step of undo. */
  change(fn: (draft: Draft) => Draft, key?: string): Promise<void>;
  /** Where the caret is, asked at each step of undo, and given back when that step is undone. */
  setHere(where: (() => Where) | null): Promise<void>;
  undo(onWhere?: (where: Where) => void): Promise<boolean>;
  redo(onWhere?: (where: Where) => void): Promise<boolean>;
  /** Puts another draft in (imported), on top of the one published; undo brings this one back. Refuses what is not a draft. */
  swapIn(next: unknown): Promise<void>;
  /** Back to the last version published, or to a new site's template. */
  clearDraft(): Promise<void>;
  /** Puts a version's content into the draft; publishing it makes it the newest. */
  useVersion(id: string): Promise<boolean>;
  /** Another device published, and this one changed the draft too: take that version; this one's changes stay in undo. */
  takeTheirs(): Promise<void>;
  /** The words a new site's template starts with, in the person's language; a draft untouched since it was made from the template is made again with them. */
  templateWords(words: TemplateWords): Promise<void>;
  setPref(key: string, value: unknown): Promise<void>;
  startGuide(): Promise<void>;
  finishGuide(mode: GuideMode): Promise<void>;

  /** Reads again what is published, from this device. */
  load(): Promise<void>;
  /** Signs the draft: its pages, the site's index and, when it changed, the card. Throws in source words. */
  publish(): Promise<PublishResult>;
  /** pol delivers what waits by itself: reads again and says whether every version is kept. */
  send(): Promise<boolean>;
  /** Takes the site down: a version that says off, and its pages removed. */
  unpublish(plot?: string): Promise<boolean>;
  /** Shows again a version taken down. */
  reshow(id: string): Promise<void>;
  showForm(kind: "garden" | "static"): Promise<void>;
  /** Takes a name in the city (garden/name, first come first served); the city's host has to say yes, so it needs the network. */
  takeName(name: string): Promise<void>;
  /** Who holds a name: the person, someone, no one, or the city's host could not be asked. */
  resolve(name: string): Promise<Named>;

  /** Keeps a file's bytes on this device at once and returns the name a page refers to it by (a CID). */
  keep(bytes: Uint8Array, type: string): Promise<string>;
  /** A bookmark's title, summary and site name from the link service. No picture: nothing fetches it for the person. */
  fillCard(id: string, url: string, again?: boolean): Promise<void>;
  /** A picture taken from a link: refused (the link service names a picture, nothing fetches its bytes). */
  imageFrom(url: string): Promise<{ readonly src: string; readonly w: number; readonly h: number }>;
  /** Publishes a folder of files (or a single HTML) as an uploaded static site at /@name. */
  uploadSite(files: readonly SiteFile[], plot?: string): Promise<void>;

  /** The site at /@name (or a specific historical version), read from this device once the host or local records name its holder. */
  open(name: string, versionId?: string): Promise<Opened>;
}

// What 园地 hands to its view (ctx.views.show("garden", api)). The view came
// with pol and is V0.2's (packages/ui/src/views/garden/): a page editor in the
// manner of Notion, the person's site as a visitor reads it, and the sheets
// that publish, share, export and import. This is what it reads and does, in
// the shape V0.2's app handed its view (sibian-os src/apps/garden/index.js,
// `api`). Readers answer at once, from memory; actions are async; `subscribe`
// says when the answers changed.
//
// What V0.2 drew in sheets (os.sheet), what touches the page (files picked,
// pictures shrunk, the clipboard, an iframe) is the view's own and is added to
// this object on the view's side (packages/ui/src/views/garden/flows.js).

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

/** The person's card as drafted (V0.2 lib/card-core.ts CardDraft). */
export interface CardDraft {
  readonly avatar?: Avatar;
  readonly direction?: string;
  readonly blocks?: readonly unknown[];
  readonly show?: number | readonly number[];
}

/** A drawn avatar (a DiceBear style and seed) or a picture of the person's own. */
export type Avatar =
  | { readonly style: string; readonly seed: string }
  | { readonly file: { readonly hash: string; readonly mime: string; readonly size: number } };

export interface Profile {
  readonly name: string;
  readonly bio: string;
}

/** A name as the city's host takes it (garden/name; the site's address /@name): 2 to 32 of a-z, 0-9 and "-", not at either end. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])$/;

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

/** Where the caret was, as the view reports it (setHere) and is given back on undo. */
export type Where = unknown;

// ---- what is published ----

export interface Proofs {
  readonly stamps: readonly {
    readonly id: string;
    readonly title: string;
    readonly start: number;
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
  /** Pictures of this version already at hand, by media. */
  readonly media: ReadonlyMap<string, string>;
  readonly files: Readonly<Record<string, FileRef>>;
  /** The name on its owner's card. */
  readonly name: string;
  readonly proofs: Proofs;
  readonly versions: number;
  readonly forks: number;
  /** pol's own: written on this device and not yet kept by the city's host. */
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
  readonly kind: "garden";
  readonly off: boolean;
  readonly title: string;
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

export interface GardenView {
  readonly status: "loading" | "ok" | "offline";
  readonly owner: string;
  readonly site: Published | Unpublished | null;
  readonly card: { readonly id: string; readonly body: { readonly name: string; readonly bio: string; readonly avatar?: Avatar } } | null;
  readonly profile: { readonly name?: string; readonly bio?: string };
  /** Plots (sites) under the person and the kind of each; "" is the garden itself. */
  readonly plots: ReadonlyMap<string, "garden" | "static">;
  readonly hidden?: Tree | null;
}

/** Who a name in /@name is. */
export interface Named {
  readonly kind: "person" | "city" | "offline" | "";
  readonly id: string;
}

/** What publishing came to (V0.2 publish.ts). */
export interface PublishResult {
  readonly status: "done" | "partial" | "refused";
  readonly reason?: string;
}

/** The draft's copy on the city's host, across devices (V0.2). pol keeps drafts on the device: always "". */
export interface SyncState {
  readonly state: "" | "saving" | "saved" | "failed" | "conflict";
  readonly why: string;
  readonly theirs: null;
}

/** A garden a coordinator prepared for someone who had not arrived yet (V0.2 lib/prepared-garden.ts). */
export interface PreparedEdition {
  readonly owner: string;
  readonly revision: number;
  readonly html: string;
}

/** The guided tour: which modes ("editor", "upload") are still to be shown, space-separated. */
export interface Guide {
  subscribe(listener: () => void): () => void;
  get(): string;
  start(): void;
  finish(mode: "editor" | "upload"): Promise<void>;
}

export interface GardenApi {
  /** The person on this device (a DID); empty with no identity unlocked. */
  readonly me: string;
  /** What the person's site is called in addresses when they have no name: their DID. */
  readonly short: string;
  /** Settings of this device (folded blocks, opened pages, hints closed). Read as it is; changed with setPref. */
  readonly pref: Record<string, unknown>;
  setPref(key: string, value: unknown): Promise<void>;
  readonly guide: Guide;
  subscribe(listener: () => void): () => void;

  // the draft
  draft(): Draft;
  /** Changes the draft; changes with the same `key` within a second are one step of undo. */
  change(fn: (draft: Draft) => Draft, key?: string): void;
  setHere(where: (() => Where) | null): void;
  undo(onWhere?: (where: Where) => void): boolean;
  redo(onWhere?: (where: Where) => void): boolean;
  /** Puts another draft in (imported, or a version taken back), on top of the one published; undo brings this one back. */
  swapIn(next: Draft): void;
  /** Back to the last version published, or to a new site's template. */
  clearDraft(): Promise<void>;
  profile(): Profile;
  setProfile(profile: Profile): void;
  card(): CardDraft;
  setCard(card: CardDraft): void;
  /** Whether publishing would sign a new card. */
  cardChanged(): boolean;

  // what is published
  mySite(version?: string): Published | Unpublished | null;
  /** The last version published from the editor (not taken down). */
  gardenPub(): Published | null;
  shown(): Shown;
  versions(): Version[];
  /** Puts a version's content into the draft; publishing it makes it the newest. */
  useVersion(id: string): boolean;
  gardenOf(key: string): GardenView;
  load(key: string, force?: boolean): void;
  /**
   * The versions signed. V0.2 left out those its server had not taken and said 发布失败; pol delivers what was
   * written here by itself, so every version is in, and one not delivered yet says so (`Published.pending`).
   */
  sentHere(): ReadonlySet<string>;
  proofPreview(): Proofs;
  /** Whether the person's records have been read once. */
  checked(): boolean;
  publicationReady(): boolean;
  editorHome(): string;
  /** The person's name in the city (/@name); "" with none. A person publishes only with one: it is the site's address. */
  handle(): string;
  /** Takes a name in the city (garden/name, first come first served); the city's host has to say yes, so it needs the network. */
  takeName(name: string): Promise<void>;
  /**
   * The words a new site's template starts with, in the person's language (the view has the language packs; the
   * logic has only the source words). A draft not changed since it was made from the template is made again with them.
   */
  templateWords(words: TemplateWords): void;
  known(name: string): Named | null;
  resolve(name: string): Promise<Named>;
  /** Whether the page can reach the city. pol says so on each record instead: always true. */
  online(): boolean;
  busy(): boolean;
  /** Whether the person may publish here: a resident of the city. */
  hosted(): boolean;
  /** Signs the draft: its pages, the site's index and, when it changed, the card. Throws in the person's words. */
  publish(): Promise<PublishResult>;
  /** pol delivers what waits by itself: reads again and says whether every version is kept. */
  send(): Promise<boolean>;
  resume(): Promise<void>;
  unfinished(): boolean;
  takeTheirs(): void;
  /** Takes the site down: a version that says off, and its pages removed. */
  unpublish(plot?: string): Promise<boolean>;
  /** Shows again a version taken down. */
  reshow(id: string): Promise<void>;
  showForm(kind: "garden" | "static"): Promise<void>;

  // files: through the device's file service (market/garden/src/files.ts)
  /** Keeps a file's bytes on this device at once and returns the name a page refers to it by (a CID). */
  keep(bytes: Uint8Array, type: string): Promise<string>;
  /** A picture by its media name, read for the editor as a data: URL; "" while it is being read or cannot be had. */
  media(hash: string): string;
  want(hash: string): void;
  /** Anyone's file, by its CID: the same as `media`. */
  fileUrl(owner: string, hash: string): string;

  // a link's card: the city's link service, which a city may not run (canLook is false then)
  canLook(): boolean;
  looking(id: string): boolean;
  /** A bookmark's title, summary and site name from the link service. No picture: nothing fetches it for the person. */
  fillCard(id: string, url: string, again?: boolean): Promise<void>;

  // things V0.2's server did that pol's city does not do yet: each says so
  /** A picture taken from a link: throws (the link service names a picture, nothing fetches its bytes). */
  imageFrom(url: string): Promise<{ src: string; w: number; h: number }>;
  syncState(): SyncState;
  syncOn(): boolean;
  syncNow(): Promise<void>;
  keepTheirs(): Promise<void>;
  keepMine(): Promise<void>;
  prepared(): null;
  preparedReady(): boolean;
  preparedError(): string;
  preparedPublic(): boolean;
  preparedShown(): Shown;
  loadPrepared(): Promise<void>;
  publishPrepared(edition: PreparedEdition): Promise<void>;
  editPrepared(edition: PreparedEdition): Promise<void>;
  hidePrepared(): Promise<void>;
  uploadVersions(): Tree[];
  lastUpload(): Tree | null;
  /**
   * Publishes a folder of files as the site (V0.2's 上传网页), or, with `plot`, as another site under the person's
   * name (/@name/plot). Throws: the city's host serves a file only by its CID, not a site's pages at their paths.
   */
  uploadSite(files: readonly { readonly path: string; readonly bytes: Uint8Array; readonly type: string }[], plot?: string): Promise<void>;
}

/**
 * What a visitor's page reads to draw someone's published site (packages/ui/src/views/garden/read/), shown by 园地 as
 * "garden.read". A picture or a video of the site is shown by its CID with os.file, its type from `Published.files`.
 */
export interface GardenReader {
  /** The site at /@name: who holds the name and what they published. Rejects when the city's host cannot be asked who holds it. */
  open(name: string): Promise<{
    readonly owner: string | undefined;
    readonly site: Published | Unpublished | null;
    readonly error?: string;
    /** An uploaded site (V0.2's 上传网页): where the city's host serves its files, and the name on its owner's card. */
    readonly upload?: { readonly src: string; readonly name: string };
  }>;
}

/**
 * What the view adds to the app's api before V0.2's view gets it: the sheets,
 * the files picked and pictures shrunk, the clipboard, moving about
 * (packages/ui/src/views/garden/flows.js). Their arguments are the page's.
 */
export interface GardenFlows {
  city(): unknown;
  hostCity(): unknown;
  go(path: string): void;
  toast(text: string, bad?: boolean): void;
  visit(id: string): void;
  share(): Promise<void>;
  more(pageId?: string | null, form?: "garden" | "static"): Promise<void>;
  confirmPublish(): Promise<void>;
  historyPrepared(): void;
  editNative(active?: () => boolean): Promise<void>;
  askVideo(): Promise<string | { readonly file: File } | null>;
  askLink(was?: string): Promise<string | null>;
  askBookmark(): Promise<string | null>;
  askDrop(title: string, below: number): Promise<boolean>;
  uploadRoot(): void;
  mountUpload(box: HTMLElement, onSelect: (selected: boolean | "published") => void, last: Tree | null): () => void;
  staticPreview(files: Readonly<Record<string, FileRef>>): Promise<{ readonly document: string; close(): void }>;
  shrink(file: File): Promise<{ readonly src: string; readonly w: number; readonly h: number }>;
  keepFile(file: File): Promise<string>;
  keepOriginal(file: File, shown: { readonly src: string }): Promise<string | null>;
  avatarFrom(file: File): Promise<Avatar>;
}

/** The api V0.2's view is given. */
export type GardenViewApi = GardenApi & GardenFlows;

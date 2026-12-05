import type { ArchiveMaterialItem, ContactKind, MaterialChannel, Source, TapeQuote } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.garden": GardenModel;
  }
}

declare module "../../../packages/ui/node_modules/@deepseek-ai/dsh-client-ui-slots/lib/types/index.js" {
  interface SlotMap {
    "garden.card": { kind: "list"; scope: "root"; owner: { readonly did: string } };
    "who.page": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
    "who.hosted": { kind: "list"; scope: "root"; owner: WhoGardenOwner };
  }
}

interface WhoGardenOwner {
  readonly did: string;
  readonly handle: string;
  readonly seat?: string;
}

/** A run of text with one style (V0.2 lib/garden.js). Styles are written only when true. */
export interface Run {
  readonly text: string;
  readonly bold?: true;
  readonly italic?: true;
  readonly strike?: true;
  readonly code?: true;
  readonly href?: string;
}

/** One block of a page. */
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

interface Picture {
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

/** An external link or contact entry on a person's card. */
export interface CardLink {
  readonly label: string;
  readonly url: string;
  readonly kind?: ContactKind;
  readonly value?: string;
}

interface CardDraft {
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

/** Portrait-aware crop focal point percentages (`0..100`) for exhibition vitrine cards. */
export interface CoverFocal {
  readonly x: number;
  readonly y: number;
}

/** Lightweight static vitrine snapshot eliminating blank exhibition cards before iframe hydration. */
export interface CoverSnap {
  readonly bg: string;
  readonly ink: string;
  readonly accent?: string;
  readonly kicker?: string;
  readonly headline: string;
  readonly subline?: string;
  readonly coverCid?: string;
}

/** One long-form article authored in the Garden Studio and baked into static `/<slug>/index.html`. */
export interface StudioArticle {
  readonly id: string;
  readonly slug: string;
  readonly date: string;
  readonly title: string;
  readonly summary: string;
  readonly html: string;
  readonly enabled: boolean;
  readonly pinned?: boolean;
}

/** One curation entry (from Archive channels or picked materials) baked into the static site. */
export interface StudioCurationItem {
  readonly ref: string;
  readonly title: string;
  readonly url?: string;
  readonly excerpt?: string;
  readonly cid?: string;
  readonly mime?: string;
}

/** Personal curation collection managed in Garden Studio and baked into static `/index.html`. */
export interface StudioCuration {
  readonly id: string;
  readonly title: string;
  readonly note: string;
  readonly enabled: boolean;
  readonly pinned?: boolean;
  readonly channelRef?: string;
  readonly items: readonly StudioCurationItem[];
}

/** Per-event display override and toggle state for hosted city events in the static site. */
export interface StudioEventOverride {
  readonly enabled: boolean;
  readonly title?: string;
  readonly place?: string;
  readonly date?: string;
  readonly note?: string;
}

/** A conversation message in the AI Garden Studio left stream. */
export interface StudioTurn {
  readonly id: string;
  readonly role: "user" | "ai";
  readonly text: string;
  readonly at: number;
  readonly canUndo?: boolean;
}

/** Profile text headings rendered and inline-edited on the static personal site. */
export interface StudioProfile {
  readonly name: string;
  readonly kicker: string;
  readonly tagline: string;
  readonly secArticlesTitle: string;
  readonly secCurationsTitle: string;
  readonly secEventsTitle: string;
  readonly avatarPath?: string;
  readonly avatarCid?: string;
  readonly avatarMime?: string;
  readonly avatarSize?: number;
}

/** Device-local AI static studio state persisted in `ctx.data` (`garden/studio`). */
export interface StudioDraft {
  readonly v: 1;
  readonly styleId: string;
  readonly styleLabel: string;
  readonly styleDna: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly homeTemplate: string;
  readonly postTemplate: string;
  readonly externalHtml?: string;
  readonly profile: StudioProfile;
  readonly links?: readonly CardLink[];
  readonly textOverrides: Readonly<Record<string, string>>;
  readonly articles: readonly StudioArticle[];
  readonly curations: readonly StudioCuration[];
  readonly eventOverrides: Readonly<Record<string, StudioEventOverride>>;
  readonly turns: readonly StudioTurn[];
  readonly mediaFiles: Readonly<Record<string, FileRef>>;
  readonly coverFocal: CoverFocal;
  readonly coverCid?: string;
  readonly rev: number;
  readonly pubRev: number | null;
}

/** Folded city event where the current user is creator or co-host, ready to toggle into the static site. */
export interface HostedEventItem {
  readonly id: string;
  readonly title: string;
  readonly date: string;
  readonly startMs: number;
  readonly place: string;
  readonly note: string;
  readonly enabled: boolean;
}

/** Input payload for AI bespoke static site generation. */
export interface StudioGenerateInput {
  readonly prompt: string;
  readonly inspireDna?: string;
  readonly inspireAuthor?: string;
  readonly materialsText?: string;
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
  readonly featured?: boolean;
  readonly coverFocal?: CoverFocal;
  readonly coverSnap?: CoverSnap;
  readonly styleDna?: string;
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
  /** What the city hosts of the published site: when it was published, its pages, and its files and their bytes. */
  readonly hosted?: HostedSite;
}

/** The figures of a published site, as its index says. */
export interface HostedSite {
  readonly at: number;
  readonly pages: number;
  readonly files: number;
  readonly bytes: number;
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

/** What the person and the city's garden are now, as the app last read them from this device. */
export interface Garden {
  readonly me: string;
  readonly short: string;
  readonly read: boolean;
  readonly handle: string;
  readonly hosted: boolean;
  readonly space: SpaceInfo | null;
  readonly busy: boolean;
  readonly aiBusy: boolean;
  readonly aiAvailable: boolean;
  readonly canFeature: boolean;
  readonly featuredHandles: readonly string[];
  readonly hostedEvents: readonly HostedEventItem[];
  readonly archiveMaterials: readonly ArchiveMaterialItem[];
  readonly privateMaterials: readonly ArchiveMaterialItem[];
  readonly materialChannels: readonly MaterialChannel[];
  readonly studioCanUndo: boolean;
  readonly studioCanRedo: boolean;
  readonly studioMediaUrls: Readonly<Record<string, string>>;
  readonly shown: Shown;
  readonly pub: Published | null;
  readonly mine: Published | Unpublished | null;
  readonly versions: readonly Version[];
  readonly uploads: readonly Tree[];
  readonly lastUpload: Tree | null;
  readonly cardChanged: boolean;
  readonly sent: ReadonlySet<string>;
  readonly proofs: Proofs;
  readonly people: ReadonlyMap<string, GardenView>;
  readonly exhibits: readonly Exhibit[];
  readonly types: ReadonlyMap<string, string>;
  readonly looking: ReadonlySet<string>;
  readonly canLook: boolean;
  readonly pref: Readonly<Record<string, unknown>>;
}

export interface GardenModel {
  readonly sources: {
    readonly draft: Source<Draft>;
    readonly studio: Source<StudioDraft>;
    readonly garden: Source<Garden>;
    readonly guide: Source<string>;
  };
  change(fn: (draft: Draft) => Draft, key?: string): Promise<void>;
  setHere(where: (() => Where) | null): Promise<void>;
  undo(onWhere?: (where: Where) => void): Promise<boolean>;
  redo(onWhere?: (where: Where) => void): Promise<boolean>;
  swapIn(next: unknown): Promise<void>;
  clearDraft(): Promise<void>;
  useVersion(id: string): Promise<boolean>;
  takeTheirs(): Promise<void>;
  templateWords(words: TemplateWords): Promise<void>;
  setPref(key: string, value: unknown): Promise<void>;
  startGuide(): Promise<void>;
  finishGuide(mode: GuideMode): Promise<void>;

  /** Activates city event and archive material projections when entering the AI Garden Studio. */
  openStudio(): Promise<void>;
  /** Updates the AI static studio state at once with undo grouping by `key`. */
  changeStudio(fn: (studio: StudioDraft) => StudioDraft, key?: string): Promise<void>;
  /** Undoes the last AI static studio turn or text edit. */
  studioUndo(): Promise<boolean>;
  /** Redoes a previously undone AI static studio turn or text edit. */
  studioRedo(): Promise<boolean>;
  /** Generates or updates the bespoke static site templates via `svc.ai` (or foundational local fallback when requested). */
  generateStudioSite(input: StudioGenerateInput): Promise<void>;
  /** Bakes the current AI static studio state into pure static `/index.html` and `/<slug>/index.html` files and publishes them. */
  publishStudioSite(): Promise<PublishResult>;
  /** Imports external `.html` / `.zip` static files into the AI static studio for preview, inline text editing, and publishing. */
  importStudioFiles(files: readonly SiteFile[]): Promise<void>;
  /** Updates the city's featured garden handles (`garden/featured`, office holders only). */
  setFeatured(handles: readonly string[]): Promise<void>;
  /** Stores an avatar or inline article image locally for static studio preview and `/media/*` baking. */
  keepStudioMedia(bytes: Uint8Array, mime: string): Promise<{ readonly path: string; readonly cid: string; readonly size: number }>;
  /** Loads timestamped quotes for an Archive audio material item. */
  loadTapeQuotes(itemId: string): Promise<readonly TapeQuote[]>;

  load(): Promise<void>;
  publish(): Promise<PublishResult>;
  send(): Promise<boolean>;
  unpublish(plot?: string): Promise<boolean>;
  reshow(id: string): Promise<void>;
  showForm(kind: "garden" | "static"): Promise<void>;
  takeName(name: string): Promise<void>;
  resolve(name: string): Promise<Named>;

  keep(bytes: Uint8Array, type: string): Promise<string>;
  fillCard(id: string, url: string, again?: boolean): Promise<void>;
  imageFrom(url: string): Promise<{ readonly src: string; readonly w: number; readonly h: number }>;
  uploadSite(files: readonly SiteFile[], plot?: string): Promise<void>;
  /** Publishes a static site to an open reserved visa's garden (`seat`: the visa's invitation CID); its issuer, or a coordinator when the host lets coordinators. */
  seatSite(seat: string, files: readonly SiteFile[]): Promise<void>;
  /** Names the card of an open reserved visa's garden; its issuer, or a coordinator when the host lets coordinators. */
  seatCard(seat: string, name: string): Promise<void>;

  open(name: string, versionId?: string): Promise<Opened>;
}

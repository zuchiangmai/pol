import type { Growth, Reach, Source } from "@pol/app-kit";
import type { FileState } from "@pol/contract/files";
import type { Words } from "@pol/contract/refusal";
import type { PodTableInfo } from "@pol/contract/table";

export type { PodTableInfo };

declare module "cordis" {
  interface Context {
    "model.vault": VaultModel;
  }
}

export const VAULT_HOME = "/settings/vault";

/** Summary of device-only encrypted storage (`ctx.data`, across `personal`, `health`, etc.). */
export interface VaultDeviceRing {
  readonly spaces: readonly VaultSpaceSummary[];
  readonly totalTypes: number;
  readonly totalItems: number;
  readonly totalBytes: number;
}

export interface VaultSpaceSummary {
  readonly space: string;
  readonly types: number;
  readonly items: number;
  readonly bytes: number;
}

/** Summary of one self-sealed `me/box` slot decrypted locally for the owner. */
export interface VaultSealedSlot {
  readonly name: string;
  readonly label: string;
  readonly key: string;
  readonly versions: number;
  readonly cipherBytes: number;
  readonly paddedKiB: number;
  readonly preview: string;
  readonly refused: string | undefined;
}

export interface VaultSelfRing {
  readonly slots: readonly VaultSealedSlot[];
  readonly records: number;
  readonly cipherBytes: number;
}

export interface VaultPublicRing {
  readonly mine: number;
  readonly v02Mine: number;
  readonly others: number;
  readonly activePaths: number;
  readonly historyVersions: number;
  readonly removals: number;
  readonly bytes: number;
}

export interface VaultSample {
  readonly id: string;
  readonly key: string;
  readonly title: string;
  readonly at: number;
  readonly to: string | undefined;
  readonly pending: boolean;
  readonly refused: string | undefined;
  readonly removal: boolean;
  readonly v02: boolean;
  readonly blobCount: number;
}

/** One domain/type of data held on this device (record type or `ctx.data` local type). */
export interface VaultDomain {
  readonly id: string;
  readonly type: string;
  readonly word: string;
  readonly reach: Reach;
  readonly growth: Growth;
  /** Present for `reach === "device"`. */
  readonly space?: string;
  /** Active items/paths belonging to the person (or device space). */
  readonly count: number;
  /** Total signed versions (for records) or item count (for device data). */
  readonly versions: number;
  readonly blobs: number;
  readonly bytes: number;
  readonly latestAt?: number;
  /** Currently installed app that owns or writes this type, if any. */
  readonly appTitle?: string;
  readonly appName?: string;
  /** True when no enabled app on this device currently owns or writes this type: data outlives apps. */
  readonly orphaned: boolean;
  readonly samples: readonly VaultSample[];
}

export type VaultGroupIcon = "user" | "doc" | "cal" | "mic" | "heart" | "key" | "archive" | "layers";

/** Human-level category shown in the Vault sidebar (grouped by owning app, local space, or `me/box`). */
export interface VaultGroup {
  readonly id: string;
  readonly name: string;
  readonly icon: VaultGroupIcon;
  readonly count: number;
  readonly bytes: number;
  /** Exception-only tag: "" for normal active categories. */
  readonly badge: "" | "uninstalled" | "device" | "encrypted";
}

/** Unified browseable item across signed records, decrypted `me/box` slots, and `ctx.data` local items. */
export interface VaultEntryItem {
  readonly id: string;
  readonly groupId: string;
  readonly cityDid: string;
  readonly title: string;
  readonly sub: string;
  readonly at: number;
  readonly bytes: number;
  readonly pending: boolean;
  /** Exception-only badge: "" for normal current-city public entries. */
  readonly badge: "" | "device" | "encrypted" | "foreign";
  readonly foreignCityName?: string;
}

/** Decoded readable detail for any `VaultEntryItem` when opened in the reader sheet. */
export interface VaultEntryDetail {
  readonly id: string;
  readonly ref: string;
  readonly title: string;
  readonly at: number;
  readonly bytes: number;
  readonly rows: readonly { readonly label: string; readonly value: string }[];
  readonly json: string;
}

export interface VaultMediaItem {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly local: boolean;
  readonly state: FileState;
  readonly recordId: string;
  readonly recordType: string;
  readonly word: string;
  readonly at: number;
  readonly entryId?: string;
  readonly encrypted?: boolean;
}

export interface VaultMediaSummary {
  readonly totalReferenced: number;
  readonly cachedCount: number;
  readonly missingCount: number;
  readonly cachedBytes: number;
  readonly pendingUpload: number;
  readonly items: readonly VaultMediaItem[];
}

export interface VaultCityMirror {
  readonly did: string;
  readonly name: string;
  readonly host?: string;
  /** True for personal records with no `to` (e.g. `me/box`), portable across every city. */
  readonly personal: boolean;
  readonly shown: boolean;
  /** True when these records belong to another city and stay local-only on this host. */
  readonly localOnly: boolean;
  readonly count: number;
  /** Foreign-authored public records cached on this device for this city (`by !== me && to === did`). */
  readonly cachedOthers?: number;
  readonly pending: number;
  readonly refused: number;
}

export interface VaultHostSpace {
  readonly city: string;
  readonly host: string;
  readonly used: number;
  readonly quota: number;
}

export interface VaultMonthBucket {
  readonly month: string;
  readonly count: number;
}

export interface VaultSnapshot {
  readonly settled: boolean;
  /** Monotonic revision incremented whenever local records, files, or `ctx.data` change (drives live disk sync). */
  readonly revision: number;
  readonly me: string;
  readonly seals: boolean;
  readonly cityDid: string;
  readonly cityName: string;
  readonly hostOrigin: string;
  readonly hostSpace: VaultHostSpace | undefined;
  readonly rings: {
    readonly device: VaultDeviceRing;
    readonly self: VaultSelfRing;
    readonly public: VaultPublicRing;
  };
  readonly domains: readonly VaultDomain[];
  readonly groups: readonly VaultGroup[];
  readonly entries: readonly VaultEntryItem[];
  readonly knownRecordCids: readonly string[];
  readonly media: VaultMediaSummary;
  readonly cities: readonly VaultCityMirror[];
  readonly timeline: readonly VaultMonthBucket[];
  /** Active materialized tables and secondary range indexes currently managed by `ctx.pod`. */
  readonly tables: readonly PodTableInfo[];
}

export type VaultExportScope = "mine" | "all";

export interface VaultExportOptions {
  readonly scope?: VaultExportScope;
  readonly includeFiles?: boolean;
  readonly includeLocalData?: boolean;
  /** Optional passphrase for sealing `ctx.data`; when omitted or empty, uses the person's `self-key`. */
  readonly passphrase?: string;
}

export interface VaultImportOptions {
  /** Whether portable records (`by === me` and `to === undefined || to === currentCityDid`) should sync to the current city host. */
  readonly syncToCity?: boolean;
  /** Passphrase when importing an archive whose `ctx.data` spaces were passphrase-encrypted. */
  readonly passphrase?: string;
}

export interface VaultImportPreview {
  readonly totalItems: number;
  readonly syncCount: number;
  readonly localOnlyCount: number;
  readonly cityName: string;
  readonly needsPassphrase: boolean;
}

export interface VaultRefusal {
  readonly id: string;
  readonly why: string;
  /** The sentence `why` fills in, when it has values: what the person reads, in their language. */
  readonly words?: Words;
}

export interface VaultImportResult {
  readonly format: "car" | "records-json" | "disk";
  readonly recordsKept: number;
  readonly recordsHeld: number;
  readonly blobsKept: number;
  readonly blobsHeld: number;
  readonly localItemsRestored: number;
  /** Portable records queued for delivery to the current city host. */
  readonly syncedRecords: number;
  /** Records kept locally only (addressed to other cities or signed by other authors). */
  readonly localOnlyRecords: number;
  readonly needsPassphrase: boolean;
  readonly refused: readonly VaultRefusal[];
}

export interface VaultCheckResult {
  readonly passed: number;
  readonly unchecked: number;
  readonly failed: readonly { readonly id: string; readonly type: string; readonly why: string }[];
}

/** One file inside `<did_dir>/` (`did.json`, `<class>/<kind>/<key>.json`, `blobs/<cid>.<ext>`, `.zu/...`). */
export interface VaultMirrorFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  /** True for content-addressed files (`.zu/headers/*`, `.zu/bodies/*`, `blobs/*`) that never change once written. */
  readonly immutable?: boolean;
}

/** External blocks discovered inside `<did_dir>/.zu/` and `blobs/` during bidirectional disk sync. */
export interface VaultDiskInput {
  readonly exporterDid: string;
  readonly headers: readonly Uint8Array[];
  readonly bodies: ReadonlyMap<string, Uint8Array>;
  readonly blobs: readonly { readonly cid: string; readonly mime: string; readonly bytes: Uint8Array }[];
  readonly localSeals: readonly Uint8Array[];
}

export interface VaultModel {
  readonly sources: { readonly vault: Source<VaultSnapshot> };
  /** Reads the current city host's storage quota (`garden.mine()`). */
  readHostSpace(): Promise<void>;
  /** Pulls missing records from the current city host (`sync.want({ by: me })` + `sync.now()`). */
  recoverFromHost(): Promise<{ readonly before: number; readonly after: number }>;
  /** Pulls all missing media blobs referenced by the person's records onto this device. */
  pinMissingFiles(): Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  /** Exports a standard DASL `.car` v1 archive as byte chunks. */
  exportCar(options?: VaultExportOptions): Promise<readonly Uint8Array[]>;
  /** Exports a human-readable JSON bundle so data stays readable even without Pol. */
  exportReadable(scope?: VaultExportScope): Promise<string>;
  /** Builds the DID-rooted directory tree (`did.json`, `<class>/<kind>/<key>.json`, `blobs/*`, `.zu/*`) for disk mirroring. */
  buildMirrorFiles(options?: VaultExportOptions): Promise<readonly VaultMirrorFile[]>;
  /** Previews an archive before writing, calculating sync vs local-only counts for the current city. */
  previewArchive(bytes: Uint8Array): Promise<VaultImportPreview>;
  /** Verifies and imports a `.car` or `pol/records` JSON archive, applying the cross-city `to` rule. */
  importArchive(bytes: Uint8Array, options?: VaultImportOptions): Promise<VaultImportResult>;
  /** Verifies and imports incremental blocks discovered in `<did_dir>/.zu/` on local disk. */
  importDiskBlocks(input: VaultDiskInput): Promise<VaultImportResult>;
  /** Queues already-held portable records (`to === undefined` or `to === currentCityDid`) and their blobs to the current host. */
  syncPortableToCity(): Promise<{ readonly queuedRecords: number; readonly queuedFiles: number }>;
  /** Clears an orphaned `ctx.data` type in a given space at the owner's request. */
  clearLocalType(space: string, type: string): Promise<number>;
  /** Evicts foreign-authored public cache records (`by !== me && to === cityDid`) while preserving own originals. */
  clearCityCache(cityDid: string): Promise<number>;
  /** Returns decoded JSON (header + body, and decrypted box for own `me/box` records) for inspection. */
  inspectRecord(id: string): Promise<unknown>;
  /** Returns human-friendly key-value rows + formatted JSON for any entry (`rec:...`, `box:...`, `data:...`). */
  inspectEntry(id: string): Promise<VaultEntryDetail | undefined>;
  /** Re-verifies every held record cryptographically against Ed25519 signatures and body CIDs. */
  verifyAll(): Promise<VaultCheckResult>;
}

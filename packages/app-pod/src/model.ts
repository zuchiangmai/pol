// Shared types between Pod's object layer (src/) and interface plugin (src/client/).
// Neither side imports runtime code from the other (docs/前端质量标准.md).

import type { Growth, Reach, Source } from "@pol/app-kit";
import type { FileState } from "@pol/contract/files";

declare module "cordis" {
  interface Context {
    "model.pod": PodModel;
  }
}

export const POD_HOME = "/settings/pod";

/** Summary of device-only encrypted storage (`ctx.data`, across `personal`, `health`, etc.). */
export interface PodDeviceRing {
  readonly spaces: readonly PodSpaceSummary[];
  readonly totalTypes: number;
  readonly totalItems: number;
  readonly totalBytes: number;
}

export interface PodSpaceSummary {
  readonly space: string;
  readonly types: number;
  readonly items: number;
  readonly bytes: number;
}

/** Summary of one self-sealed `me/box` slot decrypted locally for the owner. */
export interface PodSealedSlot {
  readonly name: string;
  readonly label: string;
  readonly key: string;
  readonly versions: number;
  readonly cipherBytes: number;
  readonly paddedKiB: number;
  readonly preview: string;
  readonly refused: string | undefined;
}

export interface PodSelfRing {
  readonly slots: readonly PodSealedSlot[];
  readonly records: number;
  readonly cipherBytes: number;
}

export interface PodPublicRing {
  readonly mine: number;
  readonly v02Mine: number;
  readonly others: number;
  readonly activePaths: number;
  readonly historyVersions: number;
  readonly removals: number;
  readonly bytes: number;
}

export interface PodSample {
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
export interface PodDomain {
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
  readonly samples: readonly PodSample[];
}

export interface PodMediaItem {
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly local: boolean;
  readonly state: FileState;
  readonly recordId: string;
  readonly recordType: string;
  readonly word: string;
  readonly at: number;
}

export interface PodMediaSummary {
  readonly totalReferenced: number;
  readonly cachedCount: number;
  readonly missingCount: number;
  readonly cachedBytes: number;
  readonly pendingUpload: number;
  readonly items: readonly PodMediaItem[];
}

export interface PodCityMirror {
  readonly did: string;
  readonly name: string;
  readonly host?: string;
  /** True for personal records with no `to` (e.g. `me/box`), portable across every city. */
  readonly personal: boolean;
  readonly shown: boolean;
  /** True when these records belong to another city and stay local-only on this host. */
  readonly localOnly: boolean;
  readonly count: number;
  readonly pending: number;
  readonly refused: number;
}

export interface PodHostSpace {
  readonly city: string;
  readonly host: string;
  readonly used: number;
  readonly quota: number;
}

export interface PodMonthBucket {
  readonly month: string;
  readonly count: number;
}

export interface PodSnapshot {
  readonly settled: boolean;
  /** Monotonic revision incremented whenever local records, files, or `ctx.data` change (drives live folder mirror). */
  readonly revision: number;
  readonly me: string;
  readonly seals: boolean;
  readonly cityDid: string;
  readonly cityName: string;
  readonly hostOrigin: string;
  readonly hostSpace: PodHostSpace | undefined;
  readonly rings: {
    readonly device: PodDeviceRing;
    readonly self: PodSelfRing;
    readonly public: PodPublicRing;
  };
  readonly domains: readonly PodDomain[];
  readonly media: PodMediaSummary;
  readonly cities: readonly PodCityMirror[];
  readonly timeline: readonly PodMonthBucket[];
}

export type PodExportScope = "mine" | "all";

export interface PodExportOptions {
  readonly scope?: PodExportScope;
  readonly includeFiles?: boolean;
  readonly includeLocalData?: boolean;
  /** Optional passphrase for sealing `ctx.data`; when omitted or empty, uses the person's `self-key`. */
  readonly passphrase?: string;
}

export interface PodImportOptions {
  /** Whether portable records (`by === me` and `to === undefined || to === currentCityDid`) should sync to the current city host. */
  readonly syncToCity?: boolean;
  /** Passphrase when importing an archive whose `ctx.data` spaces were passphrase-encrypted. */
  readonly passphrase?: string;
}

export interface PodRefusal {
  readonly id: string;
  readonly why: string;
}

export interface PodImportResult {
  readonly format: "car" | "records-json";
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
  readonly refused: readonly PodRefusal[];
}

export interface PodCheckResult {
  readonly passed: number;
  readonly unchecked: number;
  readonly failed: readonly { readonly id: string; readonly type: string; readonly why: string }[];
}

/** One file entry produced for live local folder mirroring or readable export. */
export interface PodMirrorFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface PodModel {
  readonly sources: { readonly pod: Source<PodSnapshot> };
  /** Reads the current city host's storage quota (`garden.mine()`). */
  readHostSpace(): Promise<void>;
  /** Pulls missing records from the current city host (`sync.want({ by: me })` + `sync.now()`). */
  recoverFromHost(): Promise<{ readonly before: number; readonly after: number }>;
  /** Pulls all missing media blobs referenced by the person's records onto this device. */
  pinMissingFiles(): Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  /** Exports a standard DASL `.car` v1 archive as byte chunks. */
  exportCar(options?: PodExportOptions): Promise<readonly Uint8Array[]>;
  /** Exports a human-readable JSON bundle so data stays readable even without Pol. */
  exportReadable(scope?: PodExportScope): Promise<string>;
  /** Builds the complete set of files (`pod.car`, `manifest.json`, `records/...`, `files/...`) for live local folder sync. */
  buildMirrorFiles(options?: PodExportOptions): Promise<readonly PodMirrorFile[]>;
  /** Verifies and imports a `.car` or `pol/records` JSON archive, applying the cross-city `to` rule. */
  importArchive(bytes: Uint8Array, options?: PodImportOptions): Promise<PodImportResult>;
  /** Queues already-held portable records (`to === undefined` or `to === currentCityDid`) and their blobs to the current host. */
  syncPortableToCity(): Promise<{ readonly queuedRecords: number; readonly queuedFiles: number }>;
  /** Clears an orphaned `ctx.data` type in a given space at the owner's request. */
  clearLocalType(space: string, type: string): Promise<number>;
  /** Returns decoded JSON (header + body, and decrypted box for own `me/box` records) for inspection. */
  inspectRecord(id: string): Promise<unknown>;
  /** Re-verifies every held record cryptographically against Ed25519 signatures and body CIDs. */
  verifyAll(): Promise<PodCheckResult>;
}

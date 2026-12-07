import type { Growth, Reach, Source } from "@pol/app-kit";
import type { FileState } from "@pol/contract/files";
import type { PodFolderSnapshot } from "@pol/contract/pod";
import type { Words } from "@pol/contract/refusal";
import type { PodTableInfo } from "@pol/contract/table";
import type { VaultCommands } from "./commands.ts";

export type { PodFolderSnapshot, PodTableInfo };

declare module "cordis" {
  interface Context {
    "model.vault": VaultModel;
  }
}

export const VAULT_HOME = "/settings/vault";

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

export interface VaultDomain {
  readonly id: string;
  readonly type: string;
  readonly word: string;
  readonly reach: Reach;
  readonly growth: Growth;
  readonly space?: string;
  readonly count: number;
  readonly versions: number;
  readonly blobs: number;
  readonly bytes: number;
  readonly latestAt?: number;
  readonly appTitle?: string;
  readonly appName?: string;
  readonly orphaned: boolean;
  readonly samples: readonly VaultSample[];
}

export type VaultGroupIcon = "user" | "doc" | "cal" | "mic" | "heart" | "key" | "archive" | "layers";

export interface VaultGroup {
  readonly id: string;
  readonly name: string;
  readonly icon: VaultGroupIcon;
  readonly count: number;
  readonly bytes: number;
  readonly badge: "" | "uninstalled" | "device" | "encrypted";
}

export interface VaultEntryItem {
  readonly id: string;
  readonly groupId: string;
  readonly cityDid: string;
  readonly title: string;
  readonly sub: string;
  readonly at: number;
  readonly bytes: number;
  readonly pending: boolean;
  readonly badge: "" | "device" | "encrypted" | "foreign";
  readonly foreignCityName?: string;
}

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
  readonly personal: boolean;
  readonly shown: boolean;
  readonly localOnly: boolean;
  readonly count: number;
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
  readonly tables: readonly PodTableInfo[];
}

export type VaultExportScope = "mine" | "all";

export interface VaultExportOptions {
  readonly scope?: VaultExportScope;
  readonly includeFiles?: boolean;
  readonly includeLocalData?: boolean;
  readonly passphrase?: string;
}

export interface VaultImportOptions {
  readonly syncToCity?: boolean;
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
  readonly words?: Words;
}

export interface VaultImportResult {
  readonly format: "car" | "records-json" | "disk";
  readonly recordsKept: number;
  readonly recordsHeld: number;
  readonly blobsKept: number;
  readonly blobsHeld: number;
  readonly localItemsRestored: number;
  readonly syncedRecords: number;
  readonly localOnlyRecords: number;
  readonly needsPassphrase: boolean;
  readonly refused: readonly VaultRefusal[];
}

export interface VaultCheckResult {
  readonly passed: number;
  readonly unchecked: number;
  readonly failed: readonly { readonly id: string; readonly type: string; readonly why: string }[];
}

export interface VaultMirrorFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly immutable?: boolean;
}

export interface VaultDiskInput {
  readonly exporterDid: string;
  readonly headers: readonly Uint8Array[];
  readonly bodies: ReadonlyMap<string, Uint8Array>;
  readonly blobs: readonly { readonly cid: string; readonly mime: string; readonly bytes: Uint8Array }[];
  readonly localSeals: readonly Uint8Array[];
}

export interface VaultRotateResult {
  readonly currentKv: number;
  readonly versions: number;
}

export interface VaultModel {
  readonly sources: {
    readonly vault: Source<VaultSnapshot>;
    readonly folder: Source<PodFolderSnapshot>;
  };
  readonly commands: VaultCommands;
  readHostSpace(): Promise<void>;
  recoverFromHost(): Promise<{ readonly before: number; readonly after: number }>;
  pinMissingFiles(): Promise<{ readonly fetched: number; readonly stillMissing: number }>;
  exportCar(options?: VaultExportOptions): Promise<readonly Uint8Array[]>;
  exportReadable(scope?: VaultExportScope): Promise<string>;
  buildMirrorFiles(options?: VaultExportOptions): Promise<readonly VaultMirrorFile[]>;
  previewArchive(bytes: Uint8Array): Promise<VaultImportPreview>;
  importArchive(bytes: Uint8Array, options?: VaultImportOptions): Promise<VaultImportResult>;
  importDiskBlocks(input: VaultDiskInput): Promise<VaultImportResult>;
  syncPortableToCity(): Promise<{ readonly queuedRecords: number; readonly queuedFiles: number }>;
  clearLocalType(space: string, type: string): Promise<number>;
  clearCityCache(cityDid: string): Promise<number>;
  inspectRecord(id: string): Promise<unknown>;
  inspectEntry(id: string): Promise<VaultEntryDetail | undefined>;
  verifyAll(): Promise<VaultCheckResult>;
  rotateKey(): Promise<VaultRotateResult>;
  connectFolder(): Promise<void>;
  reconnectFolder(): Promise<void>;
  syncFolderNow(): Promise<void>;
  disconnectFolder(): Promise<void>;
}

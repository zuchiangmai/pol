import { clockNow } from "@pol/app-kit";
import { cell } from "@pol/app-kit/source";
import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { type AppFacing, appSurface } from "@pol/boot/sandbox";
import {
  mergePodPlaceChoices,
  type PodFolderController,
  type PodPlaceChoice,
  type PodPlacesState,
  type PodWebStorage,
  purgePodStorage,
} from "@pol/contract/pod";
import type { RecordQuery } from "@pol/contract/records";
import { fillWords } from "@pol/contract/refusal";
import type {
  AppPod,
  PodLiveSource,
  PodPutInput,
  PodRemoveInput,
  PodRow,
  PodTableInfo,
  PodTableQuery,
  PodTableSpec,
} from "@pol/contract/table";
import type { Arrival, DataItem, DataSpaceHandle, RecordClient, SyncService } from "@pol/device";
import type { PlacesService } from "@pol/places";
import {
  asHeader,
  bodyMatches,
  Cid,
  DidResolver,
  decode,
  encode,
  type Header,
  type Invalid,
  isDid,
  isValueMap,
  KEYCHAIN_KEY,
  mergeVaultKeyring,
  openAgeBlob,
  RAW,
  ResolveError,
  recordCid,
  resolvePath,
  rotateVaultKeyring,
  sealAgeBlob,
  sealVaultKeychain,
  sha256,
  toHex,
  utf8,
  type ValueMap,
  type VaultKeyring,
  verifyRecord,
  zuPubToAgeRecipient,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import {
  buildMirrorFileTree,
  didDirName,
  extForMime,
  type IncomingRecord,
  mimeForExt,
  type OutgoingBlob,
  type OutgoingRecord,
  type ParsedPodArchive,
  PodArchiveError,
  type PodRefusal,
  parseDiskBlocks,
  parsePodArchive,
  writePodCar,
  writePodCarChunks,
  writeReadableBundle,
} from "./archive.ts";
import { isPodAttachedSpace, openSpaces, type SealedSpacesBundle, type SelfSealer, sealSpaces } from "./crypto.ts";
import {
  checkPodWriteTarget,
  encodePodDataKey,
  filterPodDataItems,
  isCompartmentApp,
  type ScopedQueryRule,
  scopePodQuery,
  scopePodUnitId,
} from "./facade.ts";
import {
  createPodFolderController,
  type PodDiskBlocks,
  type PodMirrorFile,
  type PodMirrorTarget,
  type PodMirrorTargetSnapshot,
  podDidDir,
} from "./folder.ts";
import {
  foldPlacesVersions,
  foldPlacesVersionsWithMeta,
  keptCityFromChoice,
  PLACES_SLOT,
  POD_ANCHOR_NONE,
  parsePlacesVersion,
  parsePlacesVersionAt,
  readSavedPodAnchor,
  serializePlacesState,
  stablePlacesJson,
  writeSavedPodAnchor,
} from "./places-sync.ts";
import { PodTableEngine, PodTableError } from "./tables.ts";
import { collectPodBlobs, type PodBlobRef, type PodFoldItem, type PodFoldState, type PodFoldView, podRecordsUnit } from "./unit.ts";
import { VERSION } from "./version.ts";

export { PodTableEngine, PodTableError } from "./tables.ts";
export type {
  OutgoingBlob,
  OutgoingRecord,
  ParsedPodArchive,
  PodBlobRef,
  PodDiskBlocks,
  PodFoldItem,
  PodFoldState,
  PodFoldView,
  PodLiveSource,
  PodMirrorFile,
  PodMirrorTarget,
  PodMirrorTargetSnapshot,
  PodPutInput,
  PodRefusal,
  PodRemoveInput,
  PodRow,
  PodTableInfo,
  PodTableQuery,
  PodTableSpec,
  ScopedQueryRule,
  SealedSpacesBundle,
  SelfSealer,
};
export {
  buildMirrorFileTree,
  checkPodWriteTarget,
  collectPodBlobs,
  createPodFolderController,
  didDirName,
  encodePodDataKey,
  extForMime,
  filterPodDataItems,
  foldPlacesVersions,
  isCompartmentApp,
  isPodAttachedSpace,
  mimeForExt,
  openSpaces,
  PLACES_SLOT,
  PodArchiveError,
  parseDiskBlocks,
  parsePlacesVersion,
  parsePodArchive,
  podDidDir,
  podRecordsUnit,
  scopePodQuery,
  scopePodUnitId,
  sealSpaces,
  serializePlacesState,
  writePodCar,
  writePodCarChunks,
  writeReadableBundle,
};

declare module "cordis" {
  interface Context {
    pod: PodService;
  }
  interface Events {
    "pod/anchor"(anchor: string): void;
    "pod/current-keys"(did: string): readonly string[] | undefined;
  }
}

export interface SealedPrivateFileInput {
  readonly slot: string;
  readonly name: string;
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface SealedPrivateFileMeta {
  readonly slot: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly cid: string;
  readonly sha256: string;
}

export interface OpenedPrivateFile extends SealedPrivateFileMeta {
  readonly bytes: Uint8Array;
}

export type PodExportScope = "mine" | "all";

export interface PodExportOptions {
  readonly scope?: PodExportScope;
  readonly city?: string;
  readonly includeFiles?: boolean;
  readonly includeLocalData?: boolean;
  readonly passphrase?: string;
}

export interface PodImportOptions {
  readonly syncToCity?: boolean;
  readonly passphrase?: string;
}

export interface PodImportPreview {
  readonly totalItems: number;
  readonly syncCount: number;
  readonly localOnlyCount: number;
  readonly cityName: string;
  readonly needsPassphrase: boolean;
}

export interface PodImportResult {
  readonly format: "car" | "records-json" | "disk";
  readonly recordsKept: number;
  readonly recordsHeld: number;
  readonly blobsKept: number;
  readonly blobsHeld: number;
  readonly localItemsRestored: number;
  readonly syncedRecords: number;
  readonly localOnlyRecords: number;
  readonly needsPassphrase: boolean;
  readonly refused: readonly PodRefusal[];
}

export interface PodCheckResult {
  readonly passed: number;
  readonly unchecked: number;
  readonly failed: readonly { readonly id: string; readonly type: string; readonly why: string }[];
}

export interface PodConfig {
  readonly anchor?: string;
}

const DEFAULT_DIRECTORY = "https://plc.zuzalu.ink";
const SEALED_TYPE = "me/box";
const OFFLINE = "Cannot reach the city host right now. Try again when online.";
const UNREACHABLE = "Cannot read the signer’s key right now. Connect to the internet and try again.";
const IMPORT_PAGE = 500;

const WHY: Readonly<Record<Invalid | "body" | "gone", string>> = {
  shape: "Not a valid record.",
  did: "Unrecognized signer or recipient identity.",
  path: "Invalid record type or key.",
  prev: "Invalid previous record reference.",
  sig: "Signature verification failed.",
  pub: "Signing key does not belong to the signer.",
  at: "Timestamp is not newer than the record it follows.",
  body: "Body does not match its digest.",
  gone: "Signer identity could not be resolved.",
};

const DEFAULT_SLOT_LABELS: Readonly<Record<string, string>> = {
  apps: "已装应用",
  places: "漫游城邦",
  own: "迁入记录",
  people: "联系人与备注",
  [KEYCHAIN_KEY]: "设备钥匙盒",
};

function kvOfBody(body: ValueMap | undefined): number | undefined {
  const raw = body?.kv;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
  }
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
}

function webStorage(): PodWebStorage | undefined {
  try {
    return (globalThis as { localStorage?: PodWebStorage }).localStorage;
  } catch {
    return undefined;
  }
}

function isOpenResidentCity(p: { readonly closed?: number; readonly standing?: string }): boolean {
  return p.closed === undefined && (p.standing === "coordinator" || p.standing === "curator" || p.standing === "resident");
}

type ObservedPlaceBase = Omit<PodPlaceChoice, "at">;

function samePlaceBase(a: ObservedPlaceBase, b: ObservedPlaceBase): boolean {
  return (
    a.on === b.on &&
    a.since === b.since &&
    a.standing === b.standing &&
    a.quiet === b.quiet &&
    a.host === b.host &&
    a.handle === b.handle &&
    a.name === b.name &&
    a.about === b.about
  );
}

function observedPlaceBase(p: {
  readonly since: number;
  readonly standing?: PodPlaceChoice["standing"];
  readonly quiet?: boolean;
  readonly host?: string;
  readonly handle?: string;
  readonly name?: string;
  readonly about?: string;
}): ObservedPlaceBase {
  return {
    on: true,
    since: p.since,
    ...(p.standing === undefined ? {} : { standing: p.standing }),
    ...(p.quiet === undefined ? {} : { quiet: p.quiet }),
    ...(p.host === undefined ? {} : { host: p.host }),
    ...(p.handle === undefined ? {} : { handle: p.handle }),
    ...(p.name === undefined ? {} : { name: p.name }),
    ...(p.about === undefined ? {} : { about: p.about }),
  };
}

export function isPortableForCity(header: Header, me: string, cityDid: string): boolean {
  if (me === "" || header.by !== me) return false;
  return header.to === undefined || (cityDid !== "" && header.to === cityDid);
}

export class PodService extends Service implements AppFacing, AppPod {
  static readonly about = {
    title: "个人 Pod",
    summary: "一账户一 Pod：应用与公共域的受控中间层、统一表驱动、首城同步锚点与本机归档内核",
    version: VERSION,
  };

  static readonly Config = fields<PodConfig>({
    anchor: field.string(""),
  });

  readonly [appSurface] = ["query", "get", "put", "remove", "live"];
  private readonly home: Context;
  private readonly tableEngine: PodTableEngine;
  private readonly meCell = cell<string>("");
  private readonly s = {
    anchor: "",
    unanchored: false,
    localAnchorAt: 0,
    pendingAnchor: undefined as string | undefined,
    owner: undefined as string | undefined,
    localChoices: {} as Record<string, PodPlaceChoice>,
    lastObservedPlaces: {} as Record<string, ObservedPlaceBase>,
    seededPlaces: false,
    signedPlaces: undefined as string | undefined,
    refusedPlacesAtOnce: false,
    settlingPlaces: Promise.resolve(),
    settlingKeychain: Promise.resolve(),
    pullingPersonal: undefined as Promise<void> | undefined,
    pullingFlightKey: undefined as string | undefined,
    pullingFlight: undefined as Promise<void> | undefined,
    discoveringShownKey: undefined as string | undefined,
    lastShownDiscoveryAt: 0,
    schedulePlaces: undefined as (() => void) | undefined,
    adoptingPlaces: false,
    stopped: false,
    bootedIdentity: undefined as string | undefined,
    pulledAnchorSync: undefined as SyncService | undefined,
    resolver: undefined as DidResolver | undefined,
  };

  constructor(ctx: Context, config: PodConfig = {}) {
    super(ctx, "pod");
    this.home = ctx;
    this.tableEngine = new PodTableEngine(ctx, { activeCity: () => this.activeCity(), me: () => this.me() });
    if (config.anchor === POD_ANCHOR_NONE) {
      this.s.unanchored = true;
      this.s.anchor = "";
    } else if (config.anchor && isDid(config.anchor)) {
      this.s.anchor = config.anchor;
    }

    const schedulePlaces = (): void => {
      if (this.s.stopped || this.s.adoptingPlaces || (this.s.pullingPersonal !== undefined && this.s.pendingAnchor === undefined)) {
        return;
      }
      this.s.settlingPlaces = this.s.settlingPlaces
        .then(() => this.settlePlaces())
        .catch((err: unknown) => this.home.logger("pod").debug(err));
    };
    this.s.schedulePlaces = schedulePlaces;

    const scheduleKeychain = (): void => {
      if (this.s.stopped) return;
      this.s.settlingKeychain = this.s.settlingKeychain
        .then(() => this.settleKeychain())
        .catch((err: unknown) => this.home.logger("pod").debug(err));
    };

    const onIdentityLoaded = (did: string, force = false): void => {
      if (!did || (!force && this.s.bootedIdentity === did)) return;
      if (this.s.bootedIdentity !== did) {
        this.clearSessionPlaces();
        this.s.pulledAnchorSync = undefined;
        this.s.localAnchorAt = 0;
        this.s.lastObservedPlaces = {};
        this.s.discoveringShownKey = undefined;
      }
      this.s.bootedIdentity = did;
      this.meCell.set(did);
      const cached = readSavedPodAnchor(did, webStorage());
      if (cached !== undefined) {
        this.applyAnchor(cached);
      } else if (!this.s.unanchored && this.s.anchor === "") {
        const loader = this.home.get("loader") as PolLoader | undefined;
        const placesCfg = (loader?.store.places?.options.config ?? {}) as { readonly anchor?: unknown };
        const configuredAnchor = typeof placesCfg.anchor === "string" && isDid(placesCfg.anchor) ? placesCfg.anchor : undefined;
        const initial = configuredAnchor ?? this.pickInitialAnchor();
        if (initial !== undefined) this.applyAnchor(initial);
      }
      scheduleKeychain();
      this.reconcileAnchorHealth();
      if (!this.s.unanchored) {
        const pull = this.pullPersonalRecords(did)
          .catch((err: unknown) => this.home.logger("pod").debug(err))
          .finally(() => {
            if (this.s.pullingPersonal === pull) this.s.pullingPersonal = undefined;
            schedulePlaces();
          });
        this.s.pullingPersonal = pull;
      } else {
        schedulePlaces();
      }
    };

    ctx.on("keys/loaded", (did) => {
      onIdentityLoaded(did, true);
    });

    ctx.on("keys/unloaded", () => {
      this.clearSessionPlaces();
      this.s.bootedIdentity = undefined;
      this.s.pulledAnchorSync = undefined;
      this.s.localAnchorAt = 0;
      this.s.pullingPersonal = undefined;
      this.s.discoveringShownKey = undefined;
      this.meCell.set("");
    });

    ctx.on("keys/vault", () => {
      schedulePlaces();
    });

    ctx.on("store/batch", (headers) => {
      const who = this.me();
      if (who === "") return;
      if (headers.some((h) => h.by === who && h.type === SEALED_TYPE && h.key === KEYCHAIN_KEY && h.to === undefined)) {
        scheduleKeychain();
      }
    });

    ctx.on("sync/status", () => {
      const who = this.me();
      if (who === "" || this.s.stopped) return;
      if (!this.s.unanchored) {
        const currentAnchorSync = this.anchorSync();
        if (!currentAnchorSync || currentAnchorSync.link.state !== "up") {
          void this.discoverPersonalFromShown(who, true).catch((err: unknown) => this.home.logger("pod").debug(err));
        }
      }
      if (!this.home.get("keys")?.hasRecoveryAge()) return;
      if (this.anchorSync()?.hasSynced({ by: who, type: SEALED_TYPE })) {
        void this.s.settlingKeychain
          .then(() => this.syncKeychain({ pulled: true }))
          .catch((err: unknown) => this.home.logger("pod").debug(err));
      }
    });

    ctx.on("link/state", (state, _was, origin) => {
      const who = this.me();
      if (who === "" || this.s.unanchored) return;
      const anchorOrigin = this.anchorSync()?.link.origin;
      if (state === "up") {
        if (origin === undefined || origin === anchorOrigin) {
          void this.pullPersonalRecords(who).catch((err: unknown) => this.home.logger("pod").debug(err));
        } else {
          const currentAnchorSync = this.anchorSync();
          if (!currentAnchorSync || currentAnchorSync.link.state !== "up") {
            void this.discoverPersonalFromShown(who).catch((err: unknown) => this.home.logger("pod").debug(err));
          }
        }
        return;
      }
      if (origin === undefined || origin === anchorOrigin) {
        void this.discoverPersonalFromShown(who).catch((err: unknown) => this.home.logger("pod").debug(err));
      }
    });

    ctx.on("places/changed", () => {
      if (this.s.adoptingPlaces) return;
      if (this.s.seededPlaces) this.captureLocalPlaces();
      this.reconcileAnchorHealth();
      const who = this.me();
      if (who !== "" && !this.s.unanchored) {
        const currentAnchorSync = this.anchorSync();
        if (currentAnchorSync && currentAnchorSync !== this.s.pulledAnchorSync) {
          this.s.pulledAnchorSync = currentAnchorSync;
          void this.pullPersonalRecords(who).catch((err: unknown) => this.home.logger("pod").debug(err));
        } else if (!currentAnchorSync || currentAnchorSync.link.state !== "up") {
          void this.discoverPersonalFromShown(who, true).catch((err: unknown) => this.home.logger("pod").debug(err));
        }
      }
      schedulePlaces();
    });

    ctx.on("city/changed", () => {
      if (this.s.adoptingPlaces) return;
      this.reconcileAnchorHealth();
    });

    ctx.on("internal/service", (svc) => {
      if (svc === "store" || svc === "places") {
        this.wireSealedWatcher(schedulePlaces);
        const who = this.me();
        if (who !== "") {
          if (svc === "store") {
            scheduleKeychain();
            if (!this.s.unanchored) {
              void this.pullPersonalRecords(who).catch((err: unknown) => this.home.logger("pod").debug(err));
            }
          }
          if (svc === "places") this.reconcileAnchorHealth();
        }
        schedulePlaces();
      }
    });

    ctx.effect(() => {
      const who = this.me();
      this.meCell.set(who);
      this.wireSealedWatcher(schedulePlaces);
      if (who !== "" && this.s.bootedIdentity !== who) {
        onIdentityLoaded(who);
      } else {
        schedulePlaces();
      }
      return () => {
        this.s.stopped = true;
        this.tableEngine.dispose();
      };
    }, "pod");
  }

  async query(spec: PodTableSpec, q?: PodTableQuery): Promise<PodRow[]> {
    if (spec.reach === "self") await this.s.settlingKeychain;
    return this.tableEngine.query(this.ctx, spec, q);
  }

  async get(spec: PodTableSpec, key: string, options?: { readonly by?: string; readonly to?: string }): Promise<PodRow | undefined> {
    if (spec.reach === "self") await this.s.settlingKeychain;
    return this.tableEngine.get(this.ctx, spec, key, options);
  }

  async put(spec: PodTableSpec, input: PodPutInput): Promise<void> {
    if (spec.reach === "self") await this.s.settlingKeychain;
    return this.tableEngine.put(this.ctx, spec, input);
  }

  async remove(spec: PodTableSpec, input: PodRemoveInput): Promise<void> {
    if (spec.reach === "self") await this.s.settlingKeychain;
    return this.tableEngine.remove(this.ctx, spec, input);
  }

  live(spec: PodTableSpec, q?: PodTableQuery): PodLiveSource<ValueMap> {
    return this.tableEngine.live(this.ctx, spec, q);
  }

  /** Kernel only: lists materialized tables currently managed inside the Personal Pod. */
  tables(): readonly PodTableInfo[] {
    const caller = (this.ctx as { fiber?: { name?: unknown } }).fiber?.name;
    if (isCompartmentApp(typeof caller === "string" ? caller : undefined)) {
      throw new PodTableError(`${String(caller)} may not list all Pod tables`);
    }
    return this.tableEngine.listTables();
  }

  private unwatchSealed: (() => void) | undefined;
  private wireSealedWatcher(onChanged: () => void): void {
    if (this.unwatchSealed) return;
    const store = this.home.get("store");
    if (!store) return;
    this.unwatchSealed = store.sealed(PLACES_SLOT).watch(onChanged);
  }

  /** Active person's DID (`""` while signed out). */
  me(): string {
    return this.home.get("keys")?.did() ?? "";
  }

  /** Currently displayed city DID (`""` when none). */
  activeCity(): string {
    const places = this.home.get("places");
    if (places && typeof places.shown === "string" && places.shown !== "") return places.shown;
    return this.home.get("city")?.now().did ?? "";
  }

  /** The host origin's own city DID (`""` when none). */
  ownCity(): string {
    const places = this.home.get("places");
    if (places && typeof places.own === "string" && places.own !== "") return places.own;
    return this.activeCity();
  }

  /** Sync endpoint DID carrying unaddressed personal records (`me/box`), or `""` when unanchored (`Not in any city`). */
  anchor(): string {
    if (this.s.unanchored) return "";
    if (this.s.anchor !== "") return this.s.anchor;
    const who = this.me();
    const cached = who !== "" ? readSavedPodAnchor(who, webStorage()) : undefined;
    if (cached !== undefined) return cached;
    return this.pickInitialAnchor() ?? "";
  }

  /** Updates the account's sync anchor city DID (`"did:..."` or `""` when unanchored), queuing personal records to a new city. */
  async setAnchor(cityDid: string): Promise<void> {
    if (cityDid !== "" && !isDid(cityDid)) throw new RangeError(`not a city DID: ${cityDid}`);
    this.s.localAnchorAt = Math.max(this.s.localAnchorAt, clockNow(this.home.get("clock"))) + 1;
    this.s.pendingAnchor = cityDid;
    try {
      this.applyAnchor(cityDid);
      const who = this.me();
      if (cityDid !== "" && who !== "") {
        const targetSync = this.home.get("places")?.syncOf?.(cityDid);
        if (targetSync) await targetSync.want({ by: who, type: SEALED_TYPE }).catch(() => undefined);
        else await this.pullPersonalRecords(who);
      }
      const settleDone = this.s.settlingPlaces.then(() => this.settlePlaces());
      this.s.settlingPlaces = settleDone.catch((err: unknown) => this.home.logger("pod").debug(err));
      await settleDone;
      if (cityDid !== "" && who !== "") {
        await this.queueUnaddressedPersonalRecords(who);
      }
    } finally {
      if (this.s.pendingAnchor === cityDid) this.s.pendingAnchor = undefined;
    }
    if (cityDid !== "") this.reconcileAnchorHealth();
  }

  private pickInitialAnchor(): string | undefined {
    const places = this.home.get("places") as PlacesService | undefined;
    if (places && !places.own && !places.shown && this.home.get("nodeStorage", false)) return undefined;
    const candidate = this.ownCity() || this.activeCity();
    if (!places || typeof places.list !== "function") return isDid(candidate) ? candidate : undefined;
    const list = places.list();
    if (isDid(candidate)) {
      const entry = list.find((p) => p.did === candidate);
      if (!entry || (entry.closed === undefined && entry.standing !== "visitor" && entry.standing !== "waiting")) {
        return candidate;
      }
    }
    const openResident = list.find(isOpenResidentCity);
    if (openResident) return openResident.did;
    if (list.length > 0 && list.every((p) => p.closed !== undefined || p.standing === "visitor" || p.standing === "waiting")) {
      return "";
    }
    return isDid(candidate) ? candidate : undefined;
  }

  private reconcileAnchorHealth(): void {
    if (this.s.stopped || this.me() === "" || this.s.pendingAnchor !== undefined) return;
    const places = this.home.get("places") as PlacesService | undefined;
    if (!places || typeof places.list !== "function") return;
    const list = places.list();
    if (this.s.unanchored) {
      const found = list.find(isOpenResidentCity);
      if (found) {
        void this.setAnchor(found.did).catch((err: unknown) => this.home.logger("pod").debug(err));
      }
      return;
    }
    if (this.s.anchor !== "") {
      const current = list.find((p) => p.did === this.s.anchor);
      if (current?.closed !== undefined) {
        const nextOpen = list.find(isOpenResidentCity);
        if (nextOpen) {
          void this.setAnchor(nextOpen.did).catch((err: unknown) => this.home.logger("pod").debug(err));
          return;
        }
        if (list.every((p) => p.closed !== undefined || p.standing !== undefined)) {
          void this.setAnchor("").catch((err: unknown) => this.home.logger("pod").debug(err));
        }
      }
    }
  }

  private async queueUnaddressedPersonalRecords(who: string): Promise<void> {
    const store = this.home.get("store");
    if (!store || who === "") return;
    const keys = this.home.get("keys");
    const seals = keys?.seals() === true;
    const folded = await this.foldRecords();
    const ids: string[] = [];
    const blobCids = new Set<string>();
    for (const item of folded.items) {
      if (item.header.by !== who || item.header.to !== undefined) continue;
      ids.push(item.id);
      for (const b of item.blobs) blobCids.add(b.cid);
      if (seals && keys && item.header.type === SEALED_TYPE && item.body?.box instanceof Uint8Array) {
        const plain = await keys
          .openOwn(item.body.box, utf8(`${who}\n${SEALED_TYPE}\n${item.header.key}`), kvOfBody(item.body))
          .catch(() => undefined);
        if (plain) {
          try {
            const decoded = decode(plain);
            if (isValueMap(decoded)) {
              for (const b of collectPodBlobs(decoded).values()) blobCids.add(b.cid);
            }
          } catch {}
        }
      }
    }
    if (ids.length > 0) await store.queueAll(ids);
    const filesSvc = this.home.get("files");
    if (filesSvc && blobCids.size > 0) {
      const places = this.home.get("places");
      const anchorOrigin =
        this.s.anchor !== "" ? places?.syncOf?.(this.s.anchor)?.link.origin || places?.get?.(this.s.anchor)?.host : undefined;
      if (anchorOrigin) await filesSvc.queueAll([...blobCids], anchorOrigin);
      else await filesSvc.queueAll([...blobCids]);
    }
  }

  private applyAnchor(cityDid: string): void {
    if (cityDid !== "" && !isDid(cityDid)) return;
    const nextUnanchored = cityDid === "";
    if (this.s.unanchored === nextUnanchored && this.s.anchor === cityDid) return;
    this.s.unanchored = nextUnanchored;
    this.s.anchor = cityDid;
    const who = this.me();
    if (who !== "") writeSavedPodAnchor(who, cityDid, webStorage());
    this.home.get("places")?.setAnchor?.(cityDid);
    this.home.emit("pod/anchor", cityDid);
  }

  private anchorSync() {
    if (this.s.unanchored) return undefined;
    const places = this.home.get("places");
    const anchorDid = this.anchor();
    if (places && typeof places.shown === "string" && places.shown !== "") {
      return anchorDid !== "" ? places.syncOf?.(anchorDid) : undefined;
    }
    if (anchorDid !== "" && places && typeof places.syncOf === "function") {
      return places.syncOf(anchorDid) ?? this.home.get("sync");
    }
    return this.home.get("sync");
  }

  private pullPersonalRecords(did: string): Promise<void> {
    if (!did) return Promise.resolve();
    const flightKey = `${did}|${this.anchor()}|${this.activeCity()}`;
    if (this.s.pullingFlight && this.s.pullingFlightKey === flightKey) {
      return this.s.pullingFlight;
    }
    const run = this.runPullPersonalRecords(did).finally(() => {
      if (this.s.pullingFlight === run) {
        this.s.pullingFlight = undefined;
        this.s.pullingFlightKey = undefined;
      }
    });
    this.s.pullingFlightKey = flightKey;
    this.s.pullingFlight = run;
    return run;
  }

  private async runPullPersonalRecords(did: string): Promise<void> {
    if (!did) return;
    const store = this.home.get("store");
    if (!store) return;
    const initialAnchor = this.anchor();
    const initialAnchorSync = this.anchorSync();
    if (initialAnchorSync) this.s.pulledAnchorSync = initialAnchorSync;
    const warmCachedSet = initialAnchorSync?.hasSynced({ by: did, type: SEALED_TYPE }) === true;
    const wantSealed = store.want({ by: did, type: SEALED_TYPE }).catch(() => undefined);
    const probeAnchor =
      warmCachedSet && initialAnchorSync && this.activeCity() !== "" && this.activeCity() !== initialAnchor
        ? Promise.race([
            initialAnchorSync.now({ by: did, type: SEALED_TYPE }).catch(() => undefined),
            new Promise<void>((resolve) => setTimeout(resolve, 1_500)),
          ])
        : wantSealed;
    let anchorLinkFailed = false;
    if (initialAnchorSync && initialAnchorSync.link.state === "up" && this.activeCity() !== "" && this.activeCity() !== initialAnchor) {
      let offHomeLink: (() => void) | undefined;
      let offAnchorLink: (() => void) | undefined;
      const linkFailed = new Promise<void>((resolve) => {
        const onState = (state: string, _was: string, origin: string) => {
          if (origin === initialAnchorSync.link.origin && state !== "up") {
            anchorLinkFailed = true;
            resolve();
          }
        };
        offHomeLink = this.home.on("link/state", onState);
        offAnchorLink = initialAnchorSync.onLinkState(onState);
      });
      try {
        await Promise.race([probeAnchor, linkFailed]);
      } finally {
        offHomeLink?.();
        offAnchorLink?.();
      }
    } else {
      await wantSealed;
    }

    const postAnchorSync = this.anchorSync();
    const anchorVerified =
      postAnchorSync !== undefined &&
      postAnchorSync.link.state === "up" &&
      !anchorLinkFailed &&
      postAnchorSync.hasSynced({ by: did, type: SEALED_TYPE }) &&
      initialAnchorSync !== undefined;
    await this.discoverPersonalFromShown(did, false, !anchorVerified);

    if (!this.s.unanchored) {
      const liveAnchorSync = this.anchorSync();
      if (liveAnchorSync) this.s.pulledAnchorSync = liveAnchorSync;
    }

    await this.settleKeychain().catch(() => undefined);
    if (this.me() === did && this.home.get("keys")?.vaultKeyring()) {
      await this.syncKeychain({ pulled: true }).catch(() => undefined);
    }
  }

  private async discoverPersonalFromShown(did: string, throttled = false, forceWhenUnverified = false): Promise<void> {
    const store = this.home.get("store");
    if (!did || !store || this.s.stopped || this.s.unanchored) return;
    const activeCity = this.activeCity();
    const currentAnchor = this.anchor();
    const anchorSync = this.anchorSync();
    const places = this.home.get("places");
    const shownSync = (activeCity !== "" ? places?.syncOf?.(activeCity) : undefined) ?? this.home.get("sync");
    const anchorHealthy =
      anchorSync !== undefined &&
      anchorSync.link.state === "up" &&
      !forceWhenUnverified &&
      anchorSync.hasSynced({ by: did, type: SEALED_TYPE });
    if (
      activeCity === "" ||
      activeCity === currentAnchor ||
      !shownSync ||
      shownSync === anchorSync ||
      anchorHealthy ||
      shownSync.link.state === "down"
    ) {
      return;
    }
    const now = Date.now();
    if (throttled && now - this.s.lastShownDiscoveryAt < 150) return;
    const flightKey = `${did}|${activeCity}|${currentAnchor}`;
    if (this.s.discoveringShownKey === flightKey) return;
    this.s.discoveringShownKey = flightKey;
    this.s.lastShownDiscoveryAt = now;
    try {
      const path = `/.well-known/zu-recs?by=${encodeURIComponent(did)}&type=${encodeURIComponent(SEALED_TYPE)}&frontier=&n=100`;
      const token = await this.home.get("keys")?.authorize(`${shownSync.link.origin}${path}`);
      const res = await shownSync.link.request(path, token ? { headers: { authorization: token } } : {}, { retry: false, always: true });
      const ct = (res.headers.get("content-type") ?? "").toLowerCase();
      if (ct.includes("text/html")) {
        shownSync.link.lost();
        return;
      }
      const answer = decode(new Uint8Array(await res.arrayBuffer()));
      if (isValueMap(answer) && Array.isArray(answer.recs)) {
        const blocks = isValueMap(answer.blocks) ? answer.blocks : {};
        const arrivals: Arrival[] = [];
        for (const rec of answer.recs) {
          const header = asHeader(rec);
          if (typeof header === "string") continue;
          const rawBlock = header.body === null ? undefined : blocks[header.body.toString()];
          const block = isValueMap(rawBlock) && header.body?.matches(encode(rawBlock)) ? rawBlock : undefined;
          arrivals.push(block ? { header, body: block } : { header });
        }
        if (arrivals.length > 0) {
          this.s.pullingPersonal = undefined;
          await store.acceptAll(arrivals);
          await this.settleKeychain().catch(() => undefined);
          this.s.schedulePlaces?.();
          await this.s.settlingPlaces.catch(() => undefined);
          if (!this.s.unanchored && this.anchor() !== currentAnchor) {
            const nextSync = this.anchorSync();
            if (nextSync) {
              this.s.pulledAnchorSync = nextSync;
              await this.queueUnaddressedPersonalRecords(did).catch(() => undefined);
              await nextSync.want({ by: did, type: SEALED_TYPE }).catch(() => undefined);
              await this.settleKeychain().catch(() => undefined);
              this.s.schedulePlaces?.();
              await this.s.settlingPlaces.catch(() => undefined);
            }
          }
        }
      }
    } catch {
    } finally {
      if (this.s.discoveringShownKey === flightKey) this.s.discoveringShownKey = undefined;
    }
  }

  private async activeAccountPubs(who: string): Promise<ReadonlySet<string> | undefined> {
    const hooked = this.home.bail("pod/current-keys", who);
    if (hooked !== undefined) return new Set(hooked);
    const { resolver } = this.checker();
    const doc = await resolver.identity(who, { check: true }).catch(() => resolver.identity(who).catch(() => undefined));
    return doc ? new Set(doc.keys) : undefined;
  }

  private async settleKeychain(): Promise<void> {
    if (this.s.stopped) return;
    const keys = this.home.get("keys");
    const store = this.home.get("store");
    const who = keys?.did();
    if (!keys || !store || !who) return;
    const allHeld = await store.localQuery({ by: who, type: SEALED_TYPE, key: KEYCHAIN_KEY, all: true });
    if (allHeld.length === 0) return;
    const activePubs = await this.activeAccountPubs(who);
    const selfPub = keys.pub();
    const byCid = new Map<string, Header>();
    const pathRecords = [];
    const heldByCid = new Map<string, (typeof allHeld)[number]>();
    for (const r of allHeld) {
      const id = r.cid.toString();
      byCid.set(id, r.header);
      if (r.header.to === undefined) {
        pathRecords.push(r);
        if (r.body?.age instanceof Uint8Array) heldByCid.set(id, r);
      }
    }
    if (pathRecords.length === 0) return;
    const frontier = [...resolvePath(pathRecords, (id) => byCid.get(id)).current].sort((a, b) => {
      const kvA = kvOfBody(heldByCid.get(a.cid.toString())?.body) ?? 1;
      const kvB = kvOfBody(heldByCid.get(b.cid.toString())?.body) ?? 1;
      return kvB !== kvA ? kvB - kvA : Number(BigInt(b.header.at) - BigInt(a.header.at));
    });
    for (const tip of frontier) {
      const signerAuthorized = activePubs ? activePubs.has(tip.header.pub) : tip.header.pub === selfPub;
      if (!signerAuthorized) continue;
      const held = heldByCid.get(tip.cid.toString());
      const cipher = held?.body?.age;
      if (!(cipher instanceof Uint8Array)) continue;
      const tipKv = kvOfBody(held?.body) ?? 1;
      const currentRing = keys.vaultKeyring();
      if (currentRing && currentRing.currentKv >= tipKv) continue;
      const opened = await keys.openKeychain(cipher);
      if (!opened) continue;
      const merged = mergeVaultKeyring(keys.vaultKeyring(), opened);
      if (!merged) continue;
      keys.adoptKeyring(merged);
      break;
    }
  }

  /** Seals the active `VaultKeyring` via multi-recipient `age` to all current `#zu-*` device keys and recovery recipient. */
  async syncKeychain(options?: { readonly pulled?: boolean }): Promise<VaultKeyring | undefined> {
    const keys = this.home.get("keys");
    const store = this.home.get("store");
    const who = keys?.did();
    if (!keys || !store || !who || !keys.seals()) return undefined;
    if (options?.pulled !== true && !this.s.unanchored) {
      await store.want({ by: who, type: SEALED_TYPE }).catch(() => undefined);
    }
    await this.settleKeychain();
    const ring = keys.vaultKeyring();
    if (!ring) return undefined;

    const hooked = this.home.bail("pod/current-keys", who);
    let rawPubs: readonly string[];
    if (hooked !== undefined) {
      rawPubs = hooked;
    } else {
      const { resolver } = this.checker();
      const doc = await resolver.identity(who, { check: true }).catch(() => resolver.identity(who).catch(() => undefined));
      const selfPub = keys.pub();
      rawPubs = doc ? doc.keys : selfPub ? [selfPub] : [];
    }
    const sortedPubs = [...new Set(rawPubs)].sort();
    const recipients = [...sortedPubs.map((pub) => zuPubToAgeRecipient(pub)), ...(ring.recoveryRecipient ? [ring.recoveryRecipient] : [])];
    if (recipients.length === 0) return ring;

    const selfPub = keys.pub();
    const selfEnrolled = selfPub !== undefined && sortedPubs.includes(selfPub);
    const [currentTip] = await store.localQuery({ by: who, type: SEALED_TYPE, key: KEYCHAIN_KEY });
    if (currentTip?.body) {
      const tipKv = kvOfBody(currentTip.body) ?? 1;
      if (ring.currentKv < tipKv) return ring;
    } else if (keys.hasRecoveryAge()) {
      const sync = this.anchorSync();
      if (this.s.unanchored || (sync !== undefined && !sync.hasSynced({ by: who, type: SEALED_TYPE }))) {
        return ring;
      }
    }
    if (
      currentTip?.body &&
      kvOfBody(currentTip.body) === ring.currentKv &&
      Array.isArray(currentTip.body.pubs) &&
      currentTip.body.pubs.length === sortedPubs.length &&
      currentTip.body.pubs.every((p, idx) => p === sortedPubs[idx]) &&
      (currentTip.body.recovery ?? undefined) === ring.recoveryRecipient &&
      currentTip.body.age instanceof Uint8Array
    ) {
      if (selfEnrolled) keys.clearRecoveryAge();
      return ring;
    }

    const age = await sealVaultKeychain(ring, recipients);
    await store.write({
      type: SEALED_TYPE,
      key: KEYCHAIN_KEY,
      body: {
        v: 2,
        kind: "keychain",
        kv: ring.currentKv,
        pubs: [...sortedPubs],
        ...(ring.recoveryRecipient ? { recovery: ring.recoveryRecipient } : {}),
        age,
      },
    });
    if (selfEnrolled) keys.clearRecoveryAge();
    return ring;
  }

  /** Rotates the account's `VaultKeyring` to `currentKv + 1` and publishes a fresh `me/box("keychain")` excluding revoked keys. */
  async rotateVault(): Promise<VaultKeyring> {
    const keys = this.home.get("keys");
    if (!keys?.did()) throw new Error("the keys are locked");
    await this.settleKeychain();
    const current = keys.vaultKeyring();
    if (!current) throw new Error("this device holds no decoupled vault keyring to rotate");
    const next = rotateVaultKeyring(current);
    keys.adoptKeyring(next);
    await this.syncKeychain();
    return next;
  }

  /** Encrypts a private file with a one-time `age` STREAM key, stores ciphertext in `zu-blob`, and seals capability metadata in `me/box`. */
  async sealPrivateFile(input: SealedPrivateFileInput): Promise<SealedPrivateFileMeta> {
    const store = this.home.get("store");
    const files = this.home.get("files");
    const keys = this.home.get("keys");
    if (!store || !files || !keys?.seals()) throw new Error("private file sealing is unavailable");
    const plainDigest = toHex(sha256(input.bytes));
    const { fileIdentity, cipher } = await sealAgeBlob(input.bytes);
    const kept = await files.put(cipher, "application/octet-stream");
    await store.sealed(input.slot).write(
      {
        v: 2,
        kind: "pod.file",
        name: input.name,
        mime: input.mime,
        size: input.bytes.length,
        cid: kept.cid,
        fileIdentity,
        sha256: plainDigest,
      },
      [kept.ref],
    );
    return {
      slot: input.slot,
      name: input.name,
      mime: input.mime,
      size: input.bytes.length,
      cid: kept.cid,
      sha256: plainDigest,
    };
  }

  /** Opens and verifies an `age`-encrypted private file referenced by `me/box` slot `slot`. */
  async openPrivateFile(slot: string): Promise<OpenedPrivateFile | undefined> {
    const store = this.home.get("store");
    const files = this.home.get("files");
    const keys = this.home.get("keys");
    const who = this.me();
    if (!store || !files || !keys || who === "") return undefined;
    await this.s.settlingKeychain;
    if (!keys.vaultKeyring()) {
      await store.want({ by: who, type: SEALED_TYPE }).catch(() => undefined);
      await this.settleKeychain();
    }
    if (!keys.seals()) return undefined;
    let versions = await store.sealed(slot).read();
    if (versions.length === 0) {
      await store.want({ by: who, type: SEALED_TYPE }).catch(() => undefined);
      await this.settleKeychain();
      versions = await store.sealed(slot).read();
    }
    const top = versions[0];
    if (
      top?.kind !== "pod.file" ||
      typeof top.cid !== "string" ||
      typeof top.fileIdentity !== "string" ||
      typeof top.name !== "string" ||
      typeof top.mime !== "string" ||
      typeof top.size !== "number" ||
      typeof top.sha256 !== "string"
    ) {
      return undefined;
    }
    const cipher = await files.read(top.cid);
    if (!cipher) return undefined;
    const bytes = await openAgeBlob(cipher, top.fileIdentity);
    if (bytes.length !== top.size || toHex(sha256(bytes)) !== top.sha256) {
      throw new Error("private file plaintext failed SHA-256 integrity verification");
    }
    return {
      slot,
      name: top.name,
      mime: top.mime,
      size: top.size,
      cid: top.cid,
      sha256: top.sha256,
      bytes,
    };
  }

  scopeQuery(caller: string | undefined, q: RecordQuery): ScopedQueryRule {
    return scopePodQuery(caller, this.activeCity(), q);
  }

  checkWrite(caller: string | undefined, to: string | undefined, type: string): string | undefined {
    return checkPodWriteTarget(caller, this.activeCity(), to, type);
  }

  scopeUnitId(caller: string, unitKey: string): string {
    return scopePodUnitId(caller, this.activeCity(), unitKey);
  }

  encodeDataKey(caller: string | undefined, space: string, key: string): string {
    return encodePodDataKey(caller, space, this.activeCity(), this.ownCity(), key);
  }

  filterDataItems(
    caller: string | undefined,
    space: string,
    items: readonly { readonly key: string; readonly value: ValueMap }[],
  ): { key: string; value: ValueMap }[] {
    return filterPodDataItems(caller, space, this.activeCity(), this.ownCity(), items);
  }

  /** Live `ctx.data` space handles attached to the Personal Pod (never includes `health`). */
  dataSpaces(): readonly DataSpaceHandle[] {
    const store = this.home.get("store");
    if (!store) return [];
    return store.dataSpaces().filter((s) => isPodAttachedSpace(s.space));
  }

  private now(): number {
    return clockNow(this.home.get("clock"));
  }

  /** Records a deliberate removal of `cityDid` from the device's kept cities so it roams via `me/box`. */
  noteCityRemoved(cityDid: string): void {
    if (!isDid(cityDid)) return;
    const prev = this.s.localChoices[cityDid];
    const at = Math.max(this.now(), (prev?.at ?? 0) + 1);
    delete this.s.lastObservedPlaces[cityDid];
    this.s.localChoices = {
      ...this.s.localChoices,
      [cityDid]: {
        at,
        on: false,
        since: prev?.since ?? at,
      },
    };
  }

  private captureLocalPlaces(): void {
    const places = this.home.get("places");
    if (!places || typeof places.list !== "function") return;
    const list = places.list();
    for (const p of list) {
      const observed = observedPlaceBase(p);
      const lastObs = this.s.lastObservedPlaces[p.did];
      if (lastObs !== undefined && samePlaceBase(lastObs, observed)) continue;
      this.s.lastObservedPlaces[p.did] = observed;
      const prev = this.s.localChoices[p.did];
      const standing = p.standing ?? prev?.standing;
      const quiet = p.quiet ?? prev?.quiet;
      const host = p.host ?? prev?.host;
      const handle = p.handle ?? prev?.handle;
      const name = p.name ?? prev?.name;
      const about = p.about ?? prev?.about;
      const since = prev?.on === true ? prev.since : p.since;
      const nextBase: ObservedPlaceBase = {
        on: true,
        since,
        ...(standing === undefined ? {} : { standing }),
        ...(quiet === undefined ? {} : { quiet }),
        ...(host === undefined ? {} : { host }),
        ...(handle === undefined ? {} : { handle }),
        ...(name === undefined ? {} : { name }),
        ...(about === undefined ? {} : { about }),
      };
      if (prev && samePlaceBase(prev, nextBase)) continue;
      const at = Math.max(this.now(), (prev?.at ?? 0) + 1);
      this.s.localChoices = {
        ...this.s.localChoices,
        [p.did]: { at, ...nextBase },
      };
    }
  }

  private clearSessionPlaces(): void {
    if (!this.s.bootedIdentity || !this.home.get("nodeStorage", false)) return;
    this.s.owner = undefined;
    this.s.anchor = "";
    this.s.unanchored = false;
    this.s.pendingAnchor = undefined;
    this.s.localChoices = {};
    this.s.lastObservedPlaces = {};
    this.s.seededPlaces = false;
    this.s.signedPlaces = undefined;
    this.s.refusedPlacesAtOnce = false;
    this.s.adoptingPlaces = true;
    try {
      this.home.get("places")?.resetSession();
    } finally {
      this.s.adoptingPlaces = false;
    }
  }

  syncPlaces(mode: "read" | "write"): Promise<void> {
    const owner = this.me();
    const done = this.s.settlingPlaces.then(async () => {
      if (owner !== this.me()) throw new Error("Account changed. Try again.");
      await this.settlePlaces(mode);
      if (owner !== this.me()) throw new Error("Account changed. Try again.");
    });
    this.s.settlingPlaces = done.catch((err: unknown) => this.home.logger("pod").debug(err));
    return done;
  }

  private async settlePlaces(mode: "auto" | "read" | "write" = "auto"): Promise<void> {
    if (this.s.stopped) return;
    const keys = this.home.get("keys");
    const store = this.home.get("store");
    const places = this.home.get("places") as PlacesService | undefined;
    const did = keys?.did();
    if (!did || !keys?.seals() || !store || !places || typeof places.list !== "function") {
      if (mode === "write") throw new Error("Unable to save city settings. Unlock your account and try again.");
      return;
    }
    if (mode === "auto" && !places.shown && !places.own && this.s.anchor === "" && !this.s.unanchored) return;

    this.s.owner ??= did;
    if (did !== this.s.owner) {
      if (mode !== "auto") throw new Error("Account changed. Try again.");
      return;
    }

    const slot = store.sealed(PLACES_SLOT);
    const versions = await slot.read({ localOnly: true });
    if (did !== this.me() || this.s.stopped) return;
    const { state: folded, anchorAt: foldedAnchorAt } = foldPlacesVersionsWithMeta(versions);
    const foldedAnchorClosed = folded.anchor !== undefined && folded.anchor !== "" && places.get?.(folded.anchor)?.closed !== undefined;

    let nextAnchorAt = Math.max(this.s.localAnchorAt, foldedAnchorAt);
    let resolvedAnchor: string | undefined;
    if (this.s.pendingAnchor !== undefined) {
      resolvedAnchor = this.s.pendingAnchor;
    } else if (folded.anchor !== undefined && !foldedAnchorClosed && (foldedAnchorAt >= this.s.localAnchorAt || this.s.anchor === "")) {
      resolvedAnchor = folded.anchor;
    } else if (foldedAnchorClosed) {
      resolvedAnchor =
        this.s.anchor !== "" && places.get?.(this.s.anchor)?.closed === undefined ? this.s.anchor : (this.pickInitialAnchor() ?? "");
      if (resolvedAnchor !== "" && resolvedAnchor !== folded.anchor) {
        nextAnchorAt = Math.max(nextAnchorAt, clockNow(this.home.get("clock"))) + 1;
      }
    } else if (this.s.unanchored) {
      resolvedAnchor = "";
    } else if (this.s.anchor !== "") {
      resolvedAnchor = this.s.anchor;
    } else {
      resolvedAnchor = this.pickInitialAnchor();
    }
    const prevAnchor = this.s.anchor;
    const prevUnanchored = this.s.unanchored;
    this.s.localAnchorAt = nextAnchorAt;
    if (resolvedAnchor !== undefined && (resolvedAnchor === "" || isDid(resolvedAnchor))) {
      this.applyAnchor(resolvedAnchor);
    }
    const anchorMovedToCity = !this.s.unanchored && this.s.anchor !== "" && (prevUnanchored || prevAnchor !== this.s.anchor);
    const syncMovedAnchor = (): void => {
      if (!anchorMovedToCity) return;
      void this.queueUnaddressedPersonalRecords(did)
        .then(() => this.pullPersonalRecords(did))
        .catch((err: unknown) => this.home.logger("pod").debug(err));
    };

    const preMergedCities = mergePodPlaceChoices(folded.cities, this.s.localChoices);
    this.s.localChoices = preMergedCities;

    this.s.adoptingPlaces = true;
    try {
      const currentDids = new Set(places.list().map((p) => p.did));
      for (const [cityDid, choice] of Object.entries(preMergedCities)) {
        if (choice.on) {
          if (!currentDids.has(cityDid)) {
            places.add?.(keptCityFromChoice(cityDid, choice));
          } else if (
            choice.standing !== undefined ||
            choice.quiet !== undefined ||
            choice.host !== undefined ||
            choice.handle !== undefined ||
            choice.name !== undefined ||
            choice.about !== undefined
          ) {
            places.note?.(cityDid, {
              ...(choice.standing === undefined ? {} : { standing: choice.standing }),
              ...(choice.quiet === undefined ? {} : { quiet: choice.quiet }),
              ...(choice.host === undefined ? {} : { host: choice.host }),
              ...(choice.handle === undefined ? {} : { handle: choice.handle }),
              ...(choice.name === undefined ? {} : { name: choice.name }),
              ...(choice.about === undefined ? {} : { about: choice.about }),
            });
          }
        } else if (currentDids.has(cityDid) && cityDid !== places.own && cityDid !== places.shown && cityDid !== this.s.anchor) {
          places.remove?.(cityDid);
          delete this.s.lastObservedPlaces[cityDid];
        }
      }
    } finally {
      this.s.adoptingPlaces = false;
    }

    for (const p of places.list()) {
      if (preMergedCities[p.did]?.on === true || (!this.s.seededPlaces && folded.cities[p.did] !== undefined)) {
        this.s.lastObservedPlaces[p.did] = observedPlaceBase(p);
      }
    }
    this.s.seededPlaces = true;
    if (mode === "read" || (mode === "auto" && this.s.pendingAnchor === undefined && this.home.get("nodeStorage", false))) return;
    this.captureLocalPlaces();
    const mergedCities = mergePodPlaceChoices(folded.cities, this.s.localChoices);
    this.s.localChoices = mergedCities;

    const nextState: PodPlacesState = {
      ...(this.s.unanchored ? { anchor: "" } : this.s.anchor !== "" ? { anchor: this.s.anchor } : {}),
      cities: mergedCities,
    };
    const whole = stablePlacesJson(nextState, nextAnchorAt);
    const allVersionsAgree =
      versions.length > 0 && versions.every((v) => stablePlacesJson(parsePlacesVersion(v), parsePlacesVersionAt(v)) === whole);
    if ((nextState.anchor === undefined && Object.keys(mergedCities).length === 0) || allVersionsAgree) {
      this.s.pendingAnchor = undefined;
      syncMovedAnchor();
      return;
    }
    const currentAnchorSync = this.anchorSync();
    if (
      versions.length === 0 &&
      this.s.pendingAnchor === undefined &&
      !this.s.unanchored &&
      this.s.anchor !== "" &&
      this.activeCity() !== "" &&
      this.s.anchor !== this.activeCity() &&
      currentAnchorSync !== undefined &&
      !currentAnchorSync.hasSynced({ by: did, type: SEALED_TYPE })
    ) {
      syncMovedAnchor();
      if (mode === "write") throw new Error("Wait for the first city sync to finish and try again.");
      return;
    }

    if (
      mode === "auto" &&
      whole === this.s.signedPlaces &&
      (this.s.refusedPlacesAtOnce || ((await slot.refused({ localOnly: true })) ?? "stale") !== "stale")
    ) {
      this.s.pendingAnchor = undefined;
      syncMovedAnchor();
      return;
    }
    this.s.signedPlaces = whole;
    this.s.refusedPlacesAtOnce = false;
    try {
      await slot.write(serializePlacesState(nextState, nextAnchorAt));
      this.s.pendingAnchor = undefined;
      syncMovedAnchor();
    } catch (err) {
      const word = (err as { word?: unknown } | null)?.word;
      if (mode === "auto" && err instanceof Error && err.message.includes("may not sign")) {
        this.s.pendingAnchor = undefined;
        return;
      }
      this.s.refusedPlacesAtOnce = typeof word === "string" && word !== "stale";
      throw err;
    }
  }

  private selfSealer(): SelfSealer | undefined {
    const keys = this.home.get("keys");
    const did = keys?.did();
    if (!keys || !did || !keys.seals()) return undefined;
    return {
      did,
      seal: (plain, bound) => keys.sealOwn(plain, bound),
      open: async (sealed, bound) => (await keys.openOwn(sealed, bound)) ?? (await keys.openLegacyOwn(sealed, bound)),
    };
  }

  private checker(): { resolver: DidResolver; dev: boolean } {
    const loader = this.home.get("loader") as PolLoader | undefined;
    const storeRow = Object.values(loader?.store ?? {}).find((entry) => entry.options.name === "@pol/device/store");
    const storeConfig = (storeRow?.options.config ?? {}) as { directory?: unknown; dev?: unknown };
    const store = this.home.get("store");
    const dev = storeConfig.dev === true;
    const directory =
      typeof storeConfig.directory === "string"
        ? storeConfig.directory
        : typeof store?.directory === "string" && store.directory !== ""
          ? store.directory
          : DEFAULT_DIRECTORY;
    if (store && typeof store.resolverFor === "function") {
      return { resolver: store.resolverFor(directory, dev), dev };
    }
    if (store?.resolver && store.directory.replace(/\/$/, "") === directory.replace(/\/$/, "")) {
      return { resolver: store.resolver, dev };
    }
    this.s.resolver ??= new DidResolver({ directory: directory.replace(/\/$/, ""), dev, refreshMs: 0 });
    return { resolver: this.s.resolver, dev };
  }

  async foldRecords(): Promise<PodFoldView> {
    const store = this.home.get("store");
    const unit = podRecordsUnit(0);
    let acc = unit.init();
    if (!store) return unit.view(acc);
    for (const r of await store.localQuery({ all: true })) acc = unit.apply(acc, r);
    return unit.view(acc);
  }

  /** Why a record does not check, or undefined when it does. `earlier` gives the `at` of records checked before it and not kept yet. */
  async verdictOf(header: Header, body: ValueMap | undefined, earlier?: ReadonlyMap<string, number | bigint>): Promise<string | undefined> {
    const store = this.home.get("store");
    const { resolver, dev } = this.checker();
    try {
      await store?.reach([header]);
      const verdict = await verifyRecord(header, {
        isKeyOf: (by, pub, at) => this.home.bail("store/is-key", by, pub, at) ?? resolver.isKeyOf(by, pub, at),
        atOf: (c) => earlier?.get(c.toString()) ?? store?.lookup(c.toString())?.at,
        dev,
      });
      if (!verdict.ok) return WHY[verdict.invalid];
    } catch (err) {
      if (err instanceof ResolveError && err.failure === "unavailable") return "unreachable";
      if (err instanceof ResolveError) return WHY.gone;
      throw err;
    }
    if (body !== undefined && !bodyMatches(header, encode(body))) return WHY.body;
    return undefined;
  }

  private async collectExportSet(options: PodExportOptions = {}) {
    const scope = options.scope ?? "mine";
    const includeFiles = options.includeFiles !== false;
    const city = options.city;
    const includeLocalData = city === undefined && options.includeLocalData !== false;
    const store = this.home.get("store") as RecordClient | undefined;
    const keys = this.home.get("keys");
    const folded = await this.foldRecords();
    const who = this.me();
    const seals = who !== "" && keys?.seals() === true;
    const myOldIds = who !== "" ? (folded.v02Claims.get(who) ?? new Set<string>()) : new Set<string>();

    const records: OutgoingRecord[] = [];
    const blobRefs = new Map<string, string>();

    const collectSealedRecordBlobs = async (header: Header, body: ValueMap | undefined): Promise<void> => {
      if (!includeFiles || !seals || !keys || header.type !== SEALED_TYPE || header.by !== who || header.to !== undefined) return;
      const box = body?.box;
      if (!(box instanceof Uint8Array)) return;
      const plain = await keys.openOwn(box, utf8(`${who}\n${SEALED_TYPE}\n${header.key}`), kvOfBody(body));
      if (!plain) return;
      try {
        const decoded = decode(plain);
        if (isValueMap(decoded)) {
          for (const b of collectPodBlobs(decoded).values()) blobRefs.set(b.cid, b.mime);
        }
      } catch {
        return;
      }
    };

    for (const item of folded.items) {
      if (city !== undefined && item.header.to !== city) continue;
      const keep =
        scope === "all" ||
        (who !== "" && item.header.by === who) ||
        (who !== "" && item.v02Author !== undefined && myOldIds.has(item.v02Author));
      if (!keep) continue;
      records.push({ header: item.header, body: item.body });
      if (includeFiles) {
        for (const b of item.blobs) blobRefs.set(b.cid, b.mime);
        await collectSealedRecordBlobs(item.header, item.body);
      }
    }
    if (store) {
      for (const { entry } of store.refused()) {
        if (city !== undefined && entry.header.to !== city) continue;
        if (scope !== "all" && (who === "" || entry.header.by !== who)) continue;
        const body = await store.bodyOf(entry);
        records.push({ header: entry.header, body });
        if (includeFiles && body) {
          for (const b of collectPodBlobs(body).values()) blobRefs.set(b.cid, b.mime);
          await collectSealedRecordBlobs(entry.header, body);
        }
      }
    }

    let sealedSpaces: SealedSpacesBundle | undefined;
    if (includeLocalData) {
      const spaceDumps: { space: string; items: readonly DataItem[] }[] = [];
      for (const handle of this.dataSpaces()) {
        const items = await handle.exportItems(this.home);
        spaceDumps.push({ space: handle.space, items });
        if (includeFiles) {
          for (const item of items) {
            for (const b of collectPodBlobs(item.value).values()) blobRefs.set(b.cid, b.mime);
          }
        }
      }
      const self = this.selfSealer();
      sealedSpaces = await sealSpaces(spaceDumps, {
        ...(options.passphrase === undefined ? {} : { passphrase: options.passphrase }),
        ...(self === undefined ? {} : { self }),
      });
    }

    const blobs: OutgoingBlob[] = [];
    const filesSvc = this.home.get("files");
    if (includeFiles && filesSvc) {
      for (const [cid, mime] of blobRefs) {
        const bytes = await filesSvc.bytesLocal(cid);
        if (!bytes) continue;
        const parsed = Cid.parse(cid);
        if (parsed.codec === RAW && parsed.matches(bytes)) {
          blobs.push({ cid: parsed, mime, bytes });
        }
      }
    }

    return { who, folded, records, blobs, sealedSpaces };
  }

  async exportCar(options: PodExportOptions = {}): Promise<readonly Uint8Array[]> {
    const { who, records, blobs, sealedSpaces } = await this.collectExportSet(options);
    return writePodCarChunks({
      by: who,
      at: this.now(),
      records,
      blobs,
      ...(sealedSpaces ? { spaces: sealedSpaces } : {}),
    });
  }

  async exportReadable(
    scope: PodExportScope = "mine",
    slotLabels: Readonly<Record<string, string>> = DEFAULT_SLOT_LABELS,
  ): Promise<string> {
    const store = this.home.get("store");
    const { who, records, blobs } = await this.collectExportSet({ scope, includeFiles: true, includeLocalData: false });
    const sealedSlots: { name: string; label: string; values: ValueMap[] }[] = [];
    if (store && who !== "" && this.home.get("keys")?.seals()) {
      for (const slotName of store.sealedSlots()) {
        const values = await store.sealed(slotName).read();
        if (values.length > 0) {
          sealedSlots.push({ name: slotName, label: slotLabels[slotName] ?? slotName, values });
        }
      }
    }
    return writeReadableBundle({
      by: who,
      at: this.now(),
      records,
      sealedSlots,
      blobs: blobs.map((b) => ({ cid: b.cid.toString(), mime: b.mime, size: b.bytes.length })),
    });
  }

  async buildMirrorFiles(options: PodExportOptions = {}): Promise<readonly PodMirrorFile[]> {
    const now = this.now();
    const includeLocalData = options.includeLocalData !== false;
    const store = this.home.get("store");
    const { who, records, blobs } = await this.collectExportSet({ ...options, includeLocalData: false });

    const localSeals: { space: string; bundle: SealedSpacesBundle }[] = [];
    if (includeLocalData) {
      const self = this.selfSealer();
      for (const handle of this.dataSpaces()) {
        const items = await handle.exportItems(this.home);
        if (items.length === 0) continue;
        const bundle = await sealSpaces([{ space: handle.space, items }], {
          ...(options.passphrase === undefined ? {} : { passphrase: options.passphrase }),
          ...(self === undefined ? {} : { self }),
        });
        if (bundle) localSeals.push({ space: handle.space, bundle });
      }
    }

    const byPath = new Map<string, OutgoingRecord[]>();
    for (const r of records) {
      if (r.header.type === SEALED_TYPE) continue;
      const k = `${r.header.by}\u0000${r.header.type}\u0000${r.header.key}`;
      const list = byPath.get(k) ?? [];
      list.push(r);
      byPath.set(k, list);
    }
    const activeRecords: OutgoingRecord[] = [];
    const headerByCid = new Map<string, Header>(records.map((r) => [recordCid(r.header).toString(), r.header]));
    const lookup = (id: string) => headerByCid.get(id) ?? store?.lookup(id);
    for (const list of byPath.values()) {
      const resolved = resolvePath(
        list.map((r) => ({ cid: recordCid(r.header), header: r.header })),
        lookup,
      );
      const winners = new Set(resolved.current.map((c) => c.cid.toString()));
      for (const r of list) {
        if (winners.has(recordCid(r.header).toString()) && r.header.body !== null) {
          activeRecords.push(r);
        }
      }
    }

    return buildMirrorFileTree({
      by: who,
      at: now,
      records,
      activeRecords,
      blobs,
      localSeals,
    });
  }

  async previewArchive(bytes: Uint8Array): Promise<PodImportPreview> {
    const parsed = parsePodArchive(bytes);
    const who = this.me();
    const cityDid = this.activeCity();
    const cityName = this.home.get("city")?.now().label ?? "";
    let syncCount = 0;
    for (const rec of parsed.records) {
      if (isPortableForCity(rec.header, who, cityDid)) syncCount += 1;
    }
    const spaceItems = (parsed.spaces?.boxes ?? []).reduce((sum, b) => sum + b.count, 0);
    const localOnlyCount = parsed.records.length - syncCount + spaceItems;
    return {
      totalItems: syncCount + localOnlyCount,
      syncCount,
      localOnlyCount,
      cityName,
      needsPassphrase: parsed.spaces?.mode === "passphrase",
    };
  }

  private async importParsed(parsed: ParsedPodArchive, options: PodImportOptions = {}): Promise<PodImportResult> {
    const store = this.home.get("store");
    if (!store) throw new Error("record store is not available");
    const refused: PodRefusal[] = [...parsed.refused];
    let recordsKept = 0;
    let recordsHeld = 0;
    let syncedRecords = 0;
    let localOnlyRecords = 0;

    const who = this.me();
    const cityDid = this.activeCity();
    const syncToCity = options.syncToCity !== false;
    const portableRecordIds: string[] = [];
    const portableBlobCids = new Set<string>();

    const carry = (rec: IncomingRecord): void => {
      if (syncToCity && isPortableForCity(rec.header, who, cityDid)) {
        portableRecordIds.push(rec.cid);
        if (rec.body) {
          for (const b of collectPodBlobs(rec.body).values()) portableBlobCids.add(b.cid);
        }
      } else {
        localOnlyRecords += 1;
      }
    };
    const page: IncomingRecord[] = [];
    const paged = new Map<string, number | bigint>();
    const keepPage = async (): Promise<void> => {
      if (page.length === 0) return;
      const taken = await store.acceptAll(
        page.map((rec) => (rec.body === undefined ? { header: rec.header } : { header: rec.header, body: rec.body })),
      );
      page.forEach((rec, i) => {
        const t = taken[i];
        if (t === "kept") {
          recordsKept += 1;
          carry(rec);
        } else if (t === "held") recordsHeld += 1;
        else refused.push({ id: rec.cid, why: t === "later" ? UNREACHABLE : WHY.sig });
      });
      page.length = 0;
      paged.clear();
    };
    for (const rec of parsed.records) {
      if (paged.has(rec.cid)) {
        recordsHeld += 1;
        carry(rec);
        continue;
      }
      if (store.has(rec.cid)) {
        if (rec.body !== undefined) await store.keepBody(rec.header, rec.body);
        recordsHeld += 1;
        carry(rec);
        continue;
      }
      const why = await this.verdictOf(rec.header, rec.body, paged);
      if (why !== undefined) {
        refused.push({ id: rec.cid, why: why === "unreachable" ? UNREACHABLE : why });
        continue;
      }
      page.push(rec);
      paged.set(rec.cid, rec.header.at);
      if (page.length >= IMPORT_PAGE) await keepPage();
    }
    await keepPage();

    let blobsKept = 0;
    let blobsHeld = 0;
    const filesSvc = this.home.get("files");
    if (filesSvc) {
      for (const blob of parsed.blobs) {
        const queueBlob = syncToCity && portableBlobCids.has(blob.cid);
        const res = await filesSvc.accept(blob.cid, blob.bytes, blob.mime, queueBlob);
        if (res === "kept") blobsKept += 1;
        else if (res === "held") blobsHeld += 1;
        else refused.push({ id: blob.cid, why: "Attachment bytes do not match the CID hash." });
      }
    }

    if (syncToCity && portableRecordIds.length > 0) {
      await store.queueAll(portableRecordIds);
      if (filesSvc && portableBlobCids.size > 0) {
        await filesSvc.queueAll([...portableBlobCids]);
      }
      syncedRecords = portableRecordIds.length;
    }

    let localItemsRestored = 0;
    let needsPassphrase = false;
    const spaceBundles: readonly SealedSpacesBundle[] = parsed.extraSpaces ? parsed.extraSpaces : parsed.spaces ? [parsed.spaces] : [];
    const bySpace = new Map(this.dataSpaces().map((s) => [s.space, s]));
    const self = this.selfSealer();

    for (const bundle of spaceBundles) {
      const opened = await openSpaces(bundle, {
        ...(options.passphrase === undefined ? {} : { passphrase: options.passphrase }),
        ...(self === undefined ? {} : { self }),
        exporterDid: parsed.exporterDid,
      });
      if (!opened.ok) {
        if (opened.needsPassphrase) needsPassphrase = true;
        refused.push({ id: "ctx.data", why: opened.why, ...(opened.words ? { words: opened.words } : {}) });
      } else {
        for (const sp of opened.spaces) {
          const target = bySpace.get(sp.space);
          if (!target) {
            const words = { s: "Local space “{space}” is not enabled on this device.", values: { space: sp.space } };
            refused.push({ id: `space:${sp.space}`, why: fillWords(words.s, words.values), words });
            continue;
          }
          localItemsRestored += await target.importItems(this.home, sp.items);
        }
      }
    }

    return {
      format: parsed.format,
      recordsKept,
      recordsHeld,
      blobsKept,
      blobsHeld,
      localItemsRestored,
      syncedRecords,
      localOnlyRecords,
      needsPassphrase,
      refused,
    };
  }

  async importArchive(bytes: Uint8Array, options: PodImportOptions = {}): Promise<PodImportResult> {
    return this.importParsed(parsePodArchive(bytes), options);
  }

  async importDiskBlocks(input: PodDiskBlocks): Promise<PodImportResult> {
    return this.importParsed(parseDiskBlocks(input), { syncToCity: true });
  }

  async syncPortableToCity(): Promise<{ readonly queuedRecords: number; readonly queuedFiles: number }> {
    const store = this.home.get("store");
    const who = this.me();
    const cityDid = this.activeCity();
    if (!store || who === "") return { queuedRecords: 0, queuedFiles: 0 };
    const folded = await this.foldRecords();
    const ids: string[] = [];
    const blobCids = new Set<string>();
    for (const item of folded.items) {
      if (!isPortableForCity(item.header, who, cityDid)) continue;
      ids.push(item.id);
      for (const b of item.blobs) blobCids.add(b.cid);
    }
    if (ids.length > 0) await store.queueAll(ids);
    const filesSvc = this.home.get("files");
    const queuedFiles = filesSvc ? await filesSvc.queueAll([...blobCids]) : 0;
    return { queuedRecords: ids.length, queuedFiles };
  }

  async clearLocalType(space: string, type: string): Promise<number> {
    if (!isPodAttachedSpace(space)) return 0;
    const target = this.dataSpaces().find((s) => s.space === space);
    if (!target) return 0;
    return target.clearType(this.home, type);
  }

  /**
   * Evicts foreign-authored public cache records (`by !== me && to === cityDid`),
   * leaving all personal originals (`by === me`) and unaddressed records intact.
   */
  async clearCityCache(cityDid: string): Promise<number> {
    const store = this.home.get("store");
    if (!store || !isDid(cityDid)) return 0;
    return store.purgeForeignCache(cityDid, this.me());
  }

  /**
   * Removes from this device every record written to a city but those the city signed itself (its card, which says
   * whether it is closed and what it is called), at the person's word (设置 › 城 of a closed city, zumind 0184).
   * Records of other cities and records written to no city stay; nothing is sent to any host. Answers how many went.
   */
  async removeCityData(cityDid: string): Promise<number> {
    const store = this.home.get("store");
    if (!store || !isDid(cityDid)) return 0;
    return store.purgeForeignCache(cityDid, cityDid);
  }

  async recoverFromHost(): Promise<{ readonly before: number; readonly after: number }> {
    const places = this.home.get("places");
    const anchorDid = this.anchor();
    const anchorSync = anchorDid !== "" ? places?.syncOf?.(anchorDid) : undefined;
    const shownSync = this.home.get("sync");
    if (!shownSync || this.home.get("link")?.state === "down") throw new Error(OFFLINE);
    const before = (await this.foldRecords()).items.length;
    const who = this.me();
    if (who !== "") {
      if (anchorSync && anchorSync !== shownSync) {
        await anchorSync.want({ by: who }).catch(() => undefined);
        await anchorSync.now().catch(() => undefined);
      }
      await shownSync.want({ by: who });
    }
    await shownSync.now();
    if (this.home.get("link")?.state === "down") throw new Error(OFFLINE);
    const after = (await this.foldRecords()).items.length;
    return { before, after };
  }

  async pinMissingFiles(): Promise<{ readonly fetched: number; readonly stillMissing: number }> {
    const filesSvc = this.home.get("files");
    if (!filesSvc) return { fetched: 0, stillMissing: 0 };
    const folded = await this.foldRecords();
    const who = this.me();
    const myOldIds = who !== "" ? (folded.v02Claims.get(who) ?? new Set<string>()) : new Set<string>();
    const cids = new Set<string>();
    for (const item of folded.items) {
      if (who === "" || item.header.by === who || (item.v02Author !== undefined && myOldIds.has(item.v02Author))) {
        for (const b of item.blobs) cids.add(b.cid);
      }
    }
    let fetched = 0;
    let stillMissing = 0;
    for (const cid of cids) {
      if ((await filesSvc.bytesLocal(cid)) !== undefined) continue;
      const got = await filesSvc.read(cid);
      if (got !== undefined) fetched += 1;
      else stillMissing += 1;
    }
    return { fetched, stillMissing };
  }

  async verifyAll(): Promise<PodCheckResult> {
    const folded = await this.foldRecords();
    let passed = 0;
    let unchecked = 0;
    const failed: { id: string; type: string; why: string }[] = [];
    for (const item of folded.items) {
      const why = await this.verdictOf(item.header, item.body);
      if (why === undefined) passed += 1;
      else if (why === "unreachable") unchecked += 1;
      else failed.push({ id: item.id, type: item.header.type, why });
    }
    return { passed, unchecked, failed };
  }

  /** Creates a per-DID isolated (`pod-fs:<did>`) Pull-Before-Push folder controller. */
  createFolderController(target: PodMirrorTarget): PodFolderController {
    return createPodFolderController(target, this.meCell, () => this.now());
  }

  /** Safely disconnects disk handles and deletes `did`'s browser-sandboxed Pod stores without touching OS disk files or `health`. */
  async purgeAccount(did: string): Promise<void> {
    await purgePodStorage(did);
  }
}

export default PodService;

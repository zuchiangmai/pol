// Unified Personal Pod kernel service (`@pol/pod`, `ctx.pod`).
//
// Responsibilities:
// 1. One Account, One Pod: manages the active account's personal truth store,
//    Pod-attached local spaces (strictly excluding standalone `health`), and
//    per-city public record caches.
// 2. Middle Layer (`Apps <-> Pod <-> Public Domain`): supplies city-scoping
//    gatekeepers (`scopeQuery`, `checkWrite`, `scopeUnitId`, `encodeDataKey`,
//    `filterDataItems`) enforced inside kernel operations.
// 3. First-City Roaming Sync (`homeCity` anchor): synchronizes the person's
//    kept cities and anchor DID across devices via the self-sealed `me/box`
//    ("places") slot routed through the first city host.
// 4. Portability & Disk Mirroring: DASL `.car` v1 export/import, human JSON
//    export, per-city cache eviction (`clearCityCache`), safe per-DID
//    (`pod-fs:<did>`) Pull-Before-Push folder mirroring, and `purgeAccount`.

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
  readPodAnchor,
  writePodAnchor,
} from "@pol/contract/pod";
import type { RecordQuery } from "@pol/contract/records";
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
import type { DataItem, DataSpaceHandle, RecordClient } from "@pol/device";
import type { PlacesService } from "@pol/places";
import {
  bodyMatches,
  Cid,
  DidResolver,
  decode,
  encode,
  type Header,
  type Invalid,
  isDid,
  isValueMap,
  RAW,
  ResolveError,
  recordCid,
  resolvePath,
  utf8,
  type ValueMap,
  verifyRecord,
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
  keptCityFromChoice,
  PLACES_SLOT,
  parsePlacesVersion,
  serializePlacesState,
  stablePlacesJson,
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
    /** Emitted when the account's first-city sync anchor (`homeCity`) is established or updated. */
    "pod/anchor"(anchor: string): void;
  }
}

export type PodExportScope = "mine" | "all";

export interface PodExportOptions {
  readonly scope?: PodExportScope;
  /**
   * Only the records written to this city, by its DID (设置 › 城 for a closed city, zumind 0184), and the files they
   * refer to; no records of other cities, none written to no city, and no device-only spaces.
   */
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
  /** Initial first-city sync anchor (`homeCity` DID) when known at boot. */
  readonly anchor?: string;
}

const DEFAULT_DIRECTORY = "https://plc.zuzalu.ink";
const SEALED_TYPE = "me/box";
const OFFLINE = "无法连接到本城，请联网后再试。";
const UNREACHABLE = "现在读不到签名者的钥匙，联网后再试一次。";
/** How many records of an archive are kept in one write. */
const IMPORT_PAGE = 500;

const WHY: Readonly<Record<Invalid | "body" | "gone", string>> = {
  shape: "不是一条记录。",
  did: "签名者或收件人不是认得的身份。",
  path: "类型或键写得不对。",
  prev: "它跟着的记录写得不对。",
  sig: "签名对不上。",
  pub: "签名的钥匙不是签名者的钥匙。",
  at: "时间不晚于它跟着的记录。",
  body: "正文和它的指纹对不上。",
  gone: "签名者的身份查不到。",
};

const DEFAULT_SLOT_LABELS: Readonly<Record<string, string>> = {
  apps: "已装应用",
  places: "漫游城邦",
  own: "迁入记录",
  people: "联系人与备注",
};

function webStorage(): PodWebStorage | undefined {
  try {
    return (globalThis as { localStorage?: PodWebStorage }).localStorage;
  } catch {
    return undefined;
  }
}

/** Portable sync filter: only records signed by `me` with no `to` or `to === currentCityDid` (or `to === anchorCityDid`). */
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
    owner: undefined as string | undefined,
    localChoices: {} as Record<string, PodPlaceChoice>,
    seededPlaces: false,
    signedPlaces: undefined as string | undefined,
    refusedPlacesAtOnce: false,
    settlingPlaces: Promise.resolve(),
    adoptingPlaces: false,
    stopped: false,
    /** A resolver of the Pod's own, made only on a device with no store to share one. */
    resolver: undefined as DidResolver | undefined,
  };

  constructor(ctx: Context, config: PodConfig = {}) {
    super(ctx, "pod");
    this.home = ctx;
    this.tableEngine = new PodTableEngine(ctx, { activeCity: () => this.activeCity(), me: () => this.me() });
    if (config.anchor && isDid(config.anchor)) this.s.anchor = config.anchor;

    const schedulePlaces = (): void => {
      if (this.s.stopped || this.s.adoptingPlaces) return;
      this.s.settlingPlaces = this.s.settlingPlaces
        .then(() => this.settlePlaces())
        .catch((err: unknown) => this.home.logger("pod").debug(err));
    };

    ctx.on("keys/loaded", (did) => {
      this.meCell.set(did);
      const cached = readPodAnchor(did, webStorage());
      if (cached && this.s.anchor === "") {
        this.applyAnchor(cached);
      } else if (this.s.anchor === "") {
        const initial = this.ownCity() || this.activeCity();
        if (isDid(initial)) this.applyAnchor(initial);
      }
      // Pull the person's unaddressed records (`me/box` slots) from their first-city sync anchor when online.
      void this.pullPersonalRecords(did);
      schedulePlaces();
    });

    ctx.on("places/changed", () => {
      if (this.s.adoptingPlaces) return;
      if (this.s.seededPlaces) this.captureLocalPlaces();
      schedulePlaces();
    });

    ctx.on("internal/service", (svc) => {
      if (svc === "store" || svc === "places") {
        this.wireSealedWatcher(schedulePlaces);
        schedulePlaces();
      }
    });

    ctx.effect(() => {
      this.meCell.set(this.me());
      this.wireSealedWatcher(schedulePlaces);
      schedulePlaces();
      return () => {
        this.s.stopped = true;
        this.tableEngine.dispose();
      };
    }, "pod");
  }

  // ---- Unified Pod Table Driver (`AppPod` surface + kernel introspection)

  query(spec: PodTableSpec, q?: PodTableQuery): Promise<PodRow[]> {
    return this.tableEngine.query(this.ctx, spec, q);
  }

  get(spec: PodTableSpec, key: string, options?: { readonly by?: string; readonly to?: string }): Promise<PodRow | undefined> {
    return this.tableEngine.get(this.ctx, spec, key, options);
  }

  put(spec: PodTableSpec, input: PodPutInput): Promise<void> {
    return this.tableEngine.put(this.ctx, spec, input);
  }

  remove(spec: PodTableSpec, input: PodRemoveInput): Promise<void> {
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

  // ---- Identity & city context

  /** Active person's DID (`""` while signed out). */
  me(): string {
    return this.home.get("keys")?.did() ?? "";
  }

  /** Currently displayed city DID (`""` when none). */
  activeCity(): string {
    const places = this.home.get("places");
    if (places && places.shown !== "") return places.shown;
    return this.home.get("city")?.now().did ?? "";
  }

  /** The host origin's own city DID (`""` when none). */
  ownCity(): string {
    const places = this.home.get("places");
    if (places && places.own !== "") return places.own;
    return this.activeCity();
  }

  /** First-city sync endpoint DID (`homeCity`) carrying unaddressed personal records (`me/box`). */
  anchor(): string {
    if (this.s.anchor !== "") return this.s.anchor;
    const who = this.me();
    const cached = who !== "" ? readPodAnchor(who, webStorage()) : undefined;
    if (cached) return cached;
    return this.ownCity() || this.activeCity();
  }

  /** Updates the account's sync anchor city DID (`homeCity`) and notifies `PlacesService` + `me/box`. */
  async setAnchor(cityDid: string): Promise<void> {
    if (!isDid(cityDid)) throw new RangeError(`not a city DID: ${cityDid}`);
    this.applyAnchor(cityDid);
    await this.settlePlaces();
  }

  private applyAnchor(cityDid: string): void {
    if (!isDid(cityDid) || this.s.anchor === cityDid) return;
    this.s.anchor = cityDid;
    const who = this.me();
    if (who !== "") writePodAnchor(who, cityDid, webStorage());
    this.home.get("places")?.setAnchor(cityDid);
    this.home.emit("pod/anchor", cityDid);
  }

  private async pullPersonalRecords(did: string): Promise<void> {
    if (!did) return;
    const store = this.home.get("store");
    if (!store) return;
    await store.want({ by: did, type: SEALED_TYPE }).catch(() => undefined);
  }

  // ---- Middle-layer gatekeepers (`Apps <-> @pol/pod <-> Public Domain`)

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

  // ---- Pod-attached local spaces (`health` strictly excluded)

  /** Live `ctx.data` space handles attached to the Personal Pod (never includes `health`). */
  dataSpaces(): readonly DataSpaceHandle[] {
    const store = this.home.get("store");
    if (!store) return [];
    return store.dataSpaces().filter((s) => isPodAttachedSpace(s.space));
  }

  // ---- Roaming `places` CRDT sync over `me/box`

  /** Records a deliberate removal of `cityDid` from the device's kept cities so it roams via `me/box`. */
  noteCityRemoved(cityDid: string): void {
    if (!isDid(cityDid)) return;
    const prev = this.s.localChoices[cityDid];
    const at = Math.max(Date.now(), (prev?.at ?? 0) + 1);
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
    if (!places) return;
    const list = places.list();
    for (const p of list) {
      const prev = this.s.localChoices[p.did];
      const standing = p.standing ?? prev?.standing;
      const quiet = p.quiet ?? prev?.quiet;
      const host = p.host ?? prev?.host;
      const handle = p.handle ?? prev?.handle;
      const name = p.name ?? prev?.name;
      const about = p.about ?? prev?.about;
      const since = prev?.on === true ? prev.since : p.since;
      const nextBase = {
        on: true,
        since,
        ...(standing === undefined ? {} : { standing }),
        ...(quiet === undefined ? {} : { quiet }),
        ...(host === undefined ? {} : { host }),
        ...(handle === undefined ? {} : { handle }),
        ...(name === undefined ? {} : { name }),
        ...(about === undefined ? {} : { about }),
      };
      if (
        prev &&
        prev.on === true &&
        prev.since === nextBase.since &&
        prev.standing === nextBase.standing &&
        prev.quiet === nextBase.quiet &&
        prev.host === nextBase.host &&
        prev.handle === nextBase.handle &&
        prev.name === nextBase.name &&
        prev.about === nextBase.about
      ) {
        continue;
      }
      const at = Math.max(Date.now(), (prev?.at ?? 0) + 1);
      this.s.localChoices = {
        ...this.s.localChoices,
        [p.did]: { at, ...nextBase },
      };
    }
  }

  private async settlePlaces(): Promise<void> {
    if (this.s.stopped) return;
    const keys = this.home.get("keys");
    const store = this.home.get("store");
    const places = this.home.get("places") as PlacesService | undefined;
    const did = keys?.did();
    if (!did || !keys?.seals() || !store || !places) return;
    if (places.shown === "" && places.own === "" && this.s.anchor === "") return;

    this.s.owner ??= did;
    if (did !== this.s.owner) return;

    const slot = store.sealed(PLACES_SLOT);
    const versions = await slot.read();
    const folded = foldPlacesVersions(versions);

    const resolvedAnchor = folded.anchor ?? (this.s.anchor !== "" ? this.s.anchor : undefined) ?? (places.own || places.shown || undefined);
    if (resolvedAnchor && isDid(resolvedAnchor)) {
      this.applyAnchor(resolvedAnchor);
    }

    this.s.localChoices = mergePodPlaceChoices(folded.cities, this.s.localChoices);
    this.s.seededPlaces = true;
    this.captureLocalPlaces();
    const mergedCities = mergePodPlaceChoices(folded.cities, this.s.localChoices);
    this.s.localChoices = mergedCities;

    // Apply remote cities into `PlacesService` without re-triggering a write cycle.
    this.s.adoptingPlaces = true;
    try {
      const currentDids = new Set(places.list().map((p) => p.did));
      for (const [cityDid, choice] of Object.entries(mergedCities)) {
        if (choice.on) {
          if (!currentDids.has(cityDid)) {
            places.add(keptCityFromChoice(cityDid, choice));
          } else if (choice.quiet !== undefined || choice.host !== undefined || choice.handle !== undefined || choice.name !== undefined) {
            places.note(cityDid, {
              ...(choice.quiet === undefined ? {} : { quiet: choice.quiet }),
              ...(choice.host === undefined ? {} : { host: choice.host }),
              ...(choice.handle === undefined ? {} : { handle: choice.handle }),
              ...(choice.name === undefined ? {} : { name: choice.name }),
            });
          }
        } else if (currentDids.has(cityDid) && cityDid !== places.own && cityDid !== places.shown && cityDid !== this.s.anchor) {
          places.remove(cityDid);
        }
      }
    } finally {
      this.s.adoptingPlaces = false;
    }

    const nextState: PodPlacesState = {
      ...(this.s.anchor !== "" ? { anchor: this.s.anchor } : {}),
      cities: mergedCities,
    };
    const newestVersion = versions[0] ? parsePlacesVersion(versions[0]) : { cities: {} };
    const whole = stablePlacesJson(nextState);
    if ((nextState.anchor === undefined && Object.keys(mergedCities).length === 0) || whole === stablePlacesJson(newestVersion)) {
      return;
    }

    if (whole === this.s.signedPlaces && (this.s.refusedPlacesAtOnce || ((await slot.refused()) ?? "stale") !== "stale")) {
      return;
    }
    this.s.signedPlaces = whole;
    this.s.refusedPlacesAtOnce = false;
    try {
      await slot.write(serializePlacesState(nextState));
    } catch (err) {
      const word = (err as { word?: unknown } | null)?.word;
      // If this row lacks `me/box` grant in a custom minimal test profile, quietly skip sealing.
      if (err instanceof Error && err.message.includes("may not sign")) return;
      this.s.refusedPlacesAtOnce = typeof word === "string" && word !== "stale";
      throw err;
    }
  }

  // ---- Archive, Disk Mirror, Inspection & Cache Eviction

  private selfSealer(): SelfSealer | undefined {
    const keys = this.home.get("keys");
    const did = keys?.did();
    if (!keys || !did || !keys.seals()) return undefined;
    return {
      did,
      seal: (plain, bound) => keys.sealOwn(plain, bound),
      open: (sealed, bound) => keys.openOwn(sealed, bound),
    };
  }

  /**
   * What records are checked with, as the store checks them: the store's resolver, which every part of the device
   * shares (one request for each signer, not one for each record), and the store row's `dev`.
   */
  private checker(): { resolver: DidResolver; dev: boolean } {
    const loader = this.home.get("loader") as PolLoader | undefined;
    const storeRow = Object.values(loader?.store ?? {}).find((entry) => entry.options.name === "@pol/device/store");
    const storeConfig = (storeRow?.options.config ?? {}) as { directory?: unknown; dev?: unknown };
    const dev = storeConfig.dev === true;
    const shared = this.home.get("store")?.resolver;
    if (shared) return { resolver: shared, dev };
    const directory = typeof storeConfig.directory === "string" ? storeConfig.directory : DEFAULT_DIRECTORY;
    this.s.resolver ??= new DidResolver({ directory, dev, refreshMs: 0 });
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
      // The store keeps in memory only the records that were asked for: the ones this header follows are read first.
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
    // One city's records are not the person's local spaces: those belong to no city.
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
      const plain = await keys.openOwn(box, utf8(`${who}\n${SEALED_TYPE}\n${header.key}`));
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
      at: Date.now(),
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
      at: Date.now(),
      records,
      sealedSlots,
      blobs: blobs.map((b) => ({ cid: b.cid.toString(), mime: b.mime, size: b.bytes.length })),
    });
  }

  async buildMirrorFiles(options: PodExportOptions = {}): Promise<readonly PodMirrorFile[]> {
    const now = Date.now();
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
    const lookup = (id: string) => store?.lookup(id);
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
    // Each record is checked in order, against the ones before it; those that check are kept a page at a time, in
    // one write each.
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
        else refused.push({ id: blob.cid, why: "附件内容与 CID 哈希不一致。" });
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
        refused.push({ id: "ctx.data", why: opened.why });
      } else {
        for (const sp of opened.spaces) {
          const target = bySpace.get(sp.space);
          if (!target) {
            refused.push({ id: `space:${sp.space}`, why: `当前设备未启用本机空间「${sp.space}」。` });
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
    const anchorSync = anchorDid !== "" ? places?.syncOf(anchorDid) : undefined;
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
    return createPodFolderController(target, this.meCell);
  }

  /** Safely disconnects disk handles and deletes `did`'s browser-sandboxed Pod stores without touching OS disk files or `health`. */
  async purgeAccount(did: string): Promise<void> {
    await purgePodStorage(did);
  }
}

export default PodService;

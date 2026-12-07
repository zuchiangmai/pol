import { cell, derive, keepFields, keepSame, POL_TYPES, type Source } from "@pol/app-kit";
import { compareCid, type ProjectionSource, type ProjectionState } from "@pol/app-kit/projection";
import type { KnownType } from "@pol/apps";
import { LISTING_TYPE, parseListing } from "@pol/contract/market";
import type { DataItem, RecordClient } from "@pol/device";
import { kindOf as classWord } from "@pol/locale/perm";
import { appTitle, domain, lang } from "@pol/locale/words";
import type { PodMirrorTarget, PodMirrorTargetSnapshot, PodService } from "@pol/pod";
import { Cid, decode, encode, type Header, isValueMap, KEYCHAIN_KEY, resolvePath, toJson, utf8, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { vaultCommands } from "./commands.ts";
import type {
  PodTableInfo,
  VaultCityMirror,
  VaultDiskInput,
  VaultDomain,
  VaultEntryDetail,
  VaultEntryItem,
  VaultGroup,
  VaultGroupIcon,
  VaultHostSpace,
  VaultImportOptions,
  VaultImportPreview,
  VaultMediaItem,
  VaultModel,
  VaultMonthBucket,
  VaultSample,
  VaultSealedSlot,
  VaultSnapshot,
  VaultSpaceSummary,
} from "./model.ts";
import { collectBlobs, type VaultFoldItem, type VaultFoldView, vaultRecordsUnit } from "./unit.ts";

const READ_MS = 200;
const SEALED_TYPE = "me/box";
const tVault = domain("pol-vault");
const tPerm = domain("pol-perm");
const tOs = domain("os");

function slotLabelsNow(): Readonly<Record<string, string>> {
  return {
    apps: tVault("Installed Apps"),
    places: tVault("Saved Cities"),
    own: tVault("Imported Records"),
    people: tVault("Contacts & Notes"),
    [KEYCHAIN_KEY]: tVault("Device Keychain"),
  };
}

function wordLabel(raw: string): string {
  const own = tVault(raw);
  if (own !== raw) return own;
  const perm = tPerm(raw);
  return perm !== raw ? perm : tOs(raw);
}

function translateAppName(short: string, raw: string): string {
  const named = appTitle(short, raw);
  return named !== raw ? named : wordLabel(raw);
}

function kvOfBody(body: ValueMap | undefined): number | undefined {
  const raw = body?.kv;
  if (typeof raw === "bigint") {
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= 1 ? n : undefined;
  }
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw >= 1 ? raw : undefined;
}

const IDENTITY_SYSTEM_TYPES: ReadonlySet<string> = new Set([
  "garden/name",
  "site/card",
  "city/role",
  "pol/passport",
  "v02/from",
  "upgrade/steps",
]);

const CITY_GOVERNANCE_TYPES: ReadonlySet<string> = new Set([
  "city/invite",
  "pol/city",
  "pol/card",
  "pol/svc",
  "v02/record",
  "v02/roster",
  "v02/link",
]);

const PUSH_SYSTEM_TYPES: ReadonlySet<string> = new Set(["app/listing", "app/withdrawal", "app/takedown", "app/default", "app/desk"]);

const POL_TYPE_SET: ReadonlySet<string> = new Set(POL_TYPES.map((d) => d.type));

const EMPTY_SNAPSHOT: VaultSnapshot = {
  settled: false,
  revision: 0,
  me: "",
  seals: false,
  cityDid: "",
  cityName: "",
  hostOrigin: "",
  hostSpace: undefined,
  rings: {
    device: { spaces: [], totalTypes: 0, totalItems: 0, totalBytes: 0 },
    self: { slots: [], records: 0, cipherBytes: 0 },
    public: { mine: 0, v02Mine: 0, others: 0, activePaths: 0, historyVersions: 0, removals: 0, bytes: 0 },
  },
  domains: [],
  groups: [],
  entries: [],
  knownRecordCids: [],
  media: { totalReferenced: 0, cachedCount: 0, missingCount: 0, cachedBytes: 0, pendingUpload: 0, items: [] },
  cities: [],
  timeline: [],
  tables: [],
};

function grantList(grants: Readonly<Record<string, unknown>>, group: string, field: string): readonly string[] {
  const section = grants[group];
  if (!isValueMap(section)) return [];
  const raw = section[field];
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function cleanText(raw: string, max = 64): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function summarizeCityRole(body: ValueMap): string | undefined {
  const kind = body.kind;
  const off = body.ok === false;
  if (kind === "resident") return off ? tVault("Left City") : tVault("Joined City");
  if (kind === "coordinator") return off ? tVault("Removed as Coordinator") : tVault("Appointed Coordinator");
  if (kind === "curator") return off ? tVault("Removed as Curator") : tVault("Appointed Curator");
  if (kind === "inviter") return off ? tVault("Removed as Inviter") : tVault("Appointed Inviter");
  return undefined;
}

function summarizeBody(type: string, key: string, body: ValueMap | undefined, removal: boolean): string {
  if (removal) return tVault("(Removed)");
  if (type === "garden/name") return `@${key}`;
  if (type === "city/role" && body) {
    const roleLabel = summarizeCityRole(body);
    if (roleLabel) return roleLabel;
  }
  if (type === "v02/from") return tVault("Legacy Identity Claim · {id}", { id: key.slice(0, 16) });
  if (!body) return key;
  for (const field of ["title", "name", "subject", "headline", "text", "content", "summary", "about", "note"]) {
    const v = body[field];
    if (typeof v === "string" && v.trim() !== "") return cleanText(v, 64);
  }
  if (type === "pol/passport") return tVault("City Passport");
  return key.slice(0, 32);
}

function summarizeBodySub(
  title: string,
  key: string,
  body: ValueMap | undefined,
  blobs: readonly { readonly mime: string }[],
  word: string,
): string {
  const parts: string[] = [];
  if (body) {
    for (const field of ["summary", "text", "content", "description", "about", "location", "place", "note", "url"]) {
      const v = body[field];
      if (typeof v === "string" && v.trim() !== "") {
        const cleaned = cleanText(v, 56);
        if (cleaned !== title) {
          parts.push(cleaned);
          break;
        }
      }
    }
  }
  if (blobs.length > 0) {
    const allImages = blobs.every((b) => b.mime.startsWith("image/"));
    const allAudio = blobs.every((b) => b.mime.startsWith("audio/"));
    parts.push(
      allImages
        ? tVault("{n, plural, one {# image} other {# images}}", { n: blobs.length })
        : allAudio
          ? tVault("{n, plural, one {# audio clip} other {# audio clips}}", { n: blobs.length })
          : tVault("{n, plural, one {# attachment} other {# attachments}}", { n: blobs.length }),
    );
  }
  if (parts.length > 0) return parts.join(" · ");
  return key !== title ? `${word} · ${key.slice(0, 28)}` : word;
}

function summarizeLocalItem(item: DataItem, word: string): { title: string; sub: string; at: number } {
  const { value, key, type } = item;
  let title = "";
  for (const field of ["title", "name", "label", "file", "metric", "subject"]) {
    const v = value[field];
    if (typeof v === "string" && v.trim() !== "") {
      title = cleanText(v, 56);
      break;
    }
  }
  if (title === "") title = word !== type ? word : key.slice(0, 36);

  const pairs: string[] = [];
  for (const [k, v] of Object.entries(value)) {
    if (k === "at" || k === "updatedAt" || k === "timestamp") continue;
    if (typeof v === "string" && v.trim() !== "" && cleanText(v, 56) !== title) {
      pairs.push(cleanText(v, 42));
    } else if (typeof v === "number" || typeof v === "boolean") {
      pairs.push(`${k} ${String(v)}`);
    }
    if (pairs.length >= 3) break;
  }
  const sub = pairs.length > 0 ? pairs.join(" · ") : key !== title ? key : type;

  let at = 0;
  for (const k of ["at", "updatedAt", "timestamp"]) {
    const raw = value[k];
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      at = raw;
      break;
    }
    if (typeof raw === "bigint" && raw > 0n) {
      at = Number(raw);
      break;
    }
  }
  return { title, sub, at };
}

function summarizeSlotValue(name: string, value: ValueMap | undefined): string {
  if (!value) return tVault("(Empty)");
  if (name === "apps" && isValueMap(value.apps)) {
    const cities = Object.keys(value.apps);
    const names: string[] = [];
    let total = 0;
    for (const c of cities) {
      const part = value.apps[c];
      if (isValueMap(part)) {
        for (const [appId, cfg] of Object.entries(part)) {
          total += 1;
          if (isValueMap(cfg) && cfg.on !== false && names.length < 5) {
            names.push(appId.replace(/^@pol-market\//, "").replace(/^app-/, ""));
          }
        }
      }
    }
    if (names.length > 0) {
      const joined = lang().startsWith("zh") ? names.join("、") : names.join(", ");
      return tVault(
        "{cities, plural, one {# city} other {# cities}} · {total, plural, one {# app choice} other {# app choices}} ({names})",
        { cities: cities.length, total, names: joined },
      );
    }
    return tVault("{cities, plural, one {# city} other {# cities}} · {total, plural, one {# app choice} other {# app choices}}", {
      cities: cities.length,
      total,
    });
  }
  if (name === "places" && isValueMap(value.cities)) {
    const count = Object.values(value.cities).filter((c) => isValueMap(c) && c.on !== false).length;
    return tVault("{n, plural, one {# saved city} other {# saved cities}}", { n: count });
  }
  if (name.startsWith("pod.table:") && isValueMap(value.rows)) {
    const entries = Object.values(value.rows).filter(isValueMap);
    const alive = entries.filter((r) => typeof r.cl === "number" && r.cl > 0 && r.cl % 2 === 1).length;
    return tVault("{n, plural, one {# active row} other {# active rows}}", { n: alive });
  }
  if (value.v === 2 && value.kind === "pod.file" && typeof value.mime === "string") {
    return tVault("Encrypted Attachment · {mime}", { mime: value.mime });
  }
  if (Array.isArray(value.records)) {
    return tVault("{n, plural, one {# record} other {# records}}", { n: value.records.length });
  }
  return tVault("{n, plural, one {# item} other {# items}}", { n: Object.keys(value).length });
}

function iconForGroup(key: string, category?: string, appIcon?: string): VaultGroupIcon {
  if (appIcon === "a-cal" || category === "活动") return "cal";
  if (appIcon === "a-wave" || appIcon === "a-caption") return "mic";
  if (appIcon === "a-book" || category === "记录") return "doc";
  const k = key.toLowerCase();
  if (k.includes("event") || k === "ev" || k.includes("clock") || k.includes("cal")) return "cal";
  if (k.includes("podcast") || k.includes("tape") || k.includes("audio") || k.includes("voice") || k.includes("talk")) return "mic";
  if (k.includes("archive") || k.includes("library")) return "archive";
  if (
    k.includes("garden") ||
    k.includes("bulletin") ||
    k.includes("plaza") ||
    k.includes("note") ||
    k.includes("site") ||
    k.includes("post")
  ) {
    return "doc";
  }
  return "layers";
}

function spaceLabel(space: string): string {
  if (space === "personal") return tVault("Local Data");
  return space;
}

function valueMapRows(map: ValueMap | undefined): { label: string; value: string }[] {
  if (!map) return [];
  const rows: { label: string; value: string }[] = [];
  for (const [k, v] of Object.entries(map)) {
    if (k === "box" || v === undefined || v === null) continue;
    if (
      isValueMap(v) &&
      v.$type === "blob" &&
      v.ref instanceof Cid &&
      typeof v.mime === "string" &&
      (typeof v.size === "number" || typeof v.size === "bigint")
    ) {
      rows.push({ label: k, value: `${v.mime} (${Number(v.size)} B · ${v.ref.toString().slice(0, 14)}…)` });
    } else if (v instanceof Cid) {
      rows.push({ label: k, value: v.toString() });
    } else if (v instanceof Uint8Array) {
      rows.push({ label: k, value: `${v.byteLength} B` });
    } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean" || typeof v === "bigint") {
      rows.push({ label: k, value: String(v) });
    } else {
      rows.push({ label: k, value: JSON.stringify(toJson(v)) });
    }
  }
  return rows;
}

export function isPortableForCity(header: Header, me: string, cityDid: string): boolean {
  if (me === "" || header.by !== me) return false;
  return header.to === undefined || (cityDid !== "" && header.to === cityDid);
}

interface RawSpaceData {
  readonly space: string;
  readonly stats: readonly { readonly type: string; readonly count: number; readonly bytes: number }[];
  readonly exported: readonly DataItem[];
}

interface RefusedFoldItem {
  readonly item: VaultFoldItem;
  readonly word: string;
}

interface DecryptedBoxEntry {
  readonly decoded?: ValueMap;
  readonly invalidPlain?: boolean;
}

interface DecryptedBoxesState {
  readonly slotKeyToName: ReadonlyMap<string, string>;
  readonly byCid: ReadonlyMap<string, DecryptedBoxEntry>;
}

interface HeldFileSummary {
  readonly cid: string;
  readonly size: number;
  readonly type: string;
  readonly delivery?: string;
}

interface PlaceBrief {
  readonly did: string;
  readonly name?: string;
  readonly handle?: string;
  readonly host?: string;
}

interface AppCatalogBrief {
  readonly id: string;
  readonly groupId: string;
  readonly title: string;
  readonly name?: string;
  readonly category?: string;
  readonly icon?: string;
  readonly enabled: boolean;
  readonly types: readonly string[];
}

interface ResolvedGroupTarget {
  readonly id: string;
  readonly name: string;
  readonly icon: VaultGroupIcon;
  readonly orphaned: boolean;
  readonly order: number;
}

interface VaultEnv {
  readonly me: string;
  readonly seals: boolean;
  readonly cityDid: string;
  readonly cityName: string;
  readonly hostOrigin: string;
  readonly places: readonly PlaceBrief[];
  readonly tables: readonly PodTableInfo[];
  readonly runtimeTypes: ReadonlyMap<string, KnownType>;
  readonly appsCatalog: readonly AppCatalogBrief[];
}

const EMPTY_SPACES: readonly RawSpaceData[] = [];
const EMPTY_REFUSED: readonly RefusedFoldItem[] = [];
const EMPTY_FILES: readonly HeldFileSummary[] = [];
const EMPTY_BOXES: DecryptedBoxesState = { slotKeyToName: new Map(), byCid: new Map() };
const DEFAULT_TYPES: ReadonlyMap<string, KnownType> = new Map(POL_TYPES.map((d) => [d.type, { ...d, appTitle: "Pol" }]));

function resolveSystemGroup(type: string, appsByShort: ReadonlyMap<string, AppCatalogBrief>): ResolvedGroupTarget | undefined {
  if (IDENTITY_SYSTEM_TYPES.has(type)) {
    return { id: "sys:identity", name: tVault("Identity & Profile"), icon: "user", orphaned: false, order: 0 };
  }
  if (CITY_GOVERNANCE_TYPES.has(type)) {
    return { id: "sys:city", name: tVault("City Governance"), icon: "layers", orphaned: false, order: 2 };
  }
  if (PUSH_SYSTEM_TYPES.has(type)) {
    return { id: "app:push", name: appTitle("push", tVault("Publish")), icon: "layers", orphaned: false, order: 2 };
  }
  if (type === "pol/note") {
    return { id: "sys:notes", name: tVault("Notes"), icon: "doc", orphaned: false, order: 2 };
  }
  if (type === "near/card") {
    const localApp = appsByShort.get("local");
    return {
      id: "app:local",
      name: localApp?.title ?? appTitle("local", tVault("Nearby")),
      icon: "layers",
      orphaned: localApp ? !localApp.enabled : false,
      order: localApp && !localApp.enabled ? 4 : 2,
    };
  }
  if (type === "pod/show" || type === "pod/episode") {
    const podApp = appsByShort.get("podcast");
    const orphaned = podApp ? !podApp.enabled : true;
    return {
      id: "app:podcast",
      name: podApp?.title ?? appTitle("podcast", tVault("Podcasts")),
      icon: "mic",
      orphaned,
      order: orphaned ? 4 : 2,
    };
  }
  return undefined;
}

function describeTypeFromEnv(env: VaultEnv, extraApps: readonly AppCatalogBrief[] = []) {
  const appById = new Map<string, AppCatalogBrief>();
  const appsByShort = new Map<string, AppCatalogBrief>();
  const grantOwners = new Map<string, AppCatalogBrief>();

  const allApps = [...env.appsCatalog, ...extraApps];
  const sortedApps = [...allApps].sort((a, b) => Number(b.enabled) - Number(a.enabled));
  for (const app of sortedApps) {
    if (!appById.has(app.id)) appById.set(app.id, app);
    if (app.name && !appsByShort.has(app.name)) appsByShort.set(app.name, app);
    for (const t of app.types) {
      if (!POL_TYPE_SET.has(t) && !grantOwners.has(t)) grantOwners.set(t, app);
    }
  }

  return (type: string, defaultReach: "public" | "self" | "device") => {
    const decl = env.runtimeTypes.get(type);
    const sysGroup = resolveSystemGroup(type, appsByShort);
    const prefix = type.split("/")[0] ?? type;

    if (sysGroup) {
      const rawWord = decl?.word ?? (classWord(type) !== prefix ? classWord(type) : sysGroup.name);
      const word = decl?.word ? wordLabel(rawWord) : rawWord;
      return {
        word,
        hasDecl: decl !== undefined,
        reach: decl?.reach ?? defaultReach,
        growth: decl?.growth ?? "state",
        appTitle: sysGroup.name,
        appName: undefined,
        orphaned: sysGroup.orphaned,
        group: sysGroup,
      };
    }

    const declaredApp = decl?.appId ? appById.get(decl.appId) : undefined;
    const ownerApp = declaredApp ?? grantOwners.get(type);
    if (ownerApp) {
      const rawWord = decl?.word ?? (classWord(type) !== prefix ? classWord(type) : ownerApp.title);
      const word = decl?.word ? wordLabel(rawWord) : rawWord;
      const orphaned = !ownerApp.enabled;
      const group: ResolvedGroupTarget = {
        id: ownerApp.groupId,
        name: ownerApp.title,
        icon: iconForGroup(ownerApp.name ?? prefix, ownerApp.category, ownerApp.icon),
        orphaned,
        order: orphaned ? 4 : 2,
      };
      return {
        word,
        hasDecl: decl !== undefined,
        reach: decl?.reach ?? defaultReach,
        growth: decl?.growth ?? "state",
        appTitle: ownerApp.title,
        appName: ownerApp.name,
        orphaned,
        group,
      };
    }

    const rawWord = decl?.word ?? (classWord(type) !== prefix ? classWord(type) : type);
    const word = decl?.word ? wordLabel(rawWord) : rawWord;
    return {
      word,
      hasDecl: decl !== undefined && !POL_TYPE_SET.has(type),
      reach: decl?.reach ?? defaultReach,
      growth: decl?.growth ?? "state",
      appTitle: undefined,
      appName: undefined,
      orphaned: true,
      group: undefined,
    };
  };
}

function keepItemsByKey<T extends object>(was: readonly T[], next: readonly T[], keyOf: (item: T) => string): readonly T[] {
  if (was.length === 0 || next.length === 0) return keepSame(was, next);
  const prevMap = new Map<string, T>();
  for (const item of was) prevMap.set(keyOf(item), item);
  const stabilized = next.map((item) => {
    const prev = prevMap.get(keyOf(item));
    return prev ? keepFields(prev, item) : item;
  });
  return stabilized.length === was.length && stabilized.every((item, i) => item === was[i]) ? was : stabilized;
}

export function vaultModel(ctx: Context): VaultModel {
  const store: RecordClient = ctx.store;
  const pod: PodService = ctx.pod;

  const me = (): string => pod.me();
  const cityNow = (): { did: string; label: string } => {
    const c = ctx.get("city")?.now();
    return { did: pod.activeCity(), label: c?.label ?? "" };
  };
  const hostOrigin = (): string => ctx.get("link")?.origin ?? "";

  const readEnv = (): VaultEnv => {
    const who = me();
    const keys = ctx.get("keys");
    const seals = keys?.seals() === true;
    const { did: cityDid, label: cityName } = cityNow();
    const places = (ctx.get("places")?.list() ?? []).map(
      (p): PlaceBrief => ({
        did: p.did,
        ...(p.name === undefined ? {} : { name: p.name }),
        ...(p.handle === undefined ? {} : { handle: p.handle }),
        ...(p.host === undefined ? {} : { host: p.host }),
      }),
    );
    const apps = ctx.get("apps");
    const mergedTypes = new Map<string, KnownType>(DEFAULT_TYPES);
    if (apps) {
      for (const [k, v] of apps.types()) {
        if (!mergedTypes.has(k)) mergedTypes.set(k, v);
      }
    }
    const rosterApps = apps?.list() ?? [];
    const shippedApps = (apps?.shipped() ?? []).filter((s) => s.running && s.home !== undefined);
    const appsCatalog: AppCatalogBrief[] = [
      ...rosterApps.map((app) => ({
        id: app.id,
        groupId: app.publisher === "pol" ? `app:${app.name}` : `app:${app.id}`,
        title: app.publisher === "pol" ? translateAppName(app.name, app.title) : app.title,
        ...(app.publisher === "pol" ? { name: app.name } : {}),
        icon: app.icon,
        enabled: app.enabled !== false,
        types: [
          ...grantList(app.grants, "keys", "types"),
          ...grantList(app.grants, "data", "write"),
          ...grantList(app.grants, "data", "read"),
        ],
      })),
      ...shippedApps.map((row) => {
        const short = row.id.replace(/^app-/, "");
        return {
          id: row.id,
          groupId: `app:${short}`,
          title: translateAppName(short, row.title),
          name: short,
          enabled: true,
          types: [
            ...grantList(row.grants, "keys", "types"),
            ...grantList(row.grants, "data", "write"),
            ...grantList(row.grants, "data", "read"),
          ],
        };
      }),
    ];
    return {
      me: who,
      seals,
      cityDid,
      cityName,
      hostOrigin: hostOrigin(),
      places,
      tables: pod.tables(),
      runtimeTypes: mergedTypes,
      appsCatalog,
    };
  };

  const unit = vaultRecordsUnit(READ_MS);
  const foldedCell = cell<VaultFoldView>(unit.view(unit.init()));
  const statusCell = cell<ProjectionState>({ ready: false });
  const sideReadyCell = cell<boolean>(false);
  const deviceSpacesCell = cell<readonly RawSpaceData[]>(EMPTY_SPACES);
  const refusedItemsCell = cell<readonly RefusedFoldItem[]>(EMPTY_REFUSED);
  const decryptedBoxesCell = cell<DecryptedBoxesState>(EMPTY_BOXES);
  const filesInventoryCell = cell<readonly HeldFileSummary[]>(EMPTY_FILES);
  const hostSpaceCell = cell<VaultHostSpace | undefined>(undefined);
  const envCell = cell<VaultEnv>(readEnv());
  const localeRevCell = cell<number>(0);

  const syncEnv = (): void => {
    envCell.set(keepFields(envCell.getSnapshot(), readEnv()));
  };

  const decryptedCache = new Map<string, DecryptedBoxEntry>();
  let spaceAsked = false;
  let watchers = 0;
  let dirty = true;
  let slice: ProjectionSource<VaultFoldView> | undefined;
  let sliceStops: (() => void)[] = [];
  let refreshing: Promise<void> | undefined;
  let refreshAgain = false;

  const foldNow = async (): Promise<VaultFoldView> => {
    if (slice) return slice.settled();
    let acc = unit.init();
    for (const r of await store.localQuery({ all: true })) acc = unit.apply(acc, r);
    return unit.view(acc);
  };

  const readSpacesData = async (): Promise<readonly RawSpaceData[]> => {
    const handles = pod.dataSpaces();
    if (handles.length === 0) return EMPTY_SPACES;
    return Promise.all(
      handles.map(async (handle): Promise<RawSpaceData> => {
        const stats = await handle.stats(ctx);
        const hasItems = stats.some((s) => s.count > 0);
        const exported = hasItems ? await handle.exportItems(ctx) : [];
        return { space: handle.space, stats, exported };
      }),
    );
  };

  const readRefusedData = async (): Promise<readonly RefusedFoldItem[]> => {
    const raw = store.refused();
    if (raw.length === 0) return EMPTY_REFUSED;
    return Promise.all(
      raw.map(async ({ entry, word }): Promise<RefusedFoldItem> => {
        const body = await store.bodyOf(entry);
        const blobs = body === undefined ? [] : [...collectBlobs(body).values()];
        return {
          word,
          item: {
            id: entry.id,
            header: entry.header,
            body,
            pending: false,
            bytes: encode(entry.header).length + (body === undefined ? 0 : encode(body).length),
            blobs,
            v02Author: undefined,
          },
        };
      }),
    );
  };

  const readFilesData = async (): Promise<readonly HeldFileSummary[]> => {
    const filesSvc = ctx.get("files");
    if (!filesSvc) return EMPTY_FILES;
    const inv = await filesSvc.inventory();
    return inv.length === 0 ? EMPTY_FILES : inv;
  };

  const readDecryptedBoxes = async (folded: VaultFoldView, refused: readonly RefusedFoldItem[]): Promise<DecryptedBoxesState> => {
    const who = me();
    const keys = ctx.get("keys");
    const seals = keys?.seals() === true;
    if (who === "" || !keys || !seals) return EMPTY_BOXES;

    const slotKeyToName = new Map<string, string>();
    for (const slotName of store.sealedSlots()) {
      const [derivedKey, legacyKey] = await Promise.all([keys.slotOf(slotName), keys.legacySlotOf(slotName)]);
      if (legacyKey !== undefined && !slotKeyToName.has(legacyKey)) slotKeyToName.set(legacyKey, slotName);
      slotKeyToName.set(derivedKey, slotName);
    }

    const bySlot = new Map<string, VaultFoldItem[]>();
    const headerByCid = new Map<string, Header>();
    const consider = (item: VaultFoldItem): void => {
      headerByCid.set(item.id, item.header);
      if (item.header.type !== SEALED_TYPE || item.header.by !== who) return;
      const list = bySlot.get(item.header.key);
      if (list) list.push(item);
      else bySlot.set(item.header.key, [item]);
    };
    for (const item of folded.items) consider(item);
    const refusedIds = new Set(refused.map((r) => r.item.id));
    for (const r of refused) consider(r.item);

    const byCid = new Map<string, DecryptedBoxEntry>();
    for (const [slotKey, slotItems] of bySlot) {
      const nonRefused = slotItems.filter((i) => !refusedIds.has(i.id) && i.header.to === undefined);
      const resolved = resolvePath(
        nonRefused.map((i) => ({ cid: Cid.parse(i.id), header: i.header })),
        (id) => headerByCid.get(id) ?? store.lookup(id),
      );
      const currentIds = new Set(resolved.current.map((c) => c.cid.toString()));
      const liveWinners = nonRefused.filter((i) => currentIds.has(i.id) && i.header.body !== null);
      const candidates = liveWinners.length > 0 ? liveWinners : slotItems.filter((i) => refusedIds.has(i.id) && i.header.body !== null);
      const newest = [...candidates].sort((a, b) => Number(BigInt(b.header.at) - BigInt(a.header.at)))[0];
      if (!newest) continue;

      const cacheKey = `${who}\u0000${newest.id}`;
      let entry = decryptedCache.get(cacheKey);
      if (!entry) {
        const box = newest.body?.box;
        if (box instanceof Uint8Array) {
          const bound = utf8(`${who}\n${SEALED_TYPE}\n${slotKey}`);
          const plain = (await keys.openOwn(box, bound, kvOfBody(newest.body))) ?? (await keys.openLegacyOwn(box, bound));
          if (plain) {
            try {
              const parsed = decode(plain);
              entry = isValueMap(parsed) ? { decoded: parsed } : { invalidPlain: true };
            } catch {
              entry = { invalidPlain: true };
            }
            decryptedCache.set(cacheKey, entry);
          } else {
            entry = {};
          }
        } else {
          entry = {};
        }
      }
      byCid.set(newest.id, entry);
    }
    return { slotKeyToName, byCid };
  };

  const syncAllOnce = async (): Promise<void> => {
    dirty = false;
    syncEnv();
    const [folded, spaces, refused, filesInv] = await Promise.all([foldNow(), readSpacesData(), readRefusedData(), readFilesData()]);
    const boxes = await readDecryptedBoxes(folded, refused);
    deviceSpacesCell.set(keepSame(deviceSpacesCell.getSnapshot(), spaces));
    refusedItemsCell.set(keepSame(refusedItemsCell.getSnapshot(), refused));
    filesInventoryCell.set(keepSame(filesInventoryCell.getSnapshot(), filesInv));
    decryptedBoxesCell.set(keepFields(decryptedBoxesCell.getSnapshot(), boxes));
    foldedCell.set(keepSame(foldedCell.getSnapshot(), folded));
    statusCell.set(slice ? keepFields(statusCell.getSnapshot(), slice.status.getSnapshot()) : { ready: true });
    sideReadyCell.set(true);
  };

  const refresh = (): Promise<void> => {
    if (refreshing) {
      refreshAgain = true;
      return refreshing;
    }
    refreshing = (async () => {
      try {
        do {
          refreshAgain = false;
          await syncAllOnce();
        } while (refreshAgain);
      } catch (err) {
        ctx.logger("app-vault").warn(err);
      } finally {
        refreshing = undefined;
      }
    })();
    return refreshing;
  };

  const ensureFresh = (): Promise<void> => (dirty ? refresh() : (refreshing ?? Promise.resolve()));

  const stopWatch = (): void => {
    for (const stop of sliceStops) stop();
    sliceStops = [];
    slice?.dispose();
    slice = undefined;
    dirty = true;
  };

  const startWatch = (): void => {
    if (slice) return;
    const projections = ctx.get("projections");
    if (!projections) {
      void refresh();
      return;
    }
    const unitSrc = projections.register(vaultRecordsUnit(READ_MS));
    slice = unitSrc;
    const onSliceUpdate = (): void => {
      const st = unitSrc.status.getSnapshot();
      if (!st.ready) return;
      statusCell.set(keepFields(statusCell.getSnapshot(), st));
      foldedCell.set(keepSame(foldedCell.getSnapshot(), unitSrc.getSnapshot()));
      void refresh();
    };
    sliceStops = [unitSrc.subscribe(onSliceUpdate), unitSrc.status.subscribe(onSliceUpdate)];
    void refresh();
  };

  const foldedSource: Source<VaultFoldView> = {
    getSnapshot: foldedCell.getSnapshot,
    subscribe(listener) {
      const off = foldedCell.subscribe(listener);
      watchers += 1;
      if (watchers === 1) startWatch();
      else void ensureFresh();
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        watchers -= 1;
        if (watchers === 0) stopWatch();
        off();
      };
    },
  };

  let last: VaultSnapshot = EMPTY_SNAPSHOT;
  let revision = 0;

  const vaultSource = derive(
    [
      foldedSource,
      statusCell,
      sideReadyCell,
      deviceSpacesCell,
      refusedItemsCell,
      decryptedBoxesCell,
      filesInventoryCell,
      hostSpaceCell,
      envCell,
      localeRevCell,
    ],
    (folded, status, sideReady, deviceSpaces, refusedItems, decryptedBoxes, filesInv, hostSpace, env, _localeRev): VaultSnapshot => {
      if (!status.ready || !sideReady) return last;
      const who = env.me;
      const seals = env.seals;
      const cityDid = env.cityDid;
      const cityName = env.cityName;
      const refusedById = new Map<string, RefusedFoldItem>();
      for (const r of refusedItems) refusedById.set(r.item.id, r);
      const allItems: { item: VaultFoldItem; refused?: string }[] = [
        ...folded.items.filter((i) => !refusedById.has(i.id)).map((item) => ({ item })),
        ...refusedItems.map(({ item, word }) => ({ item, refused: word })),
      ];
      const knownRecordCids = [...new Set(allItems.map((w) => w.item.id))].sort();

      const extraListingApps: AppCatalogBrief[] = [];
      const seenListingIds = new Set<string>(env.appsCatalog.map((a) => a.id));
      for (const { item, refused } of allItems) {
        if (refused !== undefined || item.header.type !== LISTING_TYPE || item.header.body === null) continue;
        const parsed = parseListing({ cid: Cid.parse(item.id), header: item.header, body: item.body });
        if (!parsed || seenListingIds.has(parsed.id)) continue;
        seenListingIds.add(parsed.id);
        extraListingApps.push({
          id: parsed.id,
          groupId: parsed.publisher === "pol" ? `app:${parsed.name}` : `app:${parsed.id}`,
          title: parsed.publisher === "pol" ? translateAppName(parsed.name, parsed.title) : parsed.title,
          ...(parsed.publisher === "pol" ? { name: parsed.name } : {}),
          category: parsed.category,
          icon: parsed.icon,
          enabled: false,
          types: [
            ...grantList(parsed.grants, "keys", "types"),
            ...grantList(parsed.grants, "data", "write"),
            ...grantList(parsed.grants, "data", "read"),
          ],
        });
      }

      const describeType = describeTypeFromEnv(env, extraListingApps);
      const placeMap = new Map(env.places.map((p) => [p.did, p]));

      const resolveCityLabel = (did: string): string => {
        if (did === "") return "";
        if (did === cityDid) return cityName || placeMap.get(did)?.name || `…${did.slice(-6)}`;
        const p = placeMap.get(did);
        return p?.name || p?.handle || `…${did.slice(-6)}`;
      };

      const groupAcc = new Map<
        string,
        {
          id: string;
          name: string;
          icon: VaultGroupIcon;
          count: number;
          bytes: number;
          badge: VaultGroup["badge"];
          order: number;
        }
      >();
      const addToGroup = (
        target: {
          readonly id: string;
          readonly name: string;
          readonly icon: VaultGroupIcon;
          readonly badge: VaultGroup["badge"];
          readonly order: number;
        },
        count: number,
        bytes: number,
      ): void => {
        const prev = groupAcc.get(target.id);
        if (!prev) {
          groupAcc.set(target.id, { ...target, count, bytes });
          return;
        }
        prev.count += count;
        prev.bytes += bytes;
        if (target.order < prev.order) {
          prev.order = target.order;
          prev.badge = target.badge;
        } else if (prev.badge === "uninstalled" && target.badge === "") {
          prev.badge = "";
        }
      };

      const spaceSummaries: VaultSpaceSummary[] = [];
      const deviceDomains: VaultDomain[] = [];
      const deviceEntries: VaultEntryItem[] = [];
      let totalDeviceTypes = 0;
      let totalDeviceItems = 0;
      let totalDeviceBytes = 0;

      for (const spaceData of deviceSpaces) {
        let spaceItems = 0;
        let spaceBytes = 0;
        for (const st of spaceData.stats) {
          spaceItems += st.count;
          spaceBytes += st.bytes;
          totalDeviceTypes += 1;
          const meta = describeType(st.type, "device");
          deviceDomains.push({
            id: `device:${spaceData.space}:${st.type}`,
            type: st.type,
            word: meta.word,
            reach: "device",
            growth: meta.growth,
            space: spaceData.space,
            count: st.count,
            versions: st.count,
            blobs: 0,
            bytes: st.bytes,
            ...(meta.appTitle === undefined ? {} : { appTitle: meta.appTitle }),
            ...(meta.appName === undefined ? {} : { appName: meta.appName }),
            orphaned: meta.orphaned,
            samples: [],
          });
        }
        totalDeviceItems += spaceItems;
        totalDeviceBytes += spaceBytes;
        spaceSummaries.push({ space: spaceData.space, types: spaceData.stats.length, items: spaceItems, bytes: spaceBytes });

        for (const item of spaceData.exported) {
          const meta = describeType(item.type, "device");
          const summary = summarizeLocalItem(item, meta.word);
          const itemBytes = encode(item.value).length;
          const target = meta.group
            ? {
                id: meta.group.id,
                name: meta.group.name,
                icon: meta.group.icon,
                badge: (meta.group.orphaned ? "uninstalled" : "") as VaultGroup["badge"],
                order: meta.group.order,
              }
            : {
                id: `space:${spaceData.space}`,
                name: spaceLabel(spaceData.space),
                icon: "layers" as VaultGroupIcon,
                badge: "device" as VaultGroup["badge"],
                order: 3,
              };
          addToGroup(target, 1, itemBytes);
          deviceEntries.push({
            id: `data:${encodeURIComponent(spaceData.space)}:${encodeURIComponent(item.type)}:${encodeURIComponent(item.key)}`,
            groupId: target.id,
            cityDid: "",
            title: summary.title,
            sub: summary.sub,
            at: summary.at,
            bytes: itemBytes,
            pending: false,
            badge: "device",
          });
        }
      }

      const myOldIds = who !== "" ? (folded.v02Claims.get(who) ?? new Set<string>()) : new Set<string>();
      const isMineOrMyV02 = (item: VaultFoldItem): { mine: boolean; v02Mine: boolean } => {
        if (who !== "" && item.header.by === who) return { mine: true, v02Mine: false };
        if (who !== "" && item.v02Author !== undefined && myOldIds.has(item.v02Author)) return { mine: false, v02Mine: true };
        return { mine: false, v02Mine: false };
      };

      const meBoxByKey = new Map<string, { item: VaultFoldItem; refused?: string }[]>();
      let selfRecords = 0;
      let selfCipherBytes = 0;
      let pubMine = 0;
      let pubV02Mine = 0;
      let pubOthers = 0;
      let pubRemovals = 0;
      let pubBytes = 0;
      const byType = new Map<string, { item: VaultFoldItem; refused?: string; v02: boolean }[]>();
      const monthCounts = new Map<string, number>();
      const cityBuckets = new Map<string, { count: number; pending: number; refused: number }>();
      const cityOthersBuckets = new Map<string, number>();

      for (const wrapped of allItems) {
        const { item, refused } = wrapped;
        const { header } = item;
        const { mine, v02Mine } = isMineOrMyV02(item);

        if (header.type === SEALED_TYPE) {
          if (mine || who === "") {
            selfRecords += 1;
            selfCipherBytes += item.bytes;
            const list = meBoxByKey.get(header.key) ?? [];
            list.push(wrapped);
            meBoxByKey.set(header.key, list);
          }
          if (mine) {
            const cityKey = header.to ?? "";
            const prev = cityBuckets.get(cityKey) ?? { count: 0, pending: 0, refused: 0 };
            cityBuckets.set(cityKey, {
              count: prev.count + 1,
              pending: prev.pending + (item.pending ? 1 : 0),
              refused: prev.refused + (refused !== undefined ? 1 : 0),
            });
          }
          continue;
        }

        if (mine || v02Mine || who === "") {
          if (mine) pubMine += 1;
          else if (v02Mine) pubV02Mine += 1;
          else pubOthers += 1;

          if (header.body === null) pubRemovals += 1;
          pubBytes += item.bytes;

          const list = byType.get(header.type) ?? [];
          list.push({ item, ...(refused === undefined ? {} : { refused }), v02: v02Mine });
          byType.set(header.type, list);

          if (mine || v02Mine) {
            const atMs = Number(header.at);
            if (atMs > 0) {
              const d = new Date(atMs);
              const month = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
              monthCounts.set(month, (monthCounts.get(month) ?? 0) + 1);
            }
          }
          if (mine) {
            const cityKey = header.to ?? "";
            const prev = cityBuckets.get(cityKey) ?? { count: 0, pending: 0, refused: 0 };
            cityBuckets.set(cityKey, {
              count: prev.count + 1,
              pending: prev.pending + (item.pending ? 1 : 0),
              refused: prev.refused + (refused !== undefined ? 1 : 0),
            });
          }
        } else {
          pubOthers += 1;
          const cityKey = header.to ?? "";
          if (cityKey !== "") {
            cityOthersBuckets.set(cityKey, (cityOthersBuckets.get(cityKey) ?? 0) + 1);
          }
        }
      }

      const localHeaders = new Map<string, Header>(allItems.map((w) => [w.item.id, w.item.header]));
      const lookup = (id: string) => localHeaders.get(id) ?? store.lookup(id);

      const sealedSlotByName = new Map<
        string,
        {
          slot: VaultSealedSlot;
          entry: VaultEntryItem;
          media?: {
            cid: string;
            mime: string;
            size: number;
            recordId: string;
            recordType: string;
            word: string;
            at: number;
            entryId: string;
            encrypted: boolean;
          };
        }
      >();
      const tableSlotGroups = new Map<
        string,
        {
          key: string;
          versions: number;
          cipherBytes: number;
          newestAt: number;
          anyPending: boolean;
          refusedWord: string | undefined;
          rowCl: Map<string, number>;
        }
      >();

      for (const [slotKey, entries] of meBoxByKey) {
        const nonRefused = entries.filter((e) => e.refused === undefined && e.item.header.to === undefined);
        const resolved = resolvePath(
          nonRefused.map((e) => ({ cid: Cid.parse(e.item.id), header: e.item.header })),
          lookup,
        );
        const currentIds = new Set(resolved.current.map((c) => c.cid.toString()));
        const liveWinners = nonRefused.filter((e) => currentIds.has(e.item.id) && e.item.header.body !== null);
        const activeCandidates =
          liveWinners.length > 0 ? liveWinners : entries.filter((e) => e.refused !== undefined && e.item.header.body !== null);
        if (activeCandidates.length === 0) continue;

        let slotName =
          slotKey === KEYCHAIN_KEY ? KEYCHAIN_KEY : (decryptedBoxes.slotKeyToName.get(slotKey) ?? `slot:${slotKey.slice(0, 8)}`);
        let cipherBytes = 0;
        let refusedWord: string | undefined;
        let anyPending = false;
        for (const e of entries) {
          cipherBytes += e.item.bytes;
          if (e.refused !== undefined) refusedWord = e.refused;
          if (e.item.pending) anyPending = true;
        }
        const newest = [...activeCandidates].sort((a, b) => Number(BigInt(b.item.header.at) - BigInt(a.item.header.at)))[0];
        const newestAt = newest ? Number(newest.item.header.at) : 0;
        const boxInfo = newest && who !== "" && seals ? decryptedBoxes.byCid.get(newest.item.id) : undefined;
        const decoded = boxInfo?.decoded;
        let preview =
          slotKey === KEYCHAIN_KEY
            ? tVault("Key generation {kv} · {n, plural, one {# authorized device key} other {# authorized device keys}}", {
                kv: kvOfBody(newest?.item.body) ?? 1,
                n: Array.isArray(newest?.item.body?.pubs) ? newest.item.body.pubs.length : 0,
              })
            : boxInfo?.invalidPlain
              ? tVault("Decrypted Data")
              : tVault("Unlock your identity to view.");

        if (decoded && decoded.v === 2 && decoded.kind === "pod.row" && typeof decoded.type === "string" && isValueMap(decoded.row)) {
          const tableType = decoded.type;
          const rowKey = typeof decoded.row.key === "string" ? decoded.row.key : slotKey;
          const cl = typeof decoded.row.cl === "number" && Number.isInteger(decoded.row.cl) ? decoded.row.cl : 0;
          const group = tableSlotGroups.get(tableType) ?? {
            key: slotKey,
            versions: 0,
            cipherBytes: 0,
            newestAt: 0,
            anyPending: false,
            refusedWord: undefined,
            rowCl: new Map<string, number>(),
          };
          group.versions += entries.length;
          group.cipherBytes += cipherBytes;
          if (newestAt > group.newestAt) {
            group.newestAt = newestAt;
            group.key = slotKey;
          }
          if (anyPending) group.anyPending = true;
          if (refusedWord !== undefined) group.refusedWord = refusedWord;
          const prevCl = group.rowCl.get(rowKey) ?? 0;
          if (cl > prevCl) group.rowCl.set(rowKey, cl);
          tableSlotGroups.set(tableType, group);
          continue;
        }

        if (slotName.startsWith("pod.table:") && decoded && isValueMap(decoded.rows)) {
          const tableType = slotName.slice("pod.table:".length);
          const group = tableSlotGroups.get(tableType) ?? {
            key: slotKey,
            versions: 0,
            cipherBytes: 0,
            newestAt: 0,
            anyPending: false,
            refusedWord: undefined,
            rowCl: new Map<string, number>(),
          };
          group.versions += entries.length;
          group.cipherBytes += cipherBytes;
          if (newestAt > group.newestAt) {
            group.newestAt = newestAt;
            group.key = slotKey;
          }
          if (anyPending) group.anyPending = true;
          if (refusedWord !== undefined) group.refusedWord = refusedWord;
          for (const [rk, rv] of Object.entries(decoded.rows)) {
            if (isValueMap(rv) && typeof rv.cl === "number" && Number.isInteger(rv.cl)) {
              const prevCl = group.rowCl.get(rk) ?? 0;
              if (rv.cl > prevCl) group.rowCl.set(rk, rv.cl);
            }
          }
          tableSlotGroups.set(tableType, group);
          continue;
        }

        if (slotName.startsWith("pod.row:")) {
          const rest = slotName.slice("pod.row:".length);
          const sep = rest.lastIndexOf(":");
          if (sep > 0) slotName = `pod.table:${rest.slice(0, sep)}`;
        }
        if (decoded) preview = summarizeSlotValue(slotName, decoded);
        const slotLabels = slotLabelsNow();
        const sealedFile =
          decoded?.v === 2 &&
          decoded.kind === "pod.file" &&
          typeof decoded.name === "string" &&
          typeof decoded.mime === "string" &&
          typeof decoded.cid === "string"
            ? {
                name: decoded.name,
                mime: decoded.mime,
                cid: decoded.cid,
                size: typeof decoded.size === "number" ? decoded.size : cipherBytes,
              }
            : undefined;
        const label = sealedFile
          ? cleanText(sealedFile.name, 64)
          : slotName.startsWith("pod.table:")
            ? tVault("Sync Table · {type}", { type: slotName.slice("pod.table:".length) })
            : (slotLabels[slotName] ?? slotName);
        const prevSlot = sealedSlotByName.get(slotName);
        const mergedVersions = (prevSlot?.slot.versions ?? 0) + entries.length;
        const mergedBytes = (prevSlot?.slot.cipherBytes ?? 0) + cipherBytes;
        const keepNew = !prevSlot || newestAt >= prevSlot.entry.at;
        const chosenKey = keepNew ? slotKey : prevSlot.slot.key;
        const chosenPreview = keepNew ? preview : prevSlot.slot.preview;
        const chosenAt = keepNew ? newestAt : prevSlot.entry.at;
        const chosenRefused = refusedWord ?? prevSlot?.slot.refused;
        const chosenPending = anyPending || prevSlot?.entry.pending === true;
        sealedSlotByName.set(slotName, {
          slot: {
            name: slotName,
            label,
            key: chosenKey,
            versions: mergedVersions,
            cipherBytes: mergedBytes,
            paddedKiB: Math.max(1, Math.round(mergedBytes / 1024)),
            preview: chosenPreview,
            refused: chosenRefused,
          },
          entry: {
            id: `box:${chosenKey}`,
            groupId: "self:box",
            cityDid: "",
            title: label,
            sub: chosenPreview,
            at: chosenAt,
            bytes: mergedBytes,
            pending: chosenPending,
            badge: "encrypted",
          },
          ...(sealedFile && newest
            ? {
                media: {
                  cid: sealedFile.cid,
                  mime: sealedFile.mime,
                  size: sealedFile.size,
                  recordId: newest.item.id,
                  recordType: SEALED_TYPE,
                  word: label,
                  at: chosenAt,
                  entryId: `box:${chosenKey}`,
                  encrypted: true,
                },
              }
            : {}),
        });
      }

      const sealedSlots: VaultSealedSlot[] = [...sealedSlotByName.values()].map((x) => x.slot);
      const selfEntries: VaultEntryItem[] = [];
      let accountBoxCount = 0;
      let accountBoxBytes = 0;
      for (const x of sealedSlotByName.values()) {
        selfEntries.push(x.entry);
        accountBoxCount += 1;
        accountBoxBytes += x.slot.cipherBytes;
      }
      if (accountBoxCount > 0) {
        addToGroup(
          {
            id: "self:box",
            name: tVault("Account & Preferences"),
            icon: "key",
            badge: "encrypted",
            order: 1,
          },
          accountBoxCount,
          accountBoxBytes,
        );
      }

      for (const [tableType, group] of tableSlotGroups) {
        const slotName = `pod.table:${tableType}`;
        const meta = describeType(tableType, "self");
        const prefix = tableType.split("/")[0] ?? tableType;
        const label = meta.hasDecl ? meta.word : tVault("Sync Table · {type}", { type: tableType });
        let alive = 0;
        for (const cl of group.rowCl.values()) {
          if (cl > 0 && cl % 2 === 1) alive += 1;
        }
        const preview = tVault("{n, plural, one {# active row} other {# active rows}}", { n: alive });
        sealedSlots.push({
          name: slotName,
          label,
          key: group.key,
          versions: group.versions,
          cipherBytes: group.cipherBytes,
          paddedKiB: Math.max(1, Math.round(group.cipherBytes / 1024)),
          preview,
          refused: group.refusedWord,
        });
        const target = meta.group
          ? {
              id: meta.group.id,
              name: meta.group.name,
              icon: meta.group.icon,
              badge: (meta.group.orphaned ? "uninstalled" : "") as VaultGroup["badge"],
              order: meta.group.order,
            }
          : {
              id: `type:${prefix}`,
              name: classWord(tableType) !== prefix ? classWord(tableType) : prefix,
              icon: iconForGroup(prefix),
              badge: "uninstalled" as VaultGroup["badge"],
              order: 4,
            };
        addToGroup(target, 1, group.cipherBytes);
        selfEntries.push({
          id: `box:${group.key}`,
          groupId: target.id,
          cityDid: "",
          title: label,
          sub: preview,
          at: group.newestAt,
          bytes: group.cipherBytes,
          pending: group.anyPending,
          badge: "encrypted",
        });
      }
      sealedSlots.sort((a, b) => a.name.localeCompare(b.name));
      selfEntries.sort((a, b) => b.at - a.at || a.title.localeCompare(b.title));

      const heldFiles = new Map<string, HeldFileSummary>();
      let cachedBytes = 0;
      let pendingUpload = 0;
      for (const f of filesInv) {
        heldFiles.set(f.cid, f);
        cachedBytes += f.size;
        if (f.delivery === "pending") pendingUpload += 1;
      }

      let totalActivePaths = 0;
      let totalHistoryVersions = 0;
      const recordDomains: VaultDomain[] = [];
      const publicEntries: VaultEntryItem[] = [];
      const referencedMedia = new Map<
        string,
        {
          cid: string;
          mime: string;
          size: number;
          recordId: string;
          recordType: string;
          word: string;
          at: number;
          entryId?: string;
          encrypted?: boolean;
        }
      >();
      for (const x of sealedSlotByName.values()) {
        if (x.media && !referencedMedia.has(x.media.cid)) {
          referencedMedia.set(x.media.cid, x.media);
        }
      }

      for (const [type, entries] of byType) {
        const meta = describeType(type, "public");
        const byPath = new Map<string, typeof entries>();
        let bytes = 0;
        let latestAt: number | undefined;
        const domainBlobs = new Set<string>();

        for (const entry of entries) {
          bytes += entry.item.bytes;
          const at = Number(entry.item.header.at);
          if (latestAt === undefined || at > latestAt) latestAt = at;
          const pathKey = `${entry.item.header.by}\u0000${entry.item.header.key}`;
          const group = byPath.get(pathKey) ?? [];
          group.push(entry);
          byPath.set(pathKey, group);
          for (const b of entry.item.blobs) {
            domainBlobs.add(b.cid);
            if (!referencedMedia.has(b.cid)) {
              referencedMedia.set(b.cid, {
                cid: b.cid,
                mime: b.mime,
                size: b.size,
                recordId: entry.item.id,
                recordType: type,
                word: meta.word,
                at,
              });
            }
          }
        }

        let activeCount = 0;
        const activeEntries: typeof entries = [];
        for (const pathEntries of byPath.values()) {
          const resolved = resolvePath(
            pathEntries.map((e) => ({ cid: Cid.parse(e.item.id), header: e.item.header })),
            lookup,
          );
          const currentIds = new Set(resolved.current.map((c) => c.cid.toString()));
          const winners = pathEntries.filter((e) => currentIds.has(e.item.id));
          const live = winners.filter((w) => w.item.header.body !== null);
          if (live.length > 0) {
            activeCount += 1;
            activeEntries.push(...live);
          }
        }

        totalActivePaths += activeCount;
        totalHistoryVersions += Math.max(0, entries.length - activeCount);

        if (activeEntries.length > 0) {
          const prefix = type.split("/")[0] ?? type;
          const target = meta.group
            ? {
                id: meta.group.id,
                name: meta.group.name,
                icon: meta.group.icon,
                badge: (meta.group.orphaned ? "uninstalled" : "") as VaultGroup["badge"],
                order: meta.group.order,
              }
            : {
                id: `type:${prefix}`,
                name: classWord(type) !== prefix ? classWord(type) : meta.word,
                icon: iconForGroup(prefix),
                badge: "uninstalled" as VaultGroup["badge"],
                order: 4,
              };
          addToGroup(target, activeEntries.length, bytes);

          for (const e of activeEntries) {
            const title = summarizeBody(type, e.item.header.key, e.item.body, false);
            const sub = summarizeBodySub(title, e.item.header.key, e.item.body, e.item.blobs, meta.word);
            const blobBytes = e.item.blobs.reduce((sum, b) => sum + (heldFiles.get(b.cid)?.size ?? b.size), 0);
            const recTo = e.item.header.to ?? "";
            const isForeign = recTo !== "" && cityDid !== "" && recTo !== cityDid;
            publicEntries.push({
              id: `rec:${e.item.id}`,
              groupId: target.id,
              cityDid: recTo,
              title,
              sub,
              at: Number(e.item.header.at),
              bytes: e.item.bytes + blobBytes,
              pending: e.item.pending,
              badge: isForeign ? "foreign" : "",
              ...(isForeign ? { foreignCityName: resolveCityLabel(recTo) } : {}),
            });
          }
        }

        const sampleSource = (activeEntries.length > 0 ? activeEntries : entries)
          .slice()
          .sort((a, b) => Number(BigInt(b.item.header.at) - BigInt(a.item.header.at)))
          .slice(0, 5);

        const samples: VaultSample[] = sampleSource.map((e) => ({
          id: e.item.id,
          key: e.item.header.key,
          title: summarizeBody(type, e.item.header.key, e.item.body, e.item.header.body === null),
          at: Number(e.item.header.at),
          to: e.item.header.to,
          pending: e.item.pending,
          refused: e.refused,
          removal: e.item.header.body === null,
          v02: e.v02,
          blobCount: e.item.blobs.length,
        }));

        recordDomains.push({
          id: `record:${type}`,
          type,
          word: meta.word,
          reach: meta.reach,
          growth: meta.growth,
          count: activeCount,
          versions: entries.length,
          blobs: domainBlobs.size,
          bytes,
          ...(latestAt === undefined ? {} : { latestAt }),
          ...(meta.appTitle === undefined ? {} : { appTitle: meta.appTitle }),
          ...(meta.appName === undefined ? {} : { appName: meta.appName }),
          orphaned: meta.orphaned,
          samples,
        });
      }

      const rawDomains = [...deviceDomains, ...recordDomains].sort(
        (a, b) => Number(b.orphaned) - Number(a.orphaned) || (b.latestAt ?? 0) - (a.latestAt ?? 0) || b.count - a.count,
      );
      const domains = keepItemsByKey(last.domains, rawDomains, (d) => d.id);

      const sortedGroups: VaultGroup[] = [...groupAcc.values()]
        .sort((a, b) => a.order - b.order || b.count - a.count || a.name.localeCompare(b.name))
        .map(({ id, name, icon, count, bytes, badge }) => ({ id, name, icon, count, bytes, badge }));

      const groups = keepItemsByKey(last.groups, sortedGroups, (g) => g.id);
      const rawEntries = [...publicEntries, ...deviceEntries, ...selfEntries].sort((a, b) => b.at - a.at || a.title.localeCompare(b.title));
      const entries = keepItemsByKey(last.entries, rawEntries, (e) => e.id);

      let cachedCount = 0;
      let missingCount = 0;
      const rawMediaItems: VaultMediaItem[] = [];
      for (const ref of referencedMedia.values()) {
        const localFile = heldFiles.get(ref.cid);
        const local = localFile !== undefined;
        if (local) cachedCount += 1;
        else missingCount += 1;
        const fileState = !localFile
          ? "absent"
          : localFile.delivery === undefined
            ? "sent"
            : localFile.delivery === "pending"
              ? "pending"
              : "refused";
        rawMediaItems.push({
          cid: ref.cid,
          mime: ref.mime,
          size: localFile?.size ?? ref.size,
          local,
          state: fileState,
          recordId: ref.recordId,
          recordType: ref.recordType,
          word: ref.word,
          at: ref.at,
          ...(ref.entryId === undefined ? {} : { entryId: ref.entryId }),
          ...(ref.encrypted === undefined ? {} : { encrypted: ref.encrypted }),
        });
      }
      rawMediaItems.sort((a, b) => b.at - a.at || compareCid(a.cid, b.cid));
      const mediaItems = keepItemsByKey(last.media.items, rawMediaItems, (m) => m.cid);

      const rawCities: VaultCityMirror[] = [];
      const personalBucket = cityBuckets.get("");
      if (personalBucket || who !== "") {
        rawCities.push({
          did: "",
          name: tVault("Personal (Not Tied to a City)"),
          personal: true,
          shown: false,
          localOnly: false,
          count: personalBucket?.count ?? 0,
          pending: personalBucket?.pending ?? 0,
          refused: personalBucket?.refused ?? 0,
        });
      }

      const seenCityDids = new Set<string>();
      if (cityDid !== "") seenCityDids.add(cityDid);
      for (const p of env.places) seenCityDids.add(p.did);
      for (const k of cityBuckets.keys()) if (k !== "") seenCityDids.add(k);
      for (const k of cityOthersBuckets.keys()) if (k !== "") seenCityDids.add(k);

      for (const did of seenCityDids) {
        const place = placeMap.get(did);
        const bucket = cityBuckets.get(did) ?? { count: 0, pending: 0, refused: 0 };
        const cachedOthers = cityOthersBuckets.get(did) ?? 0;
        const shown = did === cityDid;
        const name = resolveCityLabel(did);
        rawCities.push({
          did,
          name,
          ...(place?.host ? { host: place.host } : shown && env.hostOrigin ? { host: env.hostOrigin } : {}),
          personal: false,
          shown,
          localOnly: !shown,
          count: bucket.count,
          ...(cachedOthers > 0 ? { cachedOthers } : {}),
          pending: bucket.pending,
          refused: bucket.refused,
        });
      }
      const cities = keepItemsByKey(last.cities, rawCities, (c) => `${c.personal ? "p" : "c"}:${c.did}`);

      const timeline: VaultMonthBucket[] = [...monthCounts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(-12)
        .map(([month, count]) => ({ month, count }));

      const stabilizedSlots = keepItemsByKey(last.rings.self.slots, sealedSlots, (s) => s.name);
      const deviceRing = keepFields(last.rings.device, {
        spaces: spaceSummaries,
        totalTypes: totalDeviceTypes,
        totalItems: totalDeviceItems,
        totalBytes: totalDeviceBytes,
      });
      const selfRing = keepFields(last.rings.self, {
        slots: stabilizedSlots,
        records: selfRecords,
        cipherBytes: selfCipherBytes,
      });
      const publicRing = keepFields(last.rings.public, {
        mine: pubMine,
        v02Mine: pubV02Mine,
        others: pubOthers,
        activePaths: totalActivePaths,
        historyVersions: totalHistoryVersions,
        removals: pubRemovals,
        bytes: pubBytes,
      });
      const rings = keepFields(last.rings, { device: deviceRing, self: selfRing, public: publicRing });
      const media = keepFields(last.media, {
        totalReferenced: referencedMedia.size,
        cachedCount,
        missingCount,
        cachedBytes,
        pendingUpload,
        items: mediaItems,
      });

      const candidate: VaultSnapshot = {
        settled: true,
        revision: last.revision,
        me: who,
        seals,
        cityDid,
        cityName,
        hostOrigin: env.hostOrigin,
        hostSpace,
        rings,
        domains,
        groups,
        entries,
        knownRecordCids,
        media,
        cities,
        timeline,
        tables: env.tables,
      };

      const merged = keepFields(last, candidate);
      if (last.settled && merged === last) return last;
      revision += 1;
      last = { ...merged, revision };
      return last;
    },
  );

  ctx.effect(() => () => stopWatch(), "app-vault.watch");

  const notifyIfWatching = (): void => {
    dirty = true;
    syncEnv();
    if (watchers > 0) void refresh();
  };

  const readHostSpace = async (): Promise<void> => {
    spaceAsked = true;
    try {
      const mine = await ctx.get("garden")?.mine();
      const { label } = cityNow();
      const nextSpace = mine ? { city: label, host: hostOrigin(), used: mine.used, quota: mine.quota } : undefined;
      hostSpaceCell.set(keepSame(hostSpaceCell.getSnapshot(), nextSpace));
    } catch {
      hostSpaceCell.set(undefined);
    }
    notifyIfWatching();
  };

  ctx.on("keys/loaded", () => {
    decryptedCache.clear();
    notifyIfWatching();
    if (spaceAsked) void readHostSpace();
  });
  ctx.on("keys/vault", () => {
    decryptedCache.clear();
    notifyIfWatching();
  });
  ctx.on("apps/changed", notifyIfWatching);
  ctx.on("data/changed", notifyIfWatching);
  ctx.on("files/changed", notifyIfWatching);
  ctx.on("places/changed", notifyIfWatching);
  ctx.on("city/changed", notifyIfWatching);
  ctx.on("locale/change", () => {
    localeRevCell.set(localeRevCell.getSnapshot() + 1);
    notifyIfWatching();
  });

  const recoverFromHost: VaultModel["recoverFromHost"] = async () => {
    const res = await pod.recoverFromHost();
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return res;
  };

  const pinMissingFiles: VaultModel["pinMissingFiles"] = async () => {
    const res = await pod.pinMissingFiles();
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return res;
  };

  const exportCar: VaultModel["exportCar"] = async (options = {}) => pod.exportCar(options);

  const exportReadable: VaultModel["exportReadable"] = async (scope = "mine") => pod.exportReadable(scope, slotLabelsNow());

  const buildMirrorFiles: VaultModel["buildMirrorFiles"] = async (options = {}) => pod.buildMirrorFiles(options);

  const previewArchive: VaultModel["previewArchive"] = async (bytes): Promise<VaultImportPreview> => pod.previewArchive(bytes);

  const importArchive: VaultModel["importArchive"] = async (bytes, options: VaultImportOptions = {}) => {
    const res = await pod.importArchive(bytes, options);
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return res;
  };

  const importDiskBlocks: VaultModel["importDiskBlocks"] = async (input: VaultDiskInput) => {
    const res = await pod.importDiskBlocks(input);
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return res;
  };

  const syncPortableToCity: VaultModel["syncPortableToCity"] = async () => {
    const res = await pod.syncPortableToCity();
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return res;
  };

  const clearLocalType: VaultModel["clearLocalType"] = async (space, type) => {
    const removed = await pod.clearLocalType(space, type);
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return removed;
  };

  const clearCityCache: VaultModel["clearCityCache"] = async (cityDid) => {
    const removed = await pod.clearCityCache(cityDid);
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return removed;
  };

  const inspectRecord: VaultModel["inspectRecord"] = async (id) => {
    const rawId = id.startsWith("rec:") ? id.slice(4) : id;
    const folded = await foldNow();
    const found = folded.items.find((i) => i.id === rawId);
    const entry = store.entry(rawId);
    const header = found?.header ?? entry?.header;
    if (!header) return undefined;
    const body = found?.body ?? (entry ? await store.bodyOf(entry) : undefined);
    let unsealed: unknown;
    const who = me();
    const keys = ctx.get("keys");
    if (header.type === SEALED_TYPE && header.by === who && keys?.seals() && body?.box instanceof Uint8Array) {
      const bound = utf8(`${who}\n${SEALED_TYPE}\n${header.key}`);
      const plain = (await keys.openOwn(body.box, bound, kvOfBody(body))) ?? (await keys.openLegacyOwn(body.box, bound));
      if (plain) {
        try {
          unsealed = toJson(decode(plain));
        } catch {
          unsealed = undefined;
        }
      }
    }
    return {
      cid: rawId,
      uri: `zu://${header.by}/${header.type}/${header.key}`,
      header: toJson(header),
      body: body === undefined ? null : toJson(body),
      ...(unsealed === undefined ? {} : { decrypted: unsealed }),
    };
  };

  const inspectEntry: VaultModel["inspectEntry"] = async (id): Promise<VaultEntryDetail | undefined> => {
    if (id.startsWith("data:")) {
      const parts = id.slice(5).split(":");
      const space = decodeURIComponent(parts[0] ?? "");
      const type = decodeURIComponent(parts[1] ?? "");
      const key = decodeURIComponent(parts.slice(2).join(":"));
      const handle = pod.dataSpaces().find((s) => s.space === space);
      if (!handle) return undefined;
      const items = await handle.exportItems(ctx);
      const found = items.find((i) => i.type === type && i.key === key);
      if (!found) return undefined;
      const meta = describeTypeFromEnv(readEnv())(type, "device");
      const summary = summarizeLocalItem(found, meta.word);
      const rows = valueMapRows(found.value);
      return {
        id,
        ref: `local:${space}:${type}:${key}`,
        title: summary.title,
        at: summary.at,
        bytes: encode(found.value).length,
        rows,
        json: JSON.stringify({ space, type, key, value: toJson(found.value) }, null, 2),
      };
    }

    if (id.startsWith("box:")) {
      const slotKey = id.slice(4);
      const who = me();
      const keys = ctx.get("keys");
      const folded = await foldNow();
      const matches = folded.items.filter(
        (i) =>
          i.header.type === SEALED_TYPE && i.header.key === slotKey && i.header.to === undefined && (who === "" || i.header.by === who),
      );
      const byCid = new Map<string, Header>(matches.map((m) => [m.id, m.header]));
      const resolved = resolvePath(
        matches.map((m) => ({ cid: Cid.parse(m.id), header: m.header })),
        (cid) => byCid.get(cid) ?? store.lookup(cid),
      );
      const currentIds = new Set(resolved.current.map((c) => c.cid.toString()));
      const liveMatches = matches
        .filter((m) => currentIds.has(m.id) && m.header.body !== null)
        .sort((a, b) => Number(BigInt(b.header.at) - BigInt(a.header.at)));
      const newest = liveMatches[0];
      if (!newest) return undefined;
      let slotName = slotKey === KEYCHAIN_KEY ? KEYCHAIN_KEY : `slot:${slotKey.slice(0, 8)}`;
      if (slotKey !== KEYCHAIN_KEY && who !== "" && keys?.seals()) {
        for (const candidate of store.sealedSlots()) {
          const [derived, legacy] = await Promise.all([keys.slotOf(candidate), keys.legacySlotOf(candidate)]);
          if (derived === slotKey || legacy === slotKey) {
            slotName = candidate;
            break;
          }
        }
      }
      let decodedMap: ValueMap | undefined;
      if (who !== "" && keys?.seals() && newest.body?.box instanceof Uint8Array) {
        const bound = utf8(`${who}\n${SEALED_TYPE}\n${slotKey}`);
        const plain =
          (await keys.openOwn(newest.body.box, bound, kvOfBody(newest.body))) ?? (await keys.openLegacyOwn(newest.body.box, bound));
        if (plain) {
          try {
            const d = decode(plain);
            if (isValueMap(d)) decodedMap = d;
          } catch {
            decodedMap = undefined;
          }
        }
      }
      if (decodedMap?.v === 2 && decodedMap.kind === "pod.row" && typeof decodedMap.type === "string") {
        slotName = `pod.table:${decodedMap.type}`;
      }
      const slotLabels = slotLabelsNow();
      const sealedFileName =
        decodedMap?.v === 2 && decodedMap.kind === "pod.file" && typeof decodedMap.name === "string" ? decodedMap.name : undefined;
      let title: string;
      if (sealedFileName !== undefined) {
        title = cleanText(sealedFileName, 64);
      } else if (slotName.startsWith("pod.table:")) {
        const tableType = slotName.slice("pod.table:".length);
        const meta = describeTypeFromEnv(readEnv())(tableType, "self");
        title = meta.hasDecl ? meta.word : tVault("Sync Table · {type}", { type: tableType });
      } else {
        title = slotLabels[slotName] ?? slotName;
      }
      const rows =
        slotKey === KEYCHAIN_KEY && newest.body
          ? [
              { label: tVault("Key Generation"), value: String(kvOfBody(newest.body) ?? 1) },
              { label: tVault("Authorized Devices"), value: String(Array.isArray(newest.body.pubs) ? newest.body.pubs.length : 0) },
            ]
          : decodedMap
            ? valueMapRows(decodedMap)
            : [{ label: tVault("Status"), value: tVault("Stored encrypted") }];
      const totalBytes = matches.reduce((sum, m) => sum + m.bytes, 0);
      return {
        id,
        ref: newest.id,
        title,
        at: Number(newest.header.at),
        bytes: totalBytes,
        rows,
        json: JSON.stringify(
          {
            cid: newest.id,
            uri: `zu://${newest.header.by}/${SEALED_TYPE}/${slotKey}`,
            slot: slotName,
            ...(slotKey === KEYCHAIN_KEY && newest.body
              ? {
                  kv: kvOfBody(newest.body) ?? 1,
                  pubs: Array.isArray(newest.body.pubs) ? newest.body.pubs : [],
                }
              : { decrypted: decodedMap ? toJson(decodedMap) : null }),
          },
          null,
          2,
        ),
      };
    }

    const rawId = id.startsWith("rec:") ? id.slice(4) : id;
    const folded = await foldNow();
    const found = folded.items.find((i) => i.id === rawId);
    const entry = store.entry(rawId);
    const header = found?.header ?? entry?.header;
    if (!header) return undefined;
    const body = found?.body ?? (entry ? await store.bodyOf(entry) : undefined);
    const rows = valueMapRows(body);
    const rawBytes = found?.bytes ?? encode(header).length + (body ? encode(body).length : 0);
    const filesSvc = ctx.get("files");
    let blobBytes = 0;
    if (found && filesSvc) {
      const inv = new Map((await filesSvc.inventory()).map((f) => [f.cid, f.size]));
      for (const b of found.blobs) blobBytes += inv.get(b.cid) ?? b.size;
    }
    return {
      id: `rec:${rawId}`,
      ref: rawId,
      title: summarizeBody(header.type, header.key, body, header.body === null),
      at: Number(header.at),
      bytes: rawBytes + blobBytes,
      rows,
      json: JSON.stringify(
        {
          cid: rawId,
          uri: `zu://${header.by}/${header.type}/${header.key}`,
          header: toJson(header),
          body: body === undefined ? null : toJson(body),
        },
        null,
        2,
      ),
    };
  };

  const verifyAll: VaultModel["verifyAll"] = async () => pod.verifyAll();

  const rotateKey: VaultModel["rotateKey"] = async () => {
    const next = await pod.rotateVault();
    dirty = true;
    await refresh();
    vaultSource.getSnapshot();
    return { currentKv: next.currentKv, versions: Object.keys(next.keys).length };
  };

  let mirrorSeen: VaultSnapshot | undefined;
  let mirrorLast: PodMirrorTargetSnapshot | undefined;
  const mirrorTarget: PodMirrorTarget = {
    source: {
      getSnapshot: (): PodMirrorTargetSnapshot => {
        const now = vaultSource.getSnapshot();
        if (now !== mirrorSeen || mirrorLast === undefined) {
          mirrorSeen = now;
          mirrorLast = {
            revision: now.revision,
            me: now.me,
            knownRecordCids: now.knownRecordCids,
            localMediaCids: now.media.items.filter((m) => m.local).map((m) => m.cid),
          };
        }
        return mirrorLast;
      },
      subscribe: (listener) => vaultSource.subscribe(listener),
    },
    buildMirrorFiles: () => buildMirrorFiles({ scope: "mine", includeFiles: true, includeLocalData: true }),
    importDiskBlocks,
    importLegacyArchive: (bytes) => importArchive(bytes, { syncToCity: true }),
  };

  const folder = pod.createFolderController(mirrorTarget);
  ctx.effect(() => () => folder.dispose(), "app-vault.folder");

  const connectFolder = () => folder.connect();
  const reconnectFolder = () => folder.reconnect();
  const syncFolderNow = () => folder.syncNow();
  const disconnectFolder = () => folder.disconnect();

  const commands = vaultCommands({
    snapshot: async () => {
      await ensureFresh();
      return vaultSource.getSnapshot();
    },
    folderSnapshot: () => folder.source.getSnapshot(),
    readHostSpace,
    recoverFromHost,
    pinMissingFiles,
    exportCar,
    exportReadable,
    previewArchive,
    importArchive,
    syncPortableToCity,
    clearLocalType,
    clearCityCache,
    inspectRecord,
    inspectEntry,
    verifyAll,
    rotateKey,
    connectFolder,
    reconnectFolder,
    syncFolderNow,
    disconnectFolder,
  });

  return {
    sources: { vault: vaultSource, folder: folder.source },
    commands,
    readHostSpace,
    recoverFromHost,
    pinMissingFiles,
    exportCar,
    exportReadable,
    buildMirrorFiles,
    previewArchive,
    importArchive,
    importDiskBlocks,
    syncPortableToCity,
    clearLocalType,
    clearCityCache,
    inspectRecord,
    inspectEntry,
    verifyAll,
    rotateKey,
    connectFolder,
    reconnectFolder,
    syncFolderNow,
    disconnectFolder,
  };
}

// Object layer of @pol/app-vault: folds local records via `ctx.projections`, inspects
// decrypted `me/box` slots, inventories `ctx.files` and isolated `ctx.data` spaces
// (`personal`, `health`), builds DID-rooted disk trees (`.zu/` + working tree + `blobs/`),
// exports/imports DASL `.car` archives, and enforces the cross-city portability rule
// (`to === undefined || to === currentCityDid` syncs; foreign-city records stay local).

import { cell, POL_TYPES, type Source } from "@pol/app-kit";
import { compareCid, type ProjectionSource } from "@pol/app-kit/projection";
import type { KnownType } from "@pol/apps";
import type { PolLoader } from "@pol/boot";
import type { DataItem, RecordClient } from "@pol/device";
import { kindOf as classWord } from "@pol/locale/perm";
import { appTitle } from "@pol/locale/words";
import {
  bodyMatches,
  Cid,
  DidResolver,
  decode,
  encode,
  type Header,
  type Invalid,
  isValueMap,
  RAW,
  ResolveError,
  recordCid,
  resolvePath,
  toJson,
  utf8,
  type ValueMap,
  verifyRecord,
} from "@pol/zu";
import type { Context } from "cordis";
import {
  buildMirrorFileTree,
  type OutgoingBlob,
  type OutgoingRecord,
  type ParsedVaultArchive,
  parseDiskBlocks,
  parseVaultArchive,
  writeReadableBundle,
  writeVaultCarChunks,
} from "./archive.ts";
import { openSpaces, type SealedSpacesBundle, type SelfSealer, sealSpaces } from "./crypto.ts";
import type {
  VaultCityMirror,
  VaultDiskInput,
  VaultDomain,
  VaultEntryDetail,
  VaultEntryItem,
  VaultExportOptions,
  VaultGroup,
  VaultGroupIcon,
  VaultHostSpace,
  VaultImportOptions,
  VaultImportPreview,
  VaultImportResult,
  VaultMediaItem,
  VaultModel,
  VaultMonthBucket,
  VaultRefusal,
  VaultSample,
  VaultSealedSlot,
  VaultSnapshot,
  VaultSpaceSummary,
} from "./model.ts";
import { collectBlobs, type VaultFoldItem, type VaultFoldView, vaultRecordsUnit } from "./unit.ts";

const DIRECTORY = "https://plc.zuzalu.ink";
const READ_MS = 200;
const SEALED_TYPE = "me/box";

const SLOT_LABELS: Readonly<Record<string, string>> = {
  apps: "已装应用",
  own: "迁入记录",
  people: "联系人与备注",
};

const SYSTEM_PREFIXES: ReadonlySet<string> = new Set(["city", "pol", "app", "me", "near", "v02", "upgrade"]);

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
const UNREACHABLE = "现在读不到签名者的钥匙，联网后再试一次。";
const OFFLINE = "无法连接到本城，请联网后再试。";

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
};

function grantList(grants: Readonly<Record<string, unknown>>, group: string, field: string): readonly string[] {
  const section = grants[group];
  if (section === null || typeof section !== "object") return [];
  const raw = (section as Record<string, unknown>)[field];
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === "string") : [];
}

function cleanText(raw: string, max = 64): string {
  const clean = raw.trim().replace(/\s+/g, " ");
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

function summarizeBody(type: string, key: string, body: ValueMap | undefined, removal: boolean): string {
  if (removal) return "（已撤回）";
  if (!body) return key;
  for (const field of ["title", "name", "subject", "headline", "text", "content", "summary", "about", "note"]) {
    const v = body[field];
    if (typeof v === "string" && v.trim() !== "") return cleanText(v, 64);
  }
  if (type === "garden/name") return `@${key}`;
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
    parts.push(allImages ? `${blobs.length} 张图片` : allAudio ? `${blobs.length} 段音频` : `${blobs.length} 个附件`);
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
  if (!value) return "（空）";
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
    if (names.length > 0) return `${cities.length} 座城 · ${total} 项应用选择（${names.join("、")}）`;
    return `${cities.length} 座城 · ${total} 项应用选择`;
  }
  if (Array.isArray(value.records)) {
    return `${value.records.length} 条记录`;
  }
  return `${Object.keys(value).length} 项`;
}

function iconForGroup(key: string): VaultGroupIcon {
  const k = key.toLowerCase();
  if (k.includes("health")) return "heart";
  if (k.includes("event") || k === "ev" || k.includes("clock") || k.includes("cal")) return "cal";
  if (k.includes("podcast") || k.includes("tape") || k.includes("audio") || k.includes("voice") || k.includes("talk")) return "mic";
  if (k.includes("archive") || k.includes("library")) return "archive";
  if (k.includes("garden") || k.includes("bulletin") || k.includes("plaza") || k.includes("note") || k.includes("site")) return "doc";
  return "layers";
}

function spaceLabel(space: string): string {
  if (space === "health") return "健康";
  if (space === "personal") return "本地数据";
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

/** Portable sync filter per owner decision: only records signed by `me` with no `to` or `to === currentCityDid`. */
export function isPortableForCity(header: Header, me: string, cityDid: string): boolean {
  if (me === "" || header.by !== me) return false;
  return header.to === undefined || (cityDid !== "" && header.to === cityDid);
}

export function vaultModel(ctx: Context): VaultModel {
  const store: RecordClient = ctx.store;
  const state = {
    vault: cell<VaultSnapshot>(EMPTY_SNAPSHOT),
    revision: 0,
    hostSpace: undefined as VaultHostSpace | undefined,
    spaceAsked: false,
    looking: 0,
    watch: undefined as ProjectionSource<VaultFoldView> | undefined,
    unsub: undefined as (() => void) | undefined,
    reading: undefined as Promise<void> | undefined,
    again: false,
    dirty: true,
    lastJsonSignature: "",
  };

  const me = (): string => ctx.get("keys")?.did() ?? "";
  const cityNow = (): { did: string; label: string } => {
    const c = ctx.get("city")?.now();
    return { did: c?.did ?? "", label: c?.label ?? "" };
  };
  const hostOrigin = (): string => ctx.get("link")?.origin ?? "";

  const selfSealer = (): SelfSealer | undefined => {
    const keys = ctx.get("keys");
    const did = keys?.did();
    if (!keys || !did || !keys.seals()) return undefined;
    return {
      did,
      seal: (plain, bound) => keys.sealOwn(plain, bound),
      open: (sealed, bound) => keys.openOwn(sealed, bound),
    };
  };

  // Resolver matching `@pol/device/store` configuration.
  const loader = ctx.get("loader") as PolLoader | undefined;
  const storeRow = Object.values(loader?.store ?? {}).find((entry) => entry.options.name === "@pol/device/store");
  const storeConfig = (storeRow?.options.config ?? {}) as { directory?: unknown; dev?: unknown };
  const dev = storeConfig.dev === true;
  const resolver = new DidResolver({
    directory: typeof storeConfig.directory === "string" ? storeConfig.directory : DIRECTORY,
    dev,
    refreshMs: 0,
  });

  const verdictOf = async (header: Header, body: ValueMap | undefined): Promise<string | undefined> => {
    try {
      const verdict = await verifyRecord(header, {
        isKeyOf: (by, pub, at) => ctx.bail("store/is-key", by, pub, at) ?? resolver.isKeyOf(by, pub, at),
        atOf: (c) => store.lookup(c.toString())?.at,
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
  };

  const foldNow = async (): Promise<VaultFoldView> => {
    if (state.watch) return state.watch.getSnapshot();
    const unit = vaultRecordsUnit(READ_MS);
    let acc = unit.init();
    for (const r of await store.localQuery({ all: true })) acc = unit.apply(acc, r);
    return unit.view(acc);
  };

  /** Resolves human words, reach, growth, owning app, and orphan status for any type. */
  const buildTypeCatalog = () => {
    const apps = ctx.get("apps");
    const runtimeTypes: ReadonlyMap<string, KnownType> =
      apps?.types() ?? new Map<string, KnownType>(POL_TYPES.map((d) => [d.type, { ...d, appTitle: "Pol" }]));
    const enabledApps = (apps?.list() ?? []).filter((a) => a.enabled);
    const shippedApps = (apps?.shipped() ?? []).filter((s) => s.running && s.home !== undefined);

    const activeOwners = new Map<string, { title: string; name?: string }>();
    for (const app of enabledApps) {
      const title = app.publisher === "pol" ? appTitle(app.name, app.title) : app.title;
      const info = { title, ...(app.publisher === "pol" ? { name: app.name } : {}) };
      for (const t of [
        ...grantList(app.grants, "keys", "types"),
        ...grantList(app.grants, "data", "write"),
        ...grantList(app.grants, "data", "read"),
      ]) {
        if (!activeOwners.has(t)) activeOwners.set(t, info);
      }
    }
    for (const row of shippedApps) {
      const short = row.id.replace(/^app-/, "");
      const info = { title: appTitle(short, row.title), name: short };
      for (const t of [
        ...grantList(row.grants, "keys", "types"),
        ...grantList(row.grants, "data", "write"),
        ...grantList(row.grants, "data", "read"),
      ]) {
        if (!activeOwners.has(t)) activeOwners.set(t, info);
      }
    }

    return (type: string, defaultReach: "public" | "self" | "device") => {
      const decl = runtimeTypes.get(type);
      const owner =
        activeOwners.get(type) ??
        (decl?.appId && enabledApps.some((a) => a.id === decl.appId)
          ? {
              title: decl.appName ? appTitle(decl.appName, decl.appTitle) : decl.appTitle,
              ...(decl.appName ? { name: decl.appName } : {}),
            }
          : undefined);
      const prefix = type.split("/")[0] ?? type;
      const word = decl?.word ?? (classWord(type) !== prefix ? classWord(type) : (owner?.title ?? type));
      const isSystem = SYSTEM_PREFIXES.has(prefix);
      const orphaned = !isSystem && owner === undefined;
      return {
        word,
        reach: decl?.reach ?? defaultReach,
        growth: decl?.growth ?? "state",
        appTitle: owner?.title,
        appName: owner?.name,
        orphaned,
      };
    };
  };

  const computeSnapshot = async (folded: VaultFoldView): Promise<void> => {
    state.dirty = false;
    const who = me();
    const keys = ctx.get("keys");
    const seals = keys?.seals() === true;
    const { did: cityDid, label: cityName } = cityNow();
    const describeType = buildTypeCatalog();

    const places = ctx.get("places")?.list() ?? [];
    const placeMap = new Map(places.map((p) => [p.did, p]));
    const resolveCityLabel = (did: string): string => {
      if (did === "") return "";
      if (did === cityDid) return cityName || placeMap.get(did)?.name || `…${did.slice(-6)}`;
      const p = placeMap.get(did);
      return p?.name || p?.handle || `…${did.slice(-6)}`;
    };

    // 1. Device ring (`ctx.data` across `personal`, `health`, etc.)
    const spaceSummaries: VaultSpaceSummary[] = [];
    const deviceDomains: VaultDomain[] = [];
    const deviceGroups: VaultGroup[] = [];
    const deviceEntries: VaultEntryItem[] = [];
    let totalDeviceTypes = 0;
    let totalDeviceItems = 0;
    let totalDeviceBytes = 0;

    for (const handle of store.dataSpaces()) {
      const stats = await handle.stats(ctx);
      let spaceItems = 0;
      let spaceBytes = 0;
      for (const st of stats) {
        spaceItems += st.count;
        spaceBytes += st.bytes;
        totalDeviceTypes += 1;
        const meta = describeType(st.type, "device");
        deviceDomains.push({
          id: `device:${handle.space}:${st.type}`,
          type: st.type,
          word: meta.word,
          reach: "device",
          growth: meta.growth,
          space: handle.space,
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
      spaceSummaries.push({ space: handle.space, types: stats.length, items: spaceItems, bytes: spaceBytes });

      if (spaceItems > 0) {
        const groupId = `space:${handle.space}`;
        const exported = await handle.exportItems(ctx);
        deviceGroups.push({
          id: groupId,
          name: spaceLabel(handle.space),
          icon: handle.space === "health" ? "heart" : "layers",
          count: exported.length,
          bytes: spaceBytes,
          badge: "device",
        });
        for (const item of exported) {
          const meta = describeType(item.type, "device");
          const summary = summarizeLocalItem(item, meta.word);
          deviceEntries.push({
            id: `data:${encodeURIComponent(handle.space)}:${encodeURIComponent(item.type)}:${encodeURIComponent(item.key)}`,
            groupId,
            cityDid: "",
            title: summary.title,
            sub: summary.sub,
            at: summary.at,
            bytes: encode(item.value).length,
            pending: false,
            badge: "device",
          });
        }
      }
    }

    // 2. Include refused local writes alongside folded entries.
    const refusedMap = new Map<string, { item: VaultFoldItem; word: string }>();
    for (const { entry, word } of store.refused()) {
      const body = await store.bodyOf(entry);
      const blobs = body === undefined ? [] : [...collectBlobs(body).values()];
      refusedMap.set(entry.id, {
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
      });
    }

    const allItems: { item: VaultFoldItem; refused?: string }[] = [
      ...folded.items.map((item) => ({ item })),
      ...[...refusedMap.values()].map(({ item, word }) => ({ item, refused: word })),
    ];
    const knownRecordCids = [...new Set(allItems.map((w) => w.item.id))].sort();

    const myOldIds = who !== "" ? (folded.v02Claims.get(who) ?? new Set<string>()) : new Set<string>();
    const isMineOrMyV02 = (item: VaultFoldItem): { mine: boolean; v02Mine: boolean } => {
      if (who !== "" && item.header.by === who) return { mine: true, v02Mine: false };
      if (who !== "" && item.v02Author !== undefined && myOldIds.has(item.v02Author)) return { mine: false, v02Mine: true };
      return { mine: false, v02Mine: false };
    };

    // 3. Self ring (`me/box` decrypted slots)
    const slotKeyToName = new Map<string, string>();
    if (who !== "" && keys && seals) {
      for (const slotName of store.sealedSlots()) {
        const derivedKey = await keys.slotOf(slotName);
        slotKeyToName.set(derivedKey, slotName);
      }
    }

    const meBoxByKey = new Map<string, { item: VaultFoldItem; refused?: string }[]>();
    let selfRecords = 0;
    let selfCipherBytes = 0;

    // 4. Public ring, per-type domains, media references, timeline, and city mirrors
    let pubMine = 0;
    let pubV02Mine = 0;
    let pubOthers = 0;
    let pubRemovals = 0;
    let pubBytes = 0;
    const byType = new Map<string, { item: VaultFoldItem; refused?: string; v02: boolean }[]>();
    const monthCounts = new Map<string, number>();
    const cityBuckets = new Map<string, { count: number; pending: number; refused: number }>();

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
      }
    }

    const sealedSlots: VaultSealedSlot[] = [];
    const selfEntries: VaultEntryItem[] = [];
    for (const [slotKey, entries] of meBoxByKey) {
      const slotName = slotKeyToName.get(slotKey) ?? `slot:${slotKey.slice(0, 8)}`;
      const label = SLOT_LABELS[slotName] ?? slotName;
      let cipherBytes = 0;
      let refusedWord: string | undefined;
      let anyPending = false;
      for (const e of entries) {
        cipherBytes += e.item.bytes;
        if (e.refused !== undefined) refusedWord = e.refused;
        if (e.item.pending) anyPending = true;
      }
      const newest = [...entries].sort((a, b) => Number(BigInt(b.item.header.at) - BigInt(a.item.header.at)))[0];
      const newestAt = newest ? Number(newest.item.header.at) : 0;
      let preview = "解锁身份后可查看";
      if (who !== "" && keys && seals) {
        const box = newest?.item.body?.box;
        if (box instanceof Uint8Array) {
          const bound = utf8(`${who}\n${SEALED_TYPE}\n${slotKey}`);
          const plain = await keys.openOwn(box, bound);
          if (plain) {
            try {
              const decoded = decode(plain);
              if (isValueMap(decoded)) preview = summarizeSlotValue(slotName, decoded);
            } catch {
              preview = "已解密数据";
            }
          }
        }
      }
      sealedSlots.push({
        name: slotName,
        label,
        key: slotKey,
        versions: entries.length,
        cipherBytes,
        paddedKiB: Math.max(1, Math.round(cipherBytes / 1024)),
        preview,
        refused: refusedWord,
      });
      selfEntries.push({
        id: `box:${slotKey}`,
        groupId: "self:box",
        cityDid: "",
        title: label,
        sub: preview,
        at: newestAt,
        bytes: cipherBytes,
        pending: anyPending,
        badge: "encrypted",
      });
    }
    sealedSlots.sort((a, b) => a.name.localeCompare(b.name));
    selfEntries.sort((a, b) => b.at - a.at || a.title.localeCompare(b.title));

    // 5. Media inventory (`ctx.files`) — read before record entries so entry sizes include local blob sizes.
    const filesSvc = ctx.get("files");
    const heldFiles = new Map<string, { size: number; type: string; delivery?: string }>();
    let cachedBytes = 0;
    let pendingUpload = 0;
    if (filesSvc) {
      for (const f of await filesSvc.inventory()) {
        heldFiles.set(f.cid, f);
        cachedBytes += f.size;
        if (f.delivery === "pending") pendingUpload += 1;
      }
    }

    // 6. Resolve active paths per public record type using `resolvePath`, building `recordDomains`, `publicGroups`, and `publicEntries`.
    const lookup = (id: string) => store.lookup(id);
    let totalActivePaths = 0;
    let totalHistoryVersions = 0;
    const recordDomains: VaultDomain[] = [];
    const publicGroupAcc = new Map<
      string,
      { id: string; name: string; icon: VaultGroupIcon; count: number; bytes: number; orphaned: boolean }
    >();
    const publicEntries: VaultEntryItem[] = [];
    const referencedMedia = new Map<
      string,
      { cid: string; mime: string; size: number; recordId: string; recordType: string; word: string; at: number }
    >();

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
        const groupId = meta.appName ? `app:${meta.appName}` : meta.appTitle ? `app:${meta.appTitle}` : `type:${prefix}`;
        const groupName = meta.appTitle ?? (classWord(type) !== prefix ? classWord(type) : meta.word);
        const prevGroup = publicGroupAcc.get(groupId) ?? {
          id: groupId,
          name: groupName,
          icon: iconForGroup(meta.appName ?? prefix),
          count: 0,
          bytes: 0,
          orphaned: meta.orphaned,
        };
        prevGroup.count += activeEntries.length;
        prevGroup.bytes += bytes;
        prevGroup.orphaned = prevGroup.orphaned && meta.orphaned;
        publicGroupAcc.set(groupId, prevGroup);

        for (const e of activeEntries) {
          const title = summarizeBody(type, e.item.header.key, e.item.body, false);
          const sub = summarizeBodySub(title, e.item.header.key, e.item.body, e.item.blobs, meta.word);
          const blobBytes = e.item.blobs.reduce((sum, b) => sum + (heldFiles.get(b.cid)?.size ?? b.size), 0);
          const recTo = e.item.header.to ?? "";
          const isForeign = recTo !== "" && cityDid !== "" && recTo !== cityDid;
          publicEntries.push({
            id: `rec:${e.item.id}`,
            groupId,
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

    const domains = [...deviceDomains, ...recordDomains].sort(
      (a, b) => Number(b.orphaned) - Number(a.orphaned) || (b.latestAt ?? 0) - (a.latestAt ?? 0) || b.count - a.count,
    );

    const publicGroups: VaultGroup[] = [...publicGroupAcc.values()]
      .sort((a, b) => Number(a.orphaned) - Number(b.orphaned) || b.count - a.count || a.name.localeCompare(b.name))
      .map((g) => ({
        id: g.id,
        name: g.name,
        icon: g.icon,
        count: g.count,
        bytes: g.bytes,
        badge: g.orphaned ? "uninstalled" : "",
      }));

    const selfGroups: VaultGroup[] =
      selfEntries.length > 0
        ? [
            {
              id: "self:box",
              name: "应用与设置",
              icon: "key",
              count: selfEntries.length,
              bytes: selfCipherBytes,
              badge: "encrypted",
            },
          ]
        : [];

    const groups: VaultGroup[] = [...publicGroups, ...deviceGroups, ...selfGroups];
    const entries: VaultEntryItem[] = [...publicEntries, ...deviceEntries, ...selfEntries].sort(
      (a, b) => b.at - a.at || a.title.localeCompare(b.title),
    );

    let cachedCount = 0;
    let missingCount = 0;
    const mediaItems: VaultMediaItem[] = [];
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
      mediaItems.push({
        cid: ref.cid,
        mime: ref.mime,
        size: localFile?.size ?? ref.size,
        local,
        state: fileState,
        recordId: ref.recordId,
        recordType: ref.recordType,
        word: ref.word,
        at: ref.at,
      });
    }
    mediaItems.sort((a, b) => b.at - a.at || compareCid(a.cid, b.cid));

    // 7. Multi-city mirrors
    const cities: VaultCityMirror[] = [];

    const personalBucket = cityBuckets.get("");
    if (personalBucket || who !== "") {
      cities.push({
        did: "",
        name: "个人随身（不绑定城邦）",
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
    for (const p of places) seenCityDids.add(p.did);
    for (const k of cityBuckets.keys()) if (k !== "") seenCityDids.add(k);

    for (const did of seenCityDids) {
      const place = placeMap.get(did);
      const bucket = cityBuckets.get(did) ?? { count: 0, pending: 0, refused: 0 };
      const shown = did === cityDid;
      const name = resolveCityLabel(did);
      cities.push({
        did,
        name,
        ...(place?.host ? { host: place.host } : shown && hostOrigin() ? { host: hostOrigin() } : {}),
        personal: false,
        shown,
        localOnly: !shown,
        count: bucket.count,
        pending: bucket.pending,
        refused: bucket.refused,
      });
    }

    const timeline: VaultMonthBucket[] = [...monthCounts.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-12)
      .map(([month, count]) => ({ month, count }));

    const nextBase = {
      settled: true,
      me: who,
      seals,
      cityDid,
      cityName,
      hostOrigin: hostOrigin(),
      hostSpace: state.hostSpace,
      rings: {
        device: {
          spaces: spaceSummaries,
          totalTypes: totalDeviceTypes,
          totalItems: totalDeviceItems,
          totalBytes: totalDeviceBytes,
        },
        self: {
          slots: sealedSlots,
          records: selfRecords,
          cipherBytes: selfCipherBytes,
        },
        public: {
          mine: pubMine,
          v02Mine: pubV02Mine,
          others: pubOthers,
          activePaths: totalActivePaths,
          historyVersions: totalHistoryVersions,
          removals: pubRemovals,
          bytes: pubBytes,
        },
      },
      domains,
      groups,
      entries,
      knownRecordCids,
      media: {
        totalReferenced: referencedMedia.size,
        cachedCount,
        missingCount,
        cachedBytes,
        pendingUpload,
        items: mediaItems,
      },
      cities,
      timeline,
    };

    const sig = JSON.stringify(nextBase);
    if (sig === state.lastJsonSignature) return;
    state.lastJsonSignature = sig;
    state.revision += 1;
    state.vault.set({ ...nextBase, revision: state.revision });
  };

  const refresh = (): Promise<void> => {
    if (state.reading) {
      state.again = true;
      return state.reading;
    }
    state.reading = (async () => {
      try {
        do {
          state.again = false;
          await computeSnapshot(await foldNow());
        } while (state.again);
      } catch (err) {
        ctx.logger("app-vault").warn(err);
      } finally {
        state.reading = undefined;
      }
    })();
    return state.reading;
  };

  const ensureFresh = (): Promise<void> => (state.dirty ? refresh() : (state.reading ?? Promise.resolve()));

  const stopWatch = (): void => {
    state.unsub?.();
    state.unsub = undefined;
    state.watch?.dispose();
    state.watch = undefined;
    state.dirty = true;
  };

  const startWatch = (): void => {
    if (state.watch) return;
    const projections = ctx.get("projections");
    if (!projections) {
      void refresh();
      return;
    }
    const unitSrc = projections.register(vaultRecordsUnit(READ_MS));
    state.watch = unitSrc;
    state.unsub = unitSrc.subscribe(() => {
      void refresh();
    });
    void refresh();
  };

  const vaultSource: Source<VaultSnapshot> = {
    getSnapshot: state.vault.getSnapshot,
    subscribe(listener) {
      const off = state.vault.subscribe(listener);
      state.looking += 1;
      if (state.looking === 1) startWatch();
      else void ensureFresh();
      let closed = false;
      return () => {
        if (closed) return;
        closed = true;
        state.looking -= 1;
        if (state.looking === 0) stopWatch();
        off();
      };
    },
  };

  ctx.effect(() => () => stopWatch(), "app-vault.watch");

  const notifyIfWatching = (): void => {
    state.dirty = true;
    if (state.looking > 0) void refresh();
  };

  ctx.on("keys/loaded", () => {
    notifyIfWatching();
    if (state.spaceAsked) void readHostSpace();
  });
  ctx.on("apps/changed", notifyIfWatching);
  ctx.on("data/changed", notifyIfWatching);
  ctx.on("files/changed", notifyIfWatching);
  ctx.on("places/changed", notifyIfWatching);
  ctx.on("city/changed", notifyIfWatching);

  const readHostSpace = async (): Promise<void> => {
    state.spaceAsked = true;
    try {
      const mine = await ctx.get("garden")?.mine();
      const { label } = cityNow();
      state.hostSpace = mine ? { city: label, host: hostOrigin(), used: mine.used, quota: mine.quota } : undefined;
    } catch {
      state.hostSpace = undefined;
    }
    notifyIfWatching();
  };

  /** Collects records and local blobs matching `scope` (`"mine"` includes own records + own V0.2 migrated records). */
  const collectExportSet = async (options: VaultExportOptions = {}) => {
    const scope = options.scope ?? "mine";
    const includeFiles = options.includeFiles !== false;
    const includeLocalData = options.includeLocalData !== false;

    const folded = await foldNow();
    const who = me();
    const myOldIds = who !== "" ? (folded.v02Claims.get(who) ?? new Set<string>()) : new Set<string>();

    const records: OutgoingRecord[] = [];
    const blobRefs = new Map<string, string>();

    for (const item of folded.items) {
      const keep =
        scope === "all" ||
        (who !== "" && item.header.by === who) ||
        (who !== "" && item.v02Author !== undefined && myOldIds.has(item.v02Author));
      if (!keep) continue;
      records.push({ header: item.header, body: item.body });
      if (includeFiles) {
        for (const b of item.blobs) blobRefs.set(b.cid, b.mime);
      }
    }
    for (const { entry } of store.refused()) {
      if (scope !== "all" && (who === "" || entry.header.by !== who)) continue;
      const body = await store.bodyOf(entry);
      records.push({ header: entry.header, body });
      if (includeFiles && body) {
        for (const b of collectBlobs(body).values()) blobRefs.set(b.cid, b.mime);
      }
    }

    const blobs: OutgoingBlob[] = [];
    const filesSvc = ctx.get("files");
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

    let sealedSpaces: Awaited<ReturnType<typeof sealSpaces>>;
    if (includeLocalData) {
      const spaceDumps: { space: string; items: readonly DataItem[] }[] = [];
      for (const handle of store.dataSpaces()) {
        spaceDumps.push({ space: handle.space, items: await handle.exportItems(ctx) });
      }
      const self = selfSealer();
      sealedSpaces = await sealSpaces(spaceDumps, {
        ...(options.passphrase === undefined ? {} : { passphrase: options.passphrase }),
        ...(self === undefined ? {} : { self }),
      });
    }

    return { who, folded, records, blobs, sealedSpaces };
  };

  const importParsedArchive = async (parsed: ParsedVaultArchive, options: VaultImportOptions = {}): Promise<VaultImportResult> => {
    const refused: VaultRefusal[] = [...parsed.refused];
    let recordsKept = 0;
    let recordsHeld = 0;
    let syncedRecords = 0;
    let localOnlyRecords = 0;

    const who = me();
    const { did: cityDid } = cityNow();
    const syncToCity = options.syncToCity !== false;
    const portableRecordIds: string[] = [];
    const portableBlobCids = new Set<string>();

    for (const rec of parsed.records) {
      if (store.has(rec.cid)) {
        if (rec.body !== undefined) await store.keepBody(rec.header, rec.body);
        recordsHeld += 1;
        if (syncToCity && isPortableForCity(rec.header, who, cityDid)) {
          portableRecordIds.push(rec.cid);
          if (rec.body) {
            for (const b of collectBlobs(rec.body).values()) portableBlobCids.add(b.cid);
          }
        } else {
          localOnlyRecords += 1;
        }
        continue;
      }
      const why = await verdictOf(rec.header, rec.body);
      if (why !== undefined) {
        refused.push({ id: rec.cid, why: why === "unreachable" ? UNREACHABLE : why });
        continue;
      }
      try {
        const taken = await store.accept(rec.header, rec.body);
        if (taken === "kept") {
          recordsKept += 1;
          if (syncToCity && isPortableForCity(rec.header, who, cityDid)) {
            portableRecordIds.push(rec.cid);
            if (rec.body) {
              for (const b of collectBlobs(rec.body).values()) portableBlobCids.add(b.cid);
            }
          } else {
            localOnlyRecords += 1;
          }
        } else if (taken === "held") {
          recordsHeld += 1;
        } else {
          refused.push({ id: rec.cid, why: WHY.sig });
        }
      } catch (err) {
        if (err instanceof ResolveError) refused.push({ id: rec.cid, why: UNREACHABLE });
        else throw err;
      }
    }

    // Import raw blobs locally first; only queue blobs referenced by portable records.
    let blobsKept = 0;
    let blobsHeld = 0;
    const filesSvc = ctx.get("files");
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

    // Restore `ctx.data` spaces (`personal`, `health`, ...) from CAR manifest or `.zu/local/*.seal`.
    let localItemsRestored = 0;
    let needsPassphrase = false;
    const spaceBundles: readonly SealedSpacesBundle[] = parsed.extraSpaces ? parsed.extraSpaces : parsed.spaces ? [parsed.spaces] : [];
    const bySpace = new Map(store.dataSpaces().map((s) => [s.space, s]));
    const self = selfSealer();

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
          localItemsRestored += await target.importItems(ctx, sp.items);
        }
      }
    }

    state.dirty = true;
    await refresh();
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
  };

  return {
    sources: { vault: vaultSource },
    readHostSpace,

    async recoverFromHost() {
      const sync = ctx.get("sync");
      if (!sync || ctx.get("link")?.state === "down") throw new Error(OFFLINE);
      const before = (await foldNow()).items.length;
      const who = me();
      if (who !== "") await sync.want({ by: who });
      await sync.now();
      if (ctx.get("link")?.state === "down") throw new Error(OFFLINE);
      const after = (await foldNow()).items.length;
      await refresh();
      return { before, after };
    },

    async pinMissingFiles() {
      const filesSvc = ctx.get("files");
      if (!filesSvc) return { fetched: 0, stillMissing: 0 };
      const folded = await foldNow();
      const who = me();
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
      await refresh();
      return { fetched, stillMissing };
    },

    async exportCar(options = {}) {
      const { who, records, blobs, sealedSpaces } = await collectExportSet(options);
      return writeVaultCarChunks({
        by: who,
        at: Date.now(),
        records,
        blobs,
        ...(sealedSpaces ? { spaces: sealedSpaces } : {}),
      });
    },

    async exportReadable(scope = "mine") {
      const { who, records, blobs } = await collectExportSet({ scope, includeFiles: true, includeLocalData: false });
      const sealedSlots: { name: string; label: string; values: ValueMap[] }[] = [];
      if (who !== "" && ctx.get("keys")?.seals()) {
        for (const slotName of store.sealedSlots()) {
          const values = await store.sealed(slotName).read();
          if (values.length > 0) {
            sealedSlots.push({ name: slotName, label: SLOT_LABELS[slotName] ?? slotName, values });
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
    },

    async buildMirrorFiles(options = {}) {
      const now = Date.now();
      const includeLocalData = options.includeLocalData !== false;
      const { who, records, blobs } = await collectExportSet({ ...options, includeLocalData: false });

      // Seal each non-empty `ctx.data` space individually into `.zu/local/<space>.seal`.
      const localSeals: { space: string; bundle: SealedSpacesBundle }[] = [];
      if (includeLocalData) {
        const self = selfSealer();
        for (const handle of store.dataSpaces()) {
          const items = await handle.exportItems(ctx);
          if (items.length === 0) continue;
          const bundle = await sealSpaces([{ space: handle.space, items }], {
            ...(options.passphrase === undefined ? {} : { passphrase: options.passphrase }),
            ...(self === undefined ? {} : { self }),
          });
          if (bundle) localSeals.push({ space: handle.space, bundle });
        }
      }

      // Resolve latest winner per path for the working-tree `<class>/<kind>/<key>.json` files.
      const byPath = new Map<string, OutgoingRecord[]>();
      for (const r of records) {
        if (r.header.type === SEALED_TYPE) continue;
        const k = `${r.header.by}\u0000${r.header.type}\u0000${r.header.key}`;
        const list = byPath.get(k) ?? [];
        list.push(r);
        byPath.set(k, list);
      }
      const activeRecords: OutgoingRecord[] = [];
      const lookup = (id: string) => store.lookup(id);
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
    },

    async previewArchive(bytes): Promise<VaultImportPreview> {
      const parsed = parseVaultArchive(bytes);
      const who = me();
      const { did: cityDid, label: cityName } = cityNow();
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
    },

    async importArchive(bytes, options: VaultImportOptions = {}) {
      return importParsedArchive(parseVaultArchive(bytes), options);
    },

    async importDiskBlocks(input: VaultDiskInput) {
      return importParsedArchive(parseDiskBlocks(input), { syncToCity: true });
    },

    async syncPortableToCity() {
      const who = me();
      const { did: cityDid } = cityNow();
      if (who === "") return { queuedRecords: 0, queuedFiles: 0 };
      const folded = await foldNow();
      const ids: string[] = [];
      const blobCids = new Set<string>();
      for (const item of folded.items) {
        if (!isPortableForCity(item.header, who, cityDid)) continue;
        ids.push(item.id);
        for (const b of item.blobs) blobCids.add(b.cid);
      }
      if (ids.length > 0) await store.queueAll(ids);
      const filesSvc = ctx.get("files");
      const queuedFiles = filesSvc ? await filesSvc.queueAll([...blobCids]) : 0;
      await refresh();
      return { queuedRecords: ids.length, queuedFiles };
    },

    async clearLocalType(space, type) {
      const target = store.dataSpaces().find((s) => s.space === space);
      if (!target) return 0;
      const removed = await target.clearType(ctx, type);
      state.dirty = true;
      await refresh();
      return removed;
    },

    async inspectRecord(id) {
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
        const plain = await keys.openOwn(body.box, utf8(`${who}\n${SEALED_TYPE}\n${header.key}`));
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
    },

    async inspectEntry(id): Promise<VaultEntryDetail | undefined> {
      if (id.startsWith("data:")) {
        const parts = id.slice(5).split(":");
        const space = decodeURIComponent(parts[0] ?? "");
        const type = decodeURIComponent(parts[1] ?? "");
        const key = decodeURIComponent(parts.slice(2).join(":"));
        const handle = store.dataSpaces().find((s) => s.space === space);
        if (!handle) return undefined;
        const items = await handle.exportItems(ctx);
        const found = items.find((i) => i.type === type && i.key === key);
        if (!found) return undefined;
        const meta = buildTypeCatalog()(type, "device");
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
        const matches = folded.items
          .filter((i) => i.header.type === SEALED_TYPE && i.header.key === slotKey && (who === "" || i.header.by === who))
          .sort((a, b) => Number(BigInt(b.header.at) - BigInt(a.header.at)));
        const newest = matches[0];
        if (!newest) return undefined;
        let slotName = `slot:${slotKey.slice(0, 8)}`;
        if (who !== "" && keys?.seals()) {
          for (const candidate of store.sealedSlots()) {
            if ((await keys.slotOf(candidate)) === slotKey) {
              slotName = candidate;
              break;
            }
          }
        }
        const title = SLOT_LABELS[slotName] ?? slotName;
        let decodedMap: ValueMap | undefined;
        if (who !== "" && keys?.seals() && newest.body?.box instanceof Uint8Array) {
          const plain = await keys.openOwn(newest.body.box, utf8(`${who}\n${SEALED_TYPE}\n${slotKey}`));
          if (plain) {
            try {
              const d = decode(plain);
              if (isValueMap(d)) decodedMap = d;
            } catch {
              decodedMap = undefined;
            }
          }
        }
        const rows = decodedMap ? valueMapRows(decodedMap) : [{ label: "状态", value: "加密存储" }];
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
              decrypted: decodedMap ? toJson(decodedMap) : null,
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
    },

    async verifyAll() {
      const folded = await foldNow();
      let passed = 0;
      let unchecked = 0;
      const failed: { id: string; type: string; why: string }[] = [];
      for (const item of folded.items) {
        const why = await verdictOf(item.header, item.body);
        if (why === undefined) passed += 1;
        else if (why === "unreachable") unchecked += 1;
        else failed.push({ id: item.id, type: item.header.type, why });
      }
      return { passed, unchecked, failed };
    },
  };
}

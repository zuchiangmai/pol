import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  ArchiveCredits,
  type ArchiveTranslation,
  ArchiveTranslations,
  archiveCreditsOf,
  archiveCreditUpdates,
  articleWorkGroupKey,
  articleWorkKind,
  type CreatorCredits,
  cleanManuscript,
  DEFAULT_EDITION_LANGS,
  type DeckArticle,
  DeckArticles,
  DeckFlips,
  type DeckMaterial,
  DeckMaterials,
  type DocumentMaterialRole,
  type FileMaterial,
  FileMaterials,
  fillTranscriptGaps,
  fromUtf8,
  Hidden,
  inferPresentationSlides,
  isManuscript,
  type Manuscript,
  Marks,
  type Material,
  Materials,
  manuscriptInlineMarkdown,
  manuscriptTranslationFields,
  RECAP_SUBTITLE_MAX,
  Reels,
  segsOfTokens,
  TAPE_FILE_TYPE,
  type TakeBody,
  type TakePart,
  Takes,
  type TranscriptSeg,
  type TranslatedSeg,
  transcriptGaps,
  translationBytes,
  translationLang,
  utf8,
} from "@pol/app-kit/kinds";
import type { MadeBlobs, Stat, Storage } from "@pol/host";
import type { AiBudget } from "@pol/svc-kit";
import { resolveDocumentRole } from "@pol/svc-kit/archive-materials";
import { type BlobRef, Cid, DRISL, decode, isHeldBack, resolvePath, toHex, type ValueMap } from "@pol/zu";
import { cityArchiveWork, type VenueWork, venueAttempt } from "./billing.ts";
import {
  articleLineHash,
  articleLineHashes,
  captionHash,
  captionSegmentHashes,
  dedupeByHash,
  normalizeCaptionSegs,
  packTranslationBatches,
  readCaptionSource,
  validCaptionSourceSegs,
  writeCaptions,
} from "./captions.ts";
import { manuscriptToSimplifiedChinese, manuscriptToTraditionalChinese, toTraditionalChinese } from "./hant.ts";
import { isStrayLine, wrongLanguage } from "./language.ts";
import { type CuratedVenuePhoto, isDeckHumanEdited, type VenueComposer, type VenueTranscriber } from "./pipeline.ts";
import { alignReplayCaptions } from "./replay-quality.ts";
import type { VenueStore } from "./store.ts";

export interface ActiveRecord<T> {
  readonly by: string;
  readonly to: string;
  readonly key: string;
  readonly ref: string;
  readonly cid: string;
  readonly at: number;
  readonly pending: false;
  readonly body: T;
}

interface ActiveMark {
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly to: "open" | "hide" | "drop" | "mine";
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

function makeBlobRef(cid: Cid, mime: string, size: number): BlobRef {
  return { $type: "blob", ref: cid, mime, size };
}

function creatorListToValue(creators: CreatorCredits["creator"]): ValueMap[] | undefined {
  if (!creators || creators.length === 0) return undefined;
  return creators.map((c) => ({
    ...(c.did !== undefined ? { did: c.did } : {}),
    ...(c.name !== undefined ? { name: c.name } : {}),
    ...(c.type !== undefined ? { type: c.type } : {}),
    ...(c.url !== undefined ? { url: c.url } : {}),
    ...(c.roleName !== undefined ? { roleName: c.roleName } : {}),
  }));
}

function isObjectMap(x: unknown): x is Record<string, unknown> {
  return x !== null && typeof x === "object" && !Array.isArray(x);
}

function isValueMap(x: unknown): x is ValueMap {
  return isObjectMap(x);
}

const RECORDING_PREFIXES = new Set(
  "recording|录音|錄音|録音|녹음|aufnahme|grabación|enregistrement|gravação|аудиозапись|ghi âm|rekaman|रिकॉर्डिंग|เสียงที่อัด|အသံဖမ်းချက်|slides".split(
    "|",
  ),
);

function cleanReplayTitle(raw: string): string {
  const s = raw.trim();
  const idx = s.indexOf("·");
  if (idx > 0) {
    const head = s.slice(0, idx).trim().toLowerCase();
    const tail = s.slice(idx + 1).trim();
    if (tail && RECORDING_PREFIXES.has(head)) return tail;
  }
  return s;
}

export function orderedEditionLangs(rawLangs: readonly string[]): string[] {
  const source = rawLangs.length > 0 ? rawLangs : DEFAULT_EDITION_LANGS;
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const code of source) {
    const clean = translationLang(code.trim());
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    normalized.push(clean);
  }
  const hansIdx = normalized.indexOf("zh-Hans");
  const hantIdx = normalized.indexOf("zh-Hant");
  if (hansIdx > hantIdx && hantIdx >= 0) {
    normalized.splice(hansIdx, 1);
    normalized.splice(hantIdx, 0, "zh-Hans");
  }
  return normalized;
}

export function normalizeSttHintLangs(langs: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of langs) {
    const base = (raw.trim().split("-")[0] ?? "").toLowerCase();
    if (!base || seen.has(base)) continue;
    seen.add(base);
    out.push(base);
  }
  return out.length > 0 ? out : ["en", "zh"];
}

export function orderedTakeParts(take: ActiveRecord<TakeBody>): TakePart[] {
  return [...(take.body.parts ?? [])].sort((a, b) => a.n - b.n || a.t0 - b.t0);
}

export function takeDurationMs(take: ActiveRecord<TakeBody>, parts: readonly TakePart[]): number {
  const partsDur = parts.reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
  return partsDur > 0 ? partsDur : Math.max(0, (take.body.end ?? take.body.start) - take.body.start);
}

export function takeGapCheckHash(take: ActiveRecord<TakeBody>, segs: readonly TranscriptSeg[], parts: readonly TakePart[]): string {
  return sha256Hex(JSON.stringify([take.cid, segs.map((s) => s.t), parts.map((p) => p.file)]));
}

export async function writeGapPatch(
  opts: Pick<ReconcileArchiveEditionsOptions, "made" | "putCityRecord" | "now">,
  takeRef: string,
  cityGapPatchSegs: Map<number, TranslatedSeg>,
  added: readonly TranscriptSeg[],
): Promise<string | undefined> {
  const nowMs = opts.now();
  for (const s of added) {
    cityGapPatchSegs.set(s.t, { t: s.t, text: s.text });
  }
  const patchSegs = [...cityGapPatchSegs.values()].sort((a, b) => a.t - b.t);
  const patchBytes = translationBytes({ lang: "", segs: patchSegs });
  const patchCid = opts.made.put(patchBytes, nowMs);
  const savedCid = patchCid.toString();
  const takeHash32 = sha256Hex(takeRef).slice(0, 32);
  const status = await opts.putCityRecord(ArchiveTranslations.type, `${takeHash32}-gap`, {
    take: takeRef,
    lang: "",
    file: savedCid,
    size: patchBytes.byteLength,
    blob: makeBlobRef(patchCid, TAPE_FILE_TYPE, patchBytes.byteLength),
  });
  return status === "ok" ? savedCid : undefined;
}

export function selectRecords<T>(storage: Storage, cityDid: string, type: string, fits: (val: unknown) => val is T): ActiveRecord<T>[] {
  const out: ActiveRecord<T>[] = [];
  const now = Math.trunc(storage.now());
  const lookup = (id: string) => storage.activeLookup(id, now);
  for (const store of storage.holders({ type, to: cityDid })) {
    const keys = new Set<string>();
    for (const { header } of store.select({ type, to: cityDid })) keys.add(header.key);
    for (const key of keys) {
      const active = store.atPath(type, key).filter((r) => !isHeldBack(r.header.at, now));
      const top = resolvePath(active, lookup).refersTo;
      if (!top || top.header.to !== cityDid || top.header.body === null) continue;
      const bytes = store.getBody(top.header.body);
      const body = bytes ? decode(bytes) : undefined;
      if (!fits(body)) continue;
      out.push({
        by: store.did,
        to: cityDid,
        key,
        ref: `${store.did}~${key}`,
        cid: top.cid.toString(),
        at: Number(top.header.at),
        pending: false,
        body,
      });
    }
  }
  return out.sort((a, b) => a.at - b.at || (a.cid < b.cid ? -1 : a.cid > b.cid ? 1 : 0));
}

export function collectHiddenKeys(storage: Storage, cityDid: string, officeDids: ReadonlySet<string>): Set<string> {
  const hidden = new Set<string>();
  const now = Math.trunc(storage.now());
  const lookup = (id: string) => storage.activeLookup(id, now);
  for (const store of storage.holders({ type: Hidden.type, to: cityDid })) {
    if (!officeDids.has(store.did)) continue;
    for (const { header } of store.select({ type: Hidden.type, to: cityDid })) {
      const active = store.atPath(Hidden.type, header.key).filter((r) => !isHeldBack(r.header.at, now));
      const top = resolvePath(active, lookup).refersTo;
      if (top && top.header.to === cityDid && top.header.body !== null) hidden.add(header.key);
    }
  }
  return hidden;
}

export function collectMarksByKey(storage: Storage, cityDid: string): Map<string, ActiveMark[]> {
  const marks = selectRecords(storage, cityDid, Marks.type, (v): v is { readonly to: ActiveMark["to"] } => Marks.fits(v));
  const byKey = new Map<string, ActiveMark[]>();
  for (const m of marks) {
    const entry: ActiveMark = { by: m.by, key: m.key, at: m.at, to: m.body.to };
    const list = byKey.get(m.key);
    if (list) list.push(entry);
    else byKey.set(m.key, [entry]);
  }
  return byKey;
}

export function isPublicOpen(
  keys: readonly string[],
  owners: ReadonlySet<string>,
  initialPrivate: boolean,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  officeDids: ReadonlySet<string>,
): boolean {
  for (const k of keys) {
    if (hidden.has(k)) return false;
  }
  const relevant: ActiveMark[] = [];
  for (const k of keys) {
    for (const m of marksByKey.get(k) ?? []) relevant.push(m);
  }
  relevant.sort((a, b) => a.at - b.at);
  let priv = initialPrivate;
  let state: "open" | "hide" | "drop" = "open";
  for (const m of relevant) {
    const byOwner = owners.has(m.by);
    const byOffice = officeDids.has(m.by);
    if (byOwner && (m.to === "mine" || m.to === "open")) priv = m.to === "mine";
    if (m.to === "mine") continue;
    if (byOwner || byOffice) state = m.to;
  }
  return !priv && state === "open";
}

export function venueSourcesPublic(
  storage: Storage,
  cityDid: string,
  officeDids: ReadonlySet<string>,
  store: VenueStore,
  refs: readonly string[],
): boolean {
  const hidden = collectHiddenKeys(storage, cityDid, officeDids);
  const marks = collectMarksByKey(storage, cityDid);
  return (
    refs.length > 0 &&
    refs.every((ref) => {
      const reel = store.getReel(ref);
      if (!reel || reel.billingCity !== cityDid || reel.state !== "sealed") return false;
      const source = storage.existing(reel.byDid);
      const head = source && resolvePath(source.atPath(Reels.type, reel.reelKey), storage.lookup).refersTo;
      if (head?.header.to !== cityDid || head.cid.toString() !== reel.recordCid) return false;
      return isPublicOpen([ref, `${reel.byDid}~reel-${reel.reelKey}`], new Set([reel.byDid]), false, hidden, marks, officeDids);
    })
  );
}

function collectDocRoleOverrides(
  storage: Storage,
  cityDid: string,
  officeDids: ReadonlySet<string>,
): Map<string, { readonly by: string; readonly at: number; readonly role: DocumentMaterialRole }[]> {
  const edits = selectRecords(
    storage,
    cityDid,
    "arc/edit",
    (v): v is { readonly docRole: DocumentMaterialRole } => isObjectMap(v) && (v.docRole === "slides" || v.docRole === "file"),
  );
  const byKey = new Map<string, { readonly by: string; readonly at: number; readonly role: DocumentMaterialRole }[]>();
  for (const e of edits) {
    const entry = { by: e.by, at: e.at, role: e.body.docRole };
    const list = byKey.get(e.key);
    if (list) list.push(entry);
    else byKey.set(e.key, [entry]);
  }
  void officeDids;
  return byKey;
}

function resolveDocRoleOverride(
  fileRec: ActiveRecord<FileMaterial>,
  overrides: ReadonlyMap<string, readonly { readonly by: string; readonly at: number; readonly role: DocumentMaterialRole }[]>,
  officeDids: ReadonlySet<string>,
): DocumentMaterialRole | undefined {
  const keys = [fileRec.ref, sha256Hex(fileRec.ref)];
  let latest: { readonly at: number; readonly role: DocumentMaterialRole } | undefined;
  for (const k of keys) {
    for (const entry of overrides.get(k) ?? []) {
      if (entry.at < fileRec.at) continue;
      if (entry.by !== fileRec.by && !officeDids.has(entry.by)) continue;
      if (!latest || entry.at >= latest.at) latest = { at: entry.at, role: entry.role };
    }
  }
  return latest?.role;
}

export function collectEventConnections(storage: Storage, cityDid: string): Map<string, string> {
  const connects = selectRecords(
    storage,
    cityDid,
    "arc/connect",
    (v): v is { readonly chan: string; readonly to: string; readonly off?: boolean } =>
      isObjectMap(v) && typeof v.chan === "string" && typeof v.to === "string",
  );
  const active = new Map<string, string>();
  for (const c of connects) {
    const pairKey = `${c.body.chan}|${c.body.to}`;
    if (c.body.off === true) active.delete(pairKey);
    else active.set(pairKey, c.body.chan);
  }
  const eventByTarget = new Map<string, string>();
  for (const [pairKey, chan] of active) {
    const sep = pairKey.indexOf("|");
    const target = sep >= 0 ? pairKey.slice(sep + 1) : "";
    if (target && chan) eventByTarget.set(target, chan);
  }
  return eventByTarget;
}

function parseStoredManuscript(bytes: Uint8Array): { readonly lang: string; readonly manuscript: Manuscript } | undefined {
  const raw = fromUtf8(bytes);
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!isObjectMap(parsed)) return undefined;
  const manuscript = cleanManuscript(parsed);
  if (!manuscript) return undefined;
  const lang = typeof parsed.lang === "string" ? parsed.lang : "";
  return { lang, manuscript };
}

function evenSlideFlips(pages: number, durationMs: number): { readonly t: number; readonly page: number }[] {
  const count = Math.max(1, pages);
  const safeDur = Math.max(1000, durationMs);
  const out: { readonly t: number; readonly page: number }[] = [];
  let lastT = -1;
  for (let i = 0; i < count; i++) {
    const rawT = i === 0 ? 0 : Math.min(safeDur - 1, Math.round((i * safeDur) / count));
    const nextT = rawT > lastT ? rawT : Math.min(safeDur - 1, lastT + 1);
    if (nextT > lastT) {
      out.push({ t: nextT, page: i + 1 });
      lastT = nextT;
    }
  }
  return out.length > 0 ? out : [{ t: 0, page: 1 }];
}

export interface ReconcileArchiveEditionsOptions {
  readonly captionsOnly?: boolean;
  readonly transcriptsOnly?: boolean;
  readonly manageCaption?: (ref: string, lang: string, hansReady: boolean) => void;
  readonly manageTranscript?: (ref: string) => void;
  readonly managedReplay?: (take: string) => boolean;
  readonly storage: Storage;
  readonly store: VenueStore;
  readonly made: MadeBlobs;
  readonly cityDid: string;
  readonly officeDids: ReadonlySet<string>;
  readonly langs: readonly string[];
  readonly canTranslateEditions: boolean;
  readonly venueEventPublic: (ref: string) => boolean;
  readonly ledger: AiBudget | undefined;
  readonly microsPerMillionTokens: number;
  readonly transcriber: VenueTranscriber;
  readonly composer: VenueComposer;
  readonly readBlobBytes: (cidText: string) => Promise<Uint8Array | undefined>;
  readonly putCityRecord: (type: string, key: string, body: ValueMap) => Promise<Stat>;
  readonly retriedEditions?: Set<string>;
  readonly now: () => number;
}

interface ResolvedPublicTake {
  readonly record: ActiveRecord<TakeBody>;
  readonly eventRef: string;
  readonly title: string;
  readonly durationMs: number;
  readonly segs: readonly TranscriptSeg[];
}

export async function reconcileArchiveEditions(opts: ReconcileArchiveEditionsOptions): Promise<void> {
  const { storage, cityDid, officeDids } = opts;
  const hidden = collectHiddenKeys(storage, cityDid, officeDids);
  const marksByKey = collectMarksByKey(storage, cityDid);
  const connectedEvents = collectEventConnections(storage, cityDid);
  const targetLangs = orderedEditionLangs(opts.langs);

  const makeWork = (scopeKey: string): VenueWork | undefined =>
    cityArchiveWork(opts.store, opts.ledger, cityDid, scopeKey, {
      ...(opts.microsPerMillionTokens > 0 ? { microsPerMillionTokens: opts.microsPerMillionTokens } : {}),
    });

  if (!opts.captionsOnly && !opts.transcriptsOnly) await reconcilePublicRecaps(opts, hidden, marksByKey, targetLangs, makeWork);
  const publicTakes = await reconcilePublicTakes(opts, hidden, marksByKey, connectedEvents, targetLangs, makeWork);
  if (opts.captionsOnly || opts.transcriptsOnly) return;
  await reconcileEventSingleSlides(opts, publicTakes, hidden, marksByKey, connectedEvents, makeWork);
}

export function publicTakeSources(
  storage: Storage,
  cityDid: string,
  officeDids: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  connectedEvents: ReadonlyMap<string, string>,
) {
  const takes = selectRecords(storage, cityDid, Takes.type, (v): v is TakeBody => Takes.fits(v));
  const items = selectRecords(storage, cityDid, Materials.type, (v): v is Material => Materials.fits(v));
  const itemBySynthRef = new Map<string, ActiveRecord<Material>>();
  for (const item of items) {
    if (item.key.startsWith("tape-")) itemBySynthRef.set(`${item.by}~${item.key}`, item);
  }

  const sources = [];
  for (const take of takes) {
    const synthItemRef = `${take.by}~tape-${take.key}`;
    const linkedItem = itemBySynthRef.get(synthItemRef);
    const visKeys = [synthItemRef, take.ref, sha256Hex(synthItemRef), sha256Hex(take.ref)];
    const initialPrivate = linkedItem?.body.private === true;
    if (!isPublicOpen(visKeys, new Set([take.by]), initialPrivate, hidden, marksByKey, officeDids)) continue;

    const eventRef =
      take.body.event.trim() || linkedItem?.body.event?.trim() || connectedEvents.get(synthItemRef) || connectedEvents.get(take.ref) || "";
    const title = cleanReplayTitle(linkedItem?.body.title || take.body.title) || "Replay";

    sources.push({ take, synthItemRef, eventRef, title, itemCid: linkedItem?.cid });
  }
  return sources;
}

async function reconcilePublicTakes(
  opts: ReconcileArchiveEditionsOptions,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  connectedEvents: ReadonlyMap<string, string>,
  targetLangs: readonly string[],
  makeWork: (scopeKey: string) => VenueWork | undefined,
): Promise<ResolvedPublicTake[]> {
  const { storage, store, cityDid, officeDids } = opts;
  const allTrs = selectRecords(storage, cityDid, ArchiveTranslations.type, (v): v is ArchiveTranslation => ArchiveTranslations.fits(v));
  const trsByTake = new Map<string, ActiveRecord<ArchiveTranslation>[]>();
  for (const tr of allTrs) {
    const list = trsByTake.get(tr.body.take);
    if (list) list.push(tr);
    else trsByTake.set(tr.body.take, [tr]);
  }

  const sttHintLangs = normalizeSttHintLangs(targetLangs);
  const resolvedPublic: ResolvedPublicTake[] = [];
  const preparedTakes: {
    readonly take: ActiveRecord<TakeBody>;
    readonly eventVisible: () => boolean;
    readonly currentSegs: readonly TranscriptSeg[];
    readonly segsHash: string;
    readonly segHashes: ReadonlyMap<number, string>;
    readonly byLang: ReadonlyMap<string, ReadonlyMap<number, string>>;
  }[] = [];

  const backfillCaptions = (
    currentSegs: readonly TranscriptSeg[],
    segHashes: ReadonlyMap<number, string>,
    langCode: string,
    existingMap: ReadonlyMap<number, string>,
  ): void => {
    if (langCode === "zh-Hant" || existingMap.size === 0) return;
    const presentSegs = currentSegs.filter((seg) => existingMap.has(seg.t));
    if (presentSegs.length === 0) return;
    const candidateHashes = presentSegs.map((seg) => segHashes.get(seg.t)).filter((h): h is string => h !== undefined);
    if (candidateHashes.length === 0) return;
    const existingCached = store.getTranslations(cityDid, "caption", langCode, candidateHashes);
    if (candidateHashes.every((h) => existingCached.has(h))) return;
    const aligned = alignReplayCaptions(
      presentSegs,
      presentSegs.map((seg) => ({ t: seg.t, text: existingMap.get(seg.t) ?? "", of: seg.text })),
    );
    if (!aligned) return;
    const entries: { readonly sourceHash: string; readonly translated: string }[] = [];
    const seenHashes = new Set<string>();
    for (const row of aligned) {
      const hash = segHashes.get(row.t);
      if (!hash || existingCached.has(hash) || seenHashes.has(hash)) continue;
      seenHashes.add(hash);
      entries.push({ sourceHash: hash, translated: row.text });
    }
    if (entries.length > 0) store.saveTranslations(cityDid, "caption", langCode, entries, opts.now());
  };

  for (const { take, eventRef, title } of publicTakeSources(storage, cityDid, officeDids, hidden, marksByKey, connectedEvents)) {
    const venueCut = take.by === cityDid && take.key.startsWith("venue-take-");
    const eventVisible = () => !venueCut || opts.venueEventPublic(take.body.event);
    if (!eventVisible()) continue;
    const source = await readCaptionSource(cityDid, take, trsByTake.get(take.ref) ?? [], opts.readBlobBytes);
    if (!source) continue;
    const { segMap, cityGapPatchSegs } = source;
    const parts = orderedTakeParts(take);
    const durationMs = takeDurationMs(take, parts);

    let currentSegs = normalizeCaptionSegs([...segMap.values()]);
    if (!opts.captionsOnly && parts.length > 0 && durationMs > 0) {
      const gaps = transcriptGaps(currentSegs, durationMs);
      const gapCheckHash = takeGapCheckHash(take, currentSegs, parts);
      if (gaps.length > 0 && store.getArchiveEdition(`take-gap:${take.ref}`, "")?.sourceHash !== gapCheckHash) {
        if (store.transcriptsManaged(cityDid)) {
          opts.manageTranscript?.(take.ref);
        } else {
          const overlapping = parts.filter((p) => gaps.some((g) => p.t0 < g.endMs && p.t0 + p.dur > g.startMs));
          const partBytesList: { readonly part: (typeof parts)[number]; readonly bytes: Uint8Array }[] = [];
          let allPresent = overlapping.length > 0;
          for (const p of overlapping) {
            const buf = await opts.readBlobBytes(p.file);
            if (!buf) {
              allPresent = false;
              break;
            }
            partBytesList.push({ part: p, bytes: buf });
          }
          const gapWork = allPresent ? makeWork(`take-gap:${take.ref}:${gapCheckHash}`) : undefined;
          if (allPresent && gapWork) {
            const candidates: TranscriptSeg[] = [];
            let transcribedOk = true;
            for (const { part, bytes } of partBytesList) {
              if (store.transcriptsManaged(cityDid) || !eventVisible()) {
                transcribedOk = false;
                break;
              }
              try {
                const tokens = await opts.transcriber.transcribe(bytes, part.mime || take.body.mime || "audio/ogg", sttHintLangs, {
                  billing: venueAttempt(gapWork, "transcribe", `gap-part-${part.n}`),
                });
                const partSegs = segsOfTokens(
                  tokens.map((tok) => ({
                    text: tok.text,
                    start: tok.startMs,
                    end: tok.endMs,
                    ...(tok.speaker ? { speaker: tok.speaker } : {}),
                  })),
                  part.t0,
                );
                candidates.push(...partSegs);
              } catch {
                transcribedOk = false;
                break;
              }
            }
            if (!eventVisible() || store.transcriptsManaged(cityDid)) continue;
            if (transcribedOk) {
              const filled = fillTranscriptGaps(currentSegs, candidates, gaps);
              const added = filled.filter((s) => !segMap.has(s.t) && s.text.trim() !== "");
              let savedCid = "";
              if (added.length > 0) {
                for (const s of added) segMap.set(s.t, s);
                const written = await writeGapPatch(opts, take.ref, cityGapPatchSegs, added);
                if (!written) continue;
                savedCid = written;
                currentSegs = normalizeCaptionSegs([...segMap.values()]);
              }
              const nextGapHash = takeGapCheckHash(take, currentSegs, parts);
              store.saveArchiveEdition(`take-gap:${take.ref}`, "", nextGapHash, savedCid, opts.now());
            }
          }
        }
      }
    }

    if (opts.transcriptsOnly) continue;
    if (currentSegs.length === 0) continue;
    resolvedPublic.push({ record: take, eventRef, title, durationMs, segs: currentSegs });
    if (!validCaptionSourceSegs(currentSegs)) continue;

    const byLang = await source.translations();
    if (!byLang) continue;
    const segsHash = captionHash(currentSegs);
    const segHashes = captionSegmentHashes(currentSegs);
    for (const [langCode, existingMap] of byLang) {
      backfillCaptions(currentSegs, segHashes, langCode, existingMap);
    }
    preparedTakes.push({ take, eventVisible, currentSegs, segsHash, segHashes, byLang });
  }

  for (const { take, eventVisible, currentSegs, segsHash, segHashes, byLang } of preparedTakes) {
    if (!eventVisible()) continue;
    const isComplete = (lang: string) => byLang.get(lang)?.size === currentSegs.length;
    let zhHansMap: ReadonlyMap<number, string> | undefined = isComplete("zh-Hans") ? byLang.get("zh-Hans") : undefined;

    const translateIntoMap = async (langCode: string): Promise<ReadonlyMap<number, string> | undefined> => {
      const state = byLang.get(langCode);
      const kept = new Map<number, string>();
      const missingFromTrack: TranscriptSeg[] = [];
      for (const seg of currentSegs) {
        const had = state?.get(seg.t);
        if (had) kept.set(seg.t, had);
        else missingFromTrack.push(seg);
      }
      if (missingFromTrack.length > 0) {
        const missingHashes = missingFromTrack.map((s) => segHashes.get(s.t)).filter((h): h is string => h !== undefined);
        const cached = store.getTranslations(cityDid, "caption", langCode, missingHashes);
        const uncached: TranscriptSeg[] = [];
        for (const seg of missingFromTrack) {
          const hash = segHashes.get(seg.t);
          const hit = hash ? cached.get(hash) : undefined;
          if (hit) kept.set(seg.t, hit);
          else uncached.push(seg);
        }
        if (uncached.length > 0) {
          if (!opts.canTranslateEditions) return undefined;
          const work = makeWork(`take-tr:${segsHash}:${langCode}`);
          if (!work) return undefined;
          const { unique, byHash } = dedupeByHash(uncached, segHashes);
          for (const batch of packTranslationBatches(unique)) {
            if (store.captionsManaged(cityDid) || !eventVisible()) return undefined;
            try {
              const translated = alignReplayCaptions(
                batch,
                await opts.composer.translate(batch, langCode, {
                  work,
                  hashes: segHashes,
                  now: opts.now,
                  allowed: () => !store.captionsManaged(cityDid) && eventVisible(),
                }),
              );
              if (!translated) return undefined;
              const batchHashes = translated.map((row) => segHashes.get(row.t)).filter((h): h is string => h !== undefined);
              const existingCached = store.getTranslations(cityDid, "caption", langCode, batchHashes);
              const entries: { readonly sourceHash: string; readonly translated: string }[] = [];
              const seenHashes = new Set<string>();
              for (const row of translated) {
                const clean = row.text.trim();
                if (clean === "") continue;
                const hash = segHashes.get(row.t);
                if (hash) {
                  if (!existingCached.has(hash) && !seenHashes.has(hash)) {
                    seenHashes.add(hash);
                    entries.push({ sourceHash: hash, translated: clean });
                  }
                  for (const dup of byHash.get(hash) ?? []) kept.set(dup.t, clean);
                } else {
                  kept.set(row.t, clean);
                }
              }
              if (entries.length > 0) store.saveTranslations(cityDid, "caption", langCode, entries, opts.now());
            } catch {
              return undefined;
            }
          }
        }
      }
      for (const seg of currentSegs) {
        if (!kept.has(seg.t)) return undefined;
      }
      return kept;
    };

    for (const targetLang of targetLangs) {
      if (isComplete(targetLang)) {
        const editionKey = `take:${take.ref}`;
        if (store.getArchiveEdition(editionKey, targetLang)?.sourceHash !== segsHash) {
          store.saveArchiveEdition(editionKey, targetLang, segsHash, "", opts.now());
        }
        continue;
      }

      if (store.captionsManaged(cityDid)) {
        if (targetLang === "zh-Hant" && !isComplete("zh-Hans") && targetLangs.includes("zh-Hans")) continue;
        opts.manageCaption?.(take.ref, targetLang, isComplete("zh-Hans"));
        continue;
      }
      let lineMap: ReadonlyMap<number, string> | undefined;
      if (targetLang === "zh-Hant") {
        if (!zhHansMap) zhHansMap = await translateIntoMap("zh-Hans");
        if (!zhHansMap) continue;
        const hant = new Map<number, string>();
        for (const seg of currentSegs) {
          const srcText = zhHansMap.get(seg.t);
          if (!srcText) continue;
          hant.set(seg.t, toTraditionalChinese(srcText));
        }
        if (hant.size === currentSegs.length) lineMap = hant;
      } else {
        lineMap = await translateIntoMap(targetLang);
        if (targetLang === "zh-Hans" && lineMap) zhHansMap = lineMap;
      }
      if (!eventVisible()) break;
      if (!lineMap) continue;

      await writeCaptions(opts, take.ref, targetLang, currentSegs, lineMap, segsHash);
    }
  }

  return resolvedPublic.filter(
    ({ record }) => record.by !== cityDid || !record.key.startsWith("venue-take-") || opts.venueEventPublic(record.body.event),
  );
}

const RECAP_RANK = { convert: 0, repair: 1, fill: 2 };
const RECAP_HEADING_MAX = 200;
const RECAP_PARA_MAX = 4000;
const RECAP_ALT_MAX = 1000;

interface StructuralManuscriptPair {
  readonly role: string;
  readonly sourceText: string;
  readonly translated: string;
  readonly limit: number;
}

function structuralManuscriptPairs(sourceMs: Manuscript, targetMs: Manuscript): StructuralManuscriptPair[] {
  const pairs: StructuralManuscriptPair[] = [];
  const push = (role: string, src: string | undefined, tr: string | undefined, limit: number): void => {
    const cleanSrc = src?.trim() ?? "";
    const cleanTr = tr?.trim() ?? "";
    if (cleanSrc !== "" && cleanTr !== "" && !cleanTr.includes("\uFFFD") && cleanTr.length <= limit) {
      pairs.push({ role, sourceText: cleanSrc, translated: cleanTr, limit });
    }
  };
  push("title", sourceMs.title, targetMs.title, RECAP_HEADING_MAX);
  push("subtitle", sourceMs.subtitle, targetMs.subtitle, RECAP_SUBTITLE_MAX);
  push("lead", sourceMs.lead, targetMs.lead, RECAP_PARA_MAX);
  if (sourceMs.sections.length === targetMs.sections.length) {
    for (let s = 0; s < sourceMs.sections.length; s++) {
      const srcSec = sourceMs.sections[s];
      const trSec = targetMs.sections[s];
      if (!srcSec || !trSec || srcSec.slide !== trSec.slide || srcSec.t !== trSec.t) continue;
      push(`s:${s}:title`, srcSec.title, trSec.title, RECAP_HEADING_MAX);
      if (srcSec.paragraphs.length !== trSec.paragraphs.length) continue;
      for (let p = 0; p < srcSec.paragraphs.length; p++) {
        const srcPara = srcSec.paragraphs[p];
        const trPara = trSec.paragraphs[p];
        if (!srcPara || !trPara || srcPara.t !== trPara.t || srcPara.kind !== trPara.kind) continue;
        if (srcPara.text.trim() !== "" && trPara.text.trim() !== "") {
          push(`s:${s}:p:${p}:text`, manuscriptInlineMarkdown(srcPara), manuscriptInlineMarkdown(trPara), RECAP_PARA_MAX);
        }
        push(`s:${s}:p:${p}:alt`, srcPara.alt, trPara.alt, RECAP_ALT_MAX);
        push(`s:${s}:p:${p}:cite`, srcPara.cite, trPara.cite, RECAP_HEADING_MAX);
      }
    }
  }
  return pairs;
}

function manuscriptSourceTextByRole(ms: Manuscript): Map<string, string> {
  const out = new Map<string, string>();
  for (const pair of structuralManuscriptPairs(ms, ms)) {
    out.set(pair.role, pair.sourceText);
  }
  return out;
}

const isGenerated = (article: DeckArticle, city: string): boolean =>
  article.agent?.some(
    (agent) => agent.operator?.did === city && (agent.roleName === "Translation" || agent.roleName === "Script conversion"),
  ) ?? false;

const LINES_PER_VOTE = 30;

function editionStrays(manuscript: Manuscript, lang: string): boolean {
  const lines = manuscriptTranslationFields(manuscript).lines.map((line) => line.text);
  for (let i = 0; i < lines.length; i += LINES_PER_VOTE) {
    if (wrongLanguage(lines.slice(i, i + LINES_PER_VOTE), lang)) return true;
  }
  return false;
}

const hasStrayLine = (manuscript: Manuscript, lang: string): boolean =>
  manuscriptTranslationFields(manuscript).lines.some((line) => isStrayLine(line.text, lang));

async function reconcilePublicRecaps(
  opts: ReconcileArchiveEditionsOptions,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  targetLangs: readonly string[],
  makeWork: (scopeKey: string) => VenueWork | undefined,
): Promise<void> {
  const { storage, store, made, cityDid, officeDids } = opts;
  const arts = selectRecords(storage, cityDid, DeckArticles.type, (v): v is DeckArticle => DeckArticles.fits(v));
  if (arts.length === 0) return;
  const corrections = archiveCreditUpdates(
    selectRecords(storage, cityDid, ArchiveCredits.type, (v): v is { credits: CreatorCredits } => ArchiveCredits.fits(v)),
  );

  const groups = new Map<string, ActiveRecord<DeckArticle>[]>();
  for (const art of arts) {
    const workKey = articleWorkGroupKey(art);
    const list = groups.get(workKey);
    if (list) list.push(art);
    else groups.set(workKey, [art]);
  }

  const backfillArticle = (sourceMs: Manuscript, langCode: string, existingMs: Manuscript, allowedRoles?: ReadonlySet<string>): void => {
    if (langCode === "zh-Hant") return;
    const rawPairs = structuralManuscriptPairs(sourceMs, existingMs);
    const pairs = rawPairs.filter((pair) => (!allowedRoles || allowedRoles.has(pair.role)) && !isStrayLine(pair.translated, langCode));
    if (pairs.length === 0) return;
    const candidates = pairs.map((pair) => ({
      sourceHash: articleLineHash(pair.sourceText),
      translated: pair.translated,
    }));
    const existingCached = store.getTranslations(
      cityDid,
      "article",
      langCode,
      candidates.map((c) => c.sourceHash),
    );
    const missing: { readonly sourceHash: string; readonly translated: string }[] = [];
    const seenHashes = new Set<string>();
    for (const c of candidates) {
      if (existingCached.has(c.sourceHash) || seenHashes.has(c.sourceHash)) continue;
      seenHashes.add(c.sourceHash);
      missing.push(c);
    }
    if (missing.length > 0) store.saveTranslations(cityDid, "article", langCode, missing, opts.now());
  };

  type PreparedEdition = {
    readonly record: ActiveRecord<DeckArticle>;
    readonly manuscript: Manuscript;
    readonly byCity: boolean;
    readonly generated: boolean;
  };
  const preparedRecaps: {
    readonly workKey: string;
    readonly group: readonly ActiveRecord<DeckArticle>[];
    readonly workName: string | undefined;
    readonly deckRef: string | undefined;
    readonly eventRef: string | undefined;
    readonly editions: ReadonlyMap<string, PreparedEdition>;
    readonly sourceLang: string;
    readonly sourceEntry: PreparedEdition;
    readonly sourceHash: string;
    readonly fields: ReturnType<typeof manuscriptTranslationFields>;
    readonly lineHashes: ReadonlyMap<number, string>;
  }[] = [];

  const storageNow = Math.trunc(storage.now());

  for (const [workKey, group] of groups) {
    const explicitKind = group.map((a) => a.body.kind).find((k) => k !== undefined);
    const workName = group.map((a) => a.body.work?.trim()).find((w) => w && w !== "");
    const deckRef = group.map((a) => a.body.deck?.trim()).find((d) => d && d !== "");
    const eventRef = group.map((a) => a.body.event?.trim()).find((ev) => ev && ev !== "");
    const kind =
      explicitKind ??
      articleWorkKind({
        ...(deckRef !== undefined ? { deck: deckRef } : {}),
        ...(eventRef !== undefined ? { event: eventRef } : {}),
      });
    if (kind !== "recap") continue;
    if (!workName && !deckRef && !group.every((a) => a.by === cityDid)) continue;

    const owners = new Set<string>(group.map((a) => a.by));
    const visKeys = [workKey, ...group.map((a) => a.ref), ...(deckRef ? [deckRef] : [])];
    const explicitPrivate = group.map((a) => a.body.private).find((p) => p !== undefined) === true;
    if (!isPublicOpen(visKeys, owners, explicitPrivate, hidden, marksByKey, officeDids)) continue;

    const editions = new Map<string, PreparedEdition>();
    let missingBlob = false;
    for (const rec of group) {
      const bytes = await opts.readBlobBytes(rec.body.file);
      if (!bytes) {
        if (rec.by !== cityDid) missingBlob = true;
        continue;
      }
      const parsed = parseStoredManuscript(bytes);
      if (!parsed || !isManuscript(parsed.manuscript)) continue;
      const langCode = rec.body.lang.trim() === "" ? "" : translationLang(rec.body.lang.trim());
      const prev = editions.get(langCode);
      const byCity = rec.by === cityDid;
      if (prev && !prev.generated && byCity && prev.record.body.file === rec.body.file) continue;
      const generated = byCity && isGenerated(rec.body, cityDid);
      if (prev && ((!prev.byCity && byCity) || (!prev.generated && generated))) continue;
      editions.set(langCode, { record: rec, manuscript: parsed.manuscript, byCity, generated });
    }
    if (missingBlob || editions.size === 0) continue;

    const humanEditions = [...editions.entries()].filter(([, ed]) => !ed.byCity);
    const originals = [...editions.entries()].filter(([, ed]) => !ed.generated);
    const sourceCandidates = [humanEditions, originals].find((found) => found.length > 0) ?? [...editions.entries()];
    sourceCandidates.sort((a, b) => b[1].record.at - a[1].record.at);
    const primary = sourceCandidates[0];
    if (!primary) continue;
    const [sourceLang, sourceEntry] = primary;
    const sourceManuscript = sourceEntry.manuscript;
    const sourceHash = sha256Hex(JSON.stringify(sourceManuscript));
    const fields = manuscriptTranslationFields(sourceManuscript);
    const lineHashes = articleLineHashes(fields.lines);

    let historyLoaded = false;
    let sourceHistory: { readonly at: number; readonly hash: string; readonly manuscript: Manuscript }[] = [];
    const loadSourceHistory = async () => {
      if (historyLoaded) return sourceHistory;
      historyLoaded = true;
      const holder = storage.existing(sourceEntry.record.by);
      if (!holder) return sourceHistory;
      const records = holder
        .atPath(DeckArticles.type, sourceEntry.record.key)
        .filter((r) => !isHeldBack(r.header.at, storageNow) && r.header.to === cityDid && r.header.body !== null)
        .sort((a, b) => Number(b.header.at) - Number(a.header.at));
      const out: { readonly at: number; readonly hash: string; readonly manuscript: Manuscript }[] = [];
      for (const rec of records) {
        if (!rec.header.body) continue;
        const bodyBytes = holder.getBody(rec.header.body);
        const body = bodyBytes ? decode(bodyBytes) : undefined;
        if (!DeckArticles.fits(body)) continue;
        const blobBytes = await opts.readBlobBytes(body.file);
        if (!blobBytes) continue;
        const parsed = parseStoredManuscript(blobBytes);
        if (!parsed || !isManuscript(parsed.manuscript)) continue;
        out.push({
          at: Number(rec.header.at),
          hash: sha256Hex(JSON.stringify(parsed.manuscript)),
          manuscript: parsed.manuscript,
        });
      }
      sourceHistory = out;
      return sourceHistory;
    };

    for (const [langCode, existing] of editions) {
      if (langCode === sourceLang || langCode === "zh-Hant" || !existing.byCity) continue;
      const saved = store.getArchiveEdition(`recap:${workKey}`, langCode);
      if (saved?.sourceHash === sourceHash) {
        backfillArticle(sourceManuscript, langCode, existing.manuscript);
        continue;
      }
      const hist = await loadSourceHistory();
      if (saved) {
        const prior = hist.find((h) => h.hash === saved.sourceHash);
        if (prior) backfillArticle(prior.manuscript, langCode, existing.manuscript);
        continue;
      }
      if (hist.length <= 1) {
        backfillArticle(sourceManuscript, langCode, existing.manuscript);
        continue;
      }
      const currentRoles = manuscriptSourceTextByRole(sourceManuscript);
      const historyRoles = hist.map((h) => manuscriptSourceTextByRole(h.manuscript));
      const unchangedRoles = new Set<string>();
      for (const [role, text] of currentRoles) {
        if (historyRoles.every((rev) => rev.get(role) === text)) unchangedRoles.add(role);
      }
      if (unchangedRoles.size > 0) {
        backfillArticle(sourceManuscript, langCode, existing.manuscript, unchangedRoles);
      }
    }

    preparedRecaps.push({
      workKey,
      group,
      workName,
      deckRef,
      eventRef,
      editions,
      sourceLang,
      sourceEntry,
      sourceHash,
      fields,
      lineHashes,
    });
  }

  const queue: { readonly rank: number; readonly build: () => Promise<void> }[] = [];
  for (const {
    workKey,
    group,
    workName,
    deckRef,
    eventRef,
    editions,
    sourceLang,
    sourceEntry,
    sourceHash,
    fields,
    lineHashes,
  } of preparedRecaps) {
    const workId32 = sha256Hex(workKey).slice(0, 32);
    const deckId32 = deckRef ? sha256Hex(deckRef).slice(0, 32) : "";
    const cityBaseKey = workKey.startsWith(`article:${cityDid}~`) ? workKey.slice(`article:${cityDid}~`.length) : "";
    const editionKey = (lang: string): string =>
      deckRef && !workName ? `${deckId32}-${lang}` : cityBaseKey ? `${cityBaseKey}:${lang}` : `${workId32}:${lang}`;
    const isWritten = (lang: string): boolean => {
      const edition = editions.get(lang);
      if (!edition?.byCity) return edition !== undefined;
      return sourceEntry.byCity && !edition.generated && edition.record.key !== editionKey(lang);
    };
    const sourceManuscript = sourceEntry.manuscript;
    let zhHansManuscript: Manuscript | undefined =
      sourceLang === "zh-Hans"
        ? sourceManuscript
        : isWritten("zh-Hans")
          ? editions.get("zh-Hans")?.manuscript
          : store.getArchiveEdition(`recap:${workKey}`, "zh-Hans")?.sourceHash === sourceHash
            ? editions.get("zh-Hans")?.manuscript
            : undefined;

    const translateManuscript = async (langCode: string): Promise<Manuscript | undefined> => {
      if (fields.lines.length === 0) return undefined;
      const cached = store.getTranslations(cityDid, "article", langCode, [...lineHashes.values()]);
      const map = new Map<number, string>();
      const uncached: { readonly t: number; readonly text: string; readonly limit: number }[] = [];
      for (const line of fields.lines) {
        const hash = lineHashes.get(line.t);
        const hit = hash ? cached.get(hash) : undefined;
        if (hit && hit.length <= line.limit) map.set(line.t, hit);
        else uncached.push(line);
      }
      if (uncached.length > 0) {
        if (!opts.canTranslateEditions) return undefined;
        const work = makeWork(`recap-tr:${sourceHash}:${langCode}`);
        if (!work) return undefined;
        const { unique, byHash } = dedupeByHash(uncached, lineHashes);
        const limits = new Map<number, number>();
        for (const line of unique) {
          const hash = lineHashes.get(line.t);
          const groupLines = hash ? byHash.get(hash) : undefined;
          limits.set(line.t, groupLines ? Math.min(...groupLines.map((g) => g.limit)) : line.limit);
        }
        const segInput: TranscriptSeg[] = unique.map((l) => ({ t: l.t, d: 1000, sp: "1", text: l.text }));
        for (const batch of packTranslationBatches(segInput)) {
          try {
            const translated = await opts.composer.translate(batch, langCode, {
              work,
              article: true,
              hashes: lineHashes,
              limits,
              now: opts.now,
            });
            const byT = new Map<number, string>();
            for (const row of translated) {
              const line = fields.lines[row.t];
              const clean = row.text.trim();
              const effectiveLimit = limits.get(row.t) ?? line?.limit;
              if (line && effectiveLimit !== undefined && clean !== "" && !clean.includes("\uFFFD") && clean.length <= effectiveLimit) {
                byT.set(row.t, clean);
              }
            }
            const batchHashes = [...byT.keys()].map((t) => lineHashes.get(t)).filter((h): h is string => h !== undefined);
            const existingCached = store.getTranslations(cityDid, "article", langCode, batchHashes);
            const entries: { readonly sourceHash: string; readonly translated: string }[] = [];
            const seenHashes = new Set<string>();
            for (const b of batch) {
              const clean = byT.get(b.t);
              if (!clean) continue;
              const hash = lineHashes.get(b.t);
              if (hash) {
                if (!existingCached.has(hash) && !seenHashes.has(hash)) {
                  seenHashes.add(hash);
                  entries.push({ sourceHash: hash, translated: clean });
                }
                for (const dup of byHash.get(hash) ?? []) {
                  if (clean.length <= dup.limit) map.set(dup.t, clean);
                }
              } else {
                map.set(b.t, clean);
              }
            }
            if (entries.length > 0) store.saveTranslations(cityDid, "article", langCode, entries, opts.now());
            if (byT.size !== batch.length) return undefined;
          } catch {
            return undefined;
          }
        }
      }
      try {
        return cleanManuscript(fields.build(map));
      } catch {
        return undefined;
      }
    };

    const metaFrom = group.map((a) => a.body.from).find((f) => f && f.length > 0);
    const metaSlides = group.map((a) => a.body.slides).find((s) => s !== undefined);
    const metaPages = group.map((a) => a.body.pages).find((p) => p !== undefined);
    const metaCover = group.map((a) => a.body.cover).find((c) => c !== undefined);
    const sourceRecord = sourceEntry.record;
    const revision = corrections(sourceRecord.ref, (by) => by === sourceRecord.by, sourceRecord);
    const baseCredits = revision?.credits ?? archiveCreditsOf(sourceRecord.body);

    let hansRank: number | undefined;
    for (const targetLang of targetLangs) {
      const existing = editions.get(targetLang);
      const artKey = editionKey(targetLang);
      if (existing?.byCity && isWritten(targetLang)) {
        const cover = group.find((rec) => rec.by === cityDid && rec.key === artKey);
        const original: unknown = existing.record.body;
        if (cover && cover.body.file !== existing.record.body.file && isValueMap(original)) {
          const build = async () => {
            await opts.putCityRecord(DeckArticles.type, artKey, original);
          };
          queue.push({ rank: RECAP_RANK.convert, build });
        }
      }
      if (targetLang === sourceLang || isWritten(targetLang)) continue;
      const current = store.getArchiveEdition(`recap:${workKey}`, targetLang)?.sourceHash === sourceHash;
      const retry = `${workKey}\n${targetLang}\n${sourceHash}`;
      const stray =
        existing !== undefined &&
        (editionStrays(existing.manuscript, targetLang) ||
          (!opts.retriedEditions?.has(retry) && hasStrayLine(existing.manuscript, targetLang)));
      if (existing && current && !stray) continue;

      let rank = stray ? RECAP_RANK.repair : RECAP_RANK.fill;
      if (targetLang === "zh-Hans" && sourceLang === "zh-Hant") rank = RECAP_RANK.convert;
      if (targetLang === "zh-Hant" && (hansRank !== undefined || zhHansManuscript)) rank = hansRank ?? RECAP_RANK.convert;
      if (targetLang === "zh-Hans") hansRank = rank;

      const build = async () => {
        if (stray) opts.retriedEditions?.add(retry);
        let built: Manuscript | undefined;
        if (targetLang === "zh-Hant") {
          if (!zhHansManuscript) zhHansManuscript = await translateManuscript("zh-Hans");
          if (!zhHansManuscript) return;
          built = cleanManuscript(manuscriptToTraditionalChinese(zhHansManuscript));
        } else if (targetLang === "zh-Hans" && sourceLang === "zh-Hant") {
          built = cleanManuscript(manuscriptToSimplifiedChinese(sourceManuscript));
          zhHansManuscript = built;
        } else {
          built = await translateManuscript(targetLang);
          if (targetLang === "zh-Hans" && built) zhHansManuscript = built;
        }
        if (!built) return;

        const nowMs = opts.now();
        const bytes = utf8(JSON.stringify({ lang: targetLang, ...built }));
        const cid = made.put(bytes, nowMs);
        const cidStr = cid.toString();
        if (current && existing?.record.body.file === cidStr) return;

        const standalone = Boolean(workName) || !deckRef;

        let slidesVal: ValueMap | undefined;
        if (standalone && metaSlides) {
          try {
            const sCid = Cid.parse(metaSlides.cid);
            slidesVal = {
              cid: metaSlides.cid,
              type: metaSlides.type,
              size: metaSlides.size,
              ...(metaSlides.name ? { name: metaSlides.name } : {}),
              blob: makeBlobRef(sCid, metaSlides.type, metaSlides.size),
            };
          } catch {}
        }

        let coverVal: ValueMap | undefined;
        if (standalone && metaCover) {
          try {
            const cCid = Cid.parse(metaCover.cid);
            coverVal = {
              cid: metaCover.cid,
              type: metaCover.type,
              size: metaCover.size,
              w: metaCover.w,
              h: metaCover.h,
              blob: makeBlobRef(cCid, metaCover.type, metaCover.size),
            };
          } catch {}
        }

        const creatorVal = creatorListToValue(baseCredits.creator);
        const contributorVal = creatorListToValue(baseCredits.contributor);
        const roles: string[] = [];
        const converted = targetLang === "zh-Hant" || (targetLang === "zh-Hans" && sourceLang === "zh-Hant");
        if (!converted || (!sourceLang.startsWith("zh") && !isWritten("zh-Hans"))) roles.push("Translation");
        if (converted) roles.push("Script conversion");
        const artBody: ValueMap = {
          ...(deckRef ? { deck: deckRef } : {}),
          ...(standalone ? { kind: "recap" } : {}),
          ...(workName ? { work: workName } : {}),
          ...(standalone && (built.title || sourceEntry.record.body.title)
            ? { title: (built.title ?? sourceEntry.record.body.title ?? "Recap").slice(0, 300) }
            : {}),
          ...(standalone && (built.lead || sourceEntry.record.body.about)
            ? { about: (built.lead ?? sourceEntry.record.body.about ?? "").slice(0, 1000) }
            : {}),
          ...(standalone && eventRef ? { event: eventRef } : {}),
          ...(standalone && metaFrom ? { from: [...metaFrom] } : {}),
          ...(slidesVal ? { slides: slidesVal } : {}),
          ...(standalone && metaPages !== undefined ? { pages: metaPages } : {}),
          ...(coverVal ? { cover: coverVal } : {}),
          ...(creatorVal ? { creator: creatorVal } : {}),
          ...(contributorVal ? { contributor: contributorVal } : {}),
          ...(baseCredits.creditText ? { creditText: baseCredits.creditText } : {}),
          agent: roles.map((roleName) => ({ name: "Archive", roleName, operator: { type: "Organization", did: cityDid } })),
          lang: targetLang,
          file: cidStr,
          size: bytes.byteLength,
          blob: makeBlobRef(cid, TAPE_FILE_TYPE, bytes.byteLength),
        };

        if (!DeckArticles.fits(artBody)) return;
        await opts.putCityRecord(DeckArticles.type, artKey, artBody);
        store.saveArchiveEdition(`recap:${workKey}`, targetLang, sourceHash, cidStr, nowMs);
      };
      queue.push({ rank, build });
    }
  }
  queue.sort((a, b) => a.rank - b.rank);
  for (const { build } of queue) await build();
}

function readStoredBlobSync(storage: Storage, rawCid: string | undefined): Uint8Array | undefined {
  if (!rawCid) return undefined;
  try {
    const cid = Cid.parse(rawCid.trim());
    const bytes =
      cid.codec === DRISL
        ? storage.block(cid)
        : readFileSync(join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString()));
    return bytes && cid.matches(bytes) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function publicSlideState(
  storage: Storage,
  cityDid: string,
  officeDids: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  connectedEvents: ReadonlyMap<string, string>,
) {
  const docRoleOverrides = collectDocRoleOverrides(storage, cityDid, officeDids);
  const files = selectRecords(storage, cityDid, FileMaterials.type, (v): v is FileMaterial => FileMaterials.fits(v));
  const slidesByEvent = new Map<string, ActiveRecord<FileMaterial>[]>();
  const pendingByEvent = new Map<string, ActiveRecord<FileMaterial>[]>();
  const blobCache = new Map<string, Uint8Array | undefined>();
  const readBlob = (cid: string | undefined): Uint8Array | undefined => {
    if (!cid) return undefined;
    if (blobCache.has(cid)) return blobCache.get(cid);
    const bytes = readStoredBlobSync(storage, cid);
    blobCache.set(cid, bytes);
    return bytes;
  };

  for (const f of files) {
    if (f.body.kind !== "file") continue;
    if (!isPublicOpen([f.ref, sha256Hex(f.ref)], new Set([f.by]), f.body.private === true, hidden, marksByKey, officeDids)) continue;
    const evRef = f.body.event?.trim() || connectedEvents.get(f.ref) || "";
    if (!evRef) continue;
    const explicitRole = resolveDocRoleOverride(f, docRoleOverrides, officeDids);
    const role = resolveDocumentRole(readBlob, f.body, explicitRole);
    if (role === "pending") {
      const pending = pendingByEvent.get(evRef);
      if (pending) pending.push(f);
      else pendingByEvent.set(evRef, [f]);
      continue;
    }
    if (role !== "slides") continue;
    const list = slidesByEvent.get(evRef);
    if (list) list.push(f);
    else slidesByEvent.set(evRef, [f]);
  }

  return { slidesByEvent, pendingByEvent };
}

export function publicSlides(
  storage: Storage,
  cityDid: string,
  officeDids: ReadonlySet<string>,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  connectedEvents: ReadonlyMap<string, string>,
) {
  return publicSlideState(storage, cityDid, officeDids, hidden, marksByKey, connectedEvents).slidesByEvent;
}

export function replayDeckKey(ref: string, slideRef: string) {
  return `venue-slide-deck-${sha256Hex(`${ref}:${slideRef}`).slice(0, 24)}`;
}

export function replayDeckBody(
  onlyTake: Pick<ResolvedPublicTake, "title" | "record" | "eventRef">,
  slide: ActiveRecord<FileMaterial>,
  pages: number,
) {
  const { eventRef } = onlyTake;
  let slideCid: Cid;
  try {
    slideCid = Cid.parse(slide.body.file.cid);
  } catch {
    return undefined;
  }

  let coverVal: ValueMap | undefined;
  if (slide.body.cover) {
    try {
      const cCid = Cid.parse(slide.body.cover.cid);
      coverVal = {
        cid: slide.body.cover.cid,
        type: slide.body.cover.type,
        size: slide.body.cover.size,
        w: slide.body.cover.w,
        h: slide.body.cover.h,
        blob: makeBlobRef(cCid, slide.body.cover.type, slide.body.cover.size),
      };
    } catch {}
  }

  const credits = archiveCreditsOf(onlyTake.record.body).creator ? archiveCreditsOf(onlyTake.record.body) : archiveCreditsOf(slide.body);
  const deckCreatorVal = creatorListToValue(credits.creator);
  const deckBody: ValueMap = {
    title: (onlyTake.title || slide.body.title || "Replay").slice(0, 120),
    pages,
    files: [
      {
        cid: slide.body.file.cid,
        type: slide.body.file.type,
        size: slide.body.file.size,
        ...(slide.body.file.name ? { name: slide.body.file.name } : {}),
        blob: makeBlobRef(slideCid, slide.body.file.type, slide.body.file.size),
      },
    ],
    take: onlyTake.record.ref,
    ...(coverVal ? { cover: coverVal } : {}),
    event: eventRef,
    from: [onlyTake.record.ref, slide.ref],
    ...(deckCreatorVal ? { creator: deckCreatorVal } : {}),
    ...(credits.creditText ? { creditText: credits.creditText } : {}),
  };
  return DeckMaterials.fits(deckBody) ? deckBody : undefined;
}

async function reconcileEventSingleSlides(
  opts: ReconcileArchiveEditionsOptions,
  publicTakes: readonly ResolvedPublicTake[],
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  connectedEvents: ReadonlyMap<string, string>,
  makeWork: (scopeKey: string) => VenueWork | undefined,
): Promise<void> {
  const { storage, store, cityDid, officeDids } = opts;
  const takesByEvent = new Map<string, ResolvedPublicTake[]>();
  for (const t of publicTakes) {
    if (!t.eventRef || t.segs.length === 0) continue;
    const list = takesByEvent.get(t.eventRef);
    if (list) list.push(t);
    else takesByEvent.set(t.eventRef, [t]);
  }
  if (takesByEvent.size === 0) return;

  const decks = selectRecords(storage, cityDid, DeckMaterials.type, (v): v is DeckMaterial => DeckMaterials.fits(v));
  const activeDeckTakes = new Set<string>();
  for (const d of decks) {
    if (!d.body.take) continue;
    if (!isPublicOpen([d.ref], new Set([d.by]), d.body.private === true, hidden, marksByKey, officeDids)) continue;
    activeDeckTakes.add(d.body.take);
  }

  const { slidesByEvent, pendingByEvent } = publicSlideState(storage, cityDid, officeDids, hidden, marksByKey, connectedEvents);

  for (const [eventRef, eventTakes] of takesByEvent) {
    const unattachedTakes = eventTakes.filter((t) => !activeDeckTakes.has(t.record.ref));
    if (unattachedTakes.length !== 1) {
      if (unattachedTakes.length === 0) store.clearSlideConflict(eventRef);
      continue;
    }
    const onlyTake = unattachedTakes[0];
    if (!onlyTake || opts.managedReplay?.(onlyTake.record.ref)) continue;

    const candidates = slidesByEvent.get(eventRef) ?? [];
    const pending = pendingByEvent.get(eventRef) ?? [];
    if (candidates.length > 1) {
      store.upsertSlideConflict(
        eventRef,
        onlyTake.record.ref,
        candidates.map((c) => c.ref),
        opts.now(),
      );
      continue;
    }
    if (pending.length > 0) continue;
    if (candidates.length === 0) {
      store.clearSlideConflict(eventRef);
      continue;
    }

    store.clearSlideConflict(eventRef);
    const slide = candidates[0];
    if (!slide) continue;

    const deckKey = replayDeckKey(onlyTake.record.ref, slide.ref);
    const deckRef = `${cityDid}~${deckKey}`;
    if (isDeckHumanEdited(storage, cityDid, deckKey)) continue;

    const slideBytes = await opts.readBlobBytes(slide.body.file.cid);
    const inferred = slideBytes
      ? inferPresentationSlides(slideBytes, {
          ...(slide.body.file.name ? { name: slide.body.file.name } : {}),
          type: slide.body.file.type,
        })
      : undefined;
    const pages = Math.max(1, Math.min(2000, slide.body.pages || inferred?.pages || 1));

    const pageEntries: CuratedVenuePhoto[] = Array.from({ length: pages }, (_, idx) => ({
      itemRef: slide.ref,
      by: slide.by,
      at: slide.at,
      title: inferred?.texts[idx]?.slice(0, 200) || `${slide.body.title} (Page ${idx + 1})`,
      about: "",
      cid: slide.body.file.cid,
      mime: slide.body.file.type,
      size: slide.body.file.size,
      ...(slide.body.file.name ? { name: slide.body.file.name } : {}),
      width: slide.body.cover?.w ?? 1600,
      height: slide.body.cover?.h ?? 900,
    }));

    const durationMs = Math.max(1000, onlyTake.durationMs);
    if (opts.managedReplay?.(onlyTake.record.ref)) continue;
    const alignWork = makeWork(`slide-align:${deckKey}:${onlyTake.record.cid}:${slide.cid}`);
    const aligned = await opts.composer.alignSlides(pageEntries, onlyTake.segs, durationMs, onlyTake.record.body.start, alignWork);
    const flips = aligned.length > 0 ? aligned : evenSlideFlips(pages, durationMs);
    if (isDeckHumanEdited(storage, cityDid, deckKey)) continue;

    const deckBody = replayDeckBody(onlyTake, slide, pages);
    if (!deckBody || opts.managedReplay?.(onlyTake.record.ref)) continue;
    await opts.putCityRecord(DeckMaterials.type, deckKey, deckBody);
    if (opts.managedReplay?.(onlyTake.record.ref) || isDeckHumanEdited(storage, cityDid, deckKey)) continue;
    const flipEnd = Math.max(durationMs, (flips.at(-1)?.t ?? 0) + 1000);
    await opts.putCityRecord(DeckFlips.type, deckRef, {
      flips: flips.map((f) => ({ t: f.t, page: f.page })),
      end: flipEnd,
      src: "auto",
    });
  }
}

import { createHash } from "node:crypto";
import {
  ArchiveCredits,
  type ArchiveTranslation,
  ArchiveTranslations,
  archiveCreditsOf,
  archiveCreditUpdates,
  articleWorkGroupKey,
  articleWorkKind,
  type CreatorCredits,
  classifyDocumentRole,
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
  type ManuscriptPara,
  Marks,
  type Material,
  Materials,
  RECAP_SUBTITLE_MAX,
  readTranscript,
  readTranslation,
  segsOfTokens,
  stillTranslates,
  TAPE_FILE_TYPE,
  type TakeBody,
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
import { type BlobRef, Cid, decode, resolvePath, type ValueMap } from "@pol/zu";
import { cityArchiveWork, type VenueWork, venueAttempt } from "./billing.ts";
import { manuscriptToTraditionalChinese, toTraditionalChinese } from "./hant.ts";
import { type CuratedVenuePhoto, isDeckHumanEdited, type VenueComposer, type VenueTranscriber } from "./pipeline.ts";
import type { VenueStore } from "./store.ts";

interface ActiveRecord<T> {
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

function sha256Hex(input: string): string {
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

function orderedEditionLangs(rawLangs: readonly string[]): string[] {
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

function normalizeSttHintLangs(langs: readonly string[]): string[] {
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

function selectRecords<T>(storage: Storage, cityDid: string, type: string, fits: (val: unknown) => val is T): ActiveRecord<T>[] {
  const out: ActiveRecord<T>[] = [];
  for (const store of storage.holders({ type, to: cityDid })) {
    const keys = new Set<string>();
    for (const { header } of store.select({ type, to: cityDid })) keys.add(header.key);
    for (const key of keys) {
      const top = resolvePath(store.atPath(type, key), storage.lookup).refersTo;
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

function collectHiddenKeys(storage: Storage, cityDid: string, officeDids: ReadonlySet<string>): Set<string> {
  const hidden = new Set<string>();
  for (const store of storage.holders({ type: Hidden.type, to: cityDid })) {
    if (!officeDids.has(store.did)) continue;
    for (const { header } of store.select({ type: Hidden.type, to: cityDid })) {
      const top = resolvePath(store.atPath(Hidden.type, header.key), storage.lookup).refersTo;
      if (top && top.header.to === cityDid && top.header.body !== null) hidden.add(header.key);
    }
  }
  return hidden;
}

function collectMarksByKey(storage: Storage, cityDid: string): Map<string, ActiveMark[]> {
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

function isPublicOpen(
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

function collectEventConnections(storage: Storage, cityDid: string): Map<string, string> {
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

function paraToMarked(para: ManuscriptPara): string {
  let text = para.text;
  for (const [start, end] of [...(para.marks ?? [])].reverse()) {
    text = `${text.slice(0, start)}**${text.slice(start, end)}**${text.slice(end)}`;
  }
  return text;
}

function markedToPara(raw: string): Pick<ManuscriptPara, "text" | "marks"> {
  const marks: [number, number][] = [];
  let text = "";
  for (const [i, part] of raw.split("**").entries()) {
    if (i % 2 === 1 && part) marks.push([text.length, text.length + part.length]);
    text += part;
  }
  return { text, ...(marks.length > 0 ? { marks } : {}) };
}

function manuscriptTranslationFields(article: Manuscript) {
  const lines: { readonly t: number; readonly text: string; readonly limit: number }[] = [];
  const push = (text: string, limit = 4000): number => lines.push({ t: lines.length, text, limit }) - 1;
  const titleId = article.title ? push(article.title, 200) : undefined;
  const subtitleId = article.subtitle ? push(article.subtitle, RECAP_SUBTITLE_MAX) : undefined;
  const leadId = article.lead ? push(article.lead) : undefined;
  const sections = article.sections.map((section) => ({
    slide: section.slide,
    t: section.t,
    titleId: section.title ? push(section.title, 200) : undefined,
    paragraphs: section.paragraphs.map((para) => {
      const { text: _t, marks: _m, cite, alt, ...layout } = para;
      const hasText = para.text.trim() !== "";
      return {
        layout,
        textId: hasText ? push(paraToMarked(para)) : undefined,
        altId: alt ? push(alt, 1000) : undefined,
        citeId: cite ? push(cite, 200) : undefined,
      };
    }),
  }));
  return {
    lines,
    build(translated: ReadonlyMap<number, string>): Manuscript | undefined {
      const get = (id: number): string | undefined => {
        const val = translated.get(id)?.trim();
        return val && val !== "" ? val : undefined;
      };
      if (titleId !== undefined && !get(titleId)) return undefined;
      if (subtitleId !== undefined && !get(subtitleId)) return undefined;
      if (leadId !== undefined && !get(leadId)) return undefined;
      const builtSections = [];
      for (const sec of sections) {
        if (sec.titleId !== undefined && !get(sec.titleId)) return undefined;
        const builtParas: ManuscriptPara[] = [];
        for (const p of sec.paragraphs) {
          const rawText = p.textId !== undefined ? get(p.textId) : "";
          if (p.textId !== undefined && rawText === undefined) return undefined;
          const altVal = p.altId !== undefined ? get(p.altId) : undefined;
          if (p.altId !== undefined && altVal === undefined) return undefined;
          const citeVal = p.citeId !== undefined ? get(p.citeId) : undefined;
          if (p.citeId !== undefined && citeVal === undefined) return undefined;
          const converted = p.textId !== undefined ? markedToPara(rawText ?? "") : { text: "" };
          builtParas.push({
            ...p.layout,
            ...(altVal !== undefined ? { alt: altVal } : {}),
            ...converted,
            ...(citeVal !== undefined ? { cite: citeVal } : {}),
          });
        }
        const secTitle = sec.titleId !== undefined ? get(sec.titleId) : undefined;
        builtSections.push({
          slide: sec.slide,
          t: sec.t,
          ...(secTitle !== undefined ? { title: secTitle } : {}),
          paragraphs: builtParas,
        });
      }
      const titleVal = titleId !== undefined ? get(titleId) : undefined;
      const subtitleVal = subtitleId !== undefined ? get(subtitleId) : undefined;
      const leadVal = leadId !== undefined ? get(leadId) : undefined;
      return cleanManuscript({
        ...(titleVal !== undefined ? { title: titleVal } : {}),
        ...(subtitleVal !== undefined ? { subtitle: subtitleVal } : {}),
        ...(leadVal !== undefined ? { lead: leadVal } : {}),
        sections: builtSections,
      });
    },
  };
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
  readonly storage: Storage;
  readonly store: VenueStore;
  readonly made: MadeBlobs;
  readonly cityDid: string;
  readonly officeDids: ReadonlySet<string>;
  readonly langs: readonly string[];
  readonly canTranslateEditions: boolean;
  readonly ledger: AiBudget | undefined;
  readonly microsPerMillionTokens: number;
  readonly transcriber: VenueTranscriber;
  readonly composer: VenueComposer;
  readonly readBlobBytes: (cidText: string) => Promise<Uint8Array | undefined>;
  readonly putCityRecord: (type: string, key: string, body: ValueMap) => Promise<Stat>;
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

  const publicTakes = await reconcilePublicTakes(opts, hidden, marksByKey, connectedEvents, targetLangs, makeWork);
  await reconcilePublicRecaps(opts, hidden, marksByKey, targetLangs, makeWork);
  await reconcileEventSingleSlides(opts, publicTakes, hidden, marksByKey, connectedEvents, makeWork);
}

async function reconcilePublicTakes(
  opts: ReconcileArchiveEditionsOptions,
  hidden: ReadonlySet<string>,
  marksByKey: ReadonlyMap<string, readonly ActiveMark[]>,
  connectedEvents: ReadonlyMap<string, string>,
  targetLangs: readonly string[],
  makeWork: (scopeKey: string) => VenueWork | undefined,
): Promise<ResolvedPublicTake[]> {
  const { storage, store, made, cityDid, officeDids } = opts;
  const takes = selectRecords(storage, cityDid, Takes.type, (v): v is TakeBody => Takes.fits(v));
  const items = selectRecords(storage, cityDid, Materials.type, (v): v is Material => Materials.fits(v));
  const itemBySynthRef = new Map<string, ActiveRecord<Material>>();
  for (const item of items) {
    if (item.key.startsWith("tape-")) itemBySynthRef.set(`${item.by}~${item.key}`, item);
  }
  const allTrs = selectRecords(storage, cityDid, ArchiveTranslations.type, (v): v is ArchiveTranslation => ArchiveTranslations.fits(v));
  const trsByTake = new Map<string, ActiveRecord<ArchiveTranslation>[]>();
  for (const tr of allTrs) {
    const list = trsByTake.get(tr.body.take);
    if (list) list.push(tr);
    else trsByTake.set(tr.body.take, [tr]);
  }

  const sttHintLangs = normalizeSttHintLangs(targetLangs);
  const resolvedPublic: ResolvedPublicTake[] = [];

  for (const take of takes) {
    const synthItemRef = `${take.by}~tape-${take.key}`;
    const linkedItem = itemBySynthRef.get(synthItemRef);
    const visKeys = linkedItem ? [linkedItem.ref, take.ref] : [synthItemRef, take.ref];
    const initialPrivate = linkedItem?.body.private === true;
    if (!isPublicOpen(visKeys, new Set([take.by]), initialPrivate, hidden, marksByKey, officeDids)) continue;

    const segMap = new Map<number, TranscriptSeg>();
    if (take.body.text) {
      const textBytes = await opts.readBlobBytes(take.body.text.file);
      if (!textBytes) continue;
      const transcript = readTranscript(textBytes);
      for (const s of transcript?.segs ?? []) {
        if (s.text.trim() !== "") segMap.set(s.t, { t: s.t, d: s.d, sp: s.sp, text: s.text });
      }
    }

    const extraTrs = trsByTake.get(take.ref) ?? [];
    const loadedTrFiles = new Map<string, NonNullable<ReturnType<typeof readTranslation>>>();
    const cityGapPatchSegs = new Map<number, TranslatedSeg>();
    for (const tr of extraTrs) {
      const bytes = await opts.readBlobBytes(tr.body.file);
      if (!bytes) continue;
      const parsed = readTranslation(bytes);
      if (!parsed) continue;
      loadedTrFiles.set(tr.cid, parsed);
      if (tr.body.lang.trim() === "") {
        for (const s of parsed.segs) {
          if (s.text.trim() !== "" && !segMap.has(s.t)) {
            segMap.set(s.t, { t: s.t, d: 2000, sp: "1", text: s.text });
          }
          if (tr.by === cityDid && s.text.trim() !== "") {
            cityGapPatchSegs.set(s.t, { t: s.t, text: s.text });
          }
        }
      }
    }

    const parts = [...(take.body.parts ?? [])].sort((a, b) => a.n - b.n || a.t0 - b.t0);
    const partsDur = parts.reduce((m, p) => Math.max(m, p.t0 + p.dur), 0);
    const durationMs = partsDur > 0 ? partsDur : Math.max(0, (take.body.end ?? take.body.start) - take.body.start);
    const isVenueCutTake = take.by === cityDid && take.key.startsWith("venue-take-");
    const takeHash32 = sha256Hex(take.ref).slice(0, 32);

    let currentSegs = [...segMap.values()].sort((a, b) => a.t - b.t);
    if (!isVenueCutTake && parts.length > 0 && durationMs > 0) {
      const gaps = transcriptGaps(currentSegs, durationMs);
      const gapCheckHash = sha256Hex(JSON.stringify([take.cid, currentSegs.map((s) => s.t), parts.map((p) => p.file)]));
      if (gaps.length > 0 && store.getArchiveEdition(`take-gap:${take.ref}`, "")?.sourceHash !== gapCheckHash) {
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
          if (transcribedOk) {
            const filled = fillTranscriptGaps(currentSegs, candidates, gaps);
            const added = filled.filter((s) => !segMap.has(s.t) && s.text.trim() !== "");
            let savedCid = "";
            if (added.length > 0) {
              const nowMs = opts.now();
              for (const s of added) {
                segMap.set(s.t, s);
                cityGapPatchSegs.set(s.t, { t: s.t, text: s.text });
              }
              const patchSegs = [...cityGapPatchSegs.values()].sort((a, b) => a.t - b.t);
              const patchBytes = translationBytes({ lang: "", segs: patchSegs });
              const patchCid = made.put(patchBytes, nowMs);
              savedCid = patchCid.toString();
              await opts.putCityRecord(ArchiveTranslations.type, `${takeHash32}-gap`, {
                take: take.ref,
                lang: "",
                file: savedCid,
                size: patchBytes.byteLength,
                blob: makeBlobRef(patchCid, TAPE_FILE_TYPE, patchBytes.byteLength),
              });
              currentSegs = [...segMap.values()].sort((a, b) => a.t - b.t);
            }
            const nextGapHash = sha256Hex(JSON.stringify([take.cid, currentSegs.map((s) => s.t), parts.map((p) => p.file)]));
            store.saveArchiveEdition(`take-gap:${take.ref}`, "", nextGapHash, savedCid, opts.now());
          }
        }
      }
    }

    const eventRef =
      take.body.event.trim() || linkedItem?.body.event?.trim() || connectedEvents.get(synthItemRef) || connectedEvents.get(take.ref) || "";
    const title = cleanReplayTitle(linkedItem?.body.title || take.body.title) || "Replay";

    if (currentSegs.length === 0) continue;
    resolvedPublic.push({ record: take, eventRef, title, durationMs, segs: currentSegs });

    if (isVenueCutTake) continue;

    interface LangState {
      readonly lines: Map<number, { readonly text: string; readonly of: string; readonly byCity: boolean }>;
    }
    const byLang = new Map<string, LangState>();
    const applyTrSegs = (code: string, segs: readonly TranslatedSeg[], byCity: boolean, atMs: number) => {
      const state = byLang.get(code) ?? { lines: new Map() };
      for (const s of segs) {
        const srcLine = segMap.get(s.t);
        if (!srcLine || s.text.trim() === "") continue;
        if (!s.of && atMs < take.at) continue;
        if (!stillTranslates(s.of, srcLine.text)) continue;
        const prev = state.lines.get(s.t);
        if (prev && !prev.byCity && byCity) continue;
        state.lines.set(s.t, { text: s.text, of: s.of ?? srcLine.text, byCity });
      }
      if (state.lines.size > 0) byLang.set(code, state);
    };

    for (const embedded of take.body.translations ?? []) {
      const bytes = await opts.readBlobBytes(embedded.file);
      if (!bytes) continue;
      const parsed = readTranslation(bytes);
      if (!parsed) continue;
      applyTrSegs(translationLang(embedded.lang), parsed.segs, take.by === cityDid, take.at);
    }
    for (const tr of extraTrs) {
      if (tr.body.lang.trim() === "") continue;
      const parsed = loadedTrFiles.get(tr.cid);
      if (!parsed) continue;
      applyTrSegs(translationLang(tr.body.lang), parsed.segs, tr.by === cityDid, tr.at);
    }

    const isComplete = (code: string): { readonly full: boolean; readonly humanFull: boolean } => {
      const state = byLang.get(code);
      if (!state) return { full: false, humanFull: false };
      let humanAll = true;
      for (const seg of currentSegs) {
        const entry = state.lines.get(seg.t);
        if (!entry || !stillTranslates(entry.of, seg.text)) return { full: false, humanFull: false };
        if (entry.byCity) humanAll = false;
      }
      return { full: true, humanFull: humanAll };
    };

    const segsHash = sha256Hex(JSON.stringify(currentSegs.map((s) => [s.t, s.text])));
    let zhHansMap: ReadonlyMap<number, string> | undefined;
    if (isComplete("zh-Hans").full) {
      const m = new Map<number, string>();
      for (const [t, entry] of byLang.get("zh-Hans")?.lines ?? []) m.set(t, entry.text);
      zhHansMap = m;
    }

    const translateIntoMap = async (langCode: string): Promise<ReadonlyMap<number, string> | undefined> => {
      if (!opts.canTranslateEditions) return undefined;
      const state = byLang.get(langCode);
      const kept = new Map<number, string>();
      const pending: TranscriptSeg[] = [];
      for (const seg of currentSegs) {
        const had = state?.lines.get(seg.t);
        if (had && had.text.trim() !== "" && stillTranslates(had.of, seg.text)) kept.set(seg.t, had.text);
        else pending.push(seg);
      }
      if (pending.length > 0) {
        const work = makeWork(`take-tr:${take.ref}:${segsHash}:${langCode}`);
        if (!work) return undefined;
        try {
          const translated = await opts.composer.translate(pending, langCode, { work });
          for (const row of translated) {
            if (row.text.trim() !== "") kept.set(row.t, row.text.trim());
          }
        } catch {
          return undefined;
        }
      }
      for (const seg of currentSegs) {
        if (!kept.has(seg.t)) return undefined;
      }
      return kept;
    };

    for (const targetLang of targetLangs) {
      const status = isComplete(targetLang);
      if (status.humanFull || status.full) {
        if (status.full) store.saveArchiveEdition(`take:${take.ref}`, targetLang, segsHash, "", opts.now());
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
      if (!lineMap) continue;

      const nowMs = opts.now();
      const trSegs: TranslatedSeg[] = currentSegs.map((seg) => ({
        t: seg.t,
        text: lineMap.get(seg.t) ?? seg.text,
        of: seg.text,
      }));
      const trBytes = translationBytes({ lang: targetLang, segs: trSegs });
      const trCid = made.put(trBytes, nowMs);
      const cidStr = trCid.toString();
      await opts.putCityRecord(ArchiveTranslations.type, `${takeHash32}-${targetLang}`, {
        take: take.ref,
        lang: targetLang,
        file: cidStr,
        size: trBytes.byteLength,
        blob: makeBlobRef(trCid, TAPE_FILE_TYPE, trBytes.byteLength),
      });
      store.saveArchiveEdition(`take:${take.ref}`, targetLang, segsHash, cidStr, nowMs);
    }
  }

  return resolvedPublic;
}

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

    const editions = new Map<
      string,
      { readonly record: ActiveRecord<DeckArticle>; readonly manuscript: Manuscript; readonly byCity: boolean }
    >();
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
      if (prev && !prev.byCity && byCity) continue;
      editions.set(langCode, { record: rec, manuscript: parsed.manuscript, byCity });
    }
    if (missingBlob || editions.size === 0) continue;

    const humanEditions = [...editions.entries()].filter(([, ed]) => !ed.byCity);
    const sourceCandidates = humanEditions.length > 0 ? humanEditions : [...editions.entries()];
    sourceCandidates.sort((a, b) => b[1].record.at - a[1].record.at);
    const primary = sourceCandidates[0];
    if (!primary) continue;
    const [sourceLang, sourceEntry] = primary;
    const sourceManuscript = sourceEntry.manuscript;
    const sourceHash = sha256Hex(JSON.stringify(sourceManuscript));
    const fields = manuscriptTranslationFields(sourceManuscript);

    let zhHansManuscript: Manuscript | undefined =
      sourceLang === "zh-Hans"
        ? sourceManuscript
        : !editions.get("zh-Hans")?.byCity
          ? editions.get("zh-Hans")?.manuscript
          : store.getArchiveEdition(`recap:${workKey}`, "zh-Hans")?.sourceHash === sourceHash
            ? editions.get("zh-Hans")?.manuscript
            : undefined;

    const translateManuscript = async (langCode: string): Promise<Manuscript | undefined> => {
      if (!opts.canTranslateEditions) return undefined;
      if (fields.lines.length === 0) return undefined;
      const work = makeWork(`recap-tr:${workKey}:${sourceHash}:${langCode}`);
      if (!work) return undefined;
      try {
        const segInput: TranscriptSeg[] = fields.lines.map((l) => ({ t: l.t, d: 1000, sp: "1", text: l.text }));
        const translated = await opts.composer.translate(segInput, langCode, { work });
        const map = new Map<number, string>();
        for (const row of translated) {
          const line = fields.lines[row.t];
          const clean = row.text.trim();
          if (line && clean !== "" && clean.length <= line.limit) map.set(row.t, clean);
        }
        return fields.build(map);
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
    const workId32 = sha256Hex(workKey).slice(0, 32);
    const deckId32 = deckRef ? sha256Hex(deckRef).slice(0, 32) : "";
    const cityBaseKey = workKey.startsWith(`article:${cityDid}~`) ? workKey.slice(`article:${cityDid}~`.length) : "";

    for (const targetLang of targetLangs) {
      if (targetLang === sourceLang) continue;
      const existing = editions.get(targetLang);
      if (existing && !existing.byCity) continue;
      if (existing && store.getArchiveEdition(`recap:${workKey}`, targetLang)?.sourceHash === sourceHash) continue;

      let built: Manuscript | undefined;
      if (targetLang === "zh-Hant") {
        if (!zhHansManuscript) zhHansManuscript = await translateManuscript("zh-Hans");
        if (!zhHansManuscript) continue;
        built = cleanManuscript(manuscriptToTraditionalChinese(zhHansManuscript));
      } else {
        built = await translateManuscript(targetLang);
        if (targetLang === "zh-Hans" && built) zhHansManuscript = built;
      }
      if (!built) continue;

      const nowMs = opts.now();
      const bytes = utf8(JSON.stringify({ lang: targetLang, ...built }));
      const cid = made.put(bytes, nowMs);
      const cidStr = cid.toString();

      const artKey =
        deckRef && !workName ? `${deckId32}-${targetLang}` : cityBaseKey ? `${cityBaseKey}:${targetLang}` : `${workId32}:${targetLang}`;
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
      if (targetLang !== "zh-Hant" || (sourceLang !== "zh-Hans" && (editions.get("zh-Hans")?.byCity ?? true))) roles.push("Translation");
      if (targetLang === "zh-Hant") roles.push("Script conversion");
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

      if (!DeckArticles.fits(artBody)) continue;
      await opts.putCityRecord(DeckArticles.type, artKey, artBody);
      store.saveArchiveEdition(`recap:${workKey}`, targetLang, sourceHash, cidStr, nowMs);
    }
  }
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

  const docRoleOverrides = collectDocRoleOverrides(storage, cityDid, officeDids);
  const files = selectRecords(storage, cityDid, FileMaterials.type, (v): v is FileMaterial => FileMaterials.fits(v));
  const slidesByEvent = new Map<string, ActiveRecord<FileMaterial>[]>();

  for (const f of files) {
    if (f.body.kind !== "file") continue;
    if (!isPublicOpen([f.ref], new Set([f.by]), f.body.private === true, hidden, marksByKey, officeDids)) continue;
    const evRef = f.body.event?.trim() || connectedEvents.get(f.ref) || "";
    if (!evRef) continue;
    const explicitRole = resolveDocRoleOverride(f, docRoleOverrides, officeDids);
    const role = classifyDocumentRole({
      title: f.body.title,
      fileName: f.body.file.name,
      mime: f.body.file.type,
      pages: f.body.pages,
      width: f.body.cover?.w ?? f.body.w,
      height: f.body.cover?.h ?? f.body.h,
      explicitRole,
    });
    if (role !== "slides") continue;
    const list = slidesByEvent.get(evRef);
    if (list) list.push(f);
    else slidesByEvent.set(evRef, [f]);
  }

  for (const [eventRef, eventTakes] of takesByEvent) {
    const unattachedTakes = eventTakes.filter((t) => !activeDeckTakes.has(t.record.ref));
    if (unattachedTakes.length !== 1) {
      if (unattachedTakes.length === 0) store.clearSlideConflict(eventRef);
      continue;
    }
    const onlyTake = unattachedTakes[0];
    if (!onlyTake) continue;

    const candidates = slidesByEvent.get(eventRef) ?? [];
    if (candidates.length === 0) {
      store.clearSlideConflict(eventRef);
      continue;
    }
    if (candidates.length > 1) {
      store.upsertSlideConflict(
        eventRef,
        onlyTake.record.ref,
        candidates.map((c) => c.ref),
        opts.now(),
      );
      continue;
    }

    store.clearSlideConflict(eventRef);
    const slide = candidates[0];
    if (!slide) continue;

    const pairHash = sha256Hex(`${onlyTake.record.ref}:${slide.ref}`).slice(0, 24);
    const deckKey = `venue-slide-deck-${pairHash}`;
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

    let slideCid: Cid;
    try {
      slideCid = Cid.parse(slide.body.file.cid);
    } catch {
      continue;
    }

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
    const alignWork = makeWork(`slide-align:${deckKey}:${onlyTake.record.cid}:${slide.cid}`);
    const aligned = await opts.composer.alignSlides(pageEntries, onlyTake.segs, durationMs, onlyTake.record.body.start, alignWork);
    const flips = aligned.length > 0 ? aligned : evenSlideFlips(pages, durationMs);
    if (isDeckHumanEdited(storage, cityDid, deckKey)) continue;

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
    if (!DeckMaterials.fits(deckBody)) continue;

    await opts.putCityRecord(DeckMaterials.type, deckKey, deckBody);
    const flipEnd = Math.max(durationMs, (flips.at(-1)?.t ?? 0) + 1000);
    await opts.putCityRecord(DeckFlips.type, deckRef, {
      flips: flips.map((f) => ({ t: f.t, page: f.page })),
      end: flipEnd,
      src: "auto",
    });
  }
}

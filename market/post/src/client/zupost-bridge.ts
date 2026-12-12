import { type DeckArticleContent, readDeckArticle } from "@pol/app-kit";
import { useEffect, useState } from "react";
import { archivePairs, availableDrafts, type RecapEdition, recapEdition } from "../bridge-pairs.ts";
import { receiptContext } from "../bridge-receipts.ts";
import type {
  ArticleBlock,
  MaterialItem,
  MediaAttachment,
  PostDraft,
  PostEvents,
  PostSnapshot,
  PublishedNote,
  SocialAccount,
  UpsertExternalReceiptInput,
} from "../model.ts";

const BRIDGE_CHANNEL = "zupost-city-bridge";

interface CityEventSummary {
  readonly id: string;
  readonly title: string;
  readonly at: number;
  readonly place?: string;
}

interface CityDeckSectionSummary {
  readonly slide: number;
  readonly t: number;
  readonly timeMs: number;
  readonly text: string;
  readonly paragraphs: readonly string[];
  readonly imageCid?: string;
  readonly imageMime?: string;
}

interface CityAssetSummary {
  readonly cid: string;
  readonly name: string;
  readonly mime: string;
  readonly size: number;
  readonly alt?: string;
  readonly width?: number;
  readonly height?: number;
  readonly origin: "archive" | "pod" | "local";
  readonly fromRef?: string;
  readonly source: { readonly kind: "url"; readonly url: string };
}

type CityArticleBlock = Pick<ArticleBlock, "kind" | "text" | "level" | "width" | "caption" | "cite" | "slide" | "timeLabel"> & {
  readonly assetCids?: readonly string[];
};

interface CityDraftSummary extends RecapEdition {
  readonly id: string;
  readonly origin?: "archive-deck";
  readonly format: "article" | "short";
  readonly title: string;
  readonly lead: string;
  readonly plainText: string;
  readonly eventId?: string;
  readonly fromRefs?: readonly string[];
  readonly mediaCount: number;
  readonly updatedAt: number;
  readonly deckSections?: readonly CityDeckSectionSummary[];
  readonly deckArticles?: Readonly<Record<string, readonly CityDeckSectionSummary[]>>;
  readonly articleLangs?: readonly string[];
  readonly articleBlocks?: readonly CityArticleBlock[];
  readonly assetCids?: readonly string[];
  readonly assets?: readonly CityAssetSummary[];
}

interface BuildCityPayloadOptions {
  readonly events?: PostEvents;
  readonly viewerName?: string;
  readonly deckArticles?: ReadonlyMap<string, DeckArticleContent>;
}

interface ZuPostBridgeRpc {
  readonly readFile: (cid: string) => Promise<Uint8Array | undefined>;
  readonly upsertReceipt: (input: UpsertExternalReceiptInput) => Promise<{ readonly noteKey: string; readonly receiptCount: number }>;
  readonly loadTapeQuotes: (itemId: string) => Promise<
    readonly {
      readonly speaker: string;
      readonly timeMs: number;
      readonly timeLabel?: string;
      readonly text: string;
      readonly marked?: boolean;
    }[]
  >;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function resizeImageBytes(
  bytes: Uint8Array,
  mime: string,
  maxDim: number,
): Promise<{ readonly bytes: Uint8Array; readonly mime: string }> {
  if (!mime.startsWith("image/") || typeof createImageBitmap !== "function" || typeof document === "undefined") {
    return { bytes, mime };
  }
  const safeCopy = new Uint8Array(bytes.byteLength);
  safeCopy.set(bytes);
  const blob = new Blob([safeCopy], { type: mime });
  const bitmap = await createImageBitmap(blob).catch(() => null);
  if (!bitmap) return { bytes, mime };
  try {
    const scale = Math.min(1, maxDim / Math.max(1, bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) return { bytes, mime };
    ctx.drawImage(bitmap, 0, 0, width, height);
    const outBlob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.78));
    if (!outBlob) return { bytes, mime };
    const buf = await outBlob.arrayBuffer();
    return { bytes: new Uint8Array(buf), mime: "image/jpeg" };
  } finally {
    bitmap.close();
  }
}

function mimeExtension(mime: string | undefined): string {
  if (!mime) return "jpg";
  if (mime.includes("svg")) return "svg";
  if (mime.includes("png")) return "png";
  if (mime.includes("webp")) return "webp";
  if (mime.includes("gif")) return "gif";
  if (mime.includes("pdf")) return "pdf";
  if (mime.includes("presentation") || mime.includes("powerpoint") || mime.endsWith("pptx")) return "pptx";
  if (mime.includes("mp4")) return "mp4";
  if (mime.includes("webm")) return "webm";
  if (mime.includes("quicktime")) return "mov";
  return "jpg";
}

function parseUpsertPayload(raw: unknown, snap: PostSnapshot): UpsertExternalReceiptInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  if (typeof obj.platform !== "string" || typeof obj.url !== "string") return null;
  if (obj.cityHost !== undefined && obj.cityHost !== window.location.host) return null;
  if (!snap.me || (obj.viewerDid !== undefined && obj.viewerDid !== snap.me)) return null;
  if (obj.cityDid !== undefined && (!snap.cityDid || obj.cityDid !== snap.cityDid)) return null;
  if (obj.event !== undefined && (typeof obj.event !== "string" || obj.event.trim() === "")) return null;
  if (obj.eventId !== undefined && (typeof obj.eventId !== "string" || (obj.event !== undefined && obj.event !== obj.eventId))) return null;
  const draftId = typeof obj.draftId === "string" ? obj.draftId : undefined;
  const noteKey = typeof obj.noteKey === "string" ? obj.noteKey : undefined;
  const handle = typeof obj.handle === "string" ? obj.handle : undefined;
  const owner = obj.owner === "city" || obj.owner === "me" || obj.owner === "delegated" ? obj.owner : undefined;
  const title = typeof obj.title === "string" ? obj.title : undefined;
  const text = typeof obj.text === "string" ? obj.text : undefined;
  const segments = Array.isArray(obj.segments)
    ? obj.segments.filter((v): v is string => typeof v === "string" && v.trim() !== "").slice(0, 25)
    : undefined;
  const media = Array.isArray(obj.media)
    ? obj.media
        .flatMap((entry): MediaAttachment[] => {
          if (!entry || typeof entry !== "object") return [];
          const rec: Record<string, unknown> = Object.fromEntries(Object.entries(entry));
          const cid = typeof rec.cid === "string" ? rec.cid.trim() : "";
          if (cid === "") return [];
          const mime = typeof rec.mime === "string" && rec.mime.trim() !== "" ? rec.mime.trim() : "image/jpeg";
          const alt = typeof rec.alt === "string" && rec.alt !== "" ? rec.alt : undefined;
          const fromRef = typeof rec.fromRef === "string" && rec.fromRef !== "" ? rec.fromRef : undefined;
          const width = typeof rec.width === "number" && Number.isFinite(rec.width) ? Math.round(rec.width) : undefined;
          const height = typeof rec.height === "number" && Number.isFinite(rec.height) ? Math.round(rec.height) : undefined;
          const size = typeof rec.size === "number" && Number.isFinite(rec.size) ? Math.round(rec.size) : undefined;
          return [
            {
              cid,
              mime,
              ...(alt ? { alt } : {}),
              ...(fromRef ? { fromRef } : {}),
              ...(width !== undefined ? { width } : {}),
              ...(height !== undefined ? { height } : {}),
              ...(size !== undefined ? { size } : {}),
            },
          ];
        })
        .slice(0, 20)
    : undefined;
  const event = typeof obj.event === "string" ? obj.event : typeof obj.eventId === "string" ? obj.eventId : undefined;
  const from = Array.isArray(obj.from) ? obj.from.filter((v): v is string => typeof v === "string") : undefined;
  const archiveDraft = typeof obj.archiveDraft === "boolean" ? obj.archiveDraft : undefined;
  const input: UpsertExternalReceiptInput = {
    viewerDid: snap.me,
    ...(snap.cityDid ? { cityDid: snap.cityDid } : {}),
    platform: obj.platform,
    url: obj.url,
    ...(draftId ? { draftId } : {}),
    ...(noteKey ? { noteKey } : {}),
    ...(handle ? { handle } : {}),
    ...(owner ? { owner } : {}),
    ...(title ? { title } : {}),
    ...(text ? { text } : {}),
    ...(segments && segments.length > 0 ? { segments } : {}),
    ...(media && media.length > 0 ? { media } : {}),
    ...(event ? { event } : {}),
    ...(from && from.length > 0 ? { from } : {}),
    ...(archiveDraft !== undefined ? { archiveDraft } : {}),
  };
  return receiptContext(snap, input) ? input : null;
}

function handlesForAccounts(accounts: readonly SocialAccount[]): Readonly<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const acc of accounts) {
    if (acc.broken || !acc.handle) continue;
    if (!out[acc.platform]) {
      out[acc.platform] = acc.handle;
      if (acc.platform === "x") out["x-article"] = acc.handle;
      if (acc.platform === "ins") out.instagram = acc.handle;
    }
  }
  return out;
}

function isDeckDocument(mime?: string): boolean {
  return !!mime && /pdf|presentation|powerpoint|pptx/i.test(mime);
}

function mapMaterialForZuPost(item: MaterialItem, pool: "archive" | "private"): Readonly<Record<string, unknown>> {
  const cid = item.cid ?? item.fileCid;
  const mime = item.deck?.files.find((f) => f.cid === cid)?.type || item.mime || item.fileMime || "image/jpeg";
  const ext = mimeExtension(mime);
  const thumbCid = item.posterCid ?? (mime.startsWith("image/") ? cid : undefined);
  const thumbMime = item.posterMime ?? (mime.startsWith("image/") ? mime : undefined);
  const deckDocFile = item.deck?.files.find((f) => f.cid && isDeckDocument(f.type));
  const docCid = deckDocFile?.cid ?? (item.deck && isDeckDocument(item.fileMime) ? item.fileCid : undefined);
  const docMime = deckDocFile?.type ?? item.fileMime;
  const docExt = mimeExtension(docMime);
  const docName = deckDocFile?.name || `${item.title || "slides"}.${docExt}`;
  return {
    id: item.id,
    ref: item.ref,
    pool,
    kind: item.deck ? "deck" : item.kind,
    title: item.title,
    at: item.at,
    ...(item.authorNameOverride ? { authorName: item.authorNameOverride } : {}),
    ...(item.eventRef ? { eventId: item.eventRef } : {}),
    ...(item.eventTitle ? { eventTitle: item.eventTitle } : {}),
    ...(item.channelRef ? { collectionId: item.channelRef } : {}),
    ...(item.channelTitle ? { collectionTitle: item.channelTitle } : {}),
    ...(item.deck?.pages !== undefined ? { deckPages: item.deck.pages } : {}),
    ...(item.inlineQuotes && item.inlineQuotes.length > 0 ? { inlineQuotes: item.inlineQuotes } : {}),
    ...(item.excerpt ? { excerpt: item.excerpt } : {}),
    ...(thumbCid ? { thumbCid, thumbMime: thumbMime ?? "image/jpeg" } : {}),
    ...(cid && (!item.deck || mime.startsWith("image/"))
      ? {
          asset: {
            cid,
            name: `${item.title || "media"}.${ext}`,
            mime,
            size: item.size ?? 0,
            ...(item.width !== undefined ? { width: item.width } : {}),
            ...(item.height !== undefined ? { height: item.height } : {}),
            origin: pool === "private" ? "pod" : "archive",
            fromRef: item.ref,
            source: { kind: "url", url: `/.well-known/pol-social/media/${cid}.${ext}` },
          },
        }
      : {}),
    ...(docCid && docMime
      ? {
          docAsset: {
            cid: docCid,
            name: docName,
            mime: docMime,
            size: deckDocFile?.size ?? item.size ?? 0,
            origin: pool === "private" ? "pod" : "archive",
            fromRef: item.ref,
            source: { kind: "url", url: `/.well-known/pol-social/media/${docCid}.${docExt}` },
          },
        }
      : {}),
  };
}

export function mapDraftForZuPost(draft: PostDraft, drafts?: ReadonlyMap<string, PostDraft>): CityDraftSummary {
  const segText = draft.segments
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const blockText = (draft.blocks ?? [])
    .map((b) => (b.text ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
  const plainText = draft.format === "article" ? blockText || segText : segText || blockText;
  const title = draft.title?.trim() || plainText.split("\n")[0]?.slice(0, 80) || "";
  const seenCids = new Set<string>();
  const assets: CityAssetSummary[] = [];
  const pushMedia = (media: MediaAttachment, name: string): void => {
    const { cid, mime, alt, width, height, size, origin } = media;
    if (!cid || seenCids.has(cid)) return;
    seenCids.add(cid);
    const fromRef = media.fromRef ?? (draft.from?.length === 1 ? draft.from[0] : undefined);
    const resolvedMime = mime ?? "image/jpeg";
    const ext = mimeExtension(resolvedMime);
    assets.push({
      cid,
      name: `${name || "media"}.${ext}`,
      mime: resolvedMime,
      size: size ?? 0,
      origin: origin ?? "archive",
      ...(alt ? { alt } : {}),
      ...(width !== undefined ? { width } : {}),
      ...(height !== undefined ? { height } : {}),
      ...(fromRef ? { fromRef } : {}),
      source: { kind: "url", url: `/.well-known/pol-social/media/${cid}.${ext}` },
    });
  };
  const articleBlocks = draft.blocks?.map((block): CityArticleBlock => {
    const { kind, text, level, caption, cite, slide, timeLabel, width } = block;
    const media = [...(block.media ? [block.media] : []), ...(block.gallery ?? [])];
    for (const image of media) pushMedia(image, caption || title);
    const cids = [...new Set(media.map((m) => m.cid).filter(Boolean))];
    return {
      kind,
      ...(text !== undefined ? { text } : {}),
      ...(level !== undefined ? { level } : {}),
      ...(caption ? { caption } : {}),
      ...(cite ? { cite } : {}),
      ...(slide !== undefined ? { slide } : {}),
      ...(timeLabel ? { timeLabel } : {}),
      ...(width ? { width } : {}),
      ...(cids.length > 0 ? { assetCids: cids } : {}),
    };
  });
  for (const s of draft.segments) {
    for (const m of s.media) pushMedia(m, title);
  }
  const assetCids = assets.map((a) => a.cid);
  return {
    id: draft.id,
    ...recapEdition(draft, drafts),
    format: draft.format === "article" ? "article" : "short",
    title,
    lead: draft.lead ?? "",
    plainText,
    ...(draft.event ? { eventId: draft.event } : {}),
    ...(draft.from && draft.from.length > 0 ? { fromRefs: draft.from } : {}),
    mediaCount: assetCids.length,
    updatedAt: draft.updatedAt,
    ...(draft.format === "article" && articleBlocks?.length ? { articleBlocks } : {}),
    ...(assetCids.length > 0 ? { assetCids, assets } : {}),
  };
}

function hasZuPostExtension(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.documentElement?.dataset?.zupostExtension);
}

export function useZuPostExtension(): boolean {
  const [present, setPresent] = useState<boolean>(() => hasZuPostExtension());

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return undefined;
    const sync = (): void => setPresent(hasZuPostExtension());
    sync();
    window.addEventListener("zupost:ready", sync);
    const root = document.documentElement;
    const observer = typeof MutationObserver !== "undefined" && root ? new MutationObserver(() => sync()) : undefined;
    observer?.observe(root, { attributes: true, attributeFilter: ["data-zupost-extension"] });
    return () => {
      window.removeEventListener("zupost:ready", sync);
      observer?.disconnect();
    };
  }, []);

  return present;
}

export function openDraftInZuPost(draft: PostDraft, drafts: readonly PostDraft[] = []): void {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return;
  const byId = availableDrafts([...drafts, draft]);
  const mapped = mapDraftForZuPost(draft, byId);
  const peer = mapped.pairedDraftId ? byId.get(mapped.pairedDraftId) : undefined;
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_OPEN_STUDIO",
      draftId: draft.id,
      ...(draft.event ? { eventId: draft.event } : {}),
      draft: mapped,
      ...(peer ? { drafts: [mapped, mapDraftForZuPost(peer, byId)] } : {}),
    },
    window.location.origin,
  );
}

function mapPostedForZuPost(note: PublishedNote): Readonly<Record<string, unknown>> {
  const combined = note.segments.join("\n\n").trim();
  const title = combined.split("\n")[0]?.slice(0, 90) || "Published Post";
  return {
    key: note.key,
    at: note.at,
    title,
    excerpt: combined.slice(0, 240),
    ...(note.event ? { eventId: note.event } : {}),
    ...(note.from && note.from.length > 0 ? { fromRefs: note.from } : {}),
    receipts: note.receipts.map((r) => ({
      platform: r.platform,
      url: r.url,
      ...(r.handle ? { handle: r.handle } : {}),
      ...(r.owner ? { owner: r.owner } : {}),
    })),
  };
}

function buildArchiveAssetSummary(cid: string, mime: string, name: string, size: number, fromRef: string): CityAssetSummary {
  const ext = mimeExtension(mime);
  return {
    cid,
    name: `${name || "media"}.${ext}`,
    mime,
    size,
    origin: "archive",
    fromRef,
    source: { kind: "url", url: `/.well-known/pol-social/media/${cid}.${ext}` },
  };
}

function collectArchiveDraftSummaries(snap: PostSnapshot, deckArticles?: ReadonlyMap<string, DeckArticleContent>): CityDraftSummary[] {
  const materials = snap.archiveMaterials ?? [];
  const imageAssetsByEvent = new Map<string, CityAssetSummary[]>();
  const notesPerEvent = new Map<string, number>();
  for (const m of materials) {
    if (m.kind === "text" && m.eventRef) notesPerEvent.set(m.eventRef, (notesPerEvent.get(m.eventRef) ?? 0) + 1);
    if (m.kind !== "image" || !m.eventRef) continue;
    const cid = m.cid ?? m.fileCid;
    if (!cid) continue;
    const list = imageAssetsByEvent.get(m.eventRef) ?? [];
    if (!list.some((a) => a.cid === cid)) {
      list.push(buildArchiveAssetSummary(cid, m.mime ?? m.fileMime ?? "image/jpeg", m.title || "photo", m.size ?? 0, m.ref));
    }
    imageAssetsByEvent.set(m.eventRef, list);
  }

  const raw: CityDraftSummary[] = [];

  for (const item of materials) {
    if (item.deck) {
      const deckFiles = item.deck.files;
      const assets = deckFiles.flatMap((f, idx) =>
        f.cid && f.type.startsWith("image/")
          ? [buildArchiveAssetSummary(f.cid, f.type, f.name || `${item.title || "slide"}-${idx + 1}`, f.size ?? 0, item.ref)]
          : [],
      );
      const mapArticleSections = (content: DeckArticleContent): readonly CityDeckSectionSummary[] =>
        content.sections.map((s) => {
          const paragraphs = s.paragraphs.map((p) => p.text);
          const slideFile = s.slide > 0 ? deckFiles[s.slide - 1] : undefined;
          return {
            slide: s.slide,
            t: s.t,
            timeMs: s.t,
            text: paragraphs.join("\n\n"),
            paragraphs,
            ...(slideFile?.cid && slideFile.type.startsWith("image/") ? { imageCid: slideFile.cid, imageMime: slideFile.type } : {}),
          };
        });

      const deckArticlesByLang: Record<string, readonly CityDeckSectionSummary[]> = {};
      const articleLangs: string[] = [];
      for (const artRef of item.deck.articles) {
        const langKey = artRef.lang.trim() || "original";
        if (!articleLangs.includes(langKey)) articleLangs.push(langKey);
        const hydratedArt = deckArticles?.get(artRef.cid);
        if (hydratedArt) {
          deckArticlesByLang[langKey] = mapArticleSections(hydratedArt);
        }
      }

      const primaryArtRef = item.deck.articles.find((a) => a.lang === "") ?? item.deck.articles[0];
      const primaryHydratedArt = primaryArtRef ? deckArticles?.get(primaryArtRef.cid) : undefined;
      const primaryLangKey = primaryArtRef ? primaryArtRef.lang.trim() || "original" : "";
      const deckSections = primaryLangKey ? deckArticlesByLang[primaryLangKey] : undefined;
      const hydratedText = deckSections ? deckSections.flatMap((s) => s.paragraphs).join("\n\n") : "";
      const fallbackQuotes = (item.inlineQuotes ?? [])
        .map((q) => q.text.trim())
        .filter((t) => t !== "")
        .join("\n\n");
      const plainText = (hydratedText || item.fullText || item.excerpt || fallbackQuotes).trim();
      if (!deckFiles.some((f) => f.cid) && !plainText && item.deck.articles.length === 0 && (item.inlineQuotes?.length ?? 0) === 0)
        continue;
      const assetCids = assets.map((f) => f.cid);
      const lead = (primaryHydratedArt?.lead ?? deckSections?.[0]?.paragraphs[0] ?? item.excerpt ?? plainText.split("\n")[0] ?? "").slice(
        0,
        220,
      );
      raw.push({
        id: item.ref,
        origin: "archive-deck",
        format: "article",
        title: primaryHydratedArt?.title || item.title,
        lead,
        plainText,
        ...(item.eventRef ? { eventId: item.eventRef } : {}),
        fromRefs: [item.ref],
        mediaCount: assetCids.length,
        updatedAt: item.at,
        ...(deckSections ? { deckSections } : {}),
        ...(Object.keys(deckArticlesByLang).length > 0 ? { deckArticles: deckArticlesByLang } : {}),
        ...(articleLangs.length > 0 ? { articleLangs } : {}),
        ...(assetCids.length > 0 ? { assetCids } : {}),
        ...(assets.length > 0 ? { assets } : {}),
      });
      continue;
    }

    if (item.kind === "text") {
      const plainText = (item.fullText ?? item.excerpt ?? "").trim();
      if (!plainText) continue;
      const paragraphs = plainText
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter((p) => p !== "");
      const format: "article" | "short" =
        plainText.length >= 240 || paragraphs.length >= 2 || item.ref.includes("~venue-note-") ? "article" : "short";
      const eventAssets = item.eventRef && notesPerEvent.get(item.eventRef) === 1 ? (imageAssetsByEvent.get(item.eventRef) ?? []) : [];
      const ownCid = item.cid ?? (item.fileMime?.startsWith("image/") ? item.fileCid : undefined);
      const ownAsset = ownCid
        ? [buildArchiveAssetSummary(ownCid, item.mime ?? item.fileMime ?? "image/jpeg", item.title || "cover", item.size ?? 0, item.ref)]
        : [];
      const assets = [...ownAsset, ...eventAssets.filter((a) => a.cid !== ownCid)];
      const assetCids = assets.map((a) => a.cid);
      const lead = (paragraphs[0] ?? item.excerpt ?? plainText).slice(0, 220);
      raw.push({
        id: item.ref,
        format,
        title: item.title,
        lead,
        plainText,
        ...(item.eventRef ? { eventId: item.eventRef } : {}),
        fromRefs: [item.ref],
        mediaCount: assetCids.length,
        updatedAt: item.at,
        ...(assetCids.length > 0 ? { assetCids } : {}),
        ...(assets.length > 0 ? { assets } : {}),
      });
    }
  }

  const pairs = archivePairs(materials, new Set(raw.filter((d) => d.format === "article").map((d) => d.id)));
  return raw.map((draft) => {
    const pairedDraftId = pairs.get(draft.id);
    return pairedDraftId ? { ...draft, pairedDraftId } : draft;
  });
}

export function buildZuPostCityPayload(
  snap: PostSnapshot,
  events?: PostEvents,
  viewerName?: string,
  deckArticles?: ReadonlyMap<string, DeckArticleContent>,
): Readonly<Record<string, unknown>> {
  const allAccounts = snap.platforms.flatMap((p) => p.accounts);
  const cityHandles = handlesForAccounts(allAccounts.filter((a) => a.owner === "city" || a.owner === "delegated"));
  const delegatedHandles = handlesForAccounts(allAccounts.filter((a) => a.owner === "delegated"));
  const meHandles = handlesForAccounts(allAccounts.filter((a) => a.owner === "me"));
  const fallbackHandles = handlesForAccounts(allAccounts);

  const meDid = snap.me ?? "";
  const cityHost = typeof window !== "undefined" ? window.location.host : "zuchiangmai.com";

  const entitiesList: Readonly<Record<string, unknown>>[] = [];
  if (meDid) {
    entitiesList.push({
      id: `me:${meDid}`,
      kind: "me",
      name: viewerName?.trim() || "Me",
      expectedHandles: Object.keys(meHandles).length > 0 ? meHandles : fallbackHandles,
    });
  }
  const seenEntityKeys = new Set<string>();
  for (const ent of snap.entities ?? []) {
    if (seenEntityKeys.has(ent.key)) continue;
    seenEntityKeys.add(ent.key);
    const entHandles: Record<string, string> = {};
    for (const ref of ent.accounts) {
      const matched = allAccounts.find((a) => !a.broken && a.platform === ref.platform && a.id === ref.account);
      if (matched?.handle) {
        entHandles[matched.platform] = matched.handle;
        if (matched.platform === "x") entHandles["x-article"] = matched.handle;
        if (matched.platform === "ins") entHandles.instagram = matched.handle;
      }
    }
    entitiesList.push({
      id: `entity:${ent.key}`,
      kind: "city",
      name: ent.name,
      expectedHandles: Object.keys(entHandles).length > 0 ? entHandles : cityHandles,
    });
  }
  if (entitiesList.every((e) => e.kind !== "city")) {
    entitiesList.push({
      id: "city:main",
      kind: "city",
      name: "ZuChiangMai",
      expectedHandles: Object.keys(cityHandles).length > 0 ? cityHandles : fallbackHandles,
    });
  }

  if (Object.keys(delegatedHandles).length > 0 && entitiesList.every((e) => e.kind !== "delegated")) {
    const firstDelegated = allAccounts.find((a) => !a.broken && a.owner === "delegated" && a.handle);
    if (firstDelegated?.handle) {
      entitiesList.push({
        id: `delegated:${firstDelegated.holder ?? firstDelegated.id}`,
        kind: "delegated",
        name: `@${firstDelegated.handle.replace(/^@/, "")}`,
        expectedHandles: delegatedHandles,
      });
    }
  }

  const defaultEntity =
    entitiesList.find((e) => e.kind === "city" && String(e.name).toLowerCase().includes("zuchiangmai")) ??
    entitiesList.find((e) => e.kind === "city") ??
    entitiesList[0];

  const eventMap = new Map<string, CityEventSummary>();
  if (events) {
    for (const row of events.rows.values()) {
      if (row.cancelled) continue;
      eventMap.set(row.event, {
        id: row.event,
        title: row.title,
        at: row.start,
        ...(row.place ? { place: row.place } : {}),
      });
    }
  }
  for (const ch of snap.channels ?? []) {
    if (ch.kind === "event" && !eventMap.has(ch.id)) {
      eventMap.set(ch.id, { id: ch.id, title: ch.title, at: ch.at });
    }
  }
  for (const item of [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])]) {
    if (item.eventRef && item.eventTitle && !eventMap.has(item.eventRef)) {
      eventMap.set(item.eventRef, { id: item.eventRef, title: item.eventTitle, at: item.eventStart ?? item.at });
    }
  }
  const eventList = [...eventMap.values()].sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).slice(0, 80);

  const archiveItems = (snap.archiveMaterials ?? []).map((m) => mapMaterialForZuPost(m, "archive"));
  const privateItems = (snap.privateMaterials ?? []).map((m) => mapMaterialForZuPost(m, "private"));
  const byId = availableDrafts(snap.drafts);
  const ownDrafts = [...byId.values()].map((draft) => mapDraftForZuPost(draft, byId));
  const archiveDrafts = collectArchiveDraftSummaries(snap, deckArticles);
  const seenDraftIds = new Set(ownDrafts.map((d) => d.id));
  const drafts: CityDraftSummary[] = [...ownDrafts, ...archiveDrafts.filter((d) => !seenDraftIds.has(d.id))].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  const posted = snap.posted.slice(0, 60).map(mapPostedForZuPost);

  return {
    session: {
      cityHost,
      cityDid: snap.cityDid ?? "",
      viewerDid: meDid,
      viewerName: viewerName?.trim() || "",
      activeEntityId: typeof defaultEntity?.id === "string" ? defaultEntity.id : `me:${meDid}`,
      activeEntityKind: defaultEntity?.kind === "city" ? "city" : "me",
      activeEntityName: typeof defaultEntity?.name === "string" ? defaultEntity.name : "ZuChiangMai",
      autoCredit: snap.materialPrefs?.autoCredit ?? true,
      expectedHandles:
        defaultEntity && typeof defaultEntity.expectedHandles === "object" && defaultEntity.expectedHandles !== null
          ? defaultEntity.expectedHandles
          : fallbackHandles,
    },
    entities: entitiesList,
    events: eventList,
    drafts,
    posted,
    materials: [...archiveItems, ...privateItems],
  };
}

export function buildCityPayload(snap: PostSnapshot, options: BuildCityPayloadOptions = {}): Readonly<Record<string, unknown>> {
  return buildZuPostCityPayload(snap, options.events, options.viewerName, options.deckArticles);
}

export function attachZuPostBridge(
  readSnap: () => PostSnapshot,
  subscribeSnap: (fn: () => void) => () => void,
  rpc: ZuPostBridgeRpc,
  extras?: {
    readonly readEvents?: () => PostEvents;
    readonly subscribeEvents?: (fn: () => void) => () => void;
    readonly readViewerName?: () => string;
  },
): () => void {
  if (typeof window === "undefined") return () => {};

  const deckArticles = new Map<string, DeckArticleContent>();
  const loadingArticles = new Set<string>();
  let disposed = false;

  const hydrateDeckArticles = (snap: PostSnapshot): void => {
    for (const item of [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])]) {
      for (const art of item.deck?.articles ?? []) {
        if (!art.cid || deckArticles.has(art.cid) || loadingArticles.has(art.cid)) continue;
        loadingArticles.add(art.cid);
        void rpc
          .readFile(art.cid)
          .then((bytes) => {
            loadingArticles.delete(art.cid);
            if (disposed || !bytes) return;
            const parsed = readDeckArticle(bytes);
            if (!parsed) return;
            deckArticles.set(art.cid, parsed);
            pushState();
          })
          .catch(() => {
            loadingArticles.delete(art.cid);
          });
      }
    }
  };

  const pushState = (): void => {
    if (disposed) return;
    const snap = readSnap();
    if (!snap.me && !(snap.entities && snap.entities.length > 0)) return;
    hydrateDeckArticles(snap);
    window.postMessage(
      {
        channel: BRIDGE_CHANNEL,
        direction: "from-city",
        type: "ZUPOST_CITY_STATE",
        payload: buildZuPostCityPayload(snap, extras?.readEvents?.(), extras?.readViewerName?.(), deckArticles),
      },
      window.location.origin,
    );
  };

  const onMessage = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = event.data;
    if (!msg || typeof msg !== "object" || msg.channel !== BRIDGE_CHANNEL || msg.direction !== "from-extension") {
      return;
    }
    if (msg.type === "ZUPOST_REQUEST_CITY_STATE") {
      pushState();
      return;
    }
    if (msg.type === "ZUPOST_READ_BLOB" && typeof msg.reqId === "string" && typeof msg.cid === "string") {
      const maxDim = typeof msg.maxDim === "number" && msg.maxDim >= 64 && msg.maxDim <= 1024 ? msg.maxDim : 0;
      const hintMime = typeof msg.mime === "string" ? msg.mime : "image/jpeg";
      void rpc
        .readFile(msg.cid)
        .then(async (rawBytes) => {
          if (!rawBytes) {
            window.postMessage(
              {
                channel: BRIDGE_CHANNEL,
                direction: "from-city",
                type: "ZUPOST_RPC_RESULT",
                reqId: msg.reqId,
                ok: true,
                data: { bytesBase64: "", mime: hintMime },
              },
              window.location.origin,
            );
            return;
          }
          const final = maxDim > 0 ? await resizeImageBytes(rawBytes, hintMime, maxDim) : { bytes: rawBytes, mime: hintMime };
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: true,
              data: { bytesBase64: bytesToBase64(final.bytes), mime: final.mime },
            },
            window.location.origin,
          );
        })
        .catch((err) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: false,
              error: err instanceof Error ? err.message : "Couldn’t read file.",
            },
            window.location.origin,
          );
        });
      return;
    }
    if (msg.type === "ZUPOST_UPSERT_RECEIPT" && typeof msg.reqId === "string") {
      const p = parseUpsertPayload(msg.payload, readSnap());
      if (!p) {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "from-city",
            type: "ZUPOST_RPC_RESULT",
            reqId: msg.reqId,
            ok: false,
            error: "Invalid receipt payload.",
          },
          window.location.origin,
        );
        return;
      }
      void rpc
        .upsertReceipt(p)
        .then((res) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: true,
              data: res,
            },
            window.location.origin,
          );
        })
        .catch((err) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: false,
              error: err instanceof Error ? err.message : "Couldn’t save receipt.",
            },
            window.location.origin,
          );
        });
    }
  };

  window.addEventListener("message", onMessage);
  window.addEventListener("zupost:ready", pushState);
  const unsubStudio = subscribeSnap(pushState);
  const unsubEvents = extras?.subscribeEvents ? extras.subscribeEvents(pushState) : () => {};
  pushState();

  return () => {
    disposed = true;
    window.removeEventListener("message", onMessage);
    window.removeEventListener("zupost:ready", pushState);
    unsubStudio();
    unsubEvents();
  };
}

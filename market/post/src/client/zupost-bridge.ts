import {
  CreatorCredits,
  type DeckArticleContent,
  type DeckArticleRef,
  type DeckSlideFile,
  publishedImageCid,
  recapBlockId,
  ref,
} from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { useCallback, useEffect, useRef, useState } from "react";
import { readPostDeckArticle } from "../article.ts";
import { archivePairs, availableDrafts, isRecapDraft, type RecapEdition, recapEdition } from "../bridge-pairs.ts";
import { receiptContext } from "../bridge-receipts.ts";
import { draftEntity, type EditionPlan, editionCandidates, type TargetEdition, targetEntities } from "../edition-lock.ts";
import type {
  AccountOwner,
  ArticleBlock,
  BridgeWorkKind,
  DraftTarget,
  MaterialItem,
  MediaAttachment,
  MediaOrigin,
  PostDraft,
  PostEvents,
  PostSnapshot,
  PublishedNote,
  SocialAccount,
  SocialPlatform,
  UpsertExternalReceiptInput,
} from "../model.ts";
import { articleParts, creditsOf, editionCredits, materialEvent, resolvedMaterialWorkKind } from "../model.ts";
import { type ArticleSource, archivedPublication } from "../publication.ts";
import type { XDraftReceipt, XDraftRequest } from "../x-draft.ts";
import { type InlineTextMark, inlineMarks } from "./article-doc.ts";
import type { ArticlePreviews } from "./content.ts";
import { saveFromZuPost } from "./x-draft-bridge.ts";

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

type CityArticleBlock = Pick<ArticleBlock, "kind" | "text" | "level" | "width" | "cover" | "caption" | "cite" | "slide"> & {
  readonly assetCids?: readonly string[];
  readonly marks?: readonly InlineTextMark[];
};

interface CityManuscript extends CreatorCredits {
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly blocks: readonly CityArticleBlock[];
  readonly assets: readonly CityAssetSummary[];
}

interface CityDraftSummary extends RecapEdition, CreatorCredits {
  readonly entityId?: string;
  readonly owner?: AccountOwner;
  readonly targets?: readonly DraftTarget[];
  readonly editionIds?: readonly string[];
  readonly targetEditions?: readonly TargetEdition[];
  readonly autoFill?: { readonly bot: string; readonly source: string; readonly revision: string; readonly received: number };
  readonly id: string;
  readonly origin?: "archive-deck";
  readonly workKind: BridgeWorkKind;
  readonly format: "article" | "short";
  readonly title: string;
  readonly subtitle?: string;
  readonly lead: string;
  readonly plainText: string;
  readonly eventId?: string;
  readonly fromRefs?: readonly string[];
  readonly mediaCount: number;
  readonly updatedAt: number;
  readonly deckSections?: readonly CityDeckSectionSummary[];
  readonly deckArticles?: Readonly<Record<string, readonly CityDeckSectionSummary[]>>;
  readonly deckManuscripts?: Readonly<Record<string, CityManuscript>>;
  readonly articleLangs?: readonly string[];
  readonly articleRefs?: Readonly<Record<string, string>>;
  readonly articleBlocks?: readonly CityArticleBlock[];
  readonly transcriptSlides?: number;
  readonly docAsset?: CityAssetSummary;
  readonly assetCids?: readonly string[];
  readonly assets?: readonly CityAssetSummary[];
}

interface BuildCityPayloadOptions {
  readonly events?: PostEvents;
  readonly viewerName?: string;
  readonly deckArticles?: ReadonlyMap<string, DeckArticleContent>;
}

export interface ZuPostSchedulableAccount {
  readonly platform: SocialPlatform;
  readonly id: string;
  readonly owner: AccountOwner;
  readonly holder?: string;
  readonly handle?: string;
  readonly name: string;
  readonly entityIds: readonly string[];
}

interface ZuPostScheduleMediaInput {
  readonly cid?: string;
  readonly bytesBase64?: string;
  readonly mime?: string;
  readonly alt?: string;
  readonly origin?: MediaOrigin;
  readonly fromRef?: string;
}

interface ZuPostScheduleSegmentInput {
  readonly text: string;
  readonly media?: readonly ZuPostScheduleMediaInput[];
}

interface ZuPostScheduleInput extends CreatorCredits {
  readonly cityHost?: string;
  readonly cityDid?: string;
  readonly viewerDid?: string;
  readonly runAt: number;
  readonly title?: string;
  readonly eventId?: string;
  readonly fromRefs?: readonly string[];
  readonly channel?: string;
  readonly targets: readonly DraftTarget[];
  readonly segments: readonly ZuPostScheduleSegmentInput[];
}

export interface ZuPostScheduleResult {
  readonly draftId: string;
  readonly runAt: number;
  readonly sentCount: number;
  readonly errors: readonly string[];
}

export interface ZuPostEditorialSuggestion {
  readonly id: string;
  readonly authorLabel: string;
  readonly kind: "replace-text" | "insert-figure";
  readonly summary: string;
  readonly targetText?: string;
  readonly proposedText?: string;
  readonly figureLabel?: string;
  readonly figureCid?: string;
  readonly createdAt: number;
}

interface ZuPostSuggestInput {
  readonly cityHost?: string;
  readonly cityDid?: string;
  readonly viewerDid?: string;
  readonly title?: string;
  readonly plainText: string;
  readonly eventId?: string;
  readonly usedCids?: readonly string[];
  readonly fromRefs?: readonly string[];
}

interface ZuPostBridgeRpc {
  readonly saveXDraft?: (input: XDraftRequest) => Promise<XDraftReceipt>;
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
  readonly scheduleDraft?: (input: ZuPostScheduleInput) => Promise<ZuPostScheduleResult>;
  readonly polishText?: (text: string, mode: "polish" | "continue" | "article") => Promise<string>;
  readonly refreshDrafts?: () => Promise<void>;
}

export function base64ToBytes(encoded: string): Uint8Array {
  const comma = encoded.indexOf(",");
  const clean = (encoded.startsWith("data:") && comma >= 0 ? encoded.slice(comma + 1) : encoded).replace(/\s+/g, "");
  const binary = atob(clean);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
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

function bridgeMediaPath(cid: string, ext: string) {
  const id = encodeURIComponent(cid);
  return ext === "svg" ? `/.well-known/rasl/${id}` : `/.well-known/pol-social/media/${id}.${ext}`;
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

function matchesBridgeScope(obj: Readonly<Record<string, unknown>>, snap: PostSnapshot): boolean {
  if (!snap.me) return false;
  if (obj.viewerDid !== undefined && obj.viewerDid !== snap.me) return false;
  if (obj.cityHost !== undefined && obj.cityHost !== window.location.host) return false;
  if (obj.cityDid !== undefined && (!snap.cityDid || obj.cityDid !== snap.cityDid)) return false;
  return true;
}

function parseCredits(raw: unknown): CreatorCredits | undefined {
  return CreatorCredits.is(raw) ? creditsOf(raw) : undefined;
}

function parseSchedulePayload(
  raw: unknown,
  snap: PostSnapshot,
): { readonly ok: true; readonly data: ZuPostScheduleInput } | { readonly ok: false; readonly error: string } {
  if (!raw || typeof raw !== "object") return { ok: false, error: "Invalid schedule payload." };
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  if (!matchesBridgeScope(obj, snap)) return { ok: false, error: "City session mismatch." };
  const credits = parseCredits(obj);
  if (!credits) return { ok: false, error: "Invalid creator credits." };
  if (typeof obj.runAt !== "number" || !Number.isFinite(obj.runAt) || obj.runAt <= Date.now()) {
    return { ok: false, error: "Choose a time in the future." };
  }
  if (!Array.isArray(obj.targets) || obj.targets.length === 0 || obj.targets.length > 32) {
    return { ok: false, error: "Choose at least one destination." };
  }
  const targets: DraftTarget[] = [];
  for (const rawTarget of obj.targets) {
    if (!rawTarget || typeof rawTarget !== "object") return { ok: false, error: "Invalid schedule target." };
    const tRec: Record<string, unknown> = Object.fromEntries(Object.entries(rawTarget));
    const platform = tRec.platform;
    if (
      platform !== "x" &&
      platform !== "ins" &&
      platform !== "fb" &&
      platform !== "threads" &&
      platform !== "bsky" &&
      platform !== "farcaster"
    ) {
      return { ok: false, error: "Invalid schedule target platform." };
    }
    const owner = tRec.owner;
    if (owner !== "me" && owner !== "city" && owner !== "delegated") {
      return { ok: false, error: "Invalid schedule target owner." };
    }
    if (typeof tRec.account !== "string" || tRec.account.trim() === "") {
      return { ok: false, error: "Invalid schedule target account." };
    }
    if (tRec.holder !== undefined && typeof tRec.holder !== "string") {
      return { ok: false, error: "Invalid schedule target holder." };
    }
    const holder = typeof tRec.holder === "string" && tRec.holder.trim() !== "" ? tRec.holder.trim() : undefined;
    targets.push({
      platform,
      account: tRec.account.trim(),
      owner,
      ...(holder ? { holder } : {}),
    });
  }

  if (!Array.isArray(obj.segments) || obj.segments.length === 0 || obj.segments.length > 25) {
    return { ok: false, error: "Write something first." };
  }
  const segments: ZuPostScheduleSegmentInput[] = [];
  for (const rawSeg of obj.segments) {
    if (!rawSeg || typeof rawSeg !== "object") return { ok: false, error: "Invalid schedule segment." };
    const sRec: Record<string, unknown> = Object.fromEntries(Object.entries(rawSeg));
    if (typeof sRec.text !== "string") return { ok: false, error: "Invalid schedule segment." };
    let media: ZuPostScheduleMediaInput[] | undefined;
    if (sRec.media !== undefined) {
      if (!Array.isArray(sRec.media) || sRec.media.length > 20) {
        return { ok: false, error: "Invalid schedule media list." };
      }
      media = [];
      for (const rawMedia of sRec.media) {
        if (!rawMedia || typeof rawMedia !== "object") return { ok: false, error: "Invalid schedule media item." };
        const mRec: Record<string, unknown> = Object.fromEntries(Object.entries(rawMedia));
        if (mRec.cid !== undefined && typeof mRec.cid !== "string") return { ok: false, error: "Invalid schedule media item." };
        if (mRec.bytesBase64 !== undefined && typeof mRec.bytesBase64 !== "string") {
          return { ok: false, error: "Invalid schedule media item." };
        }
        if (mRec.mime !== undefined && typeof mRec.mime !== "string") return { ok: false, error: "Invalid schedule media item." };
        if (mRec.alt !== undefined && typeof mRec.alt !== "string") return { ok: false, error: "Invalid schedule media item." };
        if (mRec.fromRef !== undefined && typeof mRec.fromRef !== "string") return { ok: false, error: "Invalid schedule media item." };
        const origin = mRec.origin;
        if (origin !== undefined && origin !== "archive" && origin !== "pod" && origin !== "local") {
          return { ok: false, error: "Invalid schedule media origin." };
        }
        const cid = typeof mRec.cid === "string" && mRec.cid.trim() !== "" ? mRec.cid.trim() : undefined;
        const bytesBase64 = typeof mRec.bytesBase64 === "string" && mRec.bytesBase64.trim() !== "" ? mRec.bytesBase64.trim() : undefined;
        if (!cid && !bytesBase64) return { ok: false, error: "Invalid schedule media item." };
        const mime = typeof mRec.mime === "string" && mRec.mime.trim() !== "" ? mRec.mime.trim() : undefined;
        const alt = typeof mRec.alt === "string" && mRec.alt !== "" ? mRec.alt : undefined;
        const fromRef = typeof mRec.fromRef === "string" && mRec.fromRef.trim() !== "" ? mRec.fromRef.trim() : undefined;
        media.push({
          ...(cid ? { cid } : {}),
          ...(bytesBase64 ? { bytesBase64 } : {}),
          ...(mime ? { mime } : {}),
          ...(alt ? { alt } : {}),
          ...(origin ? { origin } : {}),
          ...(fromRef ? { fromRef } : {}),
        });
      }
    }
    segments.push({
      text: sRec.text,
      ...(media && media.length > 0 ? { media } : {}),
    });
  }

  if (!segments.some((s) => s.text.trim().length > 0 || (s.media?.length ?? 0) > 0)) {
    return { ok: false, error: "Write something first." };
  }
  if (obj.title !== undefined && typeof obj.title !== "string") return { ok: false, error: "Invalid schedule payload." };
  if (obj.eventId !== undefined && typeof obj.eventId !== "string") return { ok: false, error: "Invalid schedule payload." };
  if (obj.channel !== undefined && typeof obj.channel !== "string") return { ok: false, error: "Invalid schedule payload." };
  if (obj.fromRefs !== undefined && (!Array.isArray(obj.fromRefs) || obj.fromRefs.some((r) => typeof r !== "string"))) {
    return { ok: false, error: "Invalid schedule payload." };
  }
  const title = typeof obj.title === "string" && obj.title.trim() !== "" ? obj.title.trim() : undefined;
  const eventId = typeof obj.eventId === "string" && obj.eventId.trim() !== "" ? obj.eventId.trim() : undefined;
  const channel = typeof obj.channel === "string" ? obj.channel.trim() : undefined;
  const fromRefs = Array.isArray(obj.fromRefs)
    ? obj.fromRefs.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim())
    : undefined;

  return {
    ok: true,
    data: {
      ...(snap.me ? { viewerDid: snap.me } : {}),
      ...(snap.cityDid ? { cityDid: snap.cityDid } : {}),
      ...(typeof obj.cityHost === "string" ? { cityHost: obj.cityHost } : {}),
      ...credits,
      runAt: Math.round(obj.runAt),
      ...(title ? { title } : {}),
      ...(eventId ? { eventId } : {}),
      ...(fromRefs && fromRefs.length > 0 ? { fromRefs } : {}),
      ...(channel !== undefined ? { channel } : {}),
      targets,
      segments,
    },
  };
}

function parseSuggestPayload(raw: unknown, snap: PostSnapshot): ZuPostSuggestInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  if (!matchesBridgeScope(obj, snap)) return null;
  if (typeof obj.plainText !== "string") return null;
  if (obj.title !== undefined && typeof obj.title !== "string") return null;
  if (obj.eventId !== undefined && typeof obj.eventId !== "string") return null;
  if (obj.usedCids !== undefined && (!Array.isArray(obj.usedCids) || obj.usedCids.some((c) => typeof c !== "string"))) return null;
  if (obj.fromRefs !== undefined && (!Array.isArray(obj.fromRefs) || obj.fromRefs.some((r) => typeof r !== "string"))) return null;
  const title = typeof obj.title === "string" && obj.title.trim() !== "" ? obj.title.trim() : undefined;
  const eventId = typeof obj.eventId === "string" && obj.eventId.trim() !== "" ? obj.eventId.trim() : undefined;
  const usedCids = Array.isArray(obj.usedCids)
    ? obj.usedCids.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim())
    : undefined;
  const fromRefs = Array.isArray(obj.fromRefs)
    ? obj.fromRefs.filter((v): v is string => typeof v === "string" && v.trim() !== "").map((v) => v.trim())
    : undefined;
  return {
    ...(snap.me ? { viewerDid: snap.me } : {}),
    ...(snap.cityDid ? { cityDid: snap.cityDid } : {}),
    ...(typeof obj.cityHost === "string" ? { cityHost: obj.cityHost } : {}),
    ...(title ? { title } : {}),
    plainText: obj.plainText,
    ...(eventId ? { eventId } : {}),
    ...(usedCids ? { usedCids } : {}),
    ...(fromRefs ? { fromRefs } : {}),
  };
}

async function buildEditorialSuggestions(
  input: ZuPostSuggestInput,
  snap: PostSnapshot,
  rpc: ZuPostBridgeRpc,
): Promise<readonly ZuPostEditorialSuggestion[]> {
  const paragraphs = input.plainText
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const suggestions: ZuPostEditorialSuggestion[] = [];
  const createdAt = Date.now();

  if (input.eventId) {
    const usedSet = new Set(input.usedCids ?? []);
    let figIdx = 0;
    for (const item of snap.archiveMaterials ?? []) {
      if (figIdx >= 2 || suggestions.length >= 4) break;
      if (item.kind !== "image" || materialEvent(item) !== input.eventId) continue;
      const cid = (item.cid ?? item.fileCid ?? "").trim();
      if (!cid || usedSet.has(cid)) continue;
      usedSet.add(cid);
      const anchor = paragraphs.length > 0 ? paragraphs[Math.min(figIdx, Math.max(0, paragraphs.length - 1))] : undefined;
      const figureLabel = item.title.trim() || "Event photo";
      suggestions.push({
        id: `figure-${figIdx + 1}-${cid}`,
        authorLabel: "Archive",
        kind: "insert-figure",
        summary: `Add Archive photo: ${figureLabel}`,
        ...(anchor ? { targetText: anchor } : {}),
        figureLabel,
        figureCid: cid,
        createdAt,
      });
      figIdx += 1;
    }
  }

  if (snap.aiAvailable && rpc.polishText) {
    const candidates = paragraphs.filter((p) => p.length >= 48).slice(0, 2);
    for (let idx = 0; idx < candidates.length && suggestions.length < 4; idx++) {
      const para = candidates[idx];
      if (!para) continue;
      try {
        const rawPolished = await rpc.polishText(para, "article");
        const proposedText = rawPolished.trim();
        if (proposedText && proposedText !== para) {
          suggestions.push({
            id: `prose-${idx + 1}-${createdAt}`,
            authorLabel: "Suggested edit",
            kind: "replace-text",
            summary: "Tighten paragraph for publication",
            targetText: para,
            proposedText,
            createdAt,
          });
        }
      } catch {}
    }
  }

  return suggestions.slice(0, 4);
}

function parseUpsertPayload(raw: unknown, snap: PostSnapshot): UpsertExternalReceiptInput | null {
  if (!raw || typeof raw !== "object") return null;
  const obj: Record<string, unknown> = Object.fromEntries(Object.entries(raw));
  const credits = parseCredits(obj);
  if (typeof obj.platform !== "string" || typeof obj.url !== "string" || !credits) return null;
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
        .slice(0, 80)
    : undefined;
  const event = typeof obj.event === "string" ? obj.event : typeof obj.eventId === "string" ? obj.eventId : undefined;
  const refs = obj.from ?? obj.fromRefs;
  const from = Array.isArray(refs) ? refs.filter((v): v is string => typeof v === "string") : undefined;
  const archiveDraft = typeof obj.archiveDraft === "boolean" ? obj.archiveDraft : undefined;
  const input: UpsertExternalReceiptInput = {
    ...credits,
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

function bridgeMaterialWorkKind(item: MaterialItem): BridgeWorkKind | undefined {
  const wk = resolvedMaterialWorkKind(item);
  if (wk === "replay" || wk === "recap" || wk === "article" || wk === "transcript" || wk === "text") {
    return wk;
  }
  return undefined;
}

function mapMaterialForZuPost(
  item: MaterialItem,
  pool: "archive" | "private",
  deckByRef?: ReadonlyMap<string, MaterialItem>,
): Readonly<Record<string, unknown>> {
  const cid = item.cid ?? item.fileCid;
  const mime = item.deck?.files.find((f) => f.cid === cid)?.type || item.mime || item.fileMime || "image/jpeg";
  const ext = mimeExtension(mime);
  const thumbCid = item.posterCid ?? (mime.startsWith("image/") ? cid : undefined);
  const thumbMime = item.posterMime ?? (mime.startsWith("image/") ? mime : undefined);
  const parentDeck = item.article?.deckRef ? deckByRef?.get(item.article.deckRef) : undefined;
  const deckDocFile =
    item.deck?.files.find((f) => f.cid && isDeckDocument(f.type)) ??
    (item.article?.slides?.cid && isDeckDocument(item.article.slides.type) ? item.article.slides : undefined) ??
    parentDeck?.deck?.files.find((f) => f.cid && isDeckDocument(f.type));
  const docCid = deckDocFile?.cid ?? (item.deck && isDeckDocument(item.fileMime) ? item.fileCid : undefined);
  const docMime = deckDocFile?.type ?? item.fileMime;
  const normalizedCredits = creditsOf(item);
  const authorName = normalizedCredits.creator?.flatMap((p) => (p.name ? [p.name] : [])).join(", ");
  const docExt = mimeExtension(docMime);
  const docName = deckDocFile?.name || `${item.title || "slides"}.${docExt}`;
  const workKind = bridgeMaterialWorkKind(item);
  const deckPages = item.deck?.pages ?? (item.article && item.article.pages > 0 ? item.article.pages : undefined);
  return {
    id: item.id,
    ref: item.ref,
    pool,
    kind: item.deck ? "deck" : item.kind,
    ...(workKind ? { workKind } : {}),
    title: item.title,
    at: item.at,
    ...normalizedCredits,
    ...(authorName ? { authorName } : {}),
    ...(materialEvent(item) ? { eventId: materialEvent(item) } : {}),
    ...(item.eventTitle ? { eventTitle: item.eventTitle } : {}),
    ...(item.channelRef ? { collectionId: item.channelRef } : {}),
    ...(item.channelTitle ? { collectionTitle: item.channelTitle } : {}),
    ...(deckPages !== undefined ? { deckPages } : {}),
    ...(item.inlineQuotes && item.inlineQuotes.length > 0 ? { inlineQuotes: item.inlineQuotes } : {}),
    ...(item.excerpt ? { excerpt: item.excerpt } : {}),
    ...(thumbCid ? { thumbCid, thumbMime: thumbMime ?? "image/jpeg" } : {}),
    ...(cid && (!item.deck || mime.startsWith("image/")) && mime !== "application/json"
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
            source: { kind: "url", url: bridgeMediaPath(cid, ext) },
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
            source: { kind: "url", url: bridgeMediaPath(docCid, docExt) },
          },
        }
      : {}),
  };
}

export function mapDraftForZuPost(draft: PostDraft, drafts?: ReadonlyMap<string, PostDraft>): CityDraftSummary {
  const mapped = mapArticleSource(draft, recapEdition(draft, drafts));
  const choices = drafts && draft.format === "article" ? editionCandidates(draft, drafts.values()) : [];
  return choices.length > 1 ? { ...mapped, editionIds: choices.map((d) => d.id) } : mapped;
}

function mapArticleSource(draft: ArticleSource, recap: RecapEdition): CityDraftSummary {
  const isRecap = isRecapDraft({ id: draft.id, workKind: draft.workKind, format: draft.format, from: draft.from });
  const effectiveFormat: "article" | "short" = draft.format === "article" || isRecap ? "article" : "short";
  const segments = isRecap || recap.edition || recap.lang ? [] : draft.segments;
  const { body, ordered } = articleParts(draft.blocks);
  const segText = segments
    .map((s) => s.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const blockText = body
    .map((b) => (b.text ?? "").trim())
    .filter(Boolean)
    .join("\n\n");
  const plainText = effectiveFormat === "article" ? blockText || segText : segText || blockText;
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
      source: { kind: "url", url: bridgeMediaPath(cid, ext) },
    });
  };
  const articleBlocks = ordered.map((block): CityArticleBlock => {
    const { kind, text, level, caption, cite, slide, width } = block;
    const marks = inlineMarks(block);
    const media = [...(block.media ? [block.media] : []), ...(block.gallery ?? [])];
    for (const image of media) pushMedia(image, caption || title);
    const cids = [...new Set(media.map((m) => m.cid).filter(Boolean))];
    return {
      kind,
      ...(marks ? { marks } : {}),
      ...(kind === "image" && block.cover !== undefined ? { cover: block.cover } : {}),
      ...(text !== undefined ? { text } : {}),
      ...(level !== undefined ? { level } : {}),
      ...(caption ? { caption } : {}),
      ...(cite ? { cite } : {}),
      ...(slide !== undefined ? { slide } : {}),
      ...(width ? { width } : {}),
      ...(cids.length > 0 ? { assetCids: cids } : {}),
    };
  });
  for (const s of segments) {
    for (const m of s.media) pushMedia(m, title);
  }
  const assetCids = assets.map((a) => a.cid);
  const explicitWorkKind = draft.workKind && draft.workKind !== "replay" ? draft.workKind : undefined;
  const workKind: BridgeWorkKind =
    explicitWorkKind ??
    (recap.edition === "manuscript" && !draft.transcriptSlides
      ? "transcript"
      : isRecap || recap.edition
        ? "recap"
        : effectiveFormat === "article"
          ? "article"
          : "text");
  return {
    id: draft.id,
    ...creditsOf(draft),
    ...recap,
    ...(draft.lang ? { lang: draft.lang } : {}),
    ...(recap.edition === "manuscript" && draft.transcriptSlides ? { transcriptSlides: draft.transcriptSlides } : {}),
    workKind,
    format: effectiveFormat,
    title,
    ...(draft.subtitle ? { subtitle: draft.subtitle } : {}),
    lead: draft.lead ?? "",
    plainText,
    ...(draft.event ? { eventId: draft.event } : {}),
    ...(draft.from && draft.from.length > 0 ? { fromRefs: draft.from } : {}),
    mediaCount: assetCids.length,
    updatedAt: draft.updatedAt,
    ...(effectiveFormat === "article" && articleBlocks?.length ? { articleBlocks } : {}),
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

export interface ZuPostExtensionChannel {
  readonly id: string;
  readonly channel: string;
  readonly handle: string;
  readonly label?: string;
  readonly entityScope?: string;
  readonly subtarget?: string;
  readonly source?: "browser" | "city";
}

interface ZuPostExtensionTargetRunState {
  readonly id: string;
  readonly channel: string;
  readonly handle?: string;
  readonly state: string;
  readonly draftUrl?: string;
  readonly publishedUrl?: string;
  readonly error?: string;
}

export interface ZuPostExtensionRunSummary {
  readonly runId: string;
  readonly draftId?: string;
  readonly title: string;
  readonly noteKey?: string;
  readonly at?: number;
  readonly targets: readonly ZuPostExtensionTargetRunState[];
}

export interface ZuPostExtensionLiveState {
  readonly version?: string;
  readonly workspaceMode?: boolean;
  readonly channels: readonly ZuPostExtensionChannel[];
  readonly runs: readonly ZuPostExtensionRunSummary[];
}

const EMPTY_EXTENSION_STATE: ZuPostExtensionLiveState = {
  channels: [],
  runs: [],
};

let latestExtensionState: ZuPostExtensionLiveState = EMPTY_EXTENSION_STATE;
let cachedExtensionSnapshot: ZuPostExtensionLiveState = EMPTY_EXTENSION_STATE;
let cachedWorkspaceMode = false;
const extensionStateListeners = new Set<() => void>();

function readWorkspaceMode(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset?.zupostWorkspace === "post";
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return Object.fromEntries(Object.entries(value));
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : undefined;
}

export function parseZuPostExtensionState(raw: unknown): ZuPostExtensionLiveState | undefined {
  const root = asRecord(raw);
  if (!root) return undefined;
  const body = asRecord(root.payload) ?? root;
  const version = nonEmptyString(body.version);
  const workspaceMode = typeof body.workspaceMode === "boolean" ? body.workspaceMode : undefined;
  const channels: ZuPostExtensionChannel[] = [];
  if (Array.isArray(body.channels)) {
    for (const item of body.channels) {
      const rec = asRecord(item);
      if (!rec) continue;
      const id = nonEmptyString(rec.id);
      const channel = nonEmptyString(rec.channel);
      const handle = nonEmptyString(rec.handle);
      if (!id || !channel || !handle) continue;
      const label = nonEmptyString(rec.label);
      const entityScope = nonEmptyString(rec.entityScope);
      const subtarget = nonEmptyString(rec.subtarget);
      const source = rec.source === "browser" || rec.source === "city" ? rec.source : undefined;
      channels.push({
        id,
        channel,
        handle,
        ...(label ? { label } : {}),
        ...(entityScope ? { entityScope } : {}),
        ...(subtarget ? { subtarget } : {}),
        ...(source ? { source } : {}),
      });
    }
  }
  const runs: ZuPostExtensionRunSummary[] = [];
  if (Array.isArray(body.runs)) {
    for (const item of body.runs) {
      const rec = asRecord(item);
      if (!rec) continue;
      const runId = nonEmptyString(rec.runId);
      if (!runId) continue;
      const draftId = nonEmptyString(rec.draftId);
      const noteKey = nonEmptyString(rec.noteKey);
      const title = typeof rec.title === "string" ? rec.title : "";
      const rawAt = rec.updatedAt ?? rec.createdAt ?? rec.at;
      const at = typeof rawAt === "number" && Number.isFinite(rawAt) && rawAt > 0 ? rawAt : undefined;
      const targets: ZuPostExtensionTargetRunState[] = [];
      if (Array.isArray(rec.targets)) {
        for (const rawTarget of rec.targets) {
          const tRec = asRecord(rawTarget);
          if (!tRec) continue;
          const id = nonEmptyString(tRec.id);
          const channel = nonEmptyString(tRec.channel);
          const state = nonEmptyString(tRec.state);
          if (!id || !channel || !state) continue;
          const handle = nonEmptyString(tRec.handle);
          const draftUrl = nonEmptyString(tRec.draftUrl);
          const publishedUrl = nonEmptyString(tRec.publishedUrl);
          const error = nonEmptyString(tRec.error);
          targets.push({
            id,
            channel,
            state,
            ...(handle ? { handle } : {}),
            ...(draftUrl ? { draftUrl } : {}),
            ...(publishedUrl ? { publishedUrl } : {}),
            ...(error ? { error } : {}),
          });
        }
      }
      runs.push({
        runId,
        title,
        targets,
        ...(draftId ? { draftId } : {}),
        ...(noteKey ? { noteKey } : {}),
        ...(at !== undefined ? { at } : {}),
      });
    }
  }
  return {
    ...(version ? { version } : {}),
    ...(workspaceMode !== undefined ? { workspaceMode } : {}),
    channels,
    runs,
  };
}

function readExtensionStateSnapshot(): ZuPostExtensionLiveState {
  const workspaceMode = Boolean(latestExtensionState.workspaceMode) || readWorkspaceMode();
  if (workspaceMode !== cachedWorkspaceMode) {
    cachedWorkspaceMode = workspaceMode;
    cachedExtensionSnapshot = {
      ...latestExtensionState,
      ...(workspaceMode ? { workspaceMode: true } : latestExtensionState.workspaceMode === false ? { workspaceMode: false } : {}),
    };
  }
  return cachedExtensionSnapshot;
}

function applyExtensionState(raw: unknown): void {
  const parsed = parseZuPostExtensionState(raw);
  if (!parsed) return;
  latestExtensionState = parsed;
  const workspaceMode = Boolean(parsed.workspaceMode) || readWorkspaceMode();
  cachedWorkspaceMode = workspaceMode;
  cachedExtensionSnapshot = {
    ...parsed,
    ...(workspaceMode ? { workspaceMode: true } : parsed.workspaceMode === false ? { workspaceMode: false } : {}),
  };
  for (const listener of extensionStateListeners) listener();
}

function requestZuPostExtensionState(): boolean {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return false;
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_REQUEST_EXTENSION_STATE",
    },
    window.location.origin,
  );
  return true;
}

export function useZuPostExtensionState(): ZuPostExtensionLiveState {
  const [state, setState] = useState<ZuPostExtensionLiveState>(() => readExtensionStateSnapshot());

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return undefined;
    const sync = (): void => setState(readExtensionStateSnapshot());
    sync();
    extensionStateListeners.add(sync);
    const onMessage = (event: MessageEvent): void => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const msg = event.data;
      if (!msg || typeof msg !== "object" || msg.channel !== BRIDGE_CHANNEL || msg.direction !== "from-extension") return;
      if (msg.type === "ZUPOST_EXTENSION_STATE") applyExtensionState(msg);
    };
    const pullIfWorkspace = (): void => {
      sync();
      if (readWorkspaceMode() || hasZuPostExtension()) requestZuPostExtensionState();
    };
    window.addEventListener("message", onMessage);
    window.addEventListener("zupost:ready", pullIfWorkspace);
    const root = document.documentElement;
    const observer = typeof MutationObserver !== "undefined" && root ? new MutationObserver(pullIfWorkspace) : undefined;
    observer?.observe(root, { attributes: true, attributeFilter: ["data-zupost-workspace"] });
    pullIfWorkspace();
    return () => {
      extensionStateListeners.delete(sync);
      window.removeEventListener("message", onMessage);
      window.removeEventListener("zupost:ready", pullIfWorkspace);
      observer?.disconnect();
    };
  }, []);

  return state;
}

export function useZuPostConnection(
  installed: boolean,
  extensionState: ZuPostExtensionLiveState,
): {
  readonly connected: boolean;
  readonly status: "connected" | "checking" | "connecting" | "not_installed" | "not_connected";
  readonly recheck: () => void;
} {
  const [stale, setStale] = useState(true);
  useEffect(() => {
    const received = (): void => setStale(false);
    extensionStateListeners.add(received);
    return () => {
      extensionStateListeners.delete(received);
    };
  }, []);
  const connected =
    installed &&
    !stale &&
    (extensionState.workspaceMode === true ||
      (extensionState.workspaceMode !== false && (Boolean(extensionState.version) || extensionState.channels.length > 0)));
  const [phase, setPhase] = useState<"idle" | "checking" | "connecting">(() => (installed ? "connecting" : "checking"));
  const timerRef = useRef<number | undefined>(undefined);
  const recheck = useCallback((): void => {
    if (typeof window === "undefined") return;
    setStale(true);
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    const isInstalled = installed || hasZuPostExtension();
    setPhase(isInstalled ? "connecting" : "checking");
    requestZuPostExtensionState();
    timerRef.current = window.setTimeout(
      () => {
        timerRef.current = undefined;
        setPhase("idle");
      },
      isInstalled ? 1500 : 500,
    );
  }, [installed]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return undefined;
    if (connected) {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
      setPhase("idle");
      return undefined;
    }
    if (timerRef.current === undefined) recheck();
    const onVisibility = (): void => {
      if (document.visibilityState === "visible") recheck();
    };
    window.addEventListener("focus", recheck);
    window.addEventListener("zupost:ready", recheck);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      if (timerRef.current !== undefined) {
        window.clearTimeout(timerRef.current);
        timerRef.current = undefined;
      }
      window.removeEventListener("focus", recheck);
      window.removeEventListener("zupost:ready", recheck);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [connected, recheck]);

  const status = connected
    ? "connected"
    : installed
      ? phase === "connecting"
        ? "connecting"
        : "not_connected"
      : phase === "checking"
        ? "checking"
        : "not_installed";

  return { connected, status, recheck };
}

export function hasZuPostEditions(): boolean {
  return typeof document !== "undefined" && document.documentElement?.dataset.zupostEditions === "1";
}

interface ZuPostOpenChannelsPayload {
  readonly channel: string;
}

interface ZuPostOpenChannelsMessage {
  readonly channel: typeof BRIDGE_CHANNEL;
  readonly direction: "from-city";
  readonly type: "ZUPOST_OPEN_SIDEPANEL";
  readonly openChannels: true;
  readonly reqId?: string;
  readonly payload?: ZuPostOpenChannelsPayload;
}

export function openZuPostSidePanel(opts?: { readonly draftId?: string; readonly eventId?: string }): boolean {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return false;
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_OPEN_SIDEPANEL",
      ...(opts?.draftId ? { draftId: opts.draftId } : {}),
      ...(opts?.eventId ? { eventId: opts.eventId } : {}),
    },
    window.location.origin,
  );
  return true;
}

export function requestChannelForm(target: string, complete: (ready: boolean) => void): () => void {
  const reqId = crypto.randomUUID();
  const cleanup = (): void => {
    window.removeEventListener("message", receive);
    window.clearTimeout(timer);
  };
  const finish = (ready: boolean): void => {
    cleanup();
    complete(ready);
  };
  const receive = (event: MessageEvent): void => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const msg = asRecord(event.data);
    if (
      msg?.channel !== BRIDGE_CHANNEL ||
      msg.direction !== "from-extension" ||
      msg.type !== "ZUPOST_CHANNELS_RESULT" ||
      msg.reqId !== reqId ||
      msg.target !== target
    )
      return;
    if (msg.status === "ready" || msg.status === "failed") finish(msg.status === "ready");
  };
  const timer = window.setTimeout(() => finish(false), 3000);
  window.addEventListener("message", receive);
  if (!openZuPostChannels(target, reqId)) finish(false);
  return cleanup;
}

export function openZuPostChannels(channel?: string, reqId?: string): boolean {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return false;
  const cleanChannel = channel?.trim();
  const message: ZuPostOpenChannelsMessage = {
    channel: BRIDGE_CHANNEL,
    direction: "from-city",
    type: "ZUPOST_OPEN_SIDEPANEL",
    openChannels: true,
    ...(reqId ? { reqId } : {}),
    ...(cleanChannel ? { payload: { channel: cleanChannel } } : {}),
  };
  window.postMessage(message, window.location.origin);
  return true;
}

export function queueDraftsInZuPost(
  drafts: readonly PostDraft[],
  allDrafts: readonly PostDraft[] = [],
  extra?: { readonly autoQueue?: boolean; readonly eventId?: string },
): boolean {
  if (typeof window === "undefined" || typeof window.postMessage !== "function" || drafts.length === 0) return false;
  const byId = availableDrafts([...allDrafts, ...drafts]);
  const mapped = drafts.map((draft) => mapDraftForZuPost(draft, byId));
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_QUEUE_BATCH",
      draftIds: mapped.map((d) => d.id),
      drafts: mapped,
      autoQueue: extra?.autoQueue ?? true,
      ...(extra?.eventId ? { eventId: extra.eventId } : {}),
    },
    window.location.origin,
  );
  return true;
}

function wireTargets(targets: readonly DraftTarget[]) {
  return targets.map(({ platform, owner, account, holder }) => ({ platform, owner, account, ...(holder ? { holder } : {}) }));
}

export function openDraftInZuPost(
  draft: PostDraft,
  drafts: readonly PostDraft[] = [],
  targets: readonly TargetEdition[] = [],
  identity?: Pick<EditionPlan, "entityId" | "owner">,
): boolean {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return false;
  const byId = availableDrafts([...drafts, draft]);
  const source = mapDraftForZuPost(draft, byId);
  if ((draft.targets.length > 1 || targets.length > 1 || source.editionIds?.length) && !hasZuPostEditions()) return false;
  if (targets.length && (!identity?.entityId || !identity.owner || targets.some((t) => t.owner !== identity.owner))) return false;
  const subject = identity?.entityId && identity.owner ? { entityId: identity.entityId, owner: identity.owner } : {};
  const mapped = targets.length
    ? {
        ...source,
        ...subject,
        targets: wireTargets(targets),
        editionIds: source.editionIds ?? [draft.id],
        targetEditions: targets,
      }
    : source;
  const peers = (mapped.editionIds ?? (mapped.pairedDraftId ? [mapped.pairedDraftId] : [])).flatMap((id) => {
    const peer = id === draft.id ? undefined : byId.get(id);
    return peer ? [{ ...mapDraftForZuPost(peer, byId), ...subject }] : [];
  });
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_OPEN_STUDIO",
      draftId: draft.id,
      ...(draft.event ? { eventId: draft.event } : {}),
      draft: mapped,
      ...(peers.length || targets.length ? { drafts: [mapped, ...peers] } : {}),
    },
    window.location.origin,
  );
  return true;
}

function mapPostedForZuPost(note: PublishedNote): Readonly<Record<string, unknown>> {
  const combined = note.segments.join("\n\n").trim();
  const title = combined.split("\n")[0]?.slice(0, 90) || "Published Post";
  return {
    key: note.key,
    ...creditsOf(note),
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
    ...(mime.startsWith("image/") && name.trim() ? { alt: name } : {}),
    origin: "archive",
    fromRef,
    source: { kind: "url", url: bridgeMediaPath(cid, ext) },
  };
}

function buildSlideImagesMap(
  item: MaterialItem,
  deckFiles: readonly DeckSlideFile[],
  fromRef: string,
  allMaterials?: readonly MaterialItem[],
): ReadonlyMap<number, CityAssetSummary> {
  const out = new Map<number, CityAssetSummary>();
  deckFiles.forEach((f, idx) => {
    if (f.cid && f.type.startsWith("image/")) {
      out.set(idx + 1, buildArchiveAssetSummary(f.cid, f.type, f.name || `${item.title || "slide"}-${idx + 1}`, f.size ?? 0, fromRef));
    }
  });
  const pubFigures = [...(item.publication?.figures ?? []), ...(item.article?.legacyPublication?.figures ?? [])];
  for (const fig of pubFigures) {
    if (fig.slide > 0 && fig.cid && fig.type.startsWith("image/") && !out.has(fig.slide)) {
      out.set(fig.slide, buildArchiveAssetSummary(fig.cid, fig.type, `${item.title || "slide"}-${fig.slide}`, fig.size ?? 0, fromRef));
    }
  }
  if (allMaterials && allMaterials.length > 0) {
    const linkedRefs = new Set<string>([
      ...(item.from ?? []),
      ...(item.article?.from ?? []),
      ...(item.article?.deckRef ? [item.article.deckRef] : []),
    ]);
    for (const m of allMaterials) {
      if (item.source === "archive" && m.source !== "archive") continue;
      if (m.kind !== "image" || m.manuscriptPhotoId) continue;
      const isLinked =
        linkedRefs.has(m.ref) ||
        (m.from?.some((r) => r === item.ref || (item.article?.deckRef !== undefined && r === item.article.deckRef)) ?? false);
      if (!isLinked) continue;
      const cid = m.cid ?? m.fileCid;
      const mime = m.mime ?? m.fileMime ?? "image/jpeg";
      if (!cid || !mime.toLowerCase().startsWith("image/")) continue;
      const pageMatch = /(?:^|\b|[-_ ])(?:slide|page|p)[-_ ]?0*(\d+)(?:\b|$)/i.exec(`${m.title} ${m.ref}`);
      const page = pageMatch?.[1] ? Number.parseInt(pageMatch[1], 10) : 0;
      if (page > 0 && !out.has(page)) {
        const asset = buildArchiveAssetSummary(cid, mime, m.title || `${item.title || "slide"}-${page}`, m.size ?? 0, m.ref);
        out.set(page, m.source === "private" ? { ...asset, origin: "pod" } : asset);
      }
    }
  }
  return out;
}

export function pickArticleEntry<T extends { readonly lang: string }>(entries: readonly T[], preferredLang?: string): T | undefined {
  if (entries.length === 0) return undefined;
  const matchLang = (raw: string | undefined): T | undefined => {
    const want = raw?.trim() ?? "";
    if (!want || want === "x-pseudo") return undefined;
    const lower = want.toLowerCase();
    const base = lower.split("-")[0];
    return (
      entries.find((a) => a.lang.trim().toLowerCase() === lower) ??
      entries.find((a) => {
        const entryLang = a.lang.trim().toLowerCase();
        return entryLang !== "" && entryLang.split("-")[0] === base;
      })
    );
  };
  const activeUiLang = lang();
  return (
    matchLang(preferredLang) ??
    matchLang(activeUiLang === "x-pseudo" ? "en" : activeUiLang) ??
    entries.find((a) => a.lang.trim() === "") ??
    entries[0]
  );
}

function mapManuscript(
  item: MaterialItem,
  article: NonNullable<DeckArticleContent["manuscript"]>,
  photos: ReadonlyMap<string, CityAssetSummary> | undefined,
  slideImages?: ReadonlyMap<number, CityAssetSummary>,
): CityManuscript {
  const assets = new Map<string, CityAssetSummary>();
  const blocks: CityArticleBlock[] = [];
  const approved = new Map(photos);
  for (const photo of item.article?.photos ?? []) {
    if (!photo.type.startsWith("image/")) continue;
    const asset = buildArchiveAssetSummary(photo.cid, photo.type, photo.name || item.title, photo.size, photo.ref ?? item.ref);
    for (const key of [photo.key, photo.cid, photo.ref]) if (key) approved.set(key, asset);
  }
  const photoCids = new Map([...approved].map(([key, photo]) => [key, photo.cid]));
  const slideCids = new Map([...(slideImages ?? [])].map(([key, slide]) => [key, slide.cid]));
  const articleCover = item.article?.cover?.cid && item.article.cover.type.startsWith("image/") ? item.article.cover : undefined;
  const coverCid = articleCover?.cid ?? item.posterCid;
  const itemFrom = item.from ?? item.article?.from;
  const photoHit = coverCid ? approved.get(coverCid) : undefined;
  const authorizedPhoto =
    photoHit && (articleCover !== undefined || !itemFrom || (photoHit.fromRef !== undefined && itemFrom.includes(photoHit.fromRef)))
      ? photoHit
      : undefined;
  const cover =
    authorizedPhoto ??
    (articleCover
      ? buildArchiveAssetSummary(articleCover.cid, articleCover.type, item.title || "cover", articleCover.size, item.ref)
      : undefined);
  if (cover) {
    assets.set(cover.cid, cover);
    blocks.push({ kind: "image", cover: true, assetCids: [cover.cid] });
  }
  for (const section of article.sections) {
    if (section.title) blocks.push({ kind: "heading", level: 2, text: section.title });
    let step = 0;
    for (const p of section.paragraphs) {
      if (p.kind !== "step") step = 0;
      if (p.kind === "figure") {
        const cleanCaption = p.text.trim();
        const alt = p.alt?.trim() || cleanCaption;
        const cid = publishedImageCid(p, photoCids, slideCids);
        const named = p.photo ? approved.get(p.photo) : undefined;
        const matched = cid ? (approved.get(cid) ?? (named?.cid === cid ? named : undefined)) : undefined;
        if (p.slide) {
          const stored = slideImages?.get(p.slide);
          const slideAsset = matched ?? (stored?.cid === cid ? stored : undefined);
          if (slideAsset && !assets.has(slideAsset.cid)) assets.set(slideAsset.cid, alt ? { ...slideAsset, alt } : slideAsset);
          blocks.push({
            kind: "image",
            slide: p.slide,
            ...(slideAsset ? { assetCids: [slideAsset.cid] } : {}),
            ...(cleanCaption ? { caption: cleanCaption } : {}),
          });
        } else {
          const photo = matched;
          if (photo && !assets.has(photo.cid)) assets.set(photo.cid, alt ? { ...photo, alt } : photo);
          blocks.push({
            kind: "image",
            assetCids: photo ? [photo.cid] : [],
            ...(cleanCaption ? { caption: cleanCaption } : {}),
          });
        }
        continue;
      }
      const prefix = p.kind === "step" ? `${++step}. ` : p.kind === "point" ? "• " : "";
      const text = prefix + p.text;
      const boldMarks: InlineTextMark[] =
        p.marks?.map(([start, end]): InlineTextMark => [start + prefix.length, end + prefix.length]) ?? [];
      const marks: InlineTextMark[] = p.kind === "note" && text.length > 0 ? [[0, text.length, "italic"], ...boldMarks] : boldMarks;
      blocks.push({
        kind: p.kind === "quote" ? "quote" : p.kind === "sub" ? "heading" : "paragraph",
        ...(p.kind === "sub" ? { level: 3 } : {}),
        ...(p.cite ? { cite: p.cite } : {}),
        ...(marks.length > 0 ? { marks } : {}),
        text,
      });
    }
  }
  return {
    title: article.title ?? item.title,
    ...(article.subtitle ? { subtitle: article.subtitle } : {}),
    lead: article.lead ?? "",
    blocks,
    assets: [...assets.values()],
  };
}

function collectArchiveDraftSummaries(snap: PostSnapshot, deckArticles?: ReadonlyMap<string, DeckArticleContent>): CityDraftSummary[] {
  const materials = snap.archiveMaterials ?? [];
  const allMaterials = [...materials, ...(snap.privateMaterials ?? [])];
  const imageAssetsByEvent = new Map<string, CityAssetSummary[]>();
  const manuscriptPhotos = new Map<string, Map<string, CityAssetSummary>>();
  const notesPerEvent = new Map<string, number>();
  const splitRecapIds = new Set(materials.filter((m) => m.article !== undefined).map((m) => m.id));
  const deckByRef = new Map(materials.filter((m) => m.deck !== undefined).map((m) => [m.ref, m]));
  const docFileByRef = new Map(
    materials.flatMap((m) =>
      m.kind === "file" && !m.deck && m.fileCid && m.fileMime && isDeckDocument(m.fileMime)
        ? [[m.ref, { cid: m.fileCid, type: m.fileMime, size: m.size ?? 0, name: m.title }] as const]
        : [],
    ),
  );

  for (const m of materials) {
    const event = materialEvent(m);
    if (m.kind === "text" && !m.article && event) notesPerEvent.set(event, (notesPerEvent.get(event) ?? 0) + 1);
    if (m.kind !== "image" || !event) continue;
    const cid = m.cid ?? m.fileCid;
    if (!cid) continue;
    const list = imageAssetsByEvent.get(event) ?? [];
    const asset = buildArchiveAssetSummary(cid, m.mime ?? m.fileMime ?? "image/jpeg", m.title || "photo", m.size ?? 0, m.ref);
    if (!list.some((a) => a.cid === cid)) list.push(asset);
    if (m.source === "archive" && m.manuscriptPhotoId && asset.mime.startsWith("image/")) {
      const photos = manuscriptPhotos.get(event) ?? new Map<string, CityAssetSummary>();
      photos.set(m.manuscriptPhotoId, asset);
      photos.set(m.ref, asset);
      photos.set(recapBlockId(m.ref), asset);
      photos.set(cid, asset);
      manuscriptPhotos.set(event, photos);
    }
    imageAssetsByEvent.set(event, list);
  }

  const raw: CityDraftSummary[] = [];

  const pushStructuredWorkDraft = (
    item: MaterialItem,
    draftId: string,
    workKind: BridgeWorkKind,
    deckFiles: readonly DeckSlideFile[],
    articleEntries: readonly DeckArticleRef[],
  ): void => {
    const eventId = materialEvent(item);
    const slideFromRef = item.article?.deckRef ?? draftId;
    const slideImages = buildSlideImagesMap(item, deckFiles, slideFromRef, allMaterials);
    const linkedDocFile =
      deckFiles.find((f) => f.cid && isDeckDocument(f.type)) ??
      (item.article?.slides?.cid && isDeckDocument(item.article.slides.type) ? item.article.slides : undefined) ??
      [...(item.from ?? []), ...(item.article?.from ?? [])].map((r) => docFileByRef.get(r)).find((f) => f !== undefined);
    const docAsset =
      linkedDocFile?.cid && linkedDocFile.type
        ? buildArchiveAssetSummary(
            linkedDocFile.cid,
            linkedDocFile.type,
            linkedDocFile.name || item.title || "slides",
            linkedDocFile.size ?? 0,
            slideFromRef,
          )
        : undefined;
    const baseAssets = [...slideImages.values()];
    const assetMap = new Map<string, CityAssetSummary>(baseAssets.map((a) => [a.cid, a]));
    const mapArticleSections = (content: DeckArticleContent): readonly CityDeckSectionSummary[] =>
      content.sections.map((s) => {
        const paragraphs = s.paragraphs.map((p) => p.text);
        const slideAsset = s.slide > 0 ? slideImages.get(s.slide) : undefined;
        return {
          slide: s.slide,
          t: s.t,
          timeMs: s.t,
          text: paragraphs.join("\n\n"),
          paragraphs,
          ...(slideAsset ? { imageCid: slideAsset.cid, imageMime: slideAsset.mime } : {}),
        };
      });

    const deckArticlesByLang: Record<string, readonly CityDeckSectionSummary[]> = {};
    const deckManuscripts: Record<string, CityManuscript> = {};
    const articleLangs: string[] = [];
    const articleRefs: Record<string, string> = {};
    for (const artRef of articleEntries) {
      const langKey = artRef.lang.trim() || "original";
      if (!articleLangs.includes(langKey)) articleLangs.push(langKey);
      const hydratedArt = deckArticles?.get(artRef.cid);
      if (hydratedArt) {
        deckArticlesByLang[langKey] = mapArticleSections(hydratedArt);
        if (hydratedArt.manuscript) {
          const mappedMs = mapManuscript(item, hydratedArt.manuscript, eventId ? manuscriptPhotos.get(eventId) : undefined, slideImages);
          const credits = editionCredits(artRef, item);
          deckManuscripts[langKey] = {
            ...mappedMs,
            ...credits,
            ...(!mappedMs.subtitle && hydratedArt.subtitle ? { subtitle: hydratedArt.subtitle } : {}),
            ...(!mappedMs.lead && hydratedArt.lead ? { lead: hydratedArt.lead } : {}),
          };
        }
        if (artRef.by && artRef.key) articleRefs[langKey] = ref(artRef.by, artRef.key);
      }
    }

    const primaryArtRef = pickArticleEntry(articleEntries);
    const primaryHydratedArt = primaryArtRef ? deckArticles?.get(primaryArtRef.cid) : undefined;
    const primaryLangKey = primaryArtRef ? primaryArtRef.lang.trim() || "original" : "";
    const deckSections = primaryLangKey ? deckArticlesByLang[primaryLangKey] : undefined;
    const primaryManuscript = primaryLangKey ? deckManuscripts[primaryLangKey] : undefined;
    for (const a of primaryManuscript?.assets ?? []) assetMap.set(a.cid, a);
    for (const ms of Object.values(deckManuscripts)) {
      for (const a of ms.assets) {
        if (!assetMap.has(a.cid)) assetMap.set(a.cid, a);
      }
    }
    const hydratedText = deckSections ? deckSections.flatMap((s) => s.paragraphs).join("\n\n") : "";
    const fallbackQuotes = (item.inlineQuotes ?? [])
      .map((q) => q.text.trim())
      .filter((t) => t !== "")
      .join("\n\n");
    const plainText = (hydratedText || item.fullText || item.excerpt || fallbackQuotes).trim();
    if (!deckFiles.some((f) => f.cid) && !plainText && articleEntries.length === 0 && (item.inlineQuotes?.length ?? 0) === 0) return;
    const assets = [...assetMap.values()];
    const assetCids = assets.map((f) => f.cid);
    const subtitle = primaryManuscript?.subtitle || primaryHydratedArt?.subtitle;
    const lead =
      primaryManuscript?.lead ||
      primaryHydratedArt?.lead ||
      deckSections?.[0]?.paragraphs[0] ||
      item.excerpt ||
      plainText.split("\n")[0] ||
      "";
    const title = primaryManuscript?.title || primaryHydratedArt?.title || item.title;
    const itemCredits = primaryArtRef ? editionCredits(primaryArtRef, item) : creditsOf(item);
    const fromRefs = [
      ...new Set([
        draftId,
        ...(draftId !== item.ref ? [item.ref] : []),
        ...(item.article?.deckRef ? [item.article.deckRef] : []),
        ...(item.from ?? []),
        ...(item.article?.from ?? []),
        ...(articleRefs[primaryLangKey] ? [articleRefs[primaryLangKey]] : []),
      ]),
    ];
    raw.push({
      id: draftId,
      origin: "archive-deck",
      workKind,
      format: "article",
      ...itemCredits,
      ...(primaryArtRef?.lang.trim() ? { lang: primaryArtRef.lang.trim() } : {}),
      title,
      ...(subtitle ? { subtitle } : {}),
      lead,
      plainText,
      ...(eventId ? { eventId } : {}),
      fromRefs,
      mediaCount: assetCids.length,
      updatedAt: articleEntries.reduce((at, art) => Math.max(at, art.at ?? 0), item.at),
      ...(docAsset ? { docAsset } : {}),
      ...(Object.keys(articleRefs).length ? { articleRefs } : {}),
      ...(deckSections ? { deckSections } : {}),
      ...(Object.keys(deckArticlesByLang).length > 0 ? { deckArticles: deckArticlesByLang } : {}),
      ...(Object.keys(deckManuscripts).length > 0 ? { deckManuscripts } : {}),
      ...(primaryManuscript?.blocks.length ? { articleBlocks: primaryManuscript.blocks } : {}),
      ...(articleLangs.length > 0 ? { articleLangs } : {}),
      ...(assetCids.length > 0 ? { assetCids } : {}),
      ...(assets.length > 0 ? { assets } : {}),
    });
  };

  for (const item of materials) {
    const eventId = materialEvent(item);
    if (item.deck) {
      if (!item.deck.articles.length || (item.deck.pairedRecapId && splitRecapIds.has(item.deck.pairedRecapId))) {
        continue;
      }
      pushStructuredWorkDraft(item, item.ref, "recap", item.deck.files, item.deck.articles);
      continue;
    }

    if (item.publication) {
      const article = archivedPublication(item);
      if (article) raw.push(mapArticleSource(article, {}));
      continue;
    }

    if (item.article) {
      const parentDeck = item.article.deckRef ? deckByRef.get(item.article.deckRef) : undefined;
      const deckFiles = parentDeck?.deck?.files ?? (item.article.slides ? [item.article.slides] : []);
      pushStructuredWorkDraft(item, item.ref, item.article.kind, deckFiles, item.article.articles);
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
      const eventAssets = eventId && notesPerEvent.get(eventId) === 1 ? (imageAssetsByEvent.get(eventId) ?? []) : [];
      const ownCid = item.cid ?? (item.fileMime?.startsWith("image/") ? item.fileCid : undefined);
      const ownAsset = ownCid
        ? [buildArchiveAssetSummary(ownCid, item.mime ?? item.fileMime ?? "image/jpeg", item.title || "cover", item.size ?? 0, item.ref)]
        : [];
      const assets = [...ownAsset, ...eventAssets.filter((a) => a.cid !== ownCid)];
      const assetCids = assets.map((a) => a.cid);
      const lead = paragraphs[0] ?? item.excerpt ?? plainText;
      const wk = resolvedMaterialWorkKind(item);
      const workKind: BridgeWorkKind = wk === "recap" || wk === "article" || wk === "transcript" ? wk : "text";
      raw.push({
        id: item.ref,
        workKind,
        format,
        ...creditsOf(item),
        title: item.title,
        lead,
        plainText,
        ...(eventId ? { eventId } : {}),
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

function bridgeDraft(snap: PostSnapshot, draft: PostDraft, byId: ReadonlyMap<string, PostDraft>): CityDraftSummary {
  let identity = draftEntity(snap, draft.targets);
  const summary = mapDraftForZuPost(draft, byId);
  if (!draft.targets.length && summary.editionIds) {
    const assigned = summary.editionIds.flatMap((id) => byId.get(id)?.targets ?? []);
    identity = draftEntity(snap, assigned);
  }
  const mapped = { ...summary, ...identity, ...(identity && draft.targets.length ? { targets: wireTargets(draft.targets) } : {}) };
  const fill = snap.readyForFill?.find((item) => item.id === draft.id);
  if (
    !fill ||
    (draft.targets.length > 0 && identity?.owner !== "me") ||
    !snap.me ||
    !snap.cityDid ||
    draft.withdrawn ||
    draft.submitted ||
    draft.outcomes?.length ||
    draft.scheduledAt !== undefined ||
    snap.revisions?.some((item) => item.proposed.id === draft.id) ||
    snap.posted.some((note) => note.by === snap.me && note.event === draft.event)
  )
    return mapped;
  const { bot, source, revision, received } = fill;
  return { ...mapped, owner: "me", entityId: `me:${snap.me}`, autoFill: { bot, source, revision, received } };
}

export function buildZuPostCityPayload(
  snap: PostSnapshot,
  events?: PostEvents,
  viewerName?: string,
  deckArticles?: ReadonlyMap<string, DeckArticleContent>,
): Readonly<Record<string, unknown>> & {
  readonly drafts: readonly CityDraftSummary[];
  readonly materials: readonly ReturnType<typeof mapMaterialForZuPost>[];
} {
  const allAccounts = snap.platforms.flatMap((p) => p.accounts);
  const cityHandles = handlesForAccounts(allAccounts.filter((a) => a.owner === "city" || a.owner === "delegated"));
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
      const matched = allAccounts.find((a) => !a.broken && a.owner === "city" && a.platform === ref.platform && a.id === ref.account);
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

  const byHolder = new Map<string, SocialAccount[]>();
  for (const acc of allAccounts) {
    if (acc.broken || acc.owner !== "delegated" || !acc.holder || !acc.handle) continue;
    const entries = byHolder.get(acc.holder) ?? [];
    entries.push(acc);
    byHolder.set(acc.holder, entries);
  }
  for (const [holder, accounts] of byHolder) {
    const first = accounts[0];
    if (!first) continue;
    entitiesList.push({
      id: `delegated:${holder}`,
      kind: "delegated",
      name: `@${first.handle.replace(/^@/, "")}`,
      expectedHandles: handlesForAccounts(accounts),
    });
  }

  const hasCityMain = entitiesList.some((e) => e.id === "city:main");
  const schedulableAccounts: ZuPostSchedulableAccount[] = snap.platforms
    .flatMap((p) => p.accounts.filter((a) => !a.broken))
    .map((acc) => {
      const entityIds = targetEntities(snap, {
        platform: acc.platform,
        owner: acc.owner,
        account: acc.id,
        ...(acc.holder ? { holder: acc.holder } : {}),
      });
      if (acc.owner === "delegated" && hasCityMain) entityIds.push("city:main");
      return {
        platform: acc.platform,
        id: acc.id,
        owner: acc.owner,
        ...(acc.holder ? { holder: acc.holder } : {}),
        ...(acc.handle ? { handle: acc.handle } : {}),
        name: acc.name,
        entityIds,
      };
    });

  const hasAccounts = (entity: Readonly<Record<string, unknown>>): boolean =>
    typeof entity.id === "string" && schedulableAccounts.some((acc) => acc.entityIds.includes(entity.id as string));
  const cityDefault =
    entitiesList.find((e) => e.kind === "city" && String(e.name).toLowerCase().includes("zuchiangmai")) ??
    entitiesList.find((e) => e.kind === "city");
  const defaultEntity =
    (cityDefault && hasAccounts(cityDefault) ? cityDefault : undefined) ??
    entitiesList.find((e) => e.kind === "city" && hasAccounts(e)) ??
    entitiesList.find((e) => hasAccounts(e)) ??
    cityDefault ??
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

  const allDeckByRef = new Map(
    [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])].filter((m) => m.deck !== undefined).map((m) => [m.ref, m]),
  );
  const archiveItems = (snap.archiveMaterials ?? []).map((m) => mapMaterialForZuPost(m, "archive", allDeckByRef));
  const privateItems = (snap.privateMaterials ?? []).map((m) => mapMaterialForZuPost(m, "private", allDeckByRef));
  const byId = availableDrafts(snap.drafts);
  const ownDrafts = [...byId.values()].map((draft) => bridgeDraft(snap, draft, byId));
  const archiveDrafts = collectArchiveDraftSummaries(snap, deckArticles);
  const seenDraftIds = new Set(ownDrafts.map((d) => d.id));
  const drafts: CityDraftSummary[] = [...ownDrafts, ...archiveDrafts.filter((d) => !seenDraftIds.has(d.id))].sort(
    (a, b) => b.updatedAt - a.updatedAt,
  );
  const posted = snap.posted.slice(0, 60).map(mapPostedForZuPost);

  return {
    session: {
      xDraftApi: true,
      cityHost,
      cityDid: snap.cityDid ?? "",
      viewerDid: meDid,
      viewerName: viewerName?.trim() || "",
      aiAvailable: Boolean(snap.aiAvailable),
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
    schedulableAccounts,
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
    readonly onArticlePreviews?: (items: ArticlePreviews) => void;
    readonly readEvents?: () => PostEvents;
    readonly subscribeEvents?: (fn: () => void) => () => void;
    readonly readViewerName?: () => string;
  },
): () => void {
  if (typeof window === "undefined") return () => {};

  const deckArticles = new Map<string, DeckArticleContent>();
  const loadingArticles = new Set<string>();
  let batch: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  let previews: ArticlePreviews = new Map();
  const hydrateDeckArticles = (snap: PostSnapshot): void => {
    const visible = new Set<string>();
    for (const item of [...(snap.archiveMaterials ?? []), ...(snap.privateMaterials ?? [])]) {
      for (const art of [...(item.deck?.articles ?? []), ...(item.article?.articles ?? [])]) {
        if (deckArticles.has(art.cid)) {
          visible.add(art.cid);
          continue;
        }
        if (!art.cid || loadingArticles.has(art.cid)) continue;
        loadingArticles.add(art.cid);
        void rpc
          .readFile(art.cid)
          .then((bytes) => {
            loadingArticles.delete(art.cid);
            if (disposed || !bytes) return;
            const parsed = readPostDeckArticle(bytes);
            if (!parsed) return;
            deckArticles.set(art.cid, parsed);
            if (batch !== undefined) return;
            batch = setTimeout(() => {
              batch = undefined;
              if (!disposed) pushState();
            }, 50);
          })
          .catch(() => {
            loadingArticles.delete(art.cid);
          });
      }
    }
    if (!extras?.onArticlePreviews) return;
    if (previews.size === visible.size && [...visible].every((cid) => previews.has(cid))) return;
    const next = new Map<string, Pick<DeckArticleContent, "lang" | "title" | "lead">>();
    for (const cid of visible) {
      const article = deckArticles.get(cid);
      if (!article) continue;
      const { lang, title, lead } = article;
      next.set(cid, { lang, ...(title ? { title } : {}), ...(lead ? { lead } : {}) });
    }
    previews = next;
    extras.onArticlePreviews(previews);
  };

  const pushState = (): void => {
    if (disposed) return;
    const snap = readSnap();
    if (!snap.me && !(snap.entities && snap.entities.length > 0)) {
      if (previews.size) {
        previews = new Map();
        extras?.onArticlePreviews?.(previews);
      }
      return;
    }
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
    if (msg.type === "ZUPOST_EXTENSION_STATE") {
      applyExtensionState(msg);
      return;
    }
    if (msg.type === "ZUPOST_REQUEST_CITY_STATE") {
      if (rpc?.refreshDrafts) {
        void rpc
          .refreshDrafts()
          .catch(() => {})
          .then(() => pushState());
      } else {
        pushState();
      }
      return;
    }
    if (msg.type === "ZUPOST_CHECK_DRAFT" && typeof msg.reqId === "string") {
      const snap = readSnap();
      const drafts = availableDrafts(snap.drafts);
      const source = drafts.get(msg.draftId);
      const draft =
        source && snap.me && snap.me === msg.viewerDid && snap.cityDid && snap.cityDid === msg.cityDid
          ? bridgeDraft(snap, source, drafts)
          : undefined;
      const ok = Boolean(draft?.autoFill && draft.autoFill.revision === msg.revision);
      window.postMessage(
        {
          channel: BRIDGE_CHANNEL,
          direction: "from-city",
          type: "ZUPOST_RPC_RESULT",
          reqId: msg.reqId,
          ok,
          ...(ok ? { data: draft } : {}),
        },
        window.location.origin,
      );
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
      return;
    }
    if (msg.type === "ZUPOST_SAVE_X_DRAFT" && typeof msg.reqId === "string" && msg.reqId) {
      const respond = (result: { ok: true; data: XDraftReceipt } | { ok: false; error: string }) => {
        if (!disposed) {
          window.postMessage(
            { channel: BRIDGE_CHANNEL, direction: "from-city", type: "ZUPOST_RPC_RESULT", reqId: msg.reqId, ...result },
            window.location.origin,
          );
        }
      };
      void saveFromZuPost(msg.payload, readSnap(), rpc.saveXDraft, base64ToBytes).then(
        (data) => respond({ ok: true, data }),
        (err) => respond({ ok: false, error: err instanceof Error ? err.message : "Check X Drafts before trying again." }),
      );
      return;
    }
    if (msg.type === "ZUPOST_SCHEDULE_DRAFT" && typeof msg.reqId === "string") {
      if (!rpc.scheduleDraft) {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "from-city",
            type: "ZUPOST_RPC_RESULT",
            reqId: msg.reqId,
            ok: false,
            error: "Scheduling isn’t available.",
          },
          window.location.origin,
        );
        return;
      }
      const parsed = parseSchedulePayload(msg.payload, readSnap());
      if (!parsed.ok) {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "from-city",
            type: "ZUPOST_RPC_RESULT",
            reqId: msg.reqId,
            ok: false,
            error: parsed.error,
          },
          window.location.origin,
        );
        return;
      }
      void rpc
        .scheduleDraft(parsed.data)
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
              error: err instanceof Error ? err.message : "Couldn’t schedule draft.",
            },
            window.location.origin,
          );
        });
      return;
    }
    if (msg.type === "ZUPOST_SUGGEST_EDITS" && typeof msg.reqId === "string") {
      const snap = readSnap();
      const parsed = parseSuggestPayload(msg.payload, snap);
      if (!parsed) {
        window.postMessage(
          {
            channel: BRIDGE_CHANNEL,
            direction: "from-city",
            type: "ZUPOST_RPC_RESULT",
            reqId: msg.reqId,
            ok: false,
            error: "Invalid suggestion request.",
          },
          window.location.origin,
        );
        return;
      }
      void buildEditorialSuggestions(parsed, snap, rpc)
        .then((suggestions) => {
          window.postMessage(
            {
              channel: BRIDGE_CHANNEL,
              direction: "from-city",
              type: "ZUPOST_RPC_RESULT",
              reqId: msg.reqId,
              ok: true,
              data: { suggestions },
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
              error: err instanceof Error ? err.message : "Couldn’t build suggestions.",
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
    clearTimeout(batch);
    window.removeEventListener("message", onMessage);
    window.removeEventListener("zupost:ready", pushState);
    unsubStudio();
    unsubEvents();
  };
}

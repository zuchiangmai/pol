import {
  type ArchiveMaterialItem,
  type CityCreditScope,
  type DeckArticleRef,
  type GardenSiteRouteInfo,
  type PublicArticleResolveOptions,
  type ResolvedPublicArticle,
  recordCodeMap,
  recordSlug,
  resolvePublicOriginalArticle,
  resolveRecordSlug,
} from "@pol/app-kit";
import type { Archive, Block, Chan } from "./model.ts";

export const chanCodesOf = (w: Pick<Archive, "chans">): ReadonlyMap<string, string> => recordCodeMap(w.chans.keys());

export const blockCodesOf = (w: Pick<Archive, "blocks">): ReadonlyMap<string, string> => recordCodeMap(w.blocks.keys());

const chanSlug = (w: Pick<Archive, "chans">, c: Pick<Chan, "id" | "title">, codes?: ReadonlyMap<string, string>): string =>
  recordSlug(c.id, c.title, codes ?? chanCodesOf(w));

export const chanHref = (w: Pick<Archive, "chans">, c: Pick<Chan, "id" | "title">, codes?: ReadonlyMap<string, string>): string =>
  `/archive/c/${chanSlug(w, c, codes)}`;

export function chanHrefById(w: Pick<Archive, "chans">, chanId: string, codes?: ReadonlyMap<string, string>): string {
  const c = w.chans.get(chanId);
  return c ? chanHref(w, c, codes) : `/archive/c/${recordSlug(chanId, "", codes ?? chanCodesOf(w))}`;
}

export const eventMatsHref = (w: Pick<Archive, "chans">, c: Pick<Chan, "id" | "title">, codes?: ReadonlyMap<string, string>): string =>
  `/archive/e/${chanSlug(w, c, codes)}`;

const blockSlug = (w: Pick<Archive, "blocks">, b: Pick<Block, "id" | "title">, codes?: ReadonlyMap<string, string>): string =>
  recordSlug(b.id, b.title, codes ?? blockCodesOf(w));

export function blockHrefOf(
  w: Pick<Archive, "chans" | "blocks">,
  blockId: string,
  chanId?: string,
  chanCodes?: ReadonlyMap<string, string>,
  blockCodes?: ReadonlyMap<string, string>,
): string {
  const canonicalId = w.blocks.get(blockId)?.supersededBy ?? blockId;
  const b = w.blocks.get(canonicalId);
  const bSeg = b ? blockSlug(w, b, blockCodes) : recordSlug(canonicalId, "", blockCodes ?? blockCodesOf(w));
  if (!chanId) return `/archive/b/${bSeg}`;
  const c = w.chans.get(chanId);
  const cSeg = c ? chanSlug(w, c, chanCodes) : recordSlug(chanId, "", chanCodes ?? chanCodesOf(w));
  return `/archive/c/${cSeg}/b/${bSeg}`;
}

export function eventHrefOf(w: Pick<Archive, "chans">, e: { readonly id: string; readonly ref: string; readonly title: string }): string {
  const target = e.ref || e.id;
  const peers = [...w.chans.values()].flatMap((c) => (c.ev ? [c.ev.ref || c.ev.id] : []));
  return `/events/${recordSlug(target, e.title, peers)}`;
}

export function resolveChanId(w: Pick<Archive, "chans">, param: string, codes?: ReadonlyMap<string, string>): string {
  if (!param) return "";
  if (w.chans.has(param)) return param;
  return (
    resolveRecordSlug(
      param,
      w.chans.values(),
      (c) => c.id,
      (c) => c.title,
      codes ?? chanCodesOf(w),
    )?.id ?? param
  );
}

export function resolveBlockId(w: Pick<Archive, "blocks">, param: string, codes?: ReadonlyMap<string, string>): string {
  if (!param) return "";
  const found = w.blocks.has(param)
    ? param
    : (resolveRecordSlug(
        param,
        w.blocks.values(),
        (b) => b.id,
        (b) => b.title,
        codes ?? blockCodesOf(w),
      )?.id ?? param);
  return w.blocks.get(found)?.supersededBy ?? found;
}

function splitArchiveBlockKey(fullRef: string, by: string, fallback: string): string {
  if (fullRef.startsWith(`${by}~`)) return fullRef.slice(by.length + 1);
  const tilde = fullRef.indexOf("~");
  return tilde >= 0 ? fullRef.slice(tilde + 1) : fallback;
}

export function publicArticleOf(
  w: Pick<Archive, "blocks" | "here" | "seatDids">,
  blockId: string,
  options?: Pick<PublicArticleResolveOptions, "resolveDid" | "siteOfDid" | "blockCodes">,
): ResolvedPublicArticle | undefined {
  const canonicalId = w.blocks.get(blockId)?.supersededBy ?? blockId;
  const b = w.blocks.get(canonicalId);
  if (b?.kind !== "article" || b.publication !== undefined) return undefined;
  if (b.state !== "open" || b.private || b.waiting || b.pending || !b.may.see || b.missingEvent) return undefined;
  const editions: DeckArticleRef[] = [];
  for (const [edKey, credit] of b.articleCredits ?? []) {
    if (credit.pending) continue;
    const cid = (credit.file ?? "").trim();
    if (!cid) continue;
    const hydrated = b.articles?.get(edKey);
    editions.push({
      by: credit.by,
      key: credit.key || edKey,
      lang: credit.language ?? credit.lang,
      cid,
      size: 1,
      ...(hydrated?.title || credit.title ? { title: hydrated?.title ?? credit.title } : {}),
      ...(credit.about ? { about: credit.about } : {}),
      ...(credit.at !== undefined ? { at: credit.at } : {}),
      ...(credit.creator ? { creator: credit.creator } : {}),
      ...(credit.creditText ? { creditText: credit.creditText } : {}),
      ...(credit.contributor ? { contributor: credit.contributor } : {}),
      ...(credit.translator ? { translator: credit.translator } : {}),
      ...(credit.agent ? { agent: credit.agent } : {}),
      ...(credit.creditsCleared ? { creditsCleared: true } : {}),
    });
  }
  if (!editions.length) return undefined;
  const item: ArchiveMaterialItem = {
    id: `archive:${b.ref}`,
    ref: b.ref,
    source: "archive",
    kind: "text",
    workKind: "article",
    title: b.title,
    excerpt: b.body,
    tags: [],
    at: b.at,
    ...(editions[0]?.cid ? { fileCid: editions[0].cid } : {}),
    origin: {
      by: b.by,
      key: splitArchiveBlockKey(b.ref, b.by, b.id),
      type: "arc/article",
      blockRef: b.ref,
    },
    article: {
      kind: "article",
      workKey: b.ref,
      pages: b.pages ?? 0,
      articles: editions,
    },
    ...(b.creator ? { creator: b.creator } : {}),
    ...(b.creditText ? { creditText: b.creditText } : {}),
    ...(b.contributor ? { contributor: b.contributor } : {}),
    ...(b.translator ? { translator: b.translator } : {}),
    ...(b.agent ? { agent: b.agent } : {}),
  };
  const cityScope: CityCreditScope | undefined = w.here
    ? {
        did: w.here.id,
        label: w.here.name,
        ...(w.seatDids ? { seatDids: w.seatDids } : {}),
      }
    : w.seatDids
      ? { seatDids: w.seatDids }
      : undefined;
  return resolvePublicOriginalArticle(item, {
    city: cityScope,
    resolveDid: options?.resolveDid,
    siteOfDid: options?.siteOfDid,
    blockCodes: options?.blockCodes ?? blockCodesOf(w),
  });
}

export function publicBlockHrefOf(
  w: Pick<Archive, "chans" | "blocks" | "here" | "seatDids">,
  blockId: string,
  options?: {
    readonly articleLang?: string | undefined;
    readonly chanId?: string | undefined;
    readonly chanCodes?: ReadonlyMap<string, string> | undefined;
    readonly blockCodes?: ReadonlyMap<string, string> | undefined;
    readonly resolveDid?: ((did: string) => string) | undefined;
    readonly siteOfDid?: ((did: string) => GardenSiteRouteInfo | undefined) | undefined;
  },
): string {
  const blockCodes = options?.blockCodes ?? blockCodesOf(w);
  const resolved = publicArticleOf(w, blockId, {
    resolveDid: options?.resolveDid,
    siteOfDid: options?.siteOfDid,
    blockCodes,
  });
  if (resolved) {
    const want = options?.articleLang?.trim();
    if (want !== undefined) {
      const key = want === "original" || want === "orig" ? "" : want;
      const matched =
        resolved.editions.find((e) => e.ref.lang === key) ?? resolved.editions.find((e) => e.lang === key || e.ref.key === key);
      if (matched) return matched.primaryPath;
    }
    return resolved.primaryPath;
  }
  return blockHrefOf(w, blockId, options?.chanId, options?.chanCodes, blockCodes);
}

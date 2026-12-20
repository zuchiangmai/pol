import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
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

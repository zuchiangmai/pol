import { type CityView, type Creator, classifyCreatorRole, creatorMatches, resolveCityDid, resolvedCreators } from "@pol/app-kit";
import { catalogFields } from "../../catalog.ts";
import { type ArchivePref, type Block, type Chan, isCommunityCollection } from "../../model.ts";
import { listed } from "./ev.ts";
import { wallRank, wallRoleOf } from "./wall-rank.ts";

export interface Shelf extends Pick<CityView, "seatDids"> {
  readonly chans: ReadonlyMap<string, Chan>;
  readonly blocks: ReadonlyMap<string, Block>;
}
const seen = (b: Block): boolean => b.may.see && !b.supersededBy;
type Here = { readonly id: string; readonly member?: boolean; readonly steward?: boolean } | null;

export type Row = {
  readonly chan: Chan;
  readonly topic: boolean;
  readonly at: number;
  readonly items: readonly Block[];
};

export function itemsOf(w: Shelf, c: Chan): Block[] {
  const out: Block[] = [];
  for (const x of c.list) {
    const b = x.block ? w.blocks.get(x.block) : undefined;
    if (b && seen(b)) out.push(b);
  }
  return out;
}
export function subsOf(w: Shelf, c: Chan): Chan[] {
  const out: Chan[] = [];
  for (const x of c.list) {
    const s = x.sub ? w.chans.get(x.sub) : undefined;
    if (s) out.push(s);
  }
  return out;
}

export function rowOf(w: Shelf, c: Chan): Row {
  const rawItems = itemsOf(w, c);
  const items = c.ordered ? rawItems : [...rawItems].sort((a, b) => wallRank(wallRoleOf(a, c)) - wallRank(wallRoleOf(b, c)) || b.at - a.at);
  const topic = c.kind !== "event";
  let at = topic ? c.updated : 0;
  if (!topic) {
    for (const x of c.list) {
      const b = x.block ? w.blocks.get(x.block) : undefined;
      if (b && seen(b)) at = Math.max(at, x.at);
    }
    if (!items.length) at = c.updated;
  }
  return { chan: c, topic, at, items };
}

const newest = (a: Row, b: Row): number => b.at - a.at || (a.chan.id < b.chan.id ? -1 : 1);

export function onShelf(c: Chan, here: Here): boolean {
  const e = c.ev;
  if (c.kind !== "event" || !e) return false;
  if (here && c.city !== here.id) return false;
  return e.scope !== "link" && listed(e) && (e.scope !== "polis" || !!here?.member);
}
const topicHere = (c: Chan, here: Here): boolean => (c.kind === "channel" || c.kind === "set") && (!here || c.city === here.id);

export function cityRows(w: Shelf, { here, me }: { readonly here: Here; readonly me: string }): Row[] {
  if (!here && me) return personRows(w, me);
  const out: Row[] = [];
  for (const c of w.chans.values()) {
    if (onShelf(c, here)) {
      const r = rowOf(w, c);
      if (r.items.length) out.push(r);
    } else if (here && c.city === here.id && isCommunityCollection(c)) {
      const r = rowOf(w, c);
      if (r.items.length || (c.kind === "set" && subsOf(w, c).length) || here.steward) out.push(r);
    }
  }
  return out.sort(newest);
}

export function personRows(w: Shelf, who: string): Row[] {
  const out: Row[] = [];
  const did = resolveCityDid(w, who);
  for (const c of w.chans.values())
    if ((c.kind === "channel" || c.kind === "set") && !isCommunityCollection(c) && resolveCityDid(w, c.owner ?? c.by) === did)
      out.push(rowOf(w, c));
  return out.sort(newest);
}

const latestFirst = (a: Block, b: Block): number => b.at - a.at || (a.id < b.id ? -1 : 1);

export function cityBlocks(w: Shelf, here: Here): Block[] {
  const ofCity = (id: string): boolean => {
    const c = w.chans.get(id);
    return !!c && (onShelf(c, here) || topicHere(c, here));
  };
  const out = [...w.blocks.values()].filter((b) => seen(b) && (b.in.length === 0 || b.in.some((x) => ofCity(x.chan))));
  return out.sort(latestFirst);
}

export function readerCreators(kind: Block["kind"], creators: readonly Creator[] | undefined) {
  return kind === "recap" ? creators?.filter((p) => classifyCreatorRole(p.roleName) === "speaker") : creators;
}

export function whoOf(b: Block, city: Pick<CityView, "seatDids">): string {
  return resolvedCreators(readerCreators(b.kind, b.creator), city)
    .map((p) => p.name ?? p.did)
    .join(", ");
}

export function personBlocks(w: Shelf, who: string, includeUploaded = false): Block[] {
  const did = resolveCityDid(w, who);
  const out = [...w.blocks.values()].filter(
    (b) => seen(b) && (creatorMatches(b.creator, who, w) || (includeUploaded && resolveCityDid(w, b.by) === did)),
  );
  return out.sort(latestFirst);
}

export function previewOf(items: readonly Block[], slots: number): { readonly cells: readonly Block[]; readonly more: number } {
  if (items.length <= slots) return { cells: items, more: 0 };
  const cells = items.slice(0, Math.max(0, slots - 1));
  return { cells, more: items.length - cells.length };
}

export const spaceOf = (pref: ArchivePref, me: string, here: Here): "me" | "city" => (here && me && pref.space === "me" ? "me" : "city");

export function restCount(w: Shelf, { here, now }: { readonly here: Here; readonly now: number }): number {
  let n = 0;
  for (const c of w.chans.values()) {
    if (!onShelf(c, here) || !c.ev || c.ev.start > now || c.ev.state === "cancelled") continue;
    if (!itemsOf(w, c).length) n++;
  }
  return n;
}

const PREFIX_TEXT =
  "Recording|录音|錄音|録音|녹음|Aufnahme|Grabación|Enregistrement|Gravação|Аудиозапись|Ghi âm|Rekaman|रिकॉर्डिंग|เสียงที่อัด|အသံဖမ်းချက်|Slides";
const PREFIXES = PREFIX_TEXT.split("|");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export function niceTitle(title: string, kind: string, ctxTitle: string): { whole: boolean; text: string } {
  const s = String(title || "");
  const i = s.indexOf("·");
  if (i > 0) {
    const head = s.slice(0, i).trim(),
      tail = s.slice(i + 1).trim();
    if (tail && PREFIXES.some((p) => p.toLowerCase() === head.toLowerCase())) {
      if (kind === "audio" && ctxTitle && same(tail, ctxTitle)) return { whole: true, text: "" };
      return { whole: false, text: tail };
    }
  }
  return { whole: false, text: s };
}

export type Hit = [number, number];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function find(text: string, q: string): Hit[] {
  const s = String(text || ""),
    k = String(q || "");
  if (!k || !s) return [];
  const re = new RegExp(escapeRe(k), "giu"),
    out: Hit[] = [];
  for (let m = re.exec(s); m; m = re.exec(s)) {
    out.push([m.index, m.index + m[0].length]);
    if (!m[0].length) re.lastIndex++;
  }
  return out;
}
const BEFORE = 34,
  AFTER = 70;
function snippet(text: string, q: string): { text: string; hits: Hit[] } | null {
  const s = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  const first = find(s, q)[0];
  if (!first) return null;
  const a = Math.max(0, first[0] - BEFORE),
    z = Math.min(s.length, first[1] + AFTER);
  const out = (a ? "…" : "") + s.slice(a, z) + (z < s.length ? "…" : "");
  return { text: out, hits: find(out, q) };
}

export type Doc = { readonly block: Block; readonly chan: Chan; readonly name: string };
export function poolOf(rows: readonly Row[], name?: (b: Block, c: Chan) => string): Doc[] {
  const seen = new Set<string>(),
    out: Doc[] = [];
  const ordered = [...rows.filter((r) => !r.topic), ...rows.filter((r) => r.topic)];
  for (const r of ordered)
    for (const b of r.items) {
      if (seen.has(b.id)) continue;
      seen.add(b.id);
      out.push({ block: b, chan: r.chan, name: name ? name(b, r.chan) : niceTitle(b.title, b.kind, r.chan.title).text || b.title });
    }
  const at = new Map(rows.map((r) => [r.chan.id, r.at]));
  return out
    .map((d, i) => ({ d, i }))
    .sort((x, y) => (at.get(y.d.chan.id) || 0) - (at.get(x.d.chan.id) || 0) || x.i - y.i)
    .map((x) => x.d);
}
type ItemHit = Doc & { readonly hits: Hit[]; readonly snip: { readonly text: string; readonly hits: Hit[] } | null };
export function searchItems(pool: readonly Doc[], q: string): ItemHit[] {
  const k = q.trim();
  if (!k) return [];
  const out: ItemHit[] = [];
  for (const d of pool) {
    const b = d.block;
    const hits = find(d.name, k);
    const credits = b.creator?.flatMap((p) => [p.name ?? "", p.roleName ?? ""]) ?? [];
    const descriptions = [b.body, b.desc, ...credits, ...catalogFields(b.catalog)];
    const match = hits.length ? undefined : descriptions.find((text) => find(text, k).length);
    if (!hits.length && !match && ![b.title, b.site, d.chan.title].some((x) => find(x, k).length)) continue;
    out.push({ ...d, hits, snip: match ? snippet(match, k) : null });
  }
  return out;
}
type Seg = { readonly t: number; readonly text: string };
export type LineHit = { readonly block: Block; readonly chan: Chan; readonly t: number; readonly text: string; readonly hits: Hit[] };
export function searchLines(pool: readonly Doc[], segs: (b: Block) => readonly Seg[] | null | undefined, q: string): LineHit[] {
  const k = q.trim();
  if (!k) return [];
  const out: LineHit[] = [];
  for (const d of pool) {
    if (d.block.kind !== "audio" && d.block.kind !== "deck") continue;
    for (const s of segs(d.block) || []) {
      const hits = find(s.text, k);
      if (hits.length) out.push({ block: d.block, chan: d.chan, t: s.t, text: s.text, hits });
    }
  }
  return out;
}

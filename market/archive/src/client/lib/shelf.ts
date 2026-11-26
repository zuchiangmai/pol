/* 档案馆's shelf (#490): the rows and the materials of a space page (the home's city and 「我的」, a person's page), an
   event's or a topic's page, and the search. It works them out and draws nothing, nor reads any record: it is given the
   archive as the model folded it (model.ts Archive); what the person may see is each block's may.see.

   A space page (the design draft's 「① 空间页」, decided 2026-11-26) shows one of two views:
   - 专题: one row an event or a topic, one kind of row, the most recently updated first, in no months.
     The city's: its events (on its calendar, not only for those with the link, the residents' own only to residents,
     and with a material the person may see) and its topics (plain arc/channel, and sets only coordinators add to; one
     with no material only to its owner). A person's: the topics and sets they made.
     An event was updated when a material the person may see was last put into it; a topic when its `updated` says.
     A row shows its latest materials (previewOf), and 「+N」 for the rest.
     After the city's rows, 「另有 N 场活动暂无素材」: its events on the calendar, begun, not cancelled, with nothing
     the person may see.
   - 素材: one wall of every material of the space, the latest added first. The city's: those in its events and topics,
     and those in none (every record the archive reads is written to the city); a person's: those they shared (#515: by
     the sharer, not by who added it).
   A page: one wall (lib/wall.ts, in the order itemsOf gives); a set has its 「活动和专题」 after it (subsOf).
   Search: a material's title, text, a link's summary and site, the name of its event or topic; transcripts line by
   line (those on this device). Case is not counted; it gives where each hit is.
   No score decides anything here. */
import type { ArchivePref, Block, Chan } from "../../model.ts";
import { listed } from "./ev.ts";

/** The archive as these rows read it: its channels and blocks. */
export interface Shelf {
  readonly chans: ReadonlyMap<string, Chan>;
  readonly blocks: ReadonlyMap<string, Block>;
}
/* 这个人看不看得到这一件：model.ts 的 may.see */
const seen = (b: Block): boolean => b.may.see;
/* 现在在的城：不在哪座城里时是 null，那时谁的都列 */
export type Here = { readonly id: string; readonly member?: boolean } | null;

/** A row of a space page. */
export type Row = {
  readonly chan: Chan;
  /** A topic (plain, or a set only coordinators add to); else an event. */
  readonly topic: boolean;
  /** When it was last updated, which the rows are sorted by: see rowOf. */
  readonly at: number;
  /** The materials the person may see, the last put in first. */
  readonly items: readonly Block[];
};

/* 一个频道里这个人看得到的素材，按放进来的先后倒着来（lib/arc.js 排好的） */
export function itemsOf(w: Shelf, c: Chan): Block[] {
  const out: Block[] = [];
  for (const x of c.list) {
    const b = x.block ? w.blocks.get(x.block) : undefined;
    if (b && seen(b)) out.push(b);
  }
  return out;
}
/* 仅协调者可添加的专题里放进来的活动和专题 */
export function subsOf(w: Shelf, c: Chan): Chan[] {
  const out: Chan[] = [];
  for (const x of c.list) {
    const s = x.sub ? w.chans.get(x.sub) : undefined;
    if (s) out.push(s);
  }
  return out;
}

/** A row. An event was updated when a material the person may see was last put into it (its own `updated` when there is none); a topic when its `updated` says. */
export function rowOf(w: Shelf, c: Chan): Row {
  const items = itemsOf(w, c);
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

/* The latest first; at one moment by id, so that everyone sees the same order */
const newest = (a: Row, b: Row): number => b.at - a.at || (a.chan.id < b.chan.id ? -1 : 1);

/* 这一场能不能上这座城的列表（不看有没有素材）：本城的、进了日历的、不是只给有链接的人看的、只给本城的要是居民 */
export function onShelf(c: Chan, here: Here): boolean {
  const e = c.ev;
  if (c.kind !== "event" || !e) return false;
  if (here && c.city !== here.id) return false;
  return e.scope !== "link" && listed(e) && (e.scope !== "polis" || !!here?.member);
}
const topicHere = (c: Chan, here: Here): boolean => (c.kind === "channel" || c.kind === "set") && (!here || c.city === here.id);

/** The city's rows: its events with material and its topics, together, the most recently updated first. */
export function cityRows(w: Shelf, { here, me }: { readonly here: Here; readonly me: string }): Row[] {
  const out: Row[] = [];
  for (const c of w.chans.values()) {
    if (onShelf(c, here)) {
      const r = rowOf(w, c);
      if (r.items.length) out.push(r);
    } else if (topicHere(c, here)) {
      const r = rowOf(w, c);
      if (r.items.length || (c.kind === "set" && subsOf(w, c).length) || c.by === me) out.push(r);
    }
  }
  return out.sort(newest);
}

/** A person's rows: the topics and sets they made, the most recently updated first. */
export function personRows(w: Shelf, who: string): Row[] {
  const out: Row[] = [];
  for (const c of w.chans.values()) if ((c.kind === "channel" || c.kind === "set") && c.by === who) out.push(rowOf(w, c));
  return out.sort(newest);
}

/* Materials: the latest added first; at one moment by id */
const latestFirst = (a: Block, b: Block): number => b.at - a.at || (a.id < b.id ? -1 : 1);

/** The city's materials the person may see: those in an event or a topic the city's rows may list, and those in none (every record the archive reads is written to the city). */
export function cityBlocks(w: Shelf, here: Here): Block[] {
  const ofCity = (id: string): boolean => {
    const c = w.chans.get(id);
    return !!c && (onShelf(c, here) || topicHere(c, here));
  };
  const out = [...w.blocks.values()].filter((b) => seen(b) && (b.in.length === 0 || b.in.some((x) => ofCity(x.chan))));
  return out.sort(latestFirst);
}

/** A person's materials the person may see: those they shared (#515: by the sharer, not by who added it). */
export function personBlocks(w: Shelf, who: string): Block[] {
  const out = [...w.blocks.values()].filter((b) => seen(b) && "by" in b.sharer && b.sharer.by === who);
  return out.sort(latestFirst);
}

/** The cells a row shows: up to `slots` (five on a wide screen, four on a phone); when there are more, the last is 「+N」 for the rest. */
export function previewOf(items: readonly Block[], slots: number): { readonly cells: readonly Block[]; readonly more: number } {
  if (items.length <= slots) return { cells: items, more: 0 };
  const cells = items.slice(0, Math.max(0, slots - 1));
  return { cells, more: items.length - cells.length };
}

/** The space the home opens on: 「我的」 when that was chosen last on this device and an identity is unlocked; else the city's (in no city there is no choice). */
export const spaceOf = (pref: ArchivePref, me: string, here: Here): "me" | "city" => (here && me && pref.space === "me" ? "me" : "city");

/* 另有几场活动暂无素材：能上列表的、已经开始的、没取消的、一件看得到的都没有 */
export function restCount(w: Shelf, { here, now }: { readonly here: Here; readonly now: number }): number {
  let n = 0;
  for (const c of w.chans.values()) {
    if (!onShelf(c, here) || !c.ev || c.ev.start > now || c.ev.state === "cancelled") continue;
    if (!itemsOf(w, c).length) n++;
  }
  return n;
}

/* ---------- 录音、演示文稿的名字 ----------
   录制应用给录音起的名字是「录音 · 〈这一场〉」，按录的人的界面语言（l10n 里 tape 域的那一句和各语言包的译文）；
   演示文稿常以「Slides · 〈讲的人〉」命名。在一场里：后半是这一场的名字的，是全程录音、全场演示文稿（whole）；
   别的去掉前缀只留后半。界面按 kind 写「全程录音」「全场演示文稿」 */
// 录制应用起名字用的「录音」在各语言包里的样子（tape 域那一句的译文），加上演示文稿常用的 Slides
const PREFIX_TEXT =
  "Recording|录音|錄音|録音|녹음|Aufnahme|Grabación|Enregistrement|Gravação|Аудиозапись|Ghi âm|Rekaman|रिकॉर्डिंग|เสียงที่อัด|အသံဖမ်းချက်|Slides"; // l10n-ignore：记录里的名字前缀，不是界面上的字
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

/* ---------- 搜索 ---------- */
/* 命中的一处：[开头, 结尾)，是原文里的位置 */
export type Hit = [number, number];
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/* 每一处，不重叠，大小写不计（正则的 i，位置不会因为转小写而错开） */
export function find(text: string, q: string): Hit[] {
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
/* 一截正文：第一处命中前留 BEFORE 个字、后留 AFTER 个字，空白收成一个；截了的那头写「…」。点开那一件能看到全文 */
const BEFORE = 34,
  AFTER = 70;
export function snippet(text: string, q: string): { text: string; hits: Hit[] } | null {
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

/* 搜的范围：首页列着的每一件，连进活动又连进专题的只列一次，算在活动里（活动在前）。
   name 是界面上写的名字（全程录音这种要按语言写，交给界面；不给就用 niceTitle 的后半、原来的标题） */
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
/* 素材的命中：名字里的位置；名字里没有、正文或摘要里有的，再给一截正文 */
export type ItemHit = Doc & { readonly hits: Hit[]; readonly snip: { readonly text: string; readonly hits: Hit[] } | null };
export function searchItems(pool: readonly Doc[], q: string): ItemHit[] {
  const k = q.trim();
  if (!k) return [];
  const out: ItemHit[] = [];
  for (const d of pool) {
    const b = d.block;
    const hits = find(d.name, k);
    const inText = [b.title, b.body, b.desc, b.site, d.chan.title].some((x) => find(x || "", k).length);
    if (!hits.length && !inText) continue;
    out.push({ ...d, hits, snip: hits.length ? null : snippet(b.body || "", k) || snippet(b.desc || "", k) });
  }
  return out;
}
/* 转写稿逐句：segs 是这一件录音在这台设备上的句子（还没同步来的给 null），t 是录音里的第几毫秒 */
export type Seg = { readonly t: number; readonly text: string };
export type LineHit = { readonly block: Block; readonly chan: Chan; readonly t: number; readonly text: string; readonly hits: Hit[] };
export function searchLines(pool: readonly Doc[], segs: (b: Block) => readonly Seg[] | null | undefined, q: string): LineHit[] {
  const k = q.trim();
  if (!k) return [];
  const out: LineHit[] = [];
  for (const d of pool) {
    if (d.block.kind !== "audio") continue;
    for (const s of segs(d.block) || []) {
      const hits = find(s.text, k);
      if (hits.length) out.push({ block: d.block, chan: d.chan, t: s.t, text: s.text, hits });
    }
  }
  return out;
}

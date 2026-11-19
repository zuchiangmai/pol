/* 档案馆的书架（#490）：首页一张列表、一场活动和一个专题的一页、顶栏的搜索，这里只算、不画，也不读记录。
   给的是 lib/arc.js 折好的档案馆（archive）；看得到哪几件由调用的人给（seen，就是 lib/arc.js 的 visible，带着这个人）。

   首页：一张列表，按月分组。行有两种来源，同一种样子：
   - 这座城的活动（一场活动本身就是一个频道）：进了城的日历、不是只给有链接的人看的、只给本城的要是居民才上，
     还要有一件这个人看得到的素材；按开始的时刻排。
   - 这座城的专题（普通的 arc/channel，和仅协调者可添加的集合 set）：按最近更新排；一件素材都没有的只给它的主人看。
   - 一行：左边日子，中间名称和一行清点（每种几件），右边最多五件小格（每种先各取一件、图在前），余下的写「+N」。
     只有一件素材的行收成一行高，只摆那一件。
   - 列表末尾「另有 N 场活动暂无素材」：本城进了日历、已经开始、一件看得到的都没有的活动（取消了的不算）。
   一页：按种类分节，顺序固定：纪要、录音与图文稿、图片、文件、链接、问答、文字；仅协调者可添加的专题最后多一节「活动和专题」。
   搜索：素材的标题、正文、链接的摘要和网站名、所在活动或专题的名称；转写稿逐句（这台设备上有的）。大小写不计，给出命中的位置。
   分值（lib/arc.js 的 scores）不决定这里的任何东西。 */
import { listed, wall } from "./ev.js";

/* 清点、分节的种类，也是清点的先后 */
export type Kind = "audio" | "deck" | "image" | "file" | "link" | "qa" | "text";
export const KINDS: Kind[] = ["audio", "deck", "image", "file", "link", "qa", "text"];
/* 一行右边的小格：图在前 */
const STRIP: Kind[] = ["image", "audio", "deck", "file", "link", "qa", "text"];
/* 一行最多摆几格 */
export const STRIP_MAX = 5;

/* lib/arc.js 折出来的样子里，这里用到的几样（那边还没写类型） */
export type ConnLike = { chan: string; block?: string; sub?: string; by: string; at: number };
export type BlockLike = {
  id: string;
  by: string;
  at: number;
  kind: string;
  title: string;
  body: string;
  state: string;
  private: boolean;
  from: string[];
  in: ConnLike[];
  take?: string;
  /* pol: the picture's CID and media type (pic.tsx shows it) */
  pic?: string;
  picType?: string;
  url?: string;
  desc?: string;
  site?: string;
  w?: number;
  h?: number;
  dur?: number;
  pages?: number;
  ups?: number;
  done?: boolean;
  /* pol: written on this device and not yet kept by the city */
  pending?: boolean;
};
export type EventLike = {
  id: string;
  title: string;
  start: number;
  tz: string;
  place?: string;
  scope?: string;
  review?: string;
  state?: string;
  [more: string]: unknown;
};
export type ChanLike = {
  id: string;
  kind: string;
  by: string;
  title: string;
  about?: string;
  status?: string;
  city: string;
  updated: number;
  list: ConnLike[];
  in: ConnLike[];
  ev?: EventLike;
  [more: string]: unknown;
};
export type WorldLike = { chans: Map<string, ChanLike>; blocks: Map<string, BlockLike> };
/* 这个人看不看得到这一件（lib/arc.js 的 visible） */
export type Seen = (b: BlockLike) => boolean;
/* 现在在的城：不在哪座城里时是 null，那时谁的都列 */
export type Here = { id: string; member?: boolean } | null;
/* 墙上的日子（lib/ev.js 的 wall） */
export type Day = { y: number; mo: number; d: number; wd: number };

/* 一行 */
export type Row = {
  chan: ChanLike;
  /* 专题（普通的、仅协调者可添加的）；不是专题就是活动 */
  topic: boolean;
  /* 排序的时刻：活动开始的时刻，专题最近更新的时刻 */
  at: number;
  /* 那一天（活动按它自己的时区，专题按看的人的时区）：日子、按月分组都看它 */
  date: Day;
  items: BlockLike[];
  /* 仅协调者可添加的专题里放进来的活动和专题 */
  subs: ChanLike[];
  inv: [Kind, number][];
  strip: BlockLike[];
  more: number;
  thin: boolean;
};

const kindOf = (k: string): Kind => (KINDS.includes(k as Kind) ? (k as Kind) : "text");
const localZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
};
const dayOf = (at: number, tz: string): Day => {
  const w = wall(at, tz);
  return { y: w.y, mo: w.mo, d: w.d, wd: w.wd };
};

/* 一个频道里这个人看得到的素材，按放进来的先后倒着来（lib/arc.js 排好的） */
export function itemsOf(w: WorldLike, c: ChanLike, seen: Seen): BlockLike[] {
  const out: BlockLike[] = [];
  for (const x of c.list) {
    const b = x.block ? w.blocks.get(x.block) : undefined;
    if (b && seen(b)) out.push(b);
  }
  return out;
}
/* 仅协调者可添加的专题里放进来的活动和专题 */
export function subsOf(w: WorldLike, c: ChanLike): ChanLike[] {
  const out: ChanLike[] = [];
  for (const x of c.list) {
    const s = x.sub ? w.chans.get(x.sub) : undefined;
    if (s) out.push(s);
  }
  return out;
}

/* 每种几件，只列有的 */
export function inventory(items: BlockLike[]): [Kind, number][] {
  const n = new Map<Kind, number>();
  for (const b of items) n.set(kindOf(b.kind), (n.get(kindOf(b.kind)) || 0) + 1);
  return KINDS.filter((k) => n.has(k)).map((k) => [k, n.get(k) as number]);
}
/* 一行摆哪几件：每种先各取一件（图在前），一轮一轮补，最多 n 件 */
export function pickStrip(items: BlockLike[], n: number): BlockLike[] {
  const by = new Map<Kind, BlockLike[]>();
  for (const b of items) {
    const k = kindOf(b.kind);
    by.set(k, [...(by.get(k) || []), b]);
  }
  const out: BlockLike[] = [];
  for (let r = 0; out.length < n; r++) {
    let any = false;
    for (const k of STRIP) {
      const b = by.get(k)?.[r];
      if (b && out.length < n) {
        out.push(b);
        any = true;
      }
    }
    if (!any) break;
  }
  return out;
}

/* 一行。zone：专题的日子按哪个时区算（看的人的） */
export function rowOf(w: WorldLike, c: ChanLike, seen: Seen, zone = localZone()): Row {
  const items = itemsOf(w, c, seen);
  const topic = c.kind !== "event";
  const at = !topic && c.ev ? c.ev.start : c.updated;
  const thin = items.length <= 1;
  const strip = pickStrip(items, thin ? 1 : STRIP_MAX);
  return {
    chan: c,
    topic,
    at,
    date: dayOf(at, !topic && c.ev ? c.ev.tz || zone : zone),
    items,
    subs: c.kind === "set" ? subsOf(w, c) : [],
    inv: inventory(items),
    strip,
    more: items.length - strip.length,
    thin,
  };
}

/* 这一场能不能上这座城的列表（不看有没有素材）：本城的、进了日历的、不是只给有链接的人看的、只给本城的要是居民 */
export function onShelf(c: ChanLike, here: Here): boolean {
  const e = c.ev;
  if (c.kind !== "event" || !e) return false;
  if (here && c.city !== here.id) return false;
  return e.scope !== "link" && listed(e) && (e.scope !== "polis" || !!here?.member);
}
const topicHere = (c: ChanLike, here: Here) => (c.kind === "channel" || c.kind === "set") && (!here || c.city === here.id);

/* 首页的行：有素材的活动、这座城的专题，倒序排在一起（同一刻按指纹，每个人看到的次序一样） */
export function homeRows(w: WorldLike, { here, me, seen, zone = localZone() }: { here: Here; me: string; seen: Seen; zone?: string }): Row[] {
  const out: Row[] = [];
  for (const c of w.chans.values()) {
    if (onShelf(c, here)) {
      const r = rowOf(w, c, seen, zone);
      if (r.items.length) out.push(r);
    } else if (topicHere(c, here)) {
      const r = rowOf(w, c, seen, zone);
      if (r.items.length || r.subs.length || c.by === me) out.push(r);
    }
  }
  return out.sort((a, b) => b.at - a.at || (a.chan.id < b.chan.id ? -1 : 1));
}

/* 按月分组：连着同一个月的排在一组（行已经排好） */
export type Month = { key: string; y: number; mo: number; rows: Row[] };
export function byMonth(rows: Row[]): Month[] {
  const out: Month[] = [];
  for (const r of rows) {
    const key = `${r.date.y}-${String(r.date.mo).padStart(2, "0")}`;
    const last = out[out.length - 1];
    if (last?.key === key) last.rows.push(r);
    else out.push({ key, y: r.date.y, mo: r.date.mo, rows: [r] });
  }
  return out;
}

/* 另有几场活动暂无素材：能上列表的、已经开始的、没取消的、一件看得到的都没有 */
export function restCount(w: WorldLike, { here, seen, now }: { here: Here; seen: Seen; now: number }): number {
  let n = 0;
  for (const c of w.chans.values()) {
    if (!onShelf(c, here) || !c.ev || c.ev.start > now || c.ev.state === "cancelled") continue;
    if (!itemsOf(w, c, seen).length) n++;
  }
  return n;
}

/* ---------- 录音、演示文稿的名字 ----------
   录制应用给录音起的名字是「录音 · 〈这一场〉」，按录的人的界面语言（l10n 里 tape 域的那一句和各语言包的译文）；
   演示文稿常以「Slides · 〈讲的人〉」命名。在一场里：后半是这一场的名字的，是全程录音、全场演示文稿（whole）；
   别的去掉前缀只留后半。界面按 kind 写「全程录音」「全场演示文稿」 */
// 录制应用起名字用的「录音」在各语言包里的样子（tape 域那一句的译文），加上演示文稿常用的 Slides
const PREFIX_TEXT = "Recording|录音|錄音|録音|녹음|Aufnahme|Grabación|Enregistrement|Gravação|Аудиозапись|Ghi âm|Rekaman|रिकॉर्डिंग|เสียงที่อัด|အသံဖမ်းချက်|Slides"; // l10n-ignore：记录里的名字前缀，不是界面上的字
const PREFIXES = PREFIX_TEXT.split("|");
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
export function niceTitle(title: string, kind: string, ctxTitle: string): { whole: boolean; text: string } {
  const s = String(title || "");
  const i = s.indexOf("·");
  if (i > 0) {
    const head = s.slice(0, i).trim(),
      tail = s.slice(i + 1).trim();
    if (tail && PREFIXES.some((p) => p.toLowerCase() === head.toLowerCase())) {
      if ((kind === "audio" || kind === "deck") && ctxTitle && same(tail, ctxTitle)) return { whole: true, text: "" };
      return { whole: false, text: tail };
    }
  }
  return { whole: false, text: s };
}

/* ---------- 一页分哪几节 ---------- */
export type SectionKey = "minutes" | "rec" | "image" | "file" | "link" | "qa" | "text" | "sub";
export type Section = {
  key: SectionKey;
  /* 这一节几件（录音与图文稿是两种加起来） */
  n: number;
  items: BlockLike[];
  /* 录音一条一条，挂在它下面的图文稿 */
  recs?: { audio: BlockLike; decks: BlockLike[] }[];
  /* 没挂上录音的图文稿（录音不在这一页、被删了），排在这一节末尾 */
  loose?: BlockLike[];
  subs?: ChanLike[];
};
/* decksOf：一条录音的图文稿（index.js 的 decksOf：录的人和名单上的人建的、看得到的，先建的在前） */
export function sectionsOf(w: WorldLike, c: ChanLike, { seen, decksOf }: { seen: Seen; decksOf: (take: string) => BlockLike[] }): Section[] {
  const items = itemsOf(w, c, seen);
  const of = (k: Kind) => items.filter((b) => kindOf(b.kind) === k);
  const out: Section[] = [];
  const add = (key: SectionKey, list: BlockLike[]) => {
    if (list.length) out.push({ key, n: list.length, items: list });
  };
  const texts = of("text");
  add(
    "minutes",
    texts.filter((b) => b.from.length > 0),
  );
  /* 全程录音（名字的后半是这一页的名字）排在最前面，别的照放进来的先后 */
  const isWhole = (b: BlockLike) => niceTitle(b.title, b.kind, c.title).whole;
  const audio = [...of("audio").filter(isWhole), ...of("audio").filter((b) => !isWhole(b))],
    decks = of("deck");
  if (audio.length || decks.length) {
    const here = new Set(decks.map((d) => d.id)),
      hung = new Set<string>();
    const recs = audio.map((a) => {
      const ds = (a.take ? decksOf(a.take) : []).filter((d) => here.has(d.id) && !hung.has(d.id));
      for (const d of ds) hung.add(d.id);
      return { audio: a, decks: ds };
    });
    out.push({ key: "rec", n: audio.length + decks.length, items: [...audio, ...decks], recs, loose: decks.filter((d) => !hung.has(d.id)) });
  }
  add("image", of("image"));
  add("file", of("file"));
  add("link", of("link"));
  add("qa", of("qa"));
  add(
    "text",
    texts.filter((b) => !b.from.length),
  );
  if (c.kind === "set") {
    const subs = subsOf(w, c);
    if (subs.length) out.push({ key: "sub", n: subs.length, items: [], subs });
  }
  return out;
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
export type Doc = { block: BlockLike; chan: ChanLike; name: string };
export function poolOf(rows: Row[], name?: (b: BlockLike, c: ChanLike) => string): Doc[] {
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
export type ItemHit = Doc & { hits: Hit[]; snip: { text: string; hits: Hit[] } | null };
export function searchItems(pool: Doc[], q: string): ItemHit[] {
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
export type Seg = { t: number; text: string };
export type LineHit = { block: BlockLike; chan: ChanLike; t: number; text: string; hits: Hit[] };
export function searchLines(pool: Doc[], segs: (b: BlockLike) => Seg[] | null | undefined, q: string): LineHit[] {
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

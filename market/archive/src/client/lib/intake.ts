/* 档案馆「添加素材」的托盘（#489）：一次放进来的图片、文件、链接、文字，按「添加」前在这里整理。纯函数，Vitest 测（test/arc-intake.test.ts）。
   - 粘贴的一段字：网址逐条拆开，去掉 utm_*、fbclid、gclid 和重复的；网址以外剩下的字只要不空就成一条文字素材（只剩编号、圆点的行不算字），
     放在托盘里让人自己决定留不留。
   - 判一个网址在去处里是不是已有：比对时同样去掉跟踪参数（urlKey）。已有的单独一组「档案馆已有」，不算进要添加的件数，换去处时重算（refit）。
   - PDF、PPTX 只有收文件的去处收（apps/archive 的 canFile）；.ppt、别的格式、过大的写原因（verdict），也不算进要添加的件数。
   - 后三个字段（busy、tr、ask）由 AI 整理（#491）填：托盘只管「有就画」，整理的结果怎么并进来见 lib/arc-tidy.ts 的 applyTidy。
   托盘只在这台设备上：按「添加」以后才逐件签名（模型的 addItem） */
import { hostOf, linkParts } from "./link.ts";

/* 一份文件最大多少（V0.2 的 lib/media.js） */
export const ATTACH_MAX = 50 * 1024 * 1024;

export type IntakeKind = "image" | "file" | "link" | "text";
export type IntakeItem = {
  id: string; // 托盘里的本地编号
  kind: IntakeKind;
  title: string; // 能改。链接起初按网址起名，卡片取到后换成网页标题（人改过的不动）
  edited?: boolean; // 人改过标题
  url?: string; // 链接
  site?: string;
  desc?: string;
  body?: string; // 文字的正文
  src?: string; // 预览图、图片的地址
  file?: File; // 图片、文件本身
  note?: string; // 这一行的一句说明（整理给的原因等；不能添加的原因由 verdict 现算）
  skip?: boolean; // 不算进要添加的（格式不对、去处不收）
  dup?: boolean; // 去处里已有同一个网址
  loading?: boolean; // 卡片读取中
  busy?: boolean; // 以下三样由 AI 整理填：整理中
  tr?: string; // 译的一句，排在标题下面
  ask?: boolean; // 要人处理：排到最前一组；人改过标题就不再算
  orig?: string; // 文件照第一页起了名字时，原来的文件名（关掉整理时换回来）
};
/* 服务器替人取到的那一页的卡片（apps/archive 的 cardOf） */
export type Card = { title?: string; desc?: string; site?: string; src?: string };
/* 不能添加的原因：dest 去处不收文件，ppt 老格式，format 别的格式，size 过大；空串是能添加 */
export type Verdict = "" | "dest" | "ppt" | "format" | "size";
export type Tally = { image: number; file: number; link: number; text: number; dup: number; ask: number; add: number };
export type GroupKey = "ask" | "image" | "file" | "link" | "text" | "dup";
export type Group = { key: GroupKey; items: IntakeItem[] };

/* ---------- 网址 ---------- */
const TRACK = /^(utm_\w*|fbclid|gclid)$/i;
/* 去掉跟踪参数；别的参数、井号后面的留着。没有跟踪参数的原样给回 */
export function clean(url: string): string {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  const drop = [...u.searchParams.keys()].filter((k) => TRACK.test(k));
  if (!drop.length) return url;
  for (const k of new Set(drop)) u.searchParams.delete(k);
  return u.href;
}
/* 比对用的键：去掉跟踪参数，再按 URL 的规矩写一遍（主机名小写、空路径写成斜杠） */
export function urlKey(url: string): string {
  try {
    return new URL(clean(url.trim())).href;
  } catch {
    return url.trim();
  }
}

/* 网址到空白、引号、尖括号、中文标点为止；末尾的英文标点不算，括号只在配不上时不算（维基的 Foo_(bar) 留着） */
const URL_RE = /https?:\/\/[^\s<>"'`，。；、！？「」『』《》【】（）]+/gi;
const count = (s: string, c: string) => s.split(c).length - 1;
function trimTail(u: string): string {
  let s = u;
  for (;;) {
    const last = s.slice(-1);
    if (/[.,;:!?'"*]/.test(last)) s = s.slice(0, -1);
    else if (last === ")" && count(s, "(") < count(s, ")")) s = s.slice(0, -1);
    else if (last === "]" && count(s, "[") < count(s, "]")) s = s.slice(0, -1);
    else return s;
  }
}
const isWeb = (u: string) => {
  try {
    const x = new URL(u);
    return /^https?:$/.test(x.protocol) && !!x.hostname;
  } catch {
    return false;
  }
};
/* 只有编号、圆点、标点的行（「1.」「- 」）不算字 */
const MARKS = /^[\s\d.\-*•·、:：,，;；()（）[\]#>|+]*$/;

/* 一段粘贴的字：不重复的网址（去掉跟踪参数，按出现的先后），和网址以外剩下的字（每行收起多余的空白，去掉空行和只剩记号的行） */
export function splitPaste(text: string): { urls: string[]; rest: string } {
  const urls: string[] = [];
  const seen = new Set<string>();
  let rest = "";
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const raw = trimTail(m[0]);
    if (!isWeb(raw)) continue;
    const start = m.index ?? 0;
    rest += `${text.slice(at, start)} `;
    at = start + raw.length;
    const url = clean(raw);
    const k = urlKey(url);
    if (seen.has(k)) continue;
    seen.add(k);
    urls.push(url);
  }
  rest += text.slice(at);
  const lines = rest
    .split(/\r?\n/)
    .map((l) => l.replace(/[ \t　]+/g, " ").trim())
    .filter((l) => !MARKS.test(l));
  return { urls, rest: lines.join("\n") };
}

/* ---------- 放进托盘 ---------- */
const firstLine = (s: string): string => (s.split("\n")[0] ?? "").slice(0, 60);
/* 链接按网址起的名字：和 apps/archive 的 fillCard 认的那个一样，卡片后来到了才换得掉 */
export const urlTitle = (url: string): string => linkParts({ url }).main;
export const siteOf = (url: string): string => hostOf(url);

/* 粘贴或回车加入的一段：网址成链接（读取中），剩下的字成一条文字。托盘里已有的网址、一样的字不再放 */
export function addPaste(items: IntakeItem[], text: string, newId: () => string): IntakeItem[] {
  const { urls, rest } = splitPaste(text);
  const have = new Set(items.filter((i) => i.url).map((i) => urlKey(i.url || "")));
  const out = [...items];
  for (const url of urls) {
    const k = urlKey(url);
    if (have.has(k)) continue;
    have.add(k);
    out.push({ id: newId(), kind: "link", title: urlTitle(url), url, loading: true });
  }
  if (rest && !items.some((i) => i.kind === "text" && i.body === rest))
    out.push({ id: newId(), kind: "text", title: firstLine(rest), body: rest });
  return out;
}

/* 选的、拖进来的文件：图片一格一格（preview 给预览图的地址），别的按文件名起名。同一个文件再放一次不算 */
export function addFiles(items: IntakeItem[], files: Iterable<File>, newId: () => string, preview?: (f: File) => string): IntakeItem[] {
  const sig = (f: File) => [f.name, f.size, f.lastModified].join("|");
  const have = new Set(items.filter((i) => i.file).map((i) => sig(i.file as File)));
  const out = [...items];
  for (const f of files) {
    if (have.has(sig(f))) continue;
    have.add(sig(f));
    const image = /^image\//.test(f.type);
    out.push({
      id: newId(),
      kind: image ? "image" : "file",
      title: f.name.replace(/\.[^.]+$/, "").slice(0, 60),
      file: f,
      ...(image && preview ? { src: preview(f) } : {}),
    });
  }
  return out;
}

/* ---------- 能不能添加 ---------- */
const PDF = "application/pdf";
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const isDoc = (f: File) => f.type === PDF || f.type === PPTX || /\.(pdf|pptx)$/i.test(f.name);
/* files：去处收不收 PDF、PPTX；null 是还没选去处（先不说去处不收） */
export function verdict(item: IntakeItem, files: boolean | null): Verdict {
  const f = item.file;
  if (item.kind !== "file" || !f) return "";
  if (/\.ppt$/i.test(f.name) || f.type === "application/vnd.ms-powerpoint") return "ppt";
  if (!isDoc(f)) return "format";
  if (files === false) return "dest";
  if (f.size > ATTACH_MAX) return "size";
  return "";
}
/* 换了去处（或者去处里多了素材）：重算哪些已有、哪些不收。have 是去处里已有的链接网址 */
export function refit(items: IntakeItem[], { files, have }: { files: boolean | null; have: Iterable<string> }): IntakeItem[] {
  const keys = new Set([...have].map(urlKey));
  return items.map((i) => {
    const dup = i.kind === "link" && !!i.url && keys.has(urlKey(i.url));
    const skip = verdict(i, files) !== "";
    return !!i.dup === dup && !!i.skip === skip ? i : { ...i, dup, skip };
  });
}

/* ---------- 改托盘 ---------- */
/* 卡片到了：人没改过的标题换成网页标题，补上网站名、摘要、预览图。取不到（null）只是不再读取中。已经移除的不加回来 */
export function withCard(items: IntakeItem[], id: string, card: Card | null): IntakeItem[] {
  return items.map((i) => {
    if (i.id !== id) return i;
    const next: IntakeItem = { ...i, loading: false };
    if (card?.title && !i.edited) next.title = card.title;
    if (card?.site) next.site = card.site;
    if (card?.desc) next.desc = card.desc;
    if (card?.src) next.src = card.src;
    return next;
  });
}
/* 人改标题：去掉两头的空白；改成空的不算改过（卡片、整理还能填）。要人处理的填了就不再算，那一句说明也不要了 */
export function retitle(items: IntakeItem[], id: string, title: string): IntakeItem[] {
  const s = title.trim();
  return items.map((i) => {
    if (i.id !== id) return i;
    if (s && i.ask) {
      const { note: _note, ...rest } = i;
      return { ...rest, title: s, edited: true, ask: false };
    }
    return { ...i, title: s, edited: !!s };
  });
}
export const remove = (items: IntakeItem[], id: string): IntakeItem[] => items.filter((i) => i.id !== id);

/* ---------- 清点、分组 ---------- */
export const needsTitle = (i: IntakeItem): boolean => !!i.ask && !i.edited;
export const addable = (items: IntakeItem[]): IntakeItem[] => items.filter((i) => !i.dup && !i.skip);

const ORDER: GroupKey[] = ["ask", "image", "file", "link", "text", "dup"];
/* 托盘的分组，次序固定：需要处理、图片、文件、链接、文字、档案馆已有；空的组不给 */
export function groups(items: IntakeItem[]): Group[] {
  const keyOf = (i: IntakeItem): GroupKey => (i.dup ? "dup" : needsTitle(i) ? "ask" : i.kind);
  return ORDER.map((key) => ({ key, items: items.filter((i) => keyOf(i) === key) })).filter((g) => g.items.length);
}
/* 清点那一句的数：各种几件（档案馆已有的、不收的也算在各自的种类里），几条已有、几条要填标题，要添加几件 */
export function tally(items: IntakeItem[]): Tally {
  const n = (k: IntakeKind) => items.filter((i) => i.kind === k).length;
  return {
    image: n("image"),
    file: n("file"),
    link: n("link"),
    text: n("text"),
    dup: items.filter((i) => i.dup).length,
    ask: items.filter((i) => !i.dup && needsTitle(i)).length,
    add: addable(items).length,
  };
}

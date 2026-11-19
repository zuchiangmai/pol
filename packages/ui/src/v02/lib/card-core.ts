/* 名片核心：园地顶上那几项（ADR 0008，设计稿第三部分 2.2）。纯计算，浏览器、公开页、以后的运营脚本共用。
   名片是本人签的一条 site/card，放在 site:<账号> 下，links[0] 链着它换掉的上一张；名字和一句话介绍不在这里，是 id/profile 的那一份。
   CardBody 和服务器的 card_ok（server/sites.py）判得一样，用 test/card-vectors.json 对拍：
   不认识的字段整条拒收（块里面也一样）；以后加字段 v 加 1，先升级服务器。字数按码点数（和 Python 的 len 一样），整个 body 按规范化的字节数 */
import { z } from "zod";
import { avatarSrc } from "./avatar.ts";
import { domain } from "./i18n.js";
import { jcs } from "./sign.js";

const t = domain("garden");

export const CARD_TYPE = "site/card";
export const CARD_V = 1;
/* DiceBear 的风格白名单（设计稿 2.6）：v1 只有 notionists。怎么画见 lib/avatar.ts */
export const AVATAR_STYLES = ["notionists"] as const;
export const LIMITS = {
  direction: 20,
  blocks: 8,
  blockTitle: 20,
  text: 200,
  links: 5,
  title: 40,
  url: 500,
  seed: 32,
  avatar: 256 * 1024,
  body: 6144,
} as const;

const chars = (s: string) => [...s].length;
const upTo = (n: number) => z.string().refine((s) => chars(s) <= n);
/* 首尾的空白：JS 的 \s 那一组（服务器那边照抄这一组，不用两边各自的 strip） */
const EDGE = /^\s|\s$/;
const BREAK = /[\n\r\u2028\u2029]/;
const HEX64 = /^[0-9a-f]{64}$/;

const Avatar = z.union([
  z.strictObject({ style: z.enum(AVATAR_STYLES), seed: z.string().regex(/^[A-Za-z0-9]{1,32}$/) }),
  z.strictObject({
    file: z.strictObject({
      hash: z.string().regex(HEX64),
      mime: z.enum(["image/webp", "image/jpeg", "image/png"]),
      size: z.number().int().min(1).max(LIMITS.avatar),
    }),
  }),
]);
/* 广场卡片上亮哪几块（show）：一个文字块的下标，或者 1–3 个不重样的下标（多选上墙）。只选一块的照旧写一个数，老的读得懂 */
export const SHOW_MAX = 3;
export const showsOf = (c: { show?: number | number[] } | undefined): number[] => (c?.show === undefined ? [] : Array.isArray(c.show) ? c.show : [c.show]);
const packShow = (list: number[]) => (list.length === 0 ? {} : { show: list.length === 1 ? list[0] : list });
const Link = z.strictObject({ title: upTo(LIMITS.title), url: upTo(LIMITS.url).refine((u) => u.startsWith("https://")) });
/* 块的标题：1–20 字、一行 */
const BlockTitle = upTo(LIMITS.blockTitle).refine((s) => s.length > 0 && !BREAK.test(s));
const Block = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), title: BlockTitle, text: upTo(LIMITS.text).refine((s) => s.length > 0) }),
  z.strictObject({ type: z.literal("links"), title: BlockTitle, links: z.array(Link).min(1).max(LIMITS.links) }),
]);

export const CardBody = z
  .strictObject({
    v: z.literal(CARD_V),
    avatar: Avatar.optional(),
    direction: upTo(LIMITS.direction)
      .refine((s) => !EDGE.test(s) && !BREAK.test(s))
      .optional(),
    blocks: z.array(Block).max(LIMITS.blocks).optional(),
    show: z.union([z.number().int().min(0), z.array(z.number().int().min(0)).min(1).max(SHOW_MAX)]).optional(),
  })
  .refine((b) => {
    const list = showsOf(b);
    return new Set(list).size === list.length && list.every((i) => b.blocks?.[i]?.type === "text");
  })
  .refine((b) => new TextEncoder().encode(jcs(b)).length <= LIMITS.body);
export type Card = z.infer<typeof CardBody>;
export type CardBlock = NonNullable<Card["blocks"]>[number];

/* 名字、一句话介绍不在名片里（是 id/profile 的那一份），字数由园地在发布前查（设计稿第一部分「名片字段」） */
export const PROFILE_LIMITS = { name: 40, bio: 200 } as const;
export type Profile = { name: string; bio: string };

/* 草稿里名片那几格（编辑器里正在填的，可能是空的、带首尾空白、超了字数）。头像原样带着（界面见 #215）。
   blocks 是编辑器里的那几块，按显示的次序；show 是草稿里选了上广场的那几块的下标（一个数或一串） */
export type CardLink = { title: string; url: string };
export type DraftBlock = { type: "text"; title: string; text: string } | { type: "links"; title: string; links: CardLink[] };
export type CardDraft = { avatar?: Card["avatar"]; direction?: string; blocks?: DraftBlock[]; show?: number | number[] };

/* 块的建议标题（编辑器「添加一块」里列的），新名片默认带前两块；旧形状的名片迁成块时也用这几个标题 */
const titles = () => ({
  seeking: t("想认识", { $ctx: "名片：想认识什么样的人" }),
  doing: t("最近在做", { $ctx: "名片：这个人最近在做的事" }),
  books: t("喜欢的书", { $ctx: "名片上一块的建议标题" }),
  contact: t("联系方式"),
  site: t("个人网站", { $ctx: "名片上一块的建议标题" }),
  links: t("链接", { $ctx: "名片：旧名片的链接迁成一块时的标题" }),
});
export const suggestedTitles = () => {
  const n = titles();
  return [n.seeking, n.doing, n.books, n.contact, n.site];
};
export const defaultBlocks = (): DraftBlock[] => {
  const n = titles();
  return [
    { type: "text", title: n.seeking, text: "" },
    { type: "text", title: n.doing, text: "" },
  ];
};

const str = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const linksOf = (x: unknown): CardLink[] => (Array.isArray(x) ? x : []).slice(0, LIMITS.links).map((l) => ({ title: str(obj(l).title), url: str(obj(l).url) }));
const blockOf = (x: unknown): DraftBlock | null => {
  const b = obj(x);
  if (b.type === "text") return { type: "text", title: str(b.title), text: str(b.text) };
  if (b.type === "links") return { type: "links", title: str(b.title), links: linksOf(b.links) };
  return null;
};

/* 任何一张名片（签过的、草稿里的、旧形状的 doing / seeking / links / contact）→ 草稿里的那几格。不是对象的给新名片的两块空模板；
   旧形状的：想认识、最近在做两块总在（空的就是模板），链接、联系方式有才加，一个字都不丢。块里只留字，最多 8 块，链接最多 5 条 */
export function cardDraftOf(x: unknown): CardDraft {
  const c = obj(x);
  const av = Avatar.safeParse(c.avatar); /* 导入的文件是别人写的：头像也过一遍洗，不合格就不要 */
  const head = { ...(av.success ? { avatar: av.data } : {}), direction: str(c.direction) };
  if (!Array.isArray(c.blocks)) {
    const n = titles(),
      links = linksOf(c.links);
    const blocks: DraftBlock[] = [
      { type: "text", title: n.seeking, text: str(c.seeking) },
      { type: "text", title: n.doing, text: str(c.doing) },
      ...(links.length ? [{ type: "links" as const, title: n.links, links }] : []),
      ...(str(c.contact) ? [{ type: "text" as const, title: n.contact, text: str(c.contact) }] : []),
    ];
    return { ...head, blocks };
  }
  const blocks = c.blocks
    .map(blockOf)
    .filter((b) => b !== null)
    .slice(0, LIMITS.blocks);
  const raw = Array.isArray(c.show) ? c.show : [c.show];
  const list = [...new Set(raw.filter((i): i is number => typeof i === "number" && blocks[i]?.type === "text"))].slice(0, SHOW_MAX);
  return { ...head, blocks, ...packShow(list) };
}

/* 草稿里的每一块去掉首尾空白（标题里的换行换成空格）、空的链接行不要；有内容的才算（发布时丢掉空块） */
const tidy = (b: DraftBlock): DraftBlock =>
  b.type === "text"
    ? { type: "text", title: b.title.replace(/[\n\r\u2028\u2029]+/g, " ").trim(), text: b.text.trim() }
    : {
        type: "links",
        title: b.title.replace(/[\n\r\u2028\u2029]+/g, " ").trim(),
        links: b.links.map((l) => ({ title: l.title.trim(), url: l.url.trim() })).filter((l) => l.title || l.url),
      };
const filled = (b: DraftBlock) => (b.type === "text" ? !!b.text : b.links.length > 0);

/* 格子 → 要签的 body：去掉首尾空白，空的不写、空块不要；选了上广场的块还在、是文字块，才写进 show（换成去掉空块以后的下标） */
export function cardBodyOf(draft: CardDraft | undefined): Card {
  const direction = (draft?.direction || "").trim();
  const all = (draft?.blocks || []).map(tidy);
  const blocks = all.filter(filled);
  const stars = showsOf(draft)
    .map((i) => all[i])
    .filter((b) => b && filled(b) && b.type === "text")
    .map((b) => blocks.indexOf(b));
  return {
    v: CARD_V,
    ...(draft?.avatar ? { avatar: draft.avatar } : {}),
    ...(direction ? { direction } : {}),
    ...(blocks.length ? { blocks } : {}),
    ...packShow([...new Set(stars)].slice(0, SHOW_MAX)),
  } as Card;
}

/* 哪几格不合规：格子的名字 → required 必填没填、long 超了字数、url 不是 https:// 的地址。
   块是 blocks.<第几块>.title / text，链接是 blocks.<第几块>.links.<第几条>.title / url；有内容的块没写标题是 required。
   都合规但整张超了 6 KB 的，回 { card: "long" }。没有问题回 {} */
export type Problem = "required" | "long" | "url";
export function cardProblems(profile: Partial<Profile>, draft: CardDraft | undefined): Record<string, Problem> {
  const out: Record<string, Problem> = {};
  for (const k of ["name", "bio"] as const) {
    const v = (profile[k] || "").trim();
    if (!v) out[k] = "required";
    else if (chars(v) > PROFILE_LIMITS[k]) out[k] = "long";
  }
  if (chars((draft?.direction || "").trim()) > LIMITS.direction) out.direction = "long";
  (draft?.blocks || []).map(tidy).forEach((b, i) => {
    const at = `blocks.${i}`;
    if (chars(b.title) > LIMITS.blockTitle) out[`${at}.title`] = "long";
    else if (!b.title && filled(b)) out[`${at}.title`] = "required";
    if (b.type === "text") {
      if (chars(b.text) > LIMITS.text) out[`${at}.text`] = "long";
      return;
    }
    b.links.slice(0, LIMITS.links).forEach((l, j) => {
      if (chars(l.title) > LIMITS.title) out[`${at}.links.${j}.title`] = "long";
      if (!l.url.startsWith("https://") || chars(l.url) > LIMITS.url) out[`${at}.links.${j}.url`] = "url";
    });
  });
  if (!Object.keys(out).length && !CardBody.safeParse(cardBodyOf(draft)).success) out.card = "long";
  return out;
}

/* 两张名片的内容一样不一样（按规范化的字节比，键的次序不算） */
export const sameCard = (a: Card | undefined, b: Card | undefined) => !!a && !!b && jcs(a) === jcs(b);

type Signed = { id: string; type: string; by: string; at: number; body: unknown };
/* 一个人最新的那张名片：他签的、形状合规的 site/card 里时间最晚的；同一时刻两张（两台设备分叉）取指纹大的。没有回 null */
export function newestCard<T extends Signed>(records: T[], owner: string): (T & { body: Card }) | null {
  let best: (T & { body: Card }) | null = null;
  for (const r of records) {
    if (r.type !== CARD_TYPE || r.by !== owner || !CardBody.safeParse(r.body).success) continue;
    if (!best || r.at > best.at || (r.at === best.at && r.id > best.id)) best = r as T & { body: Card };
  }
  return best;
}

/* 某一版园地对应哪张名片（设计稿第三部分 11.3）：时间不晚于那一版（at）的名片里最新的一张，同一时刻取指纹大的。
   名片先签、园地后签，所以同一次发布的名片一定算得上。和服务器的 card_for 判得一样，用 test/card-vectors.json 的 pick 对拍 */
export const cardFor = <T extends Signed>(records: T[], owner: string, at: number) =>
  newestCard(
    records.filter((r) => r.at <= at),
    owner,
  );

/* ---------- 广场（设计稿第三部分 5.2） ---------- */
/* 广场上的一个人：身份号、名字和一句话介绍（他最新的 id/profile）、最新的名片、最近一次发布的时刻（服务器给的，只用来排序） */
export type Person = { id: string; name: string; bio: string; card: Card; at: number };
/* 广场上的一张卡片：头像、名字、一句话介绍（名片退役后只剩这几样，ADR 0013；旧名片里的方向、块不再显示） */
export type SquareCard = { id: string; name: string; bio: string; avatar: string; mine: boolean };

/* 头像地址（lib/avatar.ts）：上传的图按指纹从这个人名下取（lib/site.js 的 fileUrl 同一个地址）；选了 DiceBear 的按种子画；没选过的按身份号画默认的小人 */
export const avatarOf = (p: Person) => avatarSrc(p.card.avatar, p.id, (hash) => `/sites/${p.id.slice(0, 16)}/${hash}`);

/* 发布时签的名片只带头像（ADR 0013）：方向、块留在旧草稿里也不签出去 */
export const avatarCard = (draft: CardDraft | undefined): Card => ({ v: CARD_V, ...(draft?.avatar ? { avatar: draft.avatar } : {}) });

/* 一次算出广场要画的卡片：自己第一，其余按发布时刻新的在前，同一时刻按身份号。
   query 不分大小写匹配名字、一句话介绍。不改入参，同样的输入同样的输出 */
export function squareView(people: Person[], opts: { query?: string; me?: string }) {
  const q = (opts.query || "").trim().toLowerCase();
  const hit = (p: Person) => !q || [p.name, p.bio].some((s) => (s || "").toLowerCase().includes(q));
  const rank = (p: Person) => (p.id === opts.me ? 1 : 0);
  const shown = people.filter(hit).sort((a, b) => rank(b) - rank(a) || b.at - a.at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
  const cards: SquareCard[] = shown.map((p) => ({ id: p.id, name: p.name, bio: p.bio, avatar: avatarOf(p), mine: p.id === opts.me }));
  return { cards };
}

/* 园地的草稿 v2（设计稿第三部分 2.4、11.8）。本机读取、服务器加密副本解密、导入文件、恢复历史版本四处都经 toDraftV2 迁过来。
   { v: 2, root, pages, style, rev, pubRev, based,       // 页面树和发布到哪一版：和 v1 一样（lib/garden.js 的 template、draftOf），主题在 style.theme
     profile: { name, bio },                            // 待发布的名字、一句话介绍；和身份资料不同时，发布时签一条新的 id/profile
     card: { avatar?, direction, blocks, show? },        // 名片的格子（lib/card-core.ts 的 CardDraft）；旧的 doing / seeking / links / contact 读进来时迁成块
     meta: { ghost?, converted?, base: { tree?, card?, profile? } } } // 代写的、刚转换的；从哪一版园地、哪张名片、哪条资料开始改的
   页面树仍摊在最外层：第一期编辑器不改写（lib/garden.js 的那套函数都认这个形状），第二期迁 TS 时再收进 site。
   v2 存在草稿区的 draft2、dsync2 键下：旧页面只认 draft 键里的 v1，读不到 v2 就当没有草稿、拿模板或发布过的那一版写回 draft，
   换个键它就盖不到 v2；服务器上的加密副本见 innerV2（核实的经过见 #214） */
import {
  type Card,
  type CardDraft,
  type CardLink,
  cardDraftOf,
  type DraftBlock,
  defaultBlocks,
  LIMITS,
  PROFILE_LIMITS,
  type Profile,
} from "../../../v02/lib/card-core.ts";
import { domain } from "../../../v02/lib/i18n.js";
import { LIMIT, newId } from "./garden.js";
import { RETIRED } from "./garden-themes.js";

const t = domain("garden");

export type DraftMeta = { ghost?: true; converted?: true; base: { tree?: string; card?: string; profile?: string } };
export type DraftV2 = {
  v: 2;
  root: string;
  pages: Record<string, { title: string; blocks: unknown[] }>;
  style: Record<string, unknown>;
  rev: number;
  pubRev: number | null;
  based: string | null;
  profile: Profile;
  card: CardDraft;
  meta: DraftMeta;
};
/* 现在的身份资料、最新的那张名片：v1 迁过来时用（id 记进 meta.base） */
export type Now = { profile?: { id: string; body: Partial<Profile> } | null; card?: { id: string; body: Card } | null };

const str = (x: unknown) => (typeof x === "string" ? x : "");
const obj = (x: unknown): Record<string, unknown> => (x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {});
const profileOf = (x: unknown): Profile => ({ name: str(obj(x).name), bio: str(obj(x).bio) });
function metaOf(x: unknown): DraftMeta {
  const m = obj(x),
    b = obj(m.base);
  const base = Object.fromEntries((["tree", "card", "profile"] as const).filter((k) => typeof b[k] === "string" && b[k]).map((k) => [k, b[k]]));
  return { ...(m.ghost === true ? { ghost: true } : {}), ...(m.converted === true ? { converted: true } : {}), base };
}

/* 首页没有标题（网站名就是名片上的名字）。以前写在首页标题里的字挪成正文最前面的大标题，和名字一样的就不要了；
   只改草稿、不签名，挪过一次标题就空了，再读不会再挪 */
function homeAsBlock(d: DraftV2): DraftV2 {
  const home = d.pages[d.root],
    title = home.title.trim();
  if (!home.title) return d;
  /* 满页先保留原标题，腾出空间后再迁；不能让发布时截掉原末块。和名字一样的也留着：名字也是正文里的块，页面上没有另画的名片 */
  if (title && home.blocks.length >= LIMIT.blocks) return d;
  const head = { id: newId(6), type: "heading", props: { level: 1 }, content: [{ text: title }] };
  const blocks = title ? [head, ...home.blocks] : home.blocks;
  return { ...d, pages: { ...d.pages, [d.root]: { ...home, title: "", blocks } } };
}

/** 任何一份草稿 → v2；不是草稿（没有首页、不认识的版本）回 null */
export function toDraftV2(x: unknown, now: Now): DraftV2 | null {
  const d = obj(x),
    pages = obj(d.pages);
  if ((d.v !== 1 && d.v !== 2) || typeof d.root !== "string" || !Object.hasOwn(pages, d.root)) return null;
  const site = {
    root: d.root,
    pages: pages as DraftV2["pages"],
    style: RETIRED.has(obj(d.style).theme as string) ? { ...obj(d.style), theme: "polis" } : obj(d.style),
    rev: typeof d.rev === "number" ? d.rev : 0,
    pubRev: typeof d.pubRev === "number" ? d.pubRev : null,
    based: typeof d.based === "string" ? d.based : null,
  };
  if (d.v === 2) return homeAsBlock({ v: 2, ...site, profile: profileOf(d.profile), card: cardDraftOf(d.card), meta: metaOf(d.meta) });
  /* v1：名字、介绍从身份来；名片是 #213 那时草稿里的方向、想认识（迁成块），没有就是最新的那张 */
  const base = { ...(site.based ? { tree: site.based } : {}), ...(now.card ? { card: now.card.id } : {}), ...(now.profile ? { profile: now.profile.id } : {}) };
  return homeAsBlock({ v: 2, ...site, profile: profileOf(now.profile?.body), card: cardDraftOf(d.card ?? now.card?.body), meta: { base } });
}

/* ---------- 四步建站（#218 拿掉）发布过、存过的个人站文档 → 草稿 v2。只读一次、只进草稿，不签名 ----------
   介绍的名字、一句话介绍进 profile（超过 200 字的截断，全文放在正文最前面）；介绍的照片是那一版里的小图（WebP、JPEG、PNG，≤ 256 KB）就当头像。
   名片：新名片的两块空模板，联系方式（手机号只在板块写明显示时才放），https 的链接最多五条。
   正文按板块的次序（藏起来的板块不要；没有板块的按条目的种类）：文字、作品（标题、说明、链接卡片）、经历、名片放不下的链接。
   照片、封面不搬（四步建站的照片在这里画不出来）。文档认不出的回 problem，不抛异常 */
type Studio = Record<string, unknown> & { id?: unknown; kind?: unknown };
type Run = { text: string };
type Body = { id: string; type: string; props?: Record<string, unknown>; content?: Run[] };
const SECTIONS = ["hero", "about", "works", "experience", "links", "contact"] as const;
const KINDS: Record<string, readonly string[]> = {
  hero: ["intro"],
  about: ["intro", "text"],
  works: ["work", "article", "media"],
  experience: ["experience"],
  links: ["link"],
  contact: ["contact"],
};
const AVATAR_MIMES = ["image/webp", "image/jpeg", "image/png"];
const cut = (s: string, n: number) => [...s].slice(0, n).join("");

export function fromStudio(
  doc: unknown,
  now: Now,
  { tree = null, files = {} }: { tree?: string | null; files?: Record<string, unknown> } = {},
): DraftV2 | { problem: "unrecognized" | "empty" } {
  const d = obj(doc);
  if (!Array.isArray(d.entries)) return { problem: "unrecognized" };
  const entries = (d.entries as unknown[]).filter((e): e is Studio => !!e && typeof e === "object" && typeof (e as Studio).kind === "string");
  const byId = new Map(entries.map((e) => [str(e.id), e]));
  /* 板块：[种类, 条目, 显示手机号]；没有板块（或者板块认不出）就按种类把条目排好 */
  const plan = Array.isArray(obj(d.plan).sections) ? (obj(d.plan).sections as unknown[]).map(obj) : [];
  const sections = plan.length
    ? plan
        .filter((s) => s.hidden !== true && typeof s.type === "string" && Object.hasOwn(KINDS, s.type))
        .map((s) => ({
          type: s.type as string,
          list: (Array.isArray(s.entryIds) ? s.entryIds : [])
            .map((id) => byId.get(str(id)))
            .filter((e): e is Studio => !!e && KINDS[s.type as string].includes(str(e.kind))),
          phone: s.showPhone === true,
        }))
    : SECTIONS.map((type) => ({
        type,
        list: entries.filter((e) => KINDS[type].includes(str(e.kind)) && (type !== "about" || e.kind === "text")),
        phone: false,
      }));

  const intro = entries.find((e) => e.kind === "intro");
  const name = str(intro?.name).trim() || str(now.profile?.body.name),
    fullBio = str(intro?.bio).trim();
  const bio = fullBio ? cut(fullBio, PROFILE_LIMITS.bio) : str(now.profile?.body.bio);

  let n = 0;
  const id = () => `b${++n}`;
  const runs = (s: string): Run[] => (s ? [{ text: s }] : []);
  const para = (s: string): Body => ({ id: id(), type: "paragraph", content: runs(s) });
  const head = (level: number, s: string): Body => ({ id: id(), type: "heading", props: { level }, content: runs(s) });
  const link = (url: string, title: string): Body => ({ id: id(), type: "bookmark", props: { url, title } });
  const body: Body[] = fullBio && fullBio !== bio ? [para(fullBio)] : [];
  const contacts: string[] = [],
    cardLinks: CardLink[] = [];
  for (const s of sections) {
    if (s.type === "about")
      for (const e of s.list) {
        if (str(e.title).trim()) body.push(head(2, str(e.title).trim()));
        for (const p of str(e.body)
          .trim()
          .split(/\n\s*\n/))
          if (p.trim()) body.push(para(p.trim()));
      }
    if (s.type === "works") {
      const part: Body[] = [];
      for (const e of s.list) {
        const title = str(e.title).trim(),
          about = str(e.description || e.summary).trim(),
          url = str(e.url).trim();
        if (title) part.push(head(3, title));
        if (about) part.push(para(about));
        if (/^https?:\/\//.test(url)) part.push(link(url, title));
      }
      if (part.length) body.push(head(2, t("作品", { $ctx: "旧版园地转换成草稿时，作品一节的标题" })), ...part);
    }
    if (s.type === "experience") {
      const part: Body[] = [];
      for (const e of s.list) {
        const title = [str(e.role).trim(), str(e.organization).trim()].filter(Boolean).join(" · ");
        if (title) part.push(head(3, title));
        for (const x of [str(e.period).trim(), str(e.description).trim()]) if (x) part.push(para(x));
      }
      if (part.length) body.push(head(2, t("经历", { $ctx: "旧版园地转换成草稿时，经历一节的标题" })), ...part);
    }
    if (s.type === "links") {
      const rest = [];
      for (const e of s.list) {
        const url = str(e.url).trim(),
          title = str(e.title).trim();
        if (url.startsWith("https://") && [...url].length <= LIMITS.url && cardLinks.length < LIMITS.links)
          cardLinks.push({ title: cut(title, LIMITS.title), url });
        else if (/^https?:\/\//.test(url)) rest.push(link(url, title));
      }
      if (rest.length) body.push(head(2, t("链接", { $ctx: "名片：旧名片的链接迁成一块时的标题" })), ...rest);
    }
    if (s.type === "contact")
      for (const e of s.list)
        if (str(e.value).trim() && (e.method !== "phone" || s.phone)) contacts.push([str(e.label).trim(), str(e.value).trim()].filter(Boolean).join(" "));
  }
  if (!str(intro?.name).trim() && !fullBio && !body.length && !contacts.length && !cardLinks.length) return { problem: "empty" };

  const blocks: DraftBlock[] = [
    ...defaultBlocks(),
    ...(contacts.length ? [{ type: "text" as const, title: t("联系方式"), text: cut(contacts.join("\n"), LIMITS.text) }] : []),
    ...(cardLinks.length ? [{ type: "links" as const, title: t("链接", { $ctx: "名片：旧名片的链接迁成一块时的标题" }), links: cardLinks }] : []),
  ];
  /* 照片：这一版的文件清单里写着它（/media/<指纹>.jpg），类型、大小名片收得下 */
  const photo = str(intro?.photo),
    file = Object.values(files)
      .map(obj)
      .find((f) => f.hash === photo);
  const avatar =
    /^[0-9a-f]{64}$/.test(photo) &&
    file &&
    AVATAR_MIMES.includes(str(file.mime)) &&
    Number.isInteger(file.size) &&
    (file.size as number) > 0 &&
    (file.size as number) <= LIMITS.avatar
      ? { avatar: { file: { hash: photo, mime: str(file.mime) as "image/webp", size: file.size as number } } }
      : {};
  const base = { ...(tree ? { tree } : {}), ...(now.card ? { card: now.card.id } : {}), ...(now.profile ? { profile: now.profile.id } : {}) };
  return {
    v: 2,
    root: "home",
    pages: { home: { title: "", blocks: body } },
    style: { theme: "polis" },
    rev: 0,
    pubRev: null,
    based: tree,
    profile: { name, bio },
    card: { ...avatar, direction: "", blocks },
    meta: { converted: true, base },
  };
}

/** 根地块最新的那一版是四步建站发布的（kind static，带着个人站文档）：转成草稿，认不出、没内容的回 null。
    是块式园地、撤下了、别的静态网站的也回 null */
export function fromStudioTree(tree: { id: string; body: Record<string, unknown> } | null | undefined, now: Now): DraftV2 | null {
  const b = tree?.body;
  if (!tree || !b || b.off || b.kind !== "static" || !b.document || typeof b.document !== "object") return null;
  const got = fromStudio(b.document, now, { tree: tree.id, files: obj(b.files) });
  return "problem" in got ? null : got;
}

/** 没动过的模板：开园地时照这台设备上的身份资料、名片现画的那一份，没改过（rev 0）、没发布过、不是转换来的或导入的代写稿。
    它不存进草稿区；身份资料、名片后到时整份重画（apps/garden 的 redraw，#458） */
export const untouched = (d: DraftV2) => d.rev === 0 && d.pubRev === null && !d.based && !d.meta.converted && !d.meta.ghost;

/** 身份资料换了一条（在身份应用里改了名字）：草稿里的名字、介绍还是开始改时的那份 was（没在园地里改过；开始时没有资料的是空的），
    就换成新的；改过的不动 */
export function fromIdentity(draft: DraftV2, now: { id: string; body: Partial<Profile> }, was: Partial<Profile> | null | undefined): DraftV2 {
  if (draft.meta.base.profile === now.id) return draft;
  const old = profileOf(was);
  if (draft.profile.name !== old.name || draft.profile.bio !== old.bio) return draft;
  return { ...draft, profile: profileOf(now.body), meta: { ...draft.meta, base: { ...draft.meta.base, profile: now.id } } };
}

/** 封进 site/draft 的 v2 明文（外面那条 site/draft 的形状不变）。只认 v1 的旧页面打开以后，v 不是 1、也没有 personal，
    就当「取回的草稿未通过校验」停下，不会把自己的草稿接在它后面存上去；所以个人站在 v2 里换成 personalSite（lib/personal-draft.js 读） */
export function innerV2(
  site: unknown,
  based: string | null,
  media: Record<string, unknown>,
  draft: Pick<DraftV2, "profile" | "card" | "meta">,
  personal: unknown,
) {
  return {
    v: 2 as const,
    site,
    based: based || null,
    media,
    profile: draft.profile,
    card: draft.card,
    meta: draft.meta,
    ...(personal && typeof personal === "object" ? { personalSite: personal } : {}),
  };
}

// Shared constants, types, block kind metadata, and cover/clipboard helpers for the garden editor.
import {
  Archive,
  Building2,
  Check,
  Code,
  FileText,
  Film,
  GraduationCap,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  Link as LinkIcon,
  List,
  ListCollapse,
  ListOrdered,
  ListTodo,
  type LucideIcon,
  Minus,
  Quote,
  Table as TableIcon,
  Ticket,
  Type as TypeIcon,
} from "lucide-react";
import type { KeyboardEvent, ReactNode } from "react";
import type { Block, Draft, SiteStyle } from "../model.ts";
import type { Env, T } from "./face.ts";
import * as D from "./lib/blocks.ts";
import { markup } from "./lib/markup.ts";
import { Clip, type SiteCtx, styleProps } from "./site.tsx";

/** Resolves a kept media CID to its displayable object URL through the device's file service. */
export const useMedia = (env: Env, cid: string): string => env.useFile(cid, env.g.types.get(cid) ?? "image/png") ?? "";

export const EDITOR = "/garden/edit";
/** The editor's address of one of the draft's pages. */
export const pageAddress = (d: { readonly root: string }, id: string): string => (id === d.root ? EDITOR : `/garden/p/${id}`);

/* 块的种类叫什么（照 Notion：文本、标题 1/2/3……）：斜杠菜单、「转换为」、空块里的提示、证明块的标题都用它 */
export const KIND = (t: T): Record<string, string> => ({
  paragraph: t("文本", { $ctx: "块的种类：普通的一段字" }),
  h1: t("标题 1", { $ctx: "块的种类：一级标题（H1）" }),
  h2: t("标题 2", { $ctx: "块的种类：二级标题（H2）" }),
  h3: t("标题 3", { $ctx: "块的种类：三级标题（H3）" }),
  bulletListItem: t("项目符号列表", { $ctx: "块的种类：前面是圆点的列表" }),
  numberedListItem: t("编号列表", { $ctx: "块的种类：前面是 1. 2. 3. 的列表" }),
  checkListItem: t("待办清单", { $ctx: "块的种类：前面有勾选框" }),
  toggle: t("折叠列表", { $ctx: "块的种类：点一下展开下面的内容" }),
  quote: t("引用", { $ctx: "块的种类" }),
  codeBlock: t("代码", { $ctx: "块的种类" }),
  divider: t("分隔线", { $ctx: "块的种类" }),
  image: t("图片", { $ctx: "块的种类" }),
  video: t("视频", { $ctx: "块的种类" }),
  bookmark: t("链接卡片", { $ctx: "块的种类" }),
  table: t("表格", { $ctx: "块的种类" }),
  page: t("页面", { $ctx: "块的种类" }),
  stamps: t("到场活动", { $ctx: "块的种类" }),
  cities: t("所在的城", { $ctx: "块的种类" }),
  channels: t("创建的专题", { $ctx: "块的种类" }),
  programs: t("参加的驻留", { $ctx: "块的种类：驻留计划发的凭证，往期的也在" }),
});
/* 每一种块的图标，和打字时能直接变成它的 markdown 记号（菜单里灰字写在右边） */
export const KIND_ICON: Readonly<Record<string, LucideIcon>> = {
  paragraph: TypeIcon,
  h1: Heading1,
  h2: Heading2,
  h3: Heading3,
  bulletListItem: List,
  numberedListItem: ListOrdered,
  checkListItem: ListTodo,
  toggle: ListCollapse,
  quote: Quote,
  codeBlock: Code,
  divider: Minus,
  image: ImageIcon,
  video: Film,
  bookmark: LinkIcon,
  table: TableIcon,
  page: FileText,
  stamps: Ticket,
  cities: Building2,
  channels: Archive,
  programs: GraduationCap,
};
export const HINT: Readonly<Record<string, string>> = {
  h1: "#",
  h2: "##",
  h3: "###",
  bulletListItem: "-",
  numberedListItem: "1.",
  checkListItem: "[]",
  quote: ">",
  codeBlock: "```",
  divider: "---",
};
/* 菜单里的一行：图标、名字、记号；选着的那一种打勾 */
export function KindRow({ k, on, t }: { readonly k: string; readonly on?: boolean; readonly t: T }): ReactNode {
  const Icon = KIND_ICON[k];
  return (
    <>
      {Icon ? <Icon className="dr-mi" aria-hidden /> : null}
      <span className="dr-mname">{KIND(t)[k]}</span>
      {HINT[k] ? <kbd className="dr-mkey">{HINT[k]}</kbd> : null}
      {on ? <Check className="dr-mcheck" aria-hidden /> : null}
    </>
  );
}
/* 块的菜单右边灰字写的快捷键（照 Notion），Mac 和别的系统写法不一样 */
export const keysOf = (mac: boolean): Record<string, string> =>
  mac
    ? { dup: "⌘D", up: "⌥⇧↑", down: "⌥⇧↓", indent: "Tab", out: "⇧Tab", del: "Del" }
    : { dup: "Ctrl+D", up: "Alt+Shift+↑", down: "Alt+Shift+↓", indent: "Tab", out: "Shift+Tab", del: "Del" };
/* 斜杠菜单分三组：基础（字块）、媒体、证明 */
export const GROUP = (t: T): Record<string, string> => ({
  basic: t("基础", { $ctx: "斜杠菜单的分组：文本、标题、列表这些字块" }),
  media: t("媒体", { $ctx: "斜杠菜单的分组：图片、视频、链接卡片、表格、页面" }),
  proof: t("证明", { $ctx: "斜杠菜单的分组：到场活动、所在的城这些证明块" }),
});
/* 能互相「变成」的几种字块 */
export const TURN = ["paragraph", "h1", "h2", "h3", "bulletListItem", "numberedListItem", "checkListItem", "toggle", "quote", "codeBlock"];
export const groupOf = (k: string): string =>
  ["stamps", "cities", "channels", "programs"].includes(k) ? "proof" : TURN.includes(k) ? "basic" : "media";

/* 斜杠菜单：名字（KIND，按现在的语言）、拼音首字母和英文都认。中文标点下斜杠键打出来的是「、」，也算。
   keys 是搜索用的别名，不显示；里面的中文是给打中文的人搜的，换了语言也照样认，不翻 */
export const ITEMS: readonly { readonly k: string; readonly keys: string }[] = [
  { k: "paragraph", keys: "text p zw zhengwen 文字" }, // l10n-ignore
  { k: "h1", keys: "h1 heading dbt biaoti 标题 #" }, // l10n-ignore
  { k: "h2", keys: "h2 heading bt biaoti ##" },
  { k: "h3", keys: "h3 heading xbt biaoti ###" },
  { k: "bulletListItem", keys: "ul list bullet lb liebiao -" },
  { k: "numberedListItem", keys: "ol number bh bianhao 1." },
  { k: "checkListItem", keys: "todo check task db daiban []" },
  { k: "toggle", keys: "toggle fold details zd zhedie" },
  { k: "quote", keys: "quote yy yinyong >" },
  { k: "codeBlock", keys: "code dm daima ```" },
  { k: "divider", keys: "hr divider line fgx fenge ---" },
  { k: "image", keys: "img image picture photo tp tupian 照片" }, // l10n-ignore
  { k: "video", keys: "video youtube bilibili vimeo sp shipin" },
  { k: "bookmark", keys: "link bookmark url lj lianjie kapian social instagram twitter x github youtube xiaohongshu shejiao zhuye" },
  { k: "table", keys: "table bg biaoge" },
  { k: "page", keys: "page subpage ym yemian 子页" }, // l10n-ignore
  { k: "stamps", keys: "stamps events hd huodong dgdc 章 护照" }, // l10n-ignore
  { k: "cities", keys: "cities polis city zdc cheng 签证" }, // l10n-ignore
  { k: "channels", keys: "channels archive pd pindao 档案馆" }, // l10n-ignore
  { k: "programs", keys: "programs residency cohort zl zhuliu 驻留 计划" }, // l10n-ignore
];
export const SLASH = /^[/、](\S{0,12})$/;
export const SLASH_HEAD = /^[/、]\S*/;
export const filtered = (q: string, t: T): typeof ITEMS => {
  const names = KIND(t);
  return ITEMS.filter((x) => !q || (names[x.k] ?? "").toLowerCase().includes(q) || x.keys.split(" ").some((w) => w.startsWith(q)));
};
/* 空块里的提示：正文是「写点什么」，别的就是种类的名字 */
export const PH = (kind: string, t: T): string =>
  kind === "paragraph" ? t("输入内容", { $ctx: "空的正文块里的提示" }) : TURN.includes(kind) ? (KIND(t)[kind] ?? "") : "";
export const PROOF_NONE = (t: T): Record<string, string> => ({
  stamps: t("暂无到场记录"),
  cities: t("尚未加入任何城"),
  channels: t("暂无创建的专题"),
  programs: t("暂无驻留记录"),
});
/* 输入法正在拼字：回车是选词，不是换行。Safari 选词的那一下 isComposing 已经是 false，只剩 keyCode 229 */
export const composingKey = (e: KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229;
/* 一页叫什么：首页没有标题，就是名片上的名字 */
export const nameOf = (d: Draft, id: string, t: T): string => d.pages[id]?.title || (id === d.root ? d.profile?.name : "") || t("未命名");
export const TITLE = "title"; // 光标要去页面标题（块的 id 是 6 位，撞不上）
/** The theme's attributes on the outermost box: data-theme, data-font, and the chosen colours as --c-* in its style. */
export const frameProps = (style: SiteStyle | undefined): Record<string, unknown> => styleProps(style);
export const P = D.propsOf;

/** Where the caret goes after the next drawing: a block (at a character, or a stretch), or a page's title. */
export type Want =
  | { readonly id: string; readonly at: number | "end"; readonly end?: number | "end"; readonly page?: string }
  | { readonly title: string };
/** A menu open on a block: the slash menu, its query and the row picked. */
export type MenuAt = { readonly id: string; readonly q: string; readonly sel: number };
export type Picked = { readonly a: string; readonly b: string };
export type Drag = { readonly id: string; readonly over?: string; readonly before?: boolean };
export type ToolAt = { readonly id: string; readonly start: number; readonly end: number; readonly x: number; readonly y: number };

/** Blocks as the clipboard holds them (site.tsx Clip), drawn to HTML. */
export function clipOf(list: readonly Block[], draft: Draft, t: T): string {
  const ctx: SiteCtx = { site: draft, href: (pid) => `/garden/p/${pid}`, useImg: () => "", t };
  return clipMarkup(list, ctx);
}
const clipMarkup = (list: readonly Block[], ctx: SiteCtx): string => markup(<Clip blocks={list} ctx={ctx} />);

export function CoverEdit({ env, cover }: { readonly env: Env; readonly cover: NonNullable<SiteStyle["cover"]> }): ReactNode {
  return cover.src ? (
    <div className="dr-cover dr-cover-edit">
      <img src={cover.src} alt="" />
    </div>
  ) : cover.media ? (
    <MediaCover env={env} media={cover.media} />
  ) : null;
}
function MediaCover({ env, media }: { readonly env: Env; readonly media: string }): ReactNode {
  const src = useMedia(env, media);
  return src ? (
    <div className="dr-cover dr-cover-edit">
      <img src={src} alt="" />
    </div>
  ) : null;
}

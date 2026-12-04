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

const EDITOR = "/garden/edit";
/** The editor's address of one of the draft's pages. */
export const pageAddress = (d: { readonly root: string }, id: string): string => (id === d.root ? EDITOR : `/garden/p/${id}`);

export const KIND = (t: T): Record<string, string> => ({
  paragraph: t("Text", { $ctx: "Block type: plain paragraph of text" }),
  h1: t("Heading 1", { $ctx: "Block type: level 1 heading (H1)" }),
  h2: t("Heading 2", { $ctx: "Block type: level 2 heading (H2)" }),
  h3: t("Heading 3", { $ctx: "Block type: level 3 heading (H3)" }),
  bulletListItem: t("Bulleted list", { $ctx: "Block type: list with bullet points" }),
  numberedListItem: t("Numbered list", { $ctx: "Block type: list numbered 1. 2. 3." }),
  checkListItem: t("To-do list", { $ctx: "Block type: list with checkboxes" }),
  toggle: t("Toggle list", { $ctx: "Block type: tap to expand the content below" }),
  quote: t("Quote", { $ctx: "Block type" }),
  codeBlock: t("Code", { $ctx: "Block type" }),
  divider: t("Divider", { $ctx: "Block type" }),
  image: t("Image", { $ctx: "Block type" }),
  video: t("Video", { $ctx: "Block type" }),
  bookmark: t("Link card", { $ctx: "Block type" }),
  table: t("Table", { $ctx: "Block type" }),
  page: t("Page", { $ctx: "Block type" }),
  stamps: t("Events attended", { $ctx: "Block type" }),
  cities: t("Cities", { $ctx: "Block type" }),
  channels: t("Collections created", { $ctx: "Block type" }),
  programs: t("Residencies", { $ctx: "Block type: credentials issued by residency programs, including past ones" }),
});
const KIND_ICON: Readonly<Record<string, LucideIcon>> = {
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
const HINT: Readonly<Record<string, string>> = {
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
export const keysOf = (mac: boolean): Record<string, string> =>
  mac
    ? { dup: "⌘D", up: "⌥⇧↑", down: "⌥⇧↓", indent: "Tab", out: "⇧Tab", del: "Del" }
    : { dup: "Ctrl+D", up: "Alt+Shift+↑", down: "Alt+Shift+↓", indent: "Tab", out: "Shift+Tab", del: "Del" };
export const GROUP = (t: T): Record<string, string> => ({
  basic: t("Basic", { $ctx: "Slash menu group: text, headings, lists and other text blocks" }),
  media: t("Media", { $ctx: "Slash menu group: image, video, link card, table and page" }),
  proof: t("Proofs", { $ctx: "Slash menu group: proof blocks such as events attended and the city lived in" }),
});
export const TURN = ["paragraph", "h1", "h2", "h3", "bulletListItem", "numberedListItem", "checkListItem", "toggle", "quote", "codeBlock"];
export const groupOf = (k: string): string =>
  ["stamps", "cities", "channels", "programs"].includes(k) ? "proof" : TURN.includes(k) ? "basic" : "media";

const ITEMS: readonly { readonly k: string; readonly keys: string }[] = [
  { k: "paragraph", keys: "text p zw zhengwen 文字" },
  { k: "h1", keys: "h1 heading dbt biaoti 标题 #" },
  { k: "h2", keys: "h2 heading bt biaoti ##" },
  { k: "h3", keys: "h3 heading xbt biaoti ###" },
  { k: "bulletListItem", keys: "ul list bullet lb liebiao -" },
  { k: "numberedListItem", keys: "ol number bh bianhao 1." },
  { k: "checkListItem", keys: "todo check task db daiban []" },
  { k: "toggle", keys: "toggle fold details zd zhedie" },
  { k: "quote", keys: "quote yy yinyong >" },
  { k: "codeBlock", keys: "code dm daima ```" },
  { k: "divider", keys: "hr divider line fgx fenge ---" },
  { k: "image", keys: "img image picture photo tp tupian 照片" },
  { k: "video", keys: "video youtube bilibili vimeo sp shipin" },
  { k: "bookmark", keys: "link bookmark url lj lianjie kapian social instagram twitter x github youtube xiaohongshu shejiao zhuye" },
  { k: "table", keys: "table bg biaoge" },
  { k: "page", keys: "page subpage ym yemian 子页" },
  { k: "stamps", keys: "stamps events hd huodong dgdc 章 护照" },
  { k: "cities", keys: "cities polis city zdc cheng 签证" },
  { k: "channels", keys: "channels archive pd pindao 档案馆" },
  { k: "programs", keys: "programs residency cohort zl zhuliu 驻留 计划" },
];
export const SLASH = /^[/、](\S{0,12})$/;
export const SLASH_HEAD = /^[/、]\S*/;
export const filtered = (q: string, t: T): typeof ITEMS => {
  const names = KIND(t);
  return ITEMS.filter((x) => !q || (names[x.k] ?? "").toLowerCase().includes(q) || x.keys.split(" ").some((w) => w.startsWith(q)));
};
export const PH = (kind: string, t: T): string =>
  kind === "paragraph" ? t("Write something", { $ctx: "Hint in an empty text block" }) : TURN.includes(kind) ? (KIND(t)[kind] ?? "") : "";
export const PROOF_NONE = (t: T): Record<string, string> => ({
  stamps: t("No events attended yet"),
  cities: t("No cities joined yet"),
  channels: t("No collections yet"),
  programs: t("No residencies yet"),
});
export const composingKey = (e: KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229;
export const nameOf = (d: Draft, id: string, t: T): string => d.pages[id]?.title || (id === d.root ? d.profile?.name : "") || t("Untitled");
export const TITLE = "title";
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
    <MediaCover env={env} media={cover.media} w={cover.w} h={cover.h} />
  ) : null;
}
function MediaCover({
  env,
  media,
  w,
  h,
}: {
  readonly env: Env;
  readonly media: string;
  readonly w?: number | undefined;
  readonly h?: number | undefined;
}): ReactNode {
  const src = useMedia(env, media);
  const ratio = !src && w && h ? `${w} / ${h}` : undefined;
  return src ? (
    <div className="dr-cover dr-cover-edit">
      <img src={src} alt="" />
    </div>
  ) : (
    <div className="dr-cover dr-cover-edit dr-cover-loading" style={ratio ? { aspectRatio: ratio } : undefined} aria-hidden="true" />
  );
}

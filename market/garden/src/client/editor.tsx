/* 花园的编辑器：我的网站，照 Notion 写（/garden/edit、/garden/p/<页面>）。左边目录（能拖），右边一页：封面、标题、一块块正文。
   每一块文字是一个可编辑的元素，DOM 不受 React 管（打字时光标不跳，lib/caret.ts），改动读回成 run 存进草稿；
   从外面换了内容（撤销、斜杠菜单、快捷方式）才整块重写。Esc 选中整块，Shift+上下多选几块，一起删、挪、复制。
   对正文的改动是 lib/blocks.ts 里的纯函数；草稿在模型里（change），这里只管画和打字。 */
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Building2,
  Check,
  ChevronRight,
  Code,
  Copy,
  FileText,
  Film,
  FolderInput,
  GraduationCap,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  ImageOff,
  IndentDecrease,
  IndentIncrease,
  Link as LinkIcon,
  List,
  ListCollapse,
  ListOrdered,
  ListTodo,
  type LucideIcon,
  Minus,
  Quote,
  RefreshCw,
  Table as TableIcon,
  Ticket,
  Trash2,
  Type as TypeIcon,
} from "lucide-react";
import {
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  Fragment,
  forwardRef,
  type KeyboardEvent,
  type MouseEvent,
  type MutableRefObject,
  type PointerEvent,
  type ReactNode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Block, Draft, Run, SiteStyle } from "../model.ts";
import type { Env, T } from "./face.ts";
import { Back, Eye, Grip, Menu, More as MoreIcon, Plus, Twist } from "./icons.tsx";
import * as D from "./lib/blocks.ts";
import { brandOf } from "./lib/brands.ts";
import {
  blockAt,
  blur,
  edgeLine,
  focused,
  insertPlain,
  markEmpty,
  ownBlocks,
  pastedBlocks,
  range,
  readRuns,
  select,
  selected,
  showRuns,
  touch,
  unselect,
} from "./lib/caret.ts";
import { useDocument, useElement } from "./lib/dom.ts";
import { markup } from "./lib/markup.ts";
import { BrandIcon, Clip, PageIcon, Proof, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import { EditorStatus, FormHint, Forms, useMedia } from "./status.tsx";

export const EDITOR = "/garden/edit";
/** The editor's address of one of the draft's pages. */
export const pageAddress = (d: { readonly root: string }, id: string): string => (id === d.root ? EDITOR : `/garden/p/${id}`);

/* 块的种类叫什么（照 Notion：文本、标题 1/2/3……）：斜杠菜单、「转换为」、空块里的提示、证明块的标题都用它 */
const KIND = (t: T): Record<string, string> => ({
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
/* 菜单里的一行：图标、名字、记号；选着的那一种打勾 */
function KindRow({ k, on, t }: { readonly k: string; readonly on?: boolean; readonly t: T }): ReactNode {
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
const keysOf = (mac: boolean): Record<string, string> =>
  mac
    ? { dup: "⌘D", up: "⌥⇧↑", down: "⌥⇧↓", indent: "Tab", out: "⇧Tab", del: "Del" }
    : { dup: "Ctrl+D", up: "Alt+Shift+↑", down: "Alt+Shift+↓", indent: "Tab", out: "Shift+Tab", del: "Del" };
/* 斜杠菜单分三组：基础（字块）、媒体、证明 */
const GROUP = (t: T): Record<string, string> => ({
  basic: t("基础", { $ctx: "斜杠菜单的分组：文本、标题、列表这些字块" }),
  media: t("媒体", { $ctx: "斜杠菜单的分组：图片、视频、链接卡片、表格、页面" }),
  proof: t("证明", { $ctx: "斜杠菜单的分组：到场活动、所在的城这些证明块" }),
});
/* 能互相「变成」的几种字块 */
const TURN = ["paragraph", "h1", "h2", "h3", "bulletListItem", "numberedListItem", "checkListItem", "toggle", "quote", "codeBlock"];
const groupOf = (k: string): string =>
  ["stamps", "cities", "channels", "programs"].includes(k) ? "proof" : TURN.includes(k) ? "basic" : "media";

/* 斜杠菜单：名字（KIND，按现在的语言）、拼音首字母和英文都认。中文标点下斜杠键打出来的是「、」，也算。
   keys 是搜索用的别名，不显示；里面的中文是给打中文的人搜的，换了语言也照样认，不翻 */
const ITEMS: readonly { readonly k: string; readonly keys: string }[] = [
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
const SLASH = /^[/、](\S{0,12})$/;
const SLASH_HEAD = /^[/、]\S*/;
const filtered = (q: string, t: T): typeof ITEMS => {
  const names = KIND(t);
  return ITEMS.filter((x) => !q || (names[x.k] ?? "").toLowerCase().includes(q) || x.keys.split(" ").some((w) => w.startsWith(q)));
};
/* 空块里的提示：正文是「写点什么」，别的就是种类的名字 */
const PH = (kind: string, t: T): string =>
  kind === "paragraph" ? t("输入内容", { $ctx: "空的正文块里的提示" }) : TURN.includes(kind) ? (KIND(t)[kind] ?? "") : "";
const PROOF_NONE = (t: T): Record<string, string> => ({
  stamps: t("暂无到场记录"),
  cities: t("尚未加入任何城"),
  channels: t("暂无创建的专题"),
  programs: t("暂无驻留记录"),
});
/* 输入法正在拼字：回车是选词，不是换行。Safari 选词的那一下 isComposing 已经是 false，只剩 keyCode 229 */
const composingKey = (e: KeyboardEvent): boolean => e.nativeEvent.isComposing || e.keyCode === 229;
/* 一页叫什么：首页没有标题，就是名片上的名字 */
export const nameOf = (d: Draft, id: string, t: T): string => d.pages[id]?.title || (id === d.root ? d.profile?.name : "") || t("未命名");
const TITLE = "title"; // 光标要去页面标题（块的 id 是 6 位，撞不上）
/** The theme's attributes on the outermost box: data-theme, data-font, and the chosen colours as --c-* in its style. */
export const frameProps = (style: SiteStyle | undefined): Record<string, unknown> => styleProps(style);
const P = D.propsOf;

/** Where the caret goes after the next drawing: a block (at a character, or a stretch), or a page's title. */
type Want =
  | { readonly id: string; readonly at: number | "end"; readonly end?: number | "end"; readonly page?: string }
  | { readonly title: string };
/** A menu open on a block: the slash menu, its query and the row picked. */
type MenuAt = { readonly id: string; readonly q: string; readonly sel: number };
type Picked = { readonly a: string; readonly b: string };
type Drag = { readonly id: string; readonly over?: string; readonly before?: boolean };
type ToolAt = { readonly id: string; readonly start: number; readonly end: number; readonly x: number; readonly y: number };

export function Editor({
  env,
  pageId,
  share,
  more,
  confirmPublish,
}: {
  readonly env: Env;
  readonly pageId: string;
  readonly share: () => void;
  readonly more: (pageId: string | null, form: "garden" | "static") => void;
  readonly confirmPublish: () => void;
}): ReactNode {
  const { face, g, draft: d, t, go } = env;
  const page = d.pages[pageId] ?? { title: "", blocks: [] };
  const [nav, setNav] = useState(false);
  const [ghostSeen, setGhostSeen] = useState(false); // 代写的提示关掉了（这次打开以内）；第一次发布后草稿里就没有代写标记了
  const [menu, setMenu] = useState<MenuAt | null>(null); // 斜杠菜单
  const [tool, setTool] = useState<ToolAt | null>(null); // 选中字以后的工具条
  const [drag, setDrag] = useState<Drag | null>(null); // 正在拖的块和落点
  const [picked, setPicked] = useState<Picked | null>(null); // 选中的几块（整块）：从 a 到 b
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set((g.pref.folded as string[] | undefined) || [])); // 收起来的折叠块
  const [styling, setStyling] = useState(false);
  const [editing, setEditing] = useState<string | null>(null); // 手机上正在写的那一块（键盘上方的工具条跟着它）
  /* 下一次画完把光标放到哪；带 page 的，换到那一页才放 */
  const want = useRef<Want | null>(null);
  const main = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const blocks = page.blocks;

  useLayoutEffect(() => {
    void pageId;
    if (main.current) main.current.scrollTop = 0;
    setNav(false);
    setMenu(null);
    setTool(null);
    setPicked(null);
    setStyling(false);
  }, [pageId]);

  /* 光标：先找块里的可编辑元素；没有（图片、分隔线、子页面）就选中整块 */
  const place = (id: string, at: number | "end" = 0, end?: number | "end"): boolean => {
    if (id === TITLE) {
      /* 首页没有标题：去第一行的开头 */
      const el = article.current?.querySelector(".dr-title");
      const first = el ? null : article.current?.querySelector("[data-text]");
      const to = (el || first) as HTMLElement | null;
      if (!to) return false;
      to.focus();
      select(to, el ? (el.textContent ?? "").length : 0);
      return true;
    }
    const box = article.current?.querySelector<HTMLElement>(`[data-block="${id}"]`);
    if (!box) return false;
    const el = box.querySelector<HTMLElement>("[data-text]");
    if (!el) {
      setPicked({ a: id, b: id });
      box.focus();
      return true;
    }
    el.focus();
    const len = D.lengthOf(readRuns(el));
    const clamp = (n: number | "end"): number => Math.min(n === "end" ? len : n, len);
    select(el, clamp(at), end === undefined ? undefined : clamp(end));
    return true;
  };
  useLayoutEffect(() => {
    const w = want.current;
    if (!w) return;
    const to = "title" in w ? w.title : w.page;
    if (to && to !== pageId) return;
    want.current = null;
    if ("title" in w) {
      const el = article.current?.querySelector<HTMLElement>(".dr-title");
      if (el) {
        el.focus();
        select(el, (el.textContent ?? "").length);
      }
      return;
    }
    place(w.id, w.at, w.end);
  });

  /* 撤销要知道每一步时光标在哪。光标每挪一下记一次（selectionchange 在打字的 input 之后才来，
     所以打字那一步记下的是打字之前的位置），告诉模型来这里取 */
  const caret = useRef<unknown>(null);
  const where = (): unknown => {
    const a = focused();
    if (!a || !article.current?.contains(a)) return null;
    if (a.classList.contains("dr-title")) return { title: pageId };
    const box = a.closest<HTMLElement>("[data-block]");
    if (!box) return null;
    const r = a.hasAttribute("data-text") ? range(a) : null;
    return { page: pageId, id: box.dataset.block, at: r ? r.start : 0 };
  };
  const whereNow = useRef(where);
  whereNow.current = where;
  useLayoutEffect(() => {
    void pageId;
    caret.current = null;
    void face.setHere(() => caret.current || whereNow.current());
    return () => void face.setHere(null);
  }, [pageId, face]);
  /* ⌘Z、⌘⇧Z：挂在整页上。撤销掉的那一块不在了、焦点落到了 body，照样接得住；撤销回别的页面就换过去 */
  useDocument(
    "keydown",
    (e) => {
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      if (!mod || (k !== "z" && k !== "y")) return;
      if (e.target !== document.body && !article.current?.contains(e.target as Node)) return;
      e.preventDefault();
      const put = (w: unknown): void => {
        want.current = w as Want | null;
        const at = w as { page?: string; title?: string } | null;
        const to = at?.page || at?.title;
        if (to && to !== pageId) go(pageAddress(face.draftNow(), to));
      };
      void (k === "y" || e.shiftKey ? face.redo : face.undo)(put);
    },
    [pageId],
  );

  const placeRef = useRef(place);
  placeRef.current = place;
  const ops = useMemo(() => makeOps(env, pageId, want, (...args) => placeRef.current(...args)), [pageId, env]);

  /* 选中字：一段字选中了就在上面浮一条工具条 */
  useDocument("selectionchange", () => {
    caret.current = whereNow.current();
    const sel = selected(article.current);
    if (!sel || !main.current) {
      setTool(null);
      return;
    }
    const r = range(sel.el);
    const box = main.current.getBoundingClientRect();
    if (!r || r.start === r.end) {
      setTool(null);
      return;
    }
    setTool({
      id: (sel.el.closest("[data-block]") as HTMLElement).dataset.block ?? "",
      start: r.start,
      end: r.end,
      x: sel.rect.left + sel.rect.width / 2 - box.left,
      y: sel.rect.top - box.top + main.current.scrollTop,
    });
  }, []);

  /* ---------- 选中整块：Esc 选中这一块，Shift+上下多选，退格删、⌘C 复制、⌘X 剪切、Tab 缩进、⌥⇧上下挪 ---------- */
  const pickedIds = useMemo(() => {
    if (!picked) return [];
    const i = blocks.findIndex((b) => b.id === picked.a);
    const j = blocks.findIndex((b) => b.id === picked.b);
    if (i < 0 || j < 0) return [];
    return blocks.slice(Math.min(i, j), Math.max(i, j) + 1).map((b) => b.id);
  }, [picked, blocks]);
  const pickedNow = useRef({ picked, pickedIds });
  pickedNow.current = { picked, pickedIds };
  useDocument(
    "keydown",
    (e) => {
      void (async () => {
        const { picked: p, pickedIds: ids } = pickedNow.current;
        if (!p || !ids.length || e.defaultPrevented) return;
        const tg = e.target as HTMLElement;
        if (tg.isContentEditable || (tg !== document.body && !article.current?.contains(tg))) return;
        const bs = face.draftNow().pages[pageId]?.blocks || [];
        const k = e.key;
        const mod = e.metaKey || e.ctrlKey;
        const at = (id: string): number => bs.findIndex((b) => b.id === id);
        const focusBox = (id: string): void => article.current?.querySelector<HTMLElement>(`[data-block="${id}"]`)?.focus();
        if (k === "Escape") {
          e.preventDefault();
          setPicked(null);
          return;
        }
        if (mod && k.toLowerCase() === "a") {
          e.preventDefault();
          setPicked(ops.ends());
          return;
        }
        if (mod && k.toLowerCase() === "d") {
          e.preventDefault();
          const r = ops.duplicateRange(ids);
          if (r) setPicked(r);
          return;
        }
        if ((k === "ArrowUp" || k === "ArrowDown") && (mod || e.altKey) && e.shiftKey) {
          e.preventDefault();
          ops.moveRange(ids, k === "ArrowUp" ? -1 : 1);
          return;
        }
        if (k === "ArrowUp" || k === "ArrowDown") {
          e.preventDefault();
          const next = bs[at(p.b) + (k === "ArrowUp" ? -1 : 1)];
          if (!next) return;
          if (e.shiftKey) {
            setPicked({ a: p.a, b: next.id });
            focusBox(next.id);
            return;
          }
          if (D.isText(next)) {
            setPicked(null);
            place(next.id, k === "ArrowUp" ? "end" : 0);
          } else {
            setPicked({ a: next.id, b: next.id });
            focusBox(next.id);
          }
          return;
        }
        if (k === "Backspace" || k === "Delete") {
          e.preventDefault();
          setPicked(null);
          await ops.removeRange(ids);
          return;
        }
        if (k === "Tab") {
          e.preventDefault();
          ops.indentRange(ids, e.shiftKey ? -1 : 1);
          return;
        }
        if (mod && (k === "c" || k === "x")) {
          e.preventDefault();
          /* 字（别处贴得进去）和带着这几块原样数据的 HTML（贴回花园照原样还原，贴到别的编辑器按段落、标题、列表分开） */
          const list = ids.map((id) => bs[at(id)]).filter((b): b is Block => b !== undefined);
          const draft = face.draftNow();
          const text = D.blocksText(list, (pid) => nameOf(draft, pid, t));
          try {
            await face.copyBlocks(text, clipOf(list, draft, t));
          } catch {
            env.toast(t("复制失败"), true);
            return;
          }
          if (k === "x") {
            setPicked(null);
            await ops.removeRange(ids);
          } else env.toast(t("已复制 {n} 块", { n: ids.length }));
          return;
        }
        if (k === "Enter" && ids.length === 1) {
          e.preventDefault();
          const b = bs[at(ids[0] as string)];
          if (!b) return;
          setPicked(null);
          if (b.type === "pageLink") go(`/garden/p/${P(b).pageId}`);
          else if (D.isText(b)) place(b.id, "end");
          else ops.insert(b.id, [D.para()]);
        }
      })();
    },
    [pageId],
  );

  /* 拖着选字越过这一块的边界：换成整块选中（照 Notion：选区跨不过两块字，就整块整块地选） */
  const sweep = useRef<{ from: string; on?: boolean } | null>(null);
  useDocument(
    "pointermove",
    (e) => {
      const w = sweep.current;
      if (!w) return;
      if (!(e.buttons & 1)) {
        sweep.current = null;
        return;
      }
      const over = blockAt(e.clientX, e.clientY);
      if (!over || !article.current?.contains(over) || (!w.on && over.dataset.block === w.from)) return;
      if (!w.on) {
        w.on = true;
        article.current.classList.add("dr-sweeping");
        article.current.querySelector<HTMLElement>(`[data-block="${w.from}"]`)?.focus({ preventScroll: true });
      }
      unselect();
      setPicked({ a: w.from, b: over.dataset.block ?? "" });
    },
    [pageId],
  );
  useDocument("pointerup", () => {
    sweep.current = null;
    article.current?.classList.remove("dr-sweeping");
  }, [pageId]);

  /* 收起来的折叠块下面那几块不画 */
  const hidden = useMemo(() => {
    const out = new Set<string>();
    for (const id of folded) for (const c of D.childrenOf(blocks, id)) out.add(c);
    return out;
  }, [folded, blocks]);
  const fold = (id: string): void =>
    setFolded((f) => {
      const n = new Set(f);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      void face.setPref("folded", [...n].slice(-200));
      return n;
    });

  /* 目录里点一个标题：同一页就把光标放过去（顺带滚到那里），别的页先换过去再放 */
  const jump = (pid: string, id: string): void => {
    if (pid !== pageId) {
      want.current = { page: pid, id, at: 0 };
      go(pageAddress(d, pid));
      return;
    }
    setNav(false);
    if (place(id, 0)) article.current?.querySelector(`[data-block="${id}"]`)?.scrollIntoView({ block: "center" });
  };
  const path = D.pathTo(d, pageId);
  const style = d.style || {};
  const pickedSet = new Set(pickedIds);
  let num = 0;
  return (
    <div className="frame dr-frame" {...frameProps(style)}>
      <div className={`dr${nav ? " nav" : ""}`}>
        <aside className="dr-side" aria-label={t("目录")}>
          <Contents env={env} pageId={pageId} want={want} jump={jump} />
        </aside>
        {/* biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/) */}
        <div className="dr-scrim" onClick={() => setNav(false)} />
        <div className="dr-main" ref={main}>
          <header className="dr-top">
            <button type="button" className="home dr-home dr-home-top" data-home="" aria-label={t("返回桌面")}>
              <Back />
            </button>
            <button type="button" className="home ghost dr-navbtn" aria-label={t("目录")} aria-expanded={nav} onClick={() => setNav(!nav)}>
              <Menu />
            </button>
            {/* 面包屑只列自己的页面，返回桌面的按钮在左上。 */}
            <nav className="dr-crumbs" aria-label={t("位置", { $ctx: "花园编辑器顶上的面包屑" })}>
              {path.map((id, i) => (
                <Fragment key={id}>
                  {i ? <span className="dr-slash">/</span> : null}
                  <a href={pageAddress(d, id)} aria-current={id === pageId ? "page" : undefined}>
                    {nameOf(d, id, t)}
                  </a>
                </Fragment>
              ))}
            </nav>
            <EditorStatus env={env} />
            <span className="dr-break" />
            <Forms env={env} at="garden" />
            <button
              type="button"
              className="dr-tbtn"
              data-garden-guide="theme"
              aria-expanded={styling}
              onClick={() => setStyling(!styling)}
            >
              {t("主题")} ▾
            </button>
            {g.shown.kind && !g.shown.off ? (
              <button type="button" className="dr-btn" onClick={share}>
                {t("分享")}
              </button>
            ) : null}
            <button type="button" className="dr-tbtn dr-more" aria-label={t("更多")} onClick={() => more(pageId, "garden")}>
              <MoreIcon />
            </button>
            {g.hosted ? (
              <button type="button" className="dr-btn primary" data-garden-guide="publish" disabled={g.busy} onClick={confirmPublish}>
                {t("发布")}
              </button>
            ) : null}
          </header>
          <FormHint env={env} form="garden" />
          {styling ? <StylePanel env={env} close={() => setStyling(false)} /> : null}
          <article
            className="dr-page"
            ref={article}
            {...frameProps(style)}
            onFocus={(e) => {
              const tg = e.target as HTMLElement;
              if (tg.hasAttribute?.("data-text") || tg.classList?.contains("dr-title")) {
                setPicked(null);
                setEditing(tg.closest<HTMLElement>("[data-block]")?.dataset.block || null);
              }
            }}
            onBlur={() =>
              setTimeout(() => {
                if (!article.current?.contains(focused())) setEditing(null);
              }, 120)
            }
            onPointerDown={(e) => {
              const tg = e.target as HTMLElement;
              if (picked && !tg.closest(".dr-grip") && !tg.closest(".dr-b.picked")) setPicked(null);
              const from =
                e.pointerType === "mouse" &&
                e.button === 0 &&
                !e.shiftKey &&
                tg.closest("[data-text]")?.closest<HTMLElement>("[data-block]");
              sweep.current = from ? { from: from.dataset.block ?? "" } : null;
            }}
            onDragOver={(e) => {
              const ty = [...e.dataTransfer.types];
              if (ty.includes("Files") || (ty.includes("text/uri-list") && g.canLook)) e.preventDefault();
            }}
            onDrop={(e) => {
              const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
              const over =
                (e.target as HTMLElement).closest?.<HTMLElement>("[data-block]")?.dataset.block || blocks[blocks.length - 1]?.id || "";
              if (files.length) {
                e.preventDefault();
                void ops.images(over, files);
                return;
              }
              /* 从别的网页拖来的图、链接：图取回来，链接放一张卡片 */
              const web = (u: string | undefined): string =>
                /^https?:\/\/\S+$/i.test((u || "").trim()) ? D.cleanHref((u || "").trim()) : "";
              const pic = web(/<img[^>]+src="([^"]+)"/i.exec(e.dataTransfer.getData("text/html"))?.[1]?.replace(/&amp;/g, "&"));
              const link = web(
                e.dataTransfer
                  .getData("text/uri-list")
                  .split(/\r?\n/)
                  .find((l) => l && !l.startsWith("#")),
              );
              if (!g.canLook || !(pic || link)) return;
              e.preventDefault();
              if (pic) void ops.imageUrl(over, pic);
              else ops.bookmark(over, link, false);
            }}
          >
            {pageId === d.root && style.cover ? <CoverEdit env={env} cover={style.cover} /> : null}
            {pageId === d.root && d.meta?.ghost && !ghostSeen ? (
              <p className="dr-card-hint dr-ghost" role="note">
                {t("此内容由他人代写，建议改成自己的表述")}{" "}
                <button type="button" className="link" onClick={() => setGhostSeen(true)}>
                  {t("关闭", { $ctx: "按钮：关掉代写的提示" })}
                </button>
              </p>
            ) : null}
            {pageId === d.root && d.meta?.converted ? (
              <p className="dr-card-hint" role="note">
                {t("已从旧版花园转换，请检查后发布", {
                  $note: "用旧的四步建站发布过的人：旧内容已经转成名片和正文放进草稿，发布以后这句话就没了",
                })}
              </p>
            ) : null}
            {pageId === d.root && !page.title ? null : (
              <Plain
                key={`t${pageId}`}
                className="dr-title"
                value={page.title}
                ph={t("未命名")}
                max={D.LIMIT.title}
                t={t}
                onChange={(v) => void face.change((x) => D.withPage(x, pageId, (p) => ({ ...p, title: v })), `title:${pageId}`)}
                onEnter={() => ops.top()}
                onKey={(e) => {
                  const first = blocks[0];
                  if (e.key === "ArrowDown" && first) {
                    e.preventDefault();
                    place(first.id, 0);
                  }
                }}
              />
            )}
            <div className="dr-blocks" data-garden-guide="blocks">
              {blocks.map((b) => {
                if (hidden.has(b.id)) return null;
                num = b.type === "numberedListItem" ? num + 1 : 0;
                return (
                  <BlockView
                    key={b.id}
                    b={b}
                    num={num}
                    env={env}
                    pageId={pageId}
                    ops={ops}
                    menu={menu}
                    setMenu={setMenu}
                    drag={drag}
                    setDrag={setDrag}
                    setTool={setTool}
                    picked={pickedSet.has(b.id)}
                    setPicked={setPicked}
                    folded={folded.has(b.id)}
                    fold={fold}
                  />
                );
              })}
            </div>
            {/* biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/) */}
            <div className="dr-tail" onClick={() => ops.tail()} />
          </article>
          {tool ? <Toolbar tool={tool} setTool={setTool} env={env} ops={ops} pageId={pageId} /> : null}
        </div>
      </div>
      {editing && touch() ? <PhoneBar env={env} id={editing} ops={ops} setMenu={setMenu} /> : null}
    </div>
  );
}

/** Blocks as the clipboard holds them (site.tsx Clip), drawn to HTML. */
function clipOf(list: readonly Block[], draft: Draft, t: T): string {
  const ctx: SiteCtx = { site: draft, href: (pid) => `/garden/p/${pid}`, useImg: () => "", t };
  return clipMarkup(list, ctx);
}
const clipMarkup = (list: readonly Block[], ctx: SiteCtx): string => markup(<Clip blocks={list} ctx={ctx} />);

function CoverEdit({ env, cover }: { readonly env: Env; readonly cover: NonNullable<SiteStyle["cover"]> }): ReactNode {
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

type Ops = ReturnType<typeof makeOps>;

/* 对草稿的一样样改动：变换本身在 lib/blocks.ts，这里接上草稿（change）和光标（want、place）。
   都在事件发生时从 draftNow() 拿最新的，不靠画的时候留下的旧值 */
function makeOps(
  env: Env,
  pageId: string,
  want: MutableRefObject<Want | null>,
  place: (id: string, at?: number | "end", end?: number | "end") => boolean,
) {
  const { face, t, go } = env;
  const blocks = (): readonly Block[] => face.draftNow().pages[pageId]?.blocks || [];
  const at = (id: string): number => blocks().findIndex((b) => b.id === id);
  const edit = (fn: (bs: readonly Block[]) => readonly Block[], key?: string): void =>
    void face.change((d) => D.withBlocks(d, pageId, fn), key);
  const focus = (id: string, pos: number | "end" = 0, end?: number | "end"): void => {
    want.current = { id, at: pos, ...(end === undefined ? {} : { end }) };
  };
  /* 一个变换：{ blocks, focus } 换进草稿，画完把光标放到 focus；草稿没变（不会重画）就当场放 */
  const apply = (fn: (bs: readonly Block[]) => D.Step): void => {
    const before = face.draftNow();
    let f: Want | null = null;
    edit((bs) => {
      const r = fn(bs);
      f = r.focus ? ("title" in r.focus ? { id: TITLE, at: 0 } : r.focus) : null;
      return r.blocks;
    });
    const w = f as Want | null;
    if (w && "id" in w) {
      if (face.draftNow() === before) place(w.id, w.at);
      else want.current = w;
    }
  };
  /* 这几块里有下面还有东西的页面，删之前问一句 */
  const confirmPages = async (ids: readonly string[]): Promise<boolean> => {
    const d = face.draftNow();
    const links = blocks().filter((b) => ids.includes(b.id) && b.type === "pageLink");
    for (const b of links) {
      const sub = D.pageOf(d, P(b).pageId);
      const below = D.descendants(d, P(b).pageId).size;
      const full = sub && (below || sub.blocks.some((x) => !D.isText(x) || D.lengthOf(x.content)));
      if (full && !(await env.ask({ kind: "drop", title: sub.title, below }))) return false;
    }
    return true;
  };
  const ops = {
    /* 光标挪过去，不改草稿（也就不进撤销） */
    select: (id: string, s: number, e?: number): boolean => place(id, s, e),
    /* 打字：DOM 已经是这个样子了，只存下来 */
    typed: (id: string, content: readonly Run[]): void => edit((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b)), `t:${id}`),
    /* 从外面换内容：整块重写，光标放到 pos（或者选中 pos..end） */
    setText(id: string, content: readonly Run[], pos: number | "end", end?: number): void {
      edit((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b)));
      focus(id, pos, end);
    },
    set: (id: string, patch: Partial<Block>, key?: string): void =>
      edit((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)), key),
    turn(id: string, k: string, content?: readonly Run[], pos = 0): void {
      edit((bs) => D.turn(bs, id, k, content));
      focus(id, pos);
    },
    indent: (id: string, delta: number): void => edit((bs) => D.indentBy(bs, id, delta)),
    indentRange: (ids: readonly string[], delta: number): void => edit((bs) => ids.reduce((list, id) => D.indentBy(list, id, delta), bs)),
    split: (id: string, runs: readonly Run[], s: number, e: number): void => apply((bs) => D.split(bs, id, runs, s, e)),
    back: (id: string, runs: readonly Run[]): void => apply((bs) => D.back(bs, id, runs)),
    forward: (id: string, runs: readonly Run[]): void => apply((bs) => D.forward(bs, id, runs)),
    paste: (id: string, runs: readonly Run[], s: number, e: number, lines: readonly (string | Block)[]): void =>
      apply((bs) => D.paste(bs, id, runs, s, e, lines)),
    /* 空的一行贴了一个网址：换成链接卡片，再去取标题、摘要 */
    bookmark(id: string, url: string, replace = true): void {
      const nb = D.block("bookmark", { props: { url, title: "" } });
      apply((bs) => D.place(bs, id, [nb], replace));
      void face.fillCard(nb.id, url).catch(() => undefined);
    },
    /* 从别的网页拖进来的图：取回来放在 after 后面，取不到就放一张链接卡片 */
    async imageUrl(after: string, url: string): Promise<void> {
      try {
        const img = await face.imageFrom(url);
        apply((bs) => D.place(bs, after, [D.block("image", { props: { src: img.src, w: img.w, h: img.h, caption: "" } })], false));
      } catch {
        ops.bookmark(after, url, false);
      }
    },
    step(id: string, up: boolean): boolean {
      const next = blocks()[at(id) + (up ? -1 : 1)];
      if (next) place(next.id, up ? "end" : 0);
      return !!next;
    },
    insert(after: string, add: readonly Block[], focusId: string | undefined = add[0]?.id, pos = 0): void {
      edit((bs) => D.insertAfter(bs, after, add));
      if (focusId) focus(focusId, pos);
    },
    remove: (id: string): Promise<void> => ops.removeRange([id]),
    /* 整页所有块（第二次 ⌘A） */
    ends(): Picked | null {
      const bs = blocks();
      const first = bs[0];
      const last = bs[bs.length - 1];
      return first && last ? { a: first.id, b: last.id } : null;
    },
    async removeRange(ids: readonly string[]): Promise<void> {
      if (!ids.length || !(await confirmPages(ids))) return;
      const bs = blocks();
      const i = at(ids[0] as string);
      const j = at(ids[ids.length - 1] as string);
      const near = bs[i - 1] || bs[j + 1];
      edit((list) => list.filter((x) => !ids.includes(x.id)));
      if (near) focus(near.id, D.isText(near) ? "end" : 0);
    },
    /* 转换为页面：开着那一页，光标放到新页面的标题末尾 */
    toPage(id: string): void {
      const [x, nid] = D.blockToPage(face.draftNow(), pageId, id);
      if (!nid) return;
      void face.change(() => x);
      want.current = { title: nid };
      go(`/garden/p/${nid}`);
    },
    /* 移动到别的页面（连同下面缩进的几块），提示挪到了哪 */
    moveToPage(id: string, to: string): void {
      const before = face.draftNow();
      const x = D.moveBlock(before, pageId, id, to);
      if (x === before) return;
      void face.change(() => x);
      env.toast(t("已移到「{title}」", { title: nameOf(x, to, t) }));
    },
    /* 选中的几块复制一份接在后面，选中换成复制出来的那几块 */
    duplicateRange(ids: readonly string[]): Picked | null {
      const bs = blocks();
      const copies = ids
        .map((id) => bs[at(id)])
        .filter((b): b is Block => !!b && b.type !== "pageLink")
        .map((b) => ({ ...structuredClone(b), id: D.newId(6) }));
      const first = copies[0];
      const last = copies[copies.length - 1];
      if (!first || !last) return null;
      edit((list) => D.insertAfter(list, ids[ids.length - 1], copies));
      return { a: first.id, b: last.id };
    },
    duplicate(id: string): void {
      const b = blocks()[at(id)];
      if (!b || b.type === "pageLink") return;
      const copy = { ...structuredClone(b), id: D.newId(6) };
      ops.insert(id, [copy], copy.id);
    },
    move(id: string, delta: number): void {
      edit((bs) => D.moveBy(bs, id, delta));
      const b = blocks()[at(id)];
      focus(id, b && D.isText(b) ? "end" : 0);
    },
    moveRange: (ids: readonly string[], delta: number): void => edit((bs) => D.moveRange(bs, ids, delta)),
    moveTo: (id: string, target: string, before: boolean): void => edit((bs) => D.moveTo(bs, id, target, before)),
    /* 表格：改一格、加减行列、首行做表头 */
    table: (id: string, fn: (props: Record<string, any>) => Record<string, unknown>, key?: string): void =>
      edit((bs) => bs.map((b) => (b.id === id ? { ...b, props: { ...b.props, ...fn(P(b)) } } : b)), key),
    /* 斜杠菜单选了一样：先把 /… 这几个字拿掉，再变成那一种，或者在这里放一块别的 */
    async pick(id: string, k: string): Promise<void> {
      const b = blocks()[at(id)];
      if (!b) return;
      const head = (SLASH_HEAD.exec(D.plain(b.content)) || [""])[0].length;
      const rest = D.dropHead(b.content, head);
      if (TURN.includes(k)) {
        ops.turn(id, k, rest);
        return;
      }
      const empty = !D.lengthOf(rest);
      const strip = (bs: readonly Block[]): readonly Block[] => bs.map((x) => (x.id === id ? { ...x, content: rest } : x));
      const put = (nb: Block): void => apply((bs) => D.place(strip(bs), id, [nb], empty));
      if (k === "divider") return put(D.block("divider"));
      if (k === "table")
        return put(
          D.block("table", {
            props: {
              rows: [
                ["", "", ""],
                ["", "", ""],
              ],
              head: false,
            },
          }),
        );
      if (D.PROOF.includes(k)) return put(D.block(k));
      if (k === "page") {
        const [d, nid] = D.addPage(D.withBlocks(face.draftNow(), pageId, strip), pageId, id);
        void face.change(() => (empty ? D.withBlocks(d, pageId, (bs) => bs.filter((x) => x.id !== id)) : d));
        want.current = { title: nid };
        go(`/garden/p/${nid}`);
        return;
      }
      /* 视频、链接卡片、图片要先等一张纸或者选图：这之前先把 /… 拿掉 */
      edit(strip);
      focus(id, 0);
      if (k === "video" || k === "bookmark") {
        const got =
          k === "video"
            ? await env.ask({ kind: "video" })
            : (await env.ask({ kind: "url", title: t("链接卡片"), ph: t("网址"), was: "" })) || null;
        /* 传了一个视频文件：原样留在这台设备上（按内容的指纹），发布时传上去 */
        if (got && typeof got === "object") {
          try {
            const media = await face.keepFile(got.file);
            apply((bs) => D.place(bs, id, [D.block("video", { props: { media } })], empty));
          } catch (e) {
            env.toast(e instanceof Error ? e.message : String(e), true);
            place(id, 0);
          }
          return;
        }
        if (typeof got === "string" && got && k === "bookmark") ops.bookmark(id, got, empty);
        else if (typeof got === "string" && got) apply((bs) => D.place(bs, id, [D.block(k, { props: { url: got } })], empty));
        else place(id, 0);
        return;
      }
      if (k === "image") {
        const files = await face.pick("image/*", true);
        if (files.length) await ops.images(id, files, empty);
      }
    },
    /* 放几张图：在 after 后面（replace 就换掉 after 那一块空的） */
    async images(after: string, files: readonly File[], replace = false): Promise<void> {
      try {
        const got: Block[] = [];
        /* 页面上画压过的那张；原图（比它大的）原样留着，发布时一起传，访客点开看原图 */
        for (const f of files.slice(0, 12)) {
          const img = await face.shrink(f);
          const orig = await face.keepOriginal(f, img);
          got.push(D.block("image", { props: { src: img.src, w: img.w, h: img.h, caption: "", ...(orig ? { orig } : {}) } }));
        }
        if (got.length) apply((bs) => D.place(bs, after, got, replace));
      } catch (e) {
        env.toast(e instanceof Error ? e.message : String(e), true);
      }
    },
    /* 标题上回车：到第一块（第一块不是字就在最上面垫一块正文） */
    top(): void {
      const first = blocks()[0];
      if (first && D.isText(first)) {
        if (!place(first.id, 0)) focus(first.id, 0);
        return;
      }
      const nb = D.para();
      edit((bs) => [nb, ...bs]);
      focus(nb.id, 0);
    },
    /* 点页面下面的空白：最后一块是空的正文就到那里，不是就加一块 */
    tail(): void {
      const bs = blocks();
      const last = bs[bs.length - 1];
      if (last && last.type === "paragraph" && !D.lengthOf(last.content) && !D.indentOf(last)) {
        place(last.id, 0);
        return;
      }
      const nb = D.para();
      edit((list) => [...list, nb]);
      focus(nb.id, 0);
    },
    /* 手机键盘上的「+」：这一块是空的正文就在这里打开斜杠菜单，不是就在下面加一块再打开 */
    slash(id: string, setMenu: (m: MenuAt | null) => void): void {
      const b = blocks()[at(id)];
      if (!b) return;
      if (b.type === "paragraph" && !D.lengthOf(b.content)) {
        ops.setText(id, [{ text: "/" }], 1);
        setMenu({ id, q: "", sel: 0 });
        return;
      }
      const nb = { ...D.para("/"), ...(D.indentOf(b) ? { indent: D.indentOf(b) } : {}) };
      ops.insert(id, [nb], nb.id, 1);
      setMenu({ id: nb.id, q: "", sel: 0 });
    },
  };
  return ops;
}

/* ---------- 一块 ---------- */
interface BlockProps {
  readonly b: Block;
  readonly num: number;
  readonly env: Env;
  readonly pageId: string;
  readonly ops: Ops;
  readonly menu: MenuAt | null;
  readonly setMenu: (m: MenuAt | null | ((was: MenuAt | null) => MenuAt | null)) => void;
  readonly drag: Drag | null;
  readonly setDrag: (d: Drag | null) => void;
  readonly setTool: (t: ToolAt | null) => void;
  readonly picked: boolean;
  readonly setPicked: (p: Picked | null | ((was: Picked | null) => Picked | null)) => void;
  readonly folded: boolean;
  readonly fold: (id: string) => void;
}
function BlockView({
  b,
  num,
  env,
  pageId,
  ops,
  menu,
  setMenu,
  drag,
  setDrag,
  setTool,
  picked,
  setPicked,
  folded,
  fold,
}: BlockProps): ReactNode {
  const { t } = env;
  const [hand, setHand] = useState(false); // 块左边的菜单
  const text = D.isText(b);
  const n = D.indentOf(b);
  const p = P(b);
  const cls = `dr-b dr-${D.kindOf(b)}${picked ? " picked" : ""}${drag?.over === b.id ? (drag.before ? " drop-before" : " drop-after") : ""}${drag?.id === b.id ? " dragging" : ""}`;
  const onDragOver = (e: DragEvent<HTMLDivElement>): void => {
    if (!drag) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect();
    const before = e.clientY < r.top + r.height / 2;
    if (drag.over !== b.id || drag.before !== before) setDrag({ ...drag, over: b.id, before });
  };
  const onDrop = (e: DragEvent<HTMLDivElement>): void => {
    if (!drag) return;
    e.preventDefault();
    if (drag.over) ops.moveTo(drag.id, drag.over, !!drag.before);
    setDrag(null);
  };
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <div
      className={cls}
      data-block={b.id}
      style={n ? ({ "--indent": n } as CSSProperties) : undefined}
      onDragOver={onDragOver}
      onDrop={onDrop}
      tabIndex={text ? -1 : 0}
      onFocus={(e) => {
        if (!text && e.target === e.currentTarget && !picked) setPicked({ a: b.id, b: b.id });
      }}
    >
      <div className="dr-gut">
        <button
          type="button"
          className="dr-plus"
          aria-label={t("在下方添加块")}
          tabIndex={-1}
          onClick={() => {
            const nb = { ...D.para("/"), ...(n ? { indent: n } : {}) };
            ops.insert(b.id, [nb], nb.id, 1);
            setMenu({ id: nb.id, q: "", sel: 0 });
          }}
        >
          <Plus />
        </button>
        <button
          type="button"
          className="dr-grip"
          aria-label={t("块操作")}
          aria-haspopup="menu"
          tabIndex={-1}
          draggable
          onClick={(e) => {
            /* 点把手：按着 Shift 是把选中的范围接到这一块，不然打开这一块的菜单 */
            if (e.shiftKey) {
              setPicked((was) => ({ a: was?.a || b.id, b: b.id }));
              e.currentTarget.closest<HTMLElement>("[data-block]")?.focus();
              return;
            }
            setHand(!hand);
          }}
          onDragStart={(e) => {
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", "");
            const box = e.currentTarget.closest("[data-block]");
            if (box) e.dataTransfer.setDragImage(box, 0, 12);
            setDrag({ id: b.id });
            setHand(false);
          }}
          onDragEnd={() => setDrag(null)}
        >
          <Grip />
        </button>
      </div>
      <div className="dr-body">
        {text ? (
          <TextBlock
            b={b}
            num={num}
            env={env}
            ops={ops}
            menu={menu?.id === b.id ? menu : null}
            setMenu={setMenu}
            setTool={setTool}
            setPicked={setPicked}
            folded={folded}
            fold={fold}
          />
        ) : b.type === "divider" ? (
          <hr />
        ) : b.type === "image" ? (
          <ImageBlock b={b} env={env} ops={ops} />
        ) : b.type === "video" ? (
          p.media ? (
            <OwnVideo env={env} media={String(p.media)} />
          ) : (
            <Video url={String(p.url ?? "")} t={t} />
          )
        ) : b.type === "bookmark" ? (
          <BookmarkBlock b={b} env={env} ops={ops} />
        ) : b.type === "table" ? (
          <TableBlock b={b} ops={ops} t={t} />
        ) : D.PROOF.includes(b.type) ? (
          <ProofBlock type={b.type} env={env} />
        ) : (
          <a className="dr-plink" href={`/garden/p/${p.pageId}`} tabIndex={-1}>
            <span style={{ display: "contents" }}>
              <PageIcon />
            </span>
            <span>{D.pageOf(env.draft, p.pageId)?.title || t("未命名")}</span>
          </a>
        )}
      </div>
      {hand ? <HandMenu b={b} env={env} pageId={pageId} ops={ops} close={() => setHand(false)} /> : null}
      {menu?.id === b.id ? <SlashMenu menu={menu} setMenu={setMenu} ops={ops} id={b.id} t={t} /> : null}
    </div>
  );
}

/* 一块字。DOM 不受 React 管：打字时只把读回来的 run 存进草稿，shown 记着 DOM 现在是哪一份，
   内容从外面换了（不是这个元素打出来的）才整块重写 */
function TextBlock({
  b,
  num,
  env,
  ops,
  menu,
  setMenu,
  setTool,
  setPicked,
  folded,
  fold,
}: Omit<BlockProps, "pageId" | "drag" | "setDrag" | "picked">): ReactNode {
  const { t, face } = env;
  const ref = useRef<HTMLDivElement>(null);
  const shown = useRef<readonly Run[] | null>(null);
  const composing = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (shown.current !== b.content) {
      if (shown.current === null || JSON.stringify(readRuns(el)) !== JSON.stringify(b.content)) showRuns(el, b.content);
      shown.current = b.content ?? [];
    }
    markEmpty(el);
  });
  const kind = D.kindOf(b);
  const code = b.type === "codeBlock";
  const ph = PH(kind, t);
  const p = P(b);
  const el = (): HTMLDivElement => ref.current as HTMLDivElement;

  /* 回车、换行、开头退格、末尾删除：键盘上按的在 keydown 里接；安卓输入法的 keydown 多半是 229，
     接不住，就在 beforeinput 里按 inputType 再接一次（keydown 接住了会 preventDefault，这里不会再来）。
     代码块里回车就是换行 */
  const act = {
    newline: (s: number, end: number): void => ops.setText(b.id, D.insertText(D.cutRuns(readRuns(el()), s, end), s, "\n"), s + 1),
    enter: (s: number, end: number): void => (code ? act.newline(s, end) : ops.split(b.id, readRuns(el()), s, end)),
    back: (): void => ops.back(b.id, readRuns(el())),
    forward: (): void => ops.forward(b.id, readRuns(el())),
  };
  useElement(ref, "beforeinput", (e) => {
    if (e.isComposing || composing.current) return;
    const r = range(el());
    const ty = e.inputType;
    if (!r) return;
    if (ty === "insertParagraph") {
      e.preventDefault();
      act.enter(r.start, r.end);
    } else if (ty === "insertLineBreak") {
      e.preventDefault();
      act.newline(r.start, r.end);
    } else if (ty === "deleteContentBackward" && r.end === 0) {
      e.preventDefault();
      act.back();
    } else if (ty === "deleteContentForward" && r.start === r.end && r.end >= D.lengthOf(readRuns(el()))) {
      e.preventDefault();
      act.forward();
    }
  });

  const onInput = (): void => {
    markEmpty(el());
    if (composing.current) return;
    const runs = readRuns(el());
    const text = D.plain(runs);
    /* 开头的 markdown 记号：# 标题、- 列表、1. 编号、[] 待办、> 引用、``` 代码、--- 分隔线。只在这一下刚打出记号时认
       （原来就是「- 」开头的正文，在后面接着写不会变）；输入法、一次打进几个字也算 */
    if (b.type === "paragraph") {
      const s = D.shortcut(text);
      const r = range(el());
      const was = D.shortcut(D.plain(shown.current || []));
      if (s && r && r.start >= s.cut && !(was && was.cut === s.cut)) {
        ops.turn(b.id, s.type === "heading" ? `h${s.props?.level}` : s.type, D.dropHead(runs, s.cut), r.start - s.cut);
        if (s.type === "checkListItem" && s.props?.checked) ops.set(b.id, { props: { checked: true } });
        setMenu(null);
        return;
      }
      if (D.isRule(text) && text.length === 3) {
        ops.setText(b.id, [], 0);
        void ops.pick(b.id, "divider");
        return;
      }
    }
    shown.current = runs;
    ops.typed(b.id, runs);
    const slash = code ? null : SLASH.exec(text);
    const q = (slash?.[1] ?? "").toLowerCase();
    if (slash && filtered(q, t).length) setMenu({ id: b.id, q, sel: menu?.q === q ? menu.sel : 0 });
    else if (menu) setMenu(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (composingKey(e) || composing.current) return;
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key;
    const list = menu ? filtered(menu.q, t) : [];
    if (menu && list.length) {
      if (k === "ArrowDown" || k === "ArrowUp") {
        e.preventDefault();
        setMenu({ ...menu, sel: (menu.sel + (k === "ArrowDown" ? 1 : -1) + list.length) % list.length });
        return;
      }
      if (k === "Enter" || k === "Tab") {
        e.preventDefault();
        const item = list[menu.sel];
        setMenu(null);
        if (item) void ops.pick(b.id, item.k);
        return;
      }
      if (k === "Escape") {
        e.preventDefault();
        setMenu(null);
        return;
      }
    }
    const r = range(el());
    if (!r) return;
    const { start: s, end } = r;
    /* ⌘A：第一次是这一块的字（浏览器自己选），这一块已经全选了（或者是空的）再按就是整页所有块 */
    if (mod && k.toLowerCase() === "a") {
      const len = D.lengthOf(readRuns(el()));
      if (!len || (s === 0 && end === len)) {
        e.preventDefault();
        const all = ops.ends();
        if (all) {
          setPicked(all);
          el().closest<HTMLElement>("[data-block]")?.focus();
        }
      }
      return;
    }
    if (mod && k.toLowerCase() === "d") {
      e.preventDefault();
      ops.duplicate(b.id);
      return;
    }
    if (mod && ["b", "i", "e"].includes(k.toLowerCase()) && !code) {
      e.preventDefault();
      if (s === end) return;
      const key = ({ b: "bold", i: "italic", e: "code" } as const)[k.toLowerCase() as "b" | "i" | "e"];
      ops.setText(b.id, D.styleRange(readRuns(el()), s, end, key), s, end);
      return;
    }
    if (mod && e.shiftKey && k.toLowerCase() === "x" && !code) {
      e.preventDefault();
      if (s !== end) ops.setText(b.id, D.styleRange(readRuns(el()), s, end, "strike"), s, end);
      return;
    }
    if (mod && k.toLowerCase() === "k" && !code) {
      e.preventDefault();
      if (s !== end) void link(env, ops, b.id, readRuns(el()), s, end);
      return;
    }
    if ((mod || e.altKey) && e.shiftKey && (k === "ArrowUp" || k === "ArrowDown")) {
      e.preventDefault();
      ops.move(b.id, k === "ArrowUp" ? -1 : 1);
      return;
    }
    /* 代码块：⌘回车跳出来，下面接一块正文；Tab 是两个空格 */
    if (code && k === "Enter" && mod) {
      e.preventDefault();
      const nb = D.para();
      ops.insert(b.id, [nb], nb.id);
      return;
    }
    if (code && k === "Tab") {
      e.preventDefault();
      ops.setText(b.id, D.insertText(D.cutRuns(readRuns(el()), s, end), s, "  "), s + 2);
      return;
    }
    if (k === "Tab") {
      e.preventDefault();
      ops.indent(b.id, e.shiftKey ? -1 : 1);
      return;
    }
    if (k === "Enter" && !e.shiftKey && !mod) {
      e.preventDefault();
      act.enter(s, end);
      return;
    }
    if (k === "Enter" && e.shiftKey) {
      e.preventDefault();
      act.newline(s, end);
      return;
    }
    if (k === "Backspace" && end === 0) {
      e.preventDefault();
      act.back();
      return;
    }
    if (k === "Delete" && s === end && end >= D.lengthOf(readRuns(el()))) {
      e.preventDefault();
      act.forward();
      return;
    }
    if (k === "ArrowUp" && !e.shiftKey && edgeLine(el(), true)) {
      if (ops.step(b.id, true)) e.preventDefault();
      return;
    }
    if (k === "ArrowDown" && !e.shiftKey && edgeLine(el(), false)) {
      if (ops.step(b.id, false)) e.preventDefault();
      return;
    }
    /* Esc：不再打字，选中整块（再按一下取消选中，再按回桌面） */
    if (k === "Escape") {
      e.preventDefault();
      setTool(null);
      setPicked({ a: b.id, b: b.id });
      el().closest<HTMLElement>("[data-block]")?.focus();
    }
  };

  /* 粘贴只收字：一行就插在光标处；几行就拆成几块（行首的 markdown 记号照认）；代码块里原样放进去；
     选着字贴一个网址就是加链接；空的一行贴一个网址变成链接卡片；贴图片就放图片 */
  const onPaste = (e: ClipboardEvent<HTMLDivElement>): void => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length && !code) {
      e.preventDefault();
      void ops.images(b.id, files, b.type === "paragraph" && !D.lengthOf(readRuns(el())));
      return;
    }
    const raw = e.clipboardData?.getData("text/plain");
    if (raw == null) return;
    e.preventDefault();
    const r = range(el()) || { start: 0, end: 0 };
    const runs = readRuns(el());
    const clip = raw.replace(/\r\n?/g, "\n");
    if (code) {
      ops.setText(b.id, D.insertText(D.cutRuns(runs, r.start, r.end), r.start, clip), r.start + clip.length);
      return;
    }
    const url = /^https?:\/\/\S+$/.test(clip.trim()) ? D.cleanHref(clip.trim()) : "";
    if (url && r.end > r.start) {
      ops.setText(b.id, D.styleRange(runs, r.start, r.end, "href", url), r.start, r.end);
      return;
    }
    if (url && b.type === "paragraph" && !D.lengthOf(runs)) {
      ops.bookmark(b.id, url);
      return;
    }
    /* 网页上复制的带着结构（段落、标题、列表），照它分块；只有纯文字就按段落重排（PDF 折的行接回去）。
       从花园编辑器复制来的几块照原样还原（指着已经不在的页面的子页面链接不要） */
    const html = e.clipboardData.getData("text/html");
    const got = pastedBlocks(html);
    const fromHtml = ownBlocks(html) ? got.filter((x) => x.type !== "pageLink" || D.pageOf(face.draftNow(), P(x).pageId)) : got;
    ops.paste(b.id, runs, r.start, r.end, fromHtml.length ? fromHtml : D.reflow(clip));
  };

  /* 链接：按着 ⌘（Ctrl）点才打开，平时点进去是改字 */
  const onClick = (e: MouseEvent<HTMLDivElement>): void => {
    const a = (e.target as HTMLElement).closest("a[href]");
    if (a && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      face.open(a.getAttribute("href") ?? "");
    } else if (a) e.preventDefault();
  };

  const Mark =
    b.type === "bulletListItem" ? (
      <span className="dr-mark" contentEditable={false}>
        •
      </span>
    ) : b.type === "numberedListItem" ? (
      <span className="dr-mark" contentEditable={false}>
        {num}.
      </span>
    ) : b.type === "checkListItem" ? (
      // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
      <button
        type="button"
        className={`dr-check-box${p.checked ? " on" : ""}`}
        role="checkbox"
        aria-checked={!!p.checked}
        aria-label={t("已完成")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => ops.set(b.id, { props: { checked: !p.checked } })}
      />
    ) : b.type === "toggle" ? (
      <button
        type="button"
        className={`dr-fold-btn${folded ? "" : " open"}`}
        aria-expanded={!folded}
        aria-label={folded ? t("展开") : t("收起")}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => fold(b.id)}
      >
        <Twist />
      </button>
    ) : null;
  return (
    <>
      {Mark}
      {/* biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/) */}
      <div
        ref={ref}
        data-text=""
        className={`dr-text${code ? " dr-code" : ""}${b.type === "checkListItem" && p.checked ? " done" : ""}`}
        contentEditable
        suppressContentEditableWarning
        spellCheck={false}
        role="textbox"
        aria-multiline="true"
        aria-label={ph || KIND(t).paragraph}
        data-ph={ph || undefined}
        onInput={onInput}
        onKeyDown={onKeyDown}
        onPaste={onPaste}
        onClick={onClick}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={() => {
          composing.current = false;
          onInput();
        }}
        onBlur={() => {
          if (menu) setTimeout(() => setMenu((m) => (m?.id === b.id ? null : m)), 150);
        }}
      />
    </>
  );
}

/* 给选中的字加链接。取消了只把选区放回去，草稿不动（也就不进撤销） */
async function link(env: Env, ops: Ops, id: string, runs: readonly Run[], s: number, end: number): Promise<void> {
  const was = D.splitRuns(D.splitRuns(runs, s)[1], end - s)[0].find((r) => r.href)?.href || "";
  const url = await env.ask({ kind: "url", title: env.t("链接"), ph: "https://", was });
  if (url === null || typeof url !== "string") {
    ops.select(id, s, end);
    return;
  }
  ops.setText(id, D.styleRange(runs, s, end, "href", url), end);
}

function SlashMenu({
  menu,
  setMenu,
  ops,
  id,
  t,
}: {
  readonly menu: MenuAt;
  readonly setMenu: (m: MenuAt | null) => void;
  readonly ops: Ops;
  readonly id: string;
  readonly t: T;
}): ReactNode {
  const list = filtered(menu.q, t);
  const ref = useRef<HTMLDivElement>(null);
  const names = KIND(t);
  useLayoutEffect(() => {
    ref.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" });
  });
  if (!list.length) return null;
  const groups = GROUP(t);
  return (
    <div className="dr-pop dr-menu" ref={ref} role="listbox" aria-label={t("插入")} onMouseDown={(e) => e.preventDefault()}>
      {list.map((x, i) => (
        <Fragment key={x.k}>
          {i === 0 || groupOf(list[i - 1]?.k ?? "") !== groupOf(x.k) ? (
            <div className="dr-mgroup" role="presentation">
              {groups[groupOf(x.k)]}
            </div>
          ) : null}
          <button
            type="button"
            role="option"
            aria-selected={i === menu.sel}
            aria-label={names[x.k]}
            className={`dr-mrow${i === menu.sel ? " on" : ""}`}
            onMouseEnter={() => setMenu({ ...menu, sel: i })}
            onClick={() => {
              setMenu(null);
              void ops.pick(id, x.k);
            }}
          >
            <KindRow k={x.k} t={t} />
          </button>
        </Fragment>
      ))}
    </div>
  );
}

/* 块左边的菜单：变成哪一种、缩进、上下挪、复制、删掉；子页面多一个「挪到别的页面下面」，表格多几样加减行列 */
function HandMenu({
  b,
  env,
  ops,
  close,
  pageId,
}: {
  readonly b: Block;
  readonly env: Env;
  readonly ops: Ops;
  readonly close: () => void;
  readonly pageId: string;
}): ReactNode {
  const { t, face, g } = env;
  const ref = useRef<HTMLDivElement>(null);
  const sub = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  const [turning, setTurning] = useState(false);
  /* 「转换为」的子菜单开在右边，右边放不下开在左边，下面放不下往上挪 */
  useLayoutEffect(() => {
    void turning;
    const el = sub.current;
    if (!el) return;
    el.classList.remove("left");
    if (el.getBoundingClientRect().right > innerWidth - 8) el.classList.add("left");
    const over = el.getBoundingClientRect().bottom - innerHeight + 8;
    el.style.top = over > 0 ? `${-over}px` : "";
  }, [turning]);
  /* 下面放不下就往上开（照 Notion）；上下都放不下就开在下面、把它滚进来 */
  useLayoutEffect(() => {
    void moving;
    const el = ref.current;
    if (!el) return;
    el.classList.remove("up");
    if (el.getBoundingClientRect().bottom <= innerHeight) return;
    el.classList.add("up");
    if (el.getBoundingClientRect().top < 0) {
      el.classList.remove("up");
      el.scrollIntoView({ block: "nearest" });
    }
  }, [moving]);
  /* 点别处就收起；点自己这一块的把手由把手自己开关 */
  useDocument(
    "pointerdown",
    (e) => {
      const tg = e.target as Element;
      const own = ref.current?.closest("[data-block]");
      if (ref.current?.contains(tg) || (tg.closest?.(".dr-grip") && own?.contains(tg))) return;
      close();
    },
    [],
    true,
  );
  useDocument(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    },
    [],
  );
  const act = (fn: () => void) => (): void => {
    close();
    fn();
  };
  /* 一行：图标、名字、右边灰字的快捷键；指到别的行就收起「转换为」的子菜单 */
  const row = (Icon: LucideIcon | null, name: string, fn: () => void, key?: string, cls = ""): ReactNode => (
    <button type="button" role="menuitem" className={`dr-mrow ${cls}`} onMouseEnter={() => setTurning(false)} onClick={fn}>
      {Icon ? <Icon className="dr-mi" aria-hidden /> : null}
      <span className="dr-mname">{name}</span>
      {key ? <kbd className="dr-mkey">{key}</kbd> : null}
    </button>
  );
  if (moving)
    return (
      <MovePicker
        b={b}
        draft={env.draft}
        pageId={pageId}
        t={t}
        ref={ref}
        pick={(to) => {
          close();
          if (b.type === "pageLink") void face.change((x) => D.movePage(x, String(P(b).pageId), to));
          else ops.moveToPage(b.id, to);
        }}
      />
    );
  const tbl = b.type === "table" ? P(b) : null;
  const cols = tbl ? (tbl.rows[0] as string[]).length : 0;
  const names = KIND(t);
  const KEYS = keysOf(face.mac);
  const turnName = t("转换为", { $ctx: "块的菜单：把这一块换成别的种类" });
  return (
    <div className="dr-pop dr-hand" ref={ref} role="menu" aria-label={t("块操作")}>
      {D.isText(b) ? (
        <>
          {/* 指到就展开（照 Notion），手机上没有指，点也行 */}
          <button
            type="button"
            role="menuitem"
            aria-haspopup="menu"
            aria-expanded={turning}
            aria-label={turnName}
            className={`dr-mrow${turning ? " on" : ""}`}
            onMouseEnter={() => setTurning(true)}
            onClick={() => setTurning(!turning)}
          >
            <span className="dr-mname">{turnName}</span>
            <span className="dr-mnow">{names[D.kindOf(b)]}</span>
            <ChevronRight className="dr-mi" aria-hidden />
          </button>
          {turning ? (
            <div className="dr-pop dr-sub" ref={sub} role="menu" aria-label={turnName}>
              {TURN.map((k) => (
                <button
                  key={k}
                  type="button"
                  role="menuitemradio"
                  aria-checked={D.kindOf(b) === k}
                  aria-label={names[k]}
                  className="dr-mrow"
                  onClick={act(() => ops.turn(b.id, k))}
                >
                  <KindRow k={k} on={D.kindOf(b) === k} t={t} />
                </button>
              ))}
              <hr className="dr-msep" />
              <button type="button" role="menuitem" aria-label={names.page} className="dr-mrow" onClick={act(() => ops.toPage(b.id))}>
                <KindRow k="page" t={t} />
              </button>
            </div>
          ) : null}
          <hr className="dr-msep" />
        </>
      ) : null}
      {tbl ? (
        <>
          {row(
            null,
            t("添加行"),
            act(() =>
              ops.table(b.id, (p) => ({ rows: p.rows.length < D.LIMIT.rows ? [...p.rows, Array<string>(cols).fill("")] : p.rows })),
            ),
          )}
          {row(
            null,
            t("添加列"),
            act(() => ops.table(b.id, (p) => ({ rows: cols < D.LIMIT.cols ? p.rows.map((r: string[]) => [...r, ""]) : p.rows }))),
          )}
          {row(
            null,
            t("删除末行"),
            act(() => ops.table(b.id, (p) => ({ rows: p.rows.length > 1 ? p.rows.slice(0, -1) : p.rows }))),
          )}
          {row(
            null,
            t("删除末列"),
            act(() => ops.table(b.id, (p) => ({ rows: cols > 1 ? p.rows.map((r: string[]) => r.slice(0, -1)) : p.rows }))),
          )}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={!!tbl.head}
            className="dr-mrow"
            onMouseEnter={() => setTurning(false)}
            onClick={act(() => ops.table(b.id, (p) => ({ head: !p.head })))}
          >
            <span className="dr-mname">{t("首行作为表头")}</span>
            {tbl.head ? <Check className="dr-mcheck" aria-hidden /> : null}
          </button>
          <hr className="dr-msep" />
        </>
      ) : null}
      {b.type === "pageLink"
        ? null
        : row(
            Copy,
            t("复制块"),
            act(() => ops.duplicate(b.id)),
            KEYS.dup,
          )}
      {row(FolderInput, t("移动到…"), () => setMoving(true))}
      {row(
        ArrowUp,
        t("上移"),
        act(() => ops.move(b.id, -1)),
        KEYS.up,
      )}
      {row(
        ArrowDown,
        t("下移"),
        act(() => ops.move(b.id, 1)),
        KEYS.down,
      )}
      {row(
        IndentIncrease,
        t("缩进"),
        act(() => ops.indent(b.id, 1)),
        KEYS.indent,
      )}
      {D.indentOf(b)
        ? row(
            IndentDecrease,
            t("取消缩进"),
            act(() => ops.indent(b.id, -1)),
            KEYS.out,
          )
        : null}
      {b.type === "bookmark" && g.canLook
        ? row(
            RefreshCw,
            t("重新获取", { $ctx: "链接卡片的菜单：再去那个网站取一次标题、摘要、预览图" }),
            act(
              () =>
                void face
                  .fillCard(b.id, String(P(b).url), true)
                  .catch((e: unknown) => env.toast(e instanceof Error ? e.message : String(e), true)),
            ),
          )
        : null}
      {b.type === "bookmark" && (P(b).src || P(b).media)
        ? row(
            ImageOff,
            t("移除预览图"),
            act(() => ops.set(b.id, { props: D.bare(P(b)) })),
          )
        : null}
      <hr className="dr-msep" />
      {row(
        Trash2,
        t("删除"),
        act(() => void ops.remove(b.id)),
        KEYS.del,
        "danger",
      )}
    </div>
  );
}

/* 「移动到…」（照 Notion 的 Move to）：上面一个搜索框，下面按目录次序列出页面、按层级缩进；回车挪到第一个。
   不列这一块现在所在的页；挪的是子页面（或者带着子页面）的，不列那些页面自己和它们下面的（会绕成圈） */
const MovePicker = forwardRef<
  HTMLDivElement,
  { readonly b: Block; readonly draft: Draft; readonly pageId: string; readonly t: T; readonly pick: (to: string) => void }
>(function MovePicker({ b, draft: d, pageId, t, pick }, ref) {
  const [q, setQ] = useState("");
  const page = d.pages[pageId]?.blocks ?? [];
  const i = page.findIndex((x) => x.id === b.id);
  const moved = i < 0 ? [b] : page.slice(i, i + 1 + D.childrenOf(page, b.id).length);
  const skip = new Set([pageId]);
  for (const x of moved) {
    if (x.type !== "pageLink") continue;
    skip.add(String(P(x).pageId));
    for (const c of D.descendants(d, String(P(x).pageId))) skip.add(c);
  }
  const list = D.order(d).filter((p) => !skip.has(p) && nameOf(d, p, t).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="dr-pop dr-hand dr-long dr-pick" ref={ref} role="dialog" aria-label={t("移动到")}>
      <input
        className="dr-pick-q"
        // biome-ignore lint/a11y/noAutofocus: the picker is opened to type in it
        autoFocus
        value={q}
        placeholder={t("搜索页面", { $ctx: "移动到…：在页面里搜" })}
        aria-label={t("搜索页面", { $ctx: "移动到…：在页面里搜" })}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          const first = list[0];
          if (e.key === "Enter" && first) {
            e.preventDefault();
            pick(first);
          }
        }}
      />
      <div role="listbox" aria-label={t("移动到")}>
        {list.length ? (
          list.map((p) => (
            <button
              key={p}
              type="button"
              role="option"
              aria-selected={false}
              className="dr-mrow"
              style={{ paddingLeft: 8 + (q ? 0 : (D.pathTo(d, p).length - 1) * 14) }}
              onClick={() => pick(p)}
            >
              <FileText className="dr-mi" aria-hidden />
              <span className="dr-mname">{nameOf(d, p, t)}</span>
            </button>
          ))
        ) : (
          <p className="dr-pick-none">{t("没有找到页面", { $ctx: "移动到…：搜不到" })}</p>
        )}
      </div>
    </div>
  );
});

/* 选中字以后的工具条：粗体、斜体、删除线、代码、链接 */
function Toolbar({
  tool,
  setTool,
  env,
  ops,
  pageId,
}: {
  readonly tool: ToolAt;
  readonly setTool: (t: ToolAt | null) => void;
  readonly env: Env;
  readonly ops: Ops;
  readonly pageId: string;
}): ReactNode {
  const { t } = env;
  const b = env.draft.pages[pageId]?.blocks.find((x) => x.id === tool.id);
  if (!b || !D.isText(b) || b.type === "codeBlock") return null;
  const runs = b.content ?? [];
  const { start: s, end } = tool;
  const on = (key: "bold" | "italic" | "strike" | "code" | "href"): boolean => D.hasStyle(runs, s, end, key);
  const style = (key: "bold" | "italic" | "strike" | "code"): void => ops.setText(b.id, D.styleRange(runs, s, end, key), s, end);
  const btn = (key: "bold" | "italic" | "strike" | "code", label: string, cls: string): ReactNode => (
    <button type="button" className={cls + (on(key) ? " on" : "")} aria-pressed={on(key)} onClick={() => style(key)}>
      {label}
    </button>
  );
  return (
    <div
      className="dr-tool"
      style={{ left: tool.x, top: tool.y }}
      onMouseDown={(e) => e.preventDefault()}
      role="toolbar"
      aria-label={t("样式", { $ctx: "选中字以后浮出来的工具条" })}
    >
      {btn("bold", "B", "b")}
      {btn("italic", "I", "i")}
      {btn("strike", "S", "s")}
      {btn("code", t("代码", { $ctx: "工具条：行内代码" }), "c")}
      <button
        type="button"
        className={on("href") ? "on" : ""}
        onClick={() => {
          setTool(null);
          void link(env, ops, b.id, runs, s, end);
        }}
      >
        {t("链接", { $ctx: "工具条：给选中的字加链接" })}
      </button>
    </div>
  );
}

/* 手机上键盘上方的一条：插入、缩进、上下挪、收起键盘。贴着可见区域的底边（键盘弹起来时跟着上去） */
function PhoneBar({
  env,
  id,
  ops,
  setMenu,
}: {
  readonly env: Env;
  readonly id: string;
  readonly ops: Ops;
  readonly setMenu: (m: MenuAt | null) => void;
}): ReactNode {
  const { t } = env;
  const bottom = env.useKeyboard((n) => n);
  const tap = (fn: () => void) => ({ onPointerDown: (e: PointerEvent) => e.preventDefault(), onClick: fn });
  return (
    <div className="dr-phonebar" style={{ bottom }} role="toolbar" aria-label={t("块操作")}>
      <button type="button" aria-label={t("插入")} {...tap(() => ops.slash(id, setMenu))}>
        <Plus />
      </button>
      <button type="button" {...tap(() => ops.indent(id, 1))}>
        {t("缩进")}
      </button>
      <button type="button" {...tap(() => ops.indent(id, -1))}>
        {t("取消缩进", { $ctx: "手机工具条：取消缩进" })}
      </button>
      <button type="button" aria-label={t("上移")} {...tap(() => ops.move(id, -1))}>
        ↑
      </button>
      <button type="button" aria-label={t("下移")} {...tap(() => ops.move(id, 1))}>
        ↓
      </button>
      <button type="button" className="dr-done" {...tap(() => blur())}>
        {t("完成", { $ctx: "手机工具条：收起键盘" })}
      </button>
    </div>
  );
}

/* 样式：主题、三种颜色、标题字体、首页封面。几样挑好的，不开放任意 CSS */
function StylePanel({ env, close }: { readonly env: Env; readonly close: () => void }): ReactNode {
  const { t, face, draft: d } = env;
  const ref = useRef<HTMLDivElement>(null);
  const style = d.style || {};
  useDocument(
    "pointerdown",
    (e) => {
      const tg = e.target as Element;
      if (!ref.current?.contains(tg) && !tg.closest?.(".dr-tbtn")) close();
    },
    [],
    true,
  );
  useDocument(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    },
    [],
  );
  const set = (patch: { readonly [K in keyof SiteStyle]?: SiteStyle[K] | undefined }, key?: string): void =>
    void face.change((x) => ({ ...x, style: { ...(x.style || {}), ...patch } }) as Draft, key);
  const theme = style.theme || "paper";
  const eff = D.colorsOf(D.cleanStyle(style));
  const font = style.font || D.THEME[theme]?.font;
  const cover = async (): Promise<void> => {
    const [f] = await face.pick("image/*", true);
    if (!f) return;
    try {
      const img = await face.shrink(f);
      set({ cover: { src: img.src, w: img.w, h: img.h } });
    } catch (e) {
      env.toast(e instanceof Error ? e.message : String(e), true);
    }
  };
  const thumb: SiteCtx = {
    site: d,
    href: () => "#",
    useImg: env.useFile,
    mimeOf: (cid) => env.g.types.get(cid) ?? "application/octet-stream",
    lite: true,
    t,
  };
  return (
    <div className="dr-pop dr-style" ref={ref} role="dialog" aria-label={t("主题")}>
      <div className="dr-themes" role="radiogroup" aria-label={t("主题")}>
        {D.THEMES.map((th) => (
          // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
          <button
            key={th.id}
            type="button"
            role="radio"
            aria-checked={theme === th.id}
            title={t(th.about)}
            className={`dr-theme-card${theme === th.id ? " on" : ""}`}
            data-theme={th.id}
            onClick={() => set({ theme: th.id, colors: undefined, accent: undefined, font: undefined })}
          >
            <b>{t(th.name[0], { $ctx: th.name[1] })}</b>
            <span className="dr-theme-thumb" aria-hidden="true" inert>
              <SitePage pageId={d.root} ctx={thumb} />
            </span>
          </button>
        ))}
      </div>
      <div className="dr-style-row">
        {(
          [
            ["bg", t("底色")],
            ["ink", t("字色")],
            ["accent", t("强调", { $ctx: "强调色" })],
          ] as const
        ).map(([k, name]) => (
          <label key={k} className="dr-color">
            <input
              type="color"
              value={eff[k]}
              onChange={(e) => set({ colors: { ...(style.colors || {}), [k]: e.target.value } }, `color:${k}`)}
              aria-label={name}
            />
            <span>{name}</span>
          </label>
        ))}
        {style.colors ? (
          <button type="button" className="dr-btn" onClick={() => set({ colors: undefined })}>
            {t("使用主题配色")}
          </button>
        ) : null}
      </div>
      <div className="dr-style-row" role="radiogroup" aria-label={t("标题字体")}>
        {Object.entries(D.FONTS).map(([k, name]) => (
          // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
          <button
            key={k}
            type="button"
            role="radio"
            aria-checked={font === k}
            className={`dr-fontbtn${font === k ? " on" : ""}`}
            data-font={k}
            onClick={() => set({ font: k })}
          >
            {t(name, { $ctx: "标题字体" })}
          </button>
        ))}
      </div>
      <div className="dr-style-row">
        <button type="button" className="dr-btn" onClick={() => void cover()}>
          {style.cover ? t("更换封面") : t("添加封面")}
        </button>
        {style.cover ? (
          <button type="button" className="dr-btn" onClick={() => set({ cover: undefined })}>
            {t("移除封面")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/* 一行字，不带样式（页面标题、图片说明、链接卡片的标题、表格的一格）：每一下都进草稿和撤销，目录、面包屑跟着字变。
   value 从外面变了（撤销）且不在改的时候才换上 */
function Plain({
  value,
  onChange,
  onEnter,
  onKey,
  ph,
  max = 0,
  className,
  t,
}: {
  readonly value: string;
  readonly onChange: (v: string) => void;
  readonly onEnter?: () => void;
  readonly onKey?: (e: KeyboardEvent<HTMLDivElement>) => void;
  readonly ph: string;
  readonly max?: number;
  readonly className: string;
  readonly t: T;
}): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const composing = useRef(false);
  /* 最后一次打出来的值：正在改的元素，只有值从外面变了才换上 */
  const typed = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.textContent !== value && (focused() !== el || typed.current !== value)) el.textContent = value;
    markEmpty(el);
  }, [value]);
  const input = (): void => {
    const el = ref.current;
    if (!el) return;
    markEmpty(el);
    if (composing.current) return;
    let v = (el.textContent ?? "").replace(/\n/g, " ");
    if (max && v.length > max) {
      v = v.slice(0, max);
      el.textContent = v;
    }
    typed.current = v;
    onChange(v);
  };
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <div
      ref={ref}
      className={className}
      data-ph={ph}
      contentEditable
      suppressContentEditableWarning
      spellCheck={false}
      role="textbox"
      aria-label={ph || t("一格", { $ctx: "表格里的一格" })}
      onInput={input}
      onCompositionStart={() => {
        composing.current = true;
      }}
      onCompositionEnd={() => {
        composing.current = false;
        input();
      }}
      onKeyDown={(e) => {
        if (composingKey(e) || composing.current) return;
        if (e.key === "Enter") {
          e.preventDefault();
          onEnter?.();
        } else if (e.key === "Escape") {
          e.preventDefault();
          ref.current?.blur();
        } else onKey?.(e);
      }}
      onPaste={(e) => {
        e.preventDefault();
        insertPlain(e.clipboardData.getData("text/plain") || "");
      }}
    />
  );
}

function ImageBlock({ b, env, ops }: { readonly b: Block; readonly env: Env; readonly ops: Ops }): ReactNode {
  const p = P(b);
  return p.src ? (
    <ImageView b={b} src={String(p.src)} env={env} ops={ops} />
  ) : (
    <MediaImage b={b} media={String(p.media ?? "")} env={env} ops={ops} />
  );
}
function MediaImage({
  b,
  media,
  env,
  ops,
}: {
  readonly b: Block;
  readonly media: string;
  readonly env: Env;
  readonly ops: Ops;
}): ReactNode {
  return <ImageView b={b} src={useMedia(env, media)} env={env} ops={ops} />;
}
function ImageView({ b, src, env, ops }: { readonly b: Block; readonly src: string; readonly env: Env; readonly ops: Ops }): ReactNode {
  const { t } = env;
  const p = P(b);
  return (
    <figure className="dr-img">
      {src ? (
        <img src={src} width={p.w || undefined} height={p.h || undefined} alt={p.caption || ""} draggable={false} />
      ) : (
        <div className="dr-miss">{t("缺图")}</div>
      )}
      <Plain
        className="dr-cap"
        value={p.caption || ""}
        ph={t("说明", { $ctx: "图片下面的说明" })}
        max={D.LIMIT.caption}
        t={t}
        onChange={(v) => ops.set(b.id, { props: { ...p, caption: v } }, `c:${b.id}`)}
        onEnter={() => ops.insert(b.id, [D.para()])}
      />
    </figure>
  );
}

/* 视频：认得的几家放它们的播放器（关在 sandbox 里），视频文件点了播放才去取，别的给一个链接 */
function Video({ url, t }: { readonly url: string; readonly t: T }): ReactNode {
  const v = D.videoEmbed(url);
  if (!v)
    return (
      <a className="dr-vlink" href={url} target="_blank" rel="noopener noreferrer nofollow">
        {url}
      </a>
    );
  if (v.kind === "file")
    // biome-ignore lint/a11y/useMediaCaption: a video a person put in their site has no captions to give; kept as the page drew it before the rewrite (test/screens/)
    return <video className="dr-video" src={v.src} controls preload="none" playsInline />;
  return (
    <div className="dr-video">
      <iframe
        src={v.src}
        title={t("视频", { $ctx: "块的种类" })}
        loading="lazy"
        allow="fullscreen; picture-in-picture; encrypted-media"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}

/* 自己传的视频：按 CID 取，本机那份先画 */
function OwnVideo({ env, media }: { readonly env: Env; readonly media: string }): ReactNode {
  const src = useMedia(env, media);
  return src ? (
    // biome-ignore lint/a11y/useMediaCaption: a video a person put in their site has no captions to give; kept as the page drew it before the rewrite (test/screens/)
    <video className="dr-video" src={src} controls preload="metadata" playsInline />
  ) : (
    <div className="dr-miss">{env.t("视频", { $ctx: "块的种类" })}</div>
  );
}

/* 链接卡片：网址、标题、摘要（都改得了）、预览图。标题、摘要由页面所在的服务器替你去那边取，那边看不到是谁 */
function BookmarkBlock({ b, env, ops }: { readonly b: Block; readonly env: Env; readonly ops: Ops }): ReactNode {
  const p = P(b);
  return p.src || !p.media ? (
    <BookmarkView b={b} src={String(p.src ?? "")} env={env} ops={ops} />
  ) : (
    <MediaBookmark b={b} media={String(p.media)} env={env} ops={ops} />
  );
}
function MediaBookmark({
  b,
  media,
  env,
  ops,
}: {
  readonly b: Block;
  readonly media: string;
  readonly env: Env;
  readonly ops: Ops;
}): ReactNode {
  return <BookmarkView b={b} src={useMedia(env, media)} env={env} ops={ops} />;
}
function BookmarkView({ b, src, env, ops }: { readonly b: Block; readonly src: string; readonly env: Env; readonly ops: Ops }): ReactNode {
  const { t, g } = env;
  const p = P(b);
  let host = String(p.url);
  try {
    const u = new URL(p.url);
    host = u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : "");
  } catch {
    /* 城里的地址 */
  }
  /* 认得的平台（Instagram、X、小红书……）：和访客看到的一样，前面是它的图标，没写标题时显示账号，底下一行是平台名和账号 */
  const br = brandOf(p.url, t);
  const foot = br
    ? [br.name, p.title && br.handle ? br.handle : ""].filter(Boolean).join(" · ")
    : p.site && p.site !== p.title
      ? `${p.site} · ${host}`
      : host;
  return (
    <div className={`dr-bookmark${br ? " dr-brand" : ""}${g.looking.has(b.id) ? " busy" : ""}`}>
      {br ? (
        <span style={{ display: "contents" }}>
          <BrandIcon b={br} />
        </span>
      ) : null}
      <div className="dr-bm-text">
        <Plain
          className="dr-bm-title"
          value={p.title || ""}
          ph={br ? br.handle || br.name : host}
          max={D.LIMIT.title}
          t={t}
          onChange={(v) => ops.set(b.id, { props: { ...p, title: v } }, `bm:${b.id}`)}
          onEnter={() => ops.insert(b.id, [D.para()])}
        />
        {p.desc ? (
          <Plain
            className="dr-bm-desc"
            value={p.desc}
            ph=""
            max={D.LIMIT.desc}
            t={t}
            onChange={(v) => ops.set(b.id, { props: { ...p, desc: v } }, `bd:${b.id}`)}
            onEnter={() => ops.insert(b.id, [D.para()])}
          />
        ) : null}
        <span className="dr-bm-host">{foot}</span>
      </div>
      {src ? (
        <span className="dr-bm-pic">
          <img src={src} width={p.w || undefined} height={p.h || undefined} alt="" draggable={false} />
        </span>
      ) : null}
    </div>
  );
}

/* 表格：一格一格直接改；加减行列、表头在块的菜单里 */
function TableBlock({ b, ops, t }: { readonly b: Block; readonly ops: Ops; readonly t: T }): ReactNode {
  const { rows, head } = P(b) as { rows: string[][]; head?: boolean };
  const cell = (i: number, j: number) => (v: string) =>
    ops.table(
      b.id,
      (p) => ({ rows: p.rows.map((r: string[], x: number) => (x === i ? r.map((c, y) => (y === j ? v.slice(0, D.LIMIT.cell) : c)) : r)) }),
      `cell:${b.id}:${i}:${j}`,
    );
  const tableRows = rows.map((r, rowNum) => ({
    key: `r${rowNum}`,
    rowNum,
    cells: r.map((c, colNum) => ({ key: `c${colNum}`, colNum, value: c })),
  }));
  return (
    <div className="dr-table">
      <table>
        <tbody>
          {tableRows.map((row) => (
            <tr key={row.key}>
              {row.cells.map((c) => {
                const C = head && row.rowNum === 0 ? "th" : "td";
                return (
                  <C key={c.key}>
                    <Plain className="dr-cell" value={c.value} ph="" t={t} onChange={cell(row.rowNum, c.colNum)} onEnter={() => {}} />
                  </C>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* 证明块在编辑器里：和访客看到的一样画出来（用我手上全部的记录），上面一行写明会给谁看 */
function ProofBlock({ type, env }: { readonly type: string; readonly env: Env }): ReactNode {
  const { t, g } = env;
  const hint = t("发布后，有链接的人都能看");
  const proofList = g.proofs[type as keyof typeof g.proofs];
  const shown = Array.isArray(proofList) && proofList.length > 0;
  return (
    // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
    <div
      className="dr-proofblock"
      onClick={(e) => {
        if ((e.target as Element).closest("a")) e.preventDefault();
      }}
    >
      <div className="dr-proofhead">
        <b>{KIND(t)[type]}</b>
        <span className="dr-proofeye" role="img" aria-label={hint} title={hint}>
          <Eye />
        </span>
      </div>
      {shown ? (
        <div>
          <Proof type={type} proofs={g.proofs} t={t} />
        </div>
      ) : (
        <p className="dr-proofnone">{PROOF_NONE(t)[type]}</p>
      )}
    </div>
  );
}

/* 目录：从根往下，子页面按正文里的次序。拖一页：放在一页中间是挪进它下面，放在上下边上是和它并排。
   手机上拖不动、键盘也拖不了，所以每一页还有一个「···」：上移、下移、挪到别的页面下面（照上游 person-os 的目录） */
function Contents({
  env,
  pageId,
  want,
  jump,
}: {
  readonly env: Env;
  readonly pageId: string;
  readonly want: MutableRefObject<Want | null>;
  readonly jump: (pid: string, id: string) => void;
}): ReactNode {
  const { t, face, draft: d, g, go } = env;
  const up = useMemo(() => D.parents(d), [d]);
  const path = new Set(D.pathTo(d, pageId));
  const [open, setOpen] = useState<Record<string, boolean>>((g.pref.open as Record<string, boolean> | undefined) || {});
  const [drag, setDrag] = useState<{ id: string; over?: string; where?: "in" | "before" | "after" } | null>(null);
  const [menu, setMenu] = useState<string | null>(null); // 开着「···」的那一页
  const toggle = (id: string, v: boolean): void => {
    const next = { ...open, [id]: v };
    setOpen(next);
    void face.setPref("open", next);
  };
  const add = (id: string): void => {
    const [x, nid] = D.addPage(face.draftNow(), id);
    void face.change(() => x);
    toggle(id, true);
    want.current = { title: nid };
    go(`/garden/p/${nid}`);
  };
  /* 正文里的标题：不能拖、没有「···」，点了跳到那一块；下面挂着它后面的子页面 */
  const item =
    (pid: string, depth: number) =>
    (n: D.Outline): ReactNode =>
      "page" in n ? (
        row(n.page, depth)
      ) : (
        <li key={n.head.id}>
          <div className={`dr-row dr-hrow dr-hrow${n.level}`} style={{ "--depth": depth } as CSSProperties}>
            <span className="dr-tw" aria-hidden="true" />
            <a
              href={pageAddress(d, pid)}
              draggable={false}
              onClick={(e) => {
                e.preventDefault();
                jump(pid, n.head.id);
              }}
            >
              {D.plain(n.head.content)}
            </a>
          </div>
          {n.kids.length ? <ul>{n.kids.map(item(pid, depth + 1))}</ul> : null}
        </li>
      );
  /* 一页那一行：首页那一行就是目录的顶（返回按钮旁边、网站名只写这一次），下面直接是它的子页面和标题 */
  const head = (id: string, depth: number, kids: readonly D.Outline[], shown: boolean): ReactNode => {
    const over = drag?.over === id ? ` drop-${drag.where}` : "";
    const home = id === d.root;
    return (
      // biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/)
      <div
        className={`dr-row${home ? " dr-rootrow" : ""}${id === pageId ? " on" : ""}${over}${drag?.id === id ? " dragging" : ""}`}
        style={{ "--depth": depth } as CSSProperties}
        draggable={id !== d.root}
        onDragStart={(e) => {
          e.dataTransfer.effectAllowed = "move";
          e.dataTransfer.setData("text/plain", "");
          setDrag({ id });
        }}
        onDragEnd={() => setDrag(null)}
        onDragOver={(e) => {
          if (!drag || drag.id === id) return;
          e.preventDefault();
          const r = e.currentTarget.getBoundingClientRect();
          const y = (e.clientY - r.top) / r.height;
          const where = id === d.root ? "in" : y < 0.28 ? "before" : y > 0.72 ? "after" : "in";
          if (drag.over !== id || drag.where !== where) setDrag({ ...drag, over: id, where });
        }}
        onDrop={(e) => {
          if (!drag?.over) return;
          e.preventDefault();
          const { id: moved, over: target, where = "in" } = drag;
          setDrag(null);
          void face.change((x) => D.movePageAt(x, moved, target, where));
          if (where === "in") toggle(target, true);
        }}
      >
        {home ? null : (
          <button
            type="button"
            className={`dr-tw${shown ? " open" : ""}`}
            aria-label={shown ? t("收起") : t("展开")}
            disabled={!kids.length}
            onClick={() => toggle(id, !shown)}
          >
            {kids.length ? <Twist /> : null}
          </button>
        )}
        <a href={pageAddress(d, id)} aria-current={id === pageId ? "page" : undefined} draggable={false}>
          {nameOf(d, id, t)}
        </a>
        {id !== d.root ? (
          <button
            type="button"
            className="dr-add dr-pmore"
            aria-label={t("移动此页")}
            aria-haspopup="menu"
            aria-expanded={menu === id}
            onClick={() => setMenu(menu === id ? null : id)}
          >
            <MoreIcon />
          </button>
        ) : null}
        <button type="button" className="dr-add" aria-label={t("添加子页面")} onClick={() => add(id)}>
          <Plus />
        </button>
        {menu === id ? (
          <PageMenu env={env} id={id} up={up} pageId={pageId} close={() => setMenu(null)} opened={(to) => toggle(to, true)} />
        ) : null}
      </div>
    );
  };
  const row = (id: string, depth: number): ReactNode => {
    const kids = D.outline(d, id, up);
    const shown = open[id] ?? path.has(id);
    return (
      <li key={id}>
        {head(id, depth, kids, shown)}
        {shown && kids.length ? <ul>{kids.map(item(id, depth + 1))}</ul> : null}
      </li>
    );
  };
  return (
    <>
      <div className="dr-side-top">
        <button type="button" className="home dr-home" data-home="" aria-label={t("返回桌面")}>
          <Back />
        </button>
        {head(d.root, 0, [], true)}
      </div>
      <ul className="dr-tree">{D.outline(d, d.root, up).map(item(d.root, 0))}</ul>
    </>
  );
}

/* 目录里一页的「···」：和兄弟页换位置，或者挪到别的页面下面（接在那页正文末尾）。改的都是父页正文里那一块子页面链接 */
function PageMenu({
  env,
  id,
  up,
  pageId,
  close,
  opened,
}: {
  readonly env: Env;
  readonly id: string;
  readonly up: Map<string, string>;
  readonly pageId: string;
  readonly close: () => void;
  readonly opened: (to: string) => void;
}): ReactNode {
  const { t, face, draft: d, go } = env;
  const ref = useRef<HTMLDivElement>(null);
  const [moving, setMoving] = useState(false);
  /* 点别处就收起；点这一行自己的「···」由它自己开关 */
  useDocument(
    "pointerdown",
    (e) => {
      const tg = e.target as Element;
      if (ref.current?.contains(tg) || (tg.closest?.(".dr-pmore") && ref.current?.parentElement?.contains(tg))) return;
      close();
    },
    [],
    true,
  );
  useDocument(
    "keydown",
    (e) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    },
    [],
  );
  const from = up.get(id);
  const sibs = from ? D.childIds(d.pages[from]).filter((c) => D.pageOf(d, c) && up.get(c) === from) : [];
  const i = sibs.indexOf(id);
  const run = (fn: (x: Draft) => Draft, to?: string) => (): void => {
    close();
    void face.change(fn);
    if (to) opened(to);
  };
  /* 删除：和正文里删子页面那一块一样，拿掉父页里的链接，下面的页面跟着没了；有内容先问。正开着的那页没了就回父页 */
  const remove = async (): Promise<void> => {
    close();
    const x = face.draftNow();
    const sub = D.pageOf(x, id);
    const below = D.descendants(x, id).size;
    if (!sub || !from) return;
    if (
      (below || sub.blocks.some((b) => !D.isText(b) || D.lengthOf(b.content))) &&
      !(await env.ask({ kind: "drop", title: sub.title, below }))
    )
      return;
    const gone = pageId === id || D.descendants(x, id).has(pageId);
    void face.change((y) => D.withBlocks(y, from, (bs) => bs.filter((b) => !(b.type === "pageLink" && P(b).pageId === id))));
    if (gone) go(pageAddress(x, from));
  };
  if (moving) {
    const skip = new Set([id, ...D.descendants(d, id)]);
    return (
      <div className="dr-pop dr-rowmenu" ref={ref} role="menu" aria-label={t("移动到")}>
        {D.order(d)
          .filter((p) => !skip.has(p) && p !== from)
          .map((p) => (
            <button key={p} type="button" role="menuitem" onClick={run((x) => D.movePage(x, id, p), p)}>
              {nameOf(d, p, t)}
            </button>
          ))}
      </div>
    );
  }
  return (
    <div className="dr-pop dr-rowmenu" ref={ref} role="menu" aria-label={t("移动此页")}>
      <button type="button" role="menuitem" disabled={i <= 0} onClick={run((x) => D.movePageAt(x, id, sibs[i - 1] as string, "before"))}>
        {t("上移")}
      </button>
      <button
        type="button"
        role="menuitem"
        disabled={i < 0 || i >= sibs.length - 1}
        onClick={run((x) => D.movePageAt(x, id, sibs[i + 1] as string, "after"))}
      >
        {t("下移")}
      </button>
      <button type="button" role="menuitem" onClick={() => setMoving(true)}>
        {t("移动到…")}
      </button>
      <button type="button" role="menuitem" className="danger" onClick={() => void remove()}>
        {t("删除")}
      </button>
    </div>
  );
}

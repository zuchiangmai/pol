/* 园地的界面（React）。index.js 管草稿、签名、中继和弹出的纸；对正文的改动是 lib/garden.js 里的纯函数；这里只管画和打字。
   四种页面，按地址分：
   - /garden/edit、/garden/p/<页面>：我的网站，照 Notion 写。左边目录（能拖），右边一页：封面、标题、一块块正文。
     每一块文字是一个可编辑的元素，DOM 不受 React 管（打字时光标不跳），改动读回成 run 存进草稿；
     从外面换了内容（撤销、斜杠菜单、快捷方式）才整块重写。Esc 选中整块，Shift+上下多选几块，一起删、挪、复制。
   - /@<短名>、/@<账号>：一个人名下的网站。先问名册归谁（账号不用问），城就进这座城；人的话，后面第一段是他的一个代码网站（地块）就套框看，
     不然是他园地的一页，和访客页、阅读副本同一套画法（lib/garden-html.js）。
   - /garden：打开自己的园地（#295）。发布过的看对外展示的那一版（仅自己可见了的看撤下前的那一版，标明仅自己可见）；
     没发布、动过草稿的进编辑器；都没有的先挑用编辑器还是上传网页。
   - /garden/upload：上传网页那一份（ADR 0013 补充）：最近上传的那一版的预览、重新上传；没上传过的显示上传工作区。
     广场是 src/garden/square.ts。 */
import { Archive, ArrowDown, ArrowUp, Building2, Check, ChevronDown, ChevronRight, Code, Copy, FileText, Film, FolderInput, GraduationCap, Heading1, Heading2, Heading3, ImageOff, IndentDecrease, IndentIncrease, List, ListCollapse, ListOrdered, ListTodo, Minus, Quote, RefreshCw, Ticket, Trash2, Image as ImageIcon, Link as LinkIcon, Table as TableIcon, Type as TypeIcon } from "lucide-react";
import { Fragment, forwardRef, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import * as D from "./lib/garden.js";
import { PreparedView } from "./PreparedView.tsx";
import { previewDocument } from "./lib/prepared-garden.ts";
import { PAGE_ICON, pageHtml, crumbsHtml, signHtml, proofHtml, styleProps, clipHtml } from "./lib/garden-html.js";
import { brandOf, brandIcon } from "../../v02/lib/brands.js";
import { CHEVRON } from "../../v02/lib/frame.js";
import { sigil } from "../../v02/lib/sigil.js";
import { useTick, Raw } from "../../v02/lib/live.jsx";
import { clockOpts, domain, fmt } from "../../v02/lib/i18n.js";
import { chipOf } from "./forms.ts";
import { PROMPT_TOOLS, promptLaunch, promptTool, uploadPrompt } from "./upload-prompt.ts";
import { Unsent } from "../../v02/unsent.tsx";

const t = domain("garden");

const ICON = {
  menu: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>',
  grip: '<svg viewBox="0 0 10 16" fill="currentColor" aria-hidden="true"><circle cx="2.5" cy="3" r="1.4"/><circle cx="7.5" cy="3" r="1.4"/><circle cx="2.5" cy="8" r="1.4"/><circle cx="7.5" cy="8" r="1.4"/><circle cx="2.5" cy="13" r="1.4"/><circle cx="7.5" cy="13" r="1.4"/></svg>',
  plus: '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>',
  tw: '<svg viewBox="0 0 12 12" fill="currentColor" aria-hidden="true"><path d="M4 2.5 8.5 6 4 9.5z"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><circle cx="5" cy="12" r="1.8"/><circle cx="12" cy="12" r="1.8"/><circle cx="19" cy="12" r="1.8"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>',
  on: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 6l6 6-6 6"/></svg>',
};

/* 块的种类叫什么（照 Notion：文本、标题 1/2/3……）：斜杠菜单、「转换为」、空块里的提示、证明块的标题都用它 */
const KIND = () => ({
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
const KIND_ICON = { paragraph: TypeIcon, h1: Heading1, h2: Heading2, h3: Heading3, bulletListItem: List, numberedListItem: ListOrdered, checkListItem: ListTodo, toggle: ListCollapse, quote: Quote, codeBlock: Code,
  divider: Minus, image: ImageIcon, video: Film, bookmark: LinkIcon, table: TableIcon, page: FileText, stamps: Ticket, cities: Building2, channels: Archive, programs: GraduationCap };
const HINT = { h1: "#", h2: "##", h3: "###", bulletListItem: "-", numberedListItem: "1.", checkListItem: "[]", quote: ">", codeBlock: "```", divider: "---" };
/* 菜单里的一行：图标、名字、记号；选着的那一种打勾 */
const KindRow = ({ k, on }) => {
  const Icon = KIND_ICON[k];
  return <>{Icon ? <Icon className="dr-mi" aria-hidden /> : null}<span className="dr-mname">{KIND()[k]}</span>{HINT[k] ? <kbd className="dr-mkey">{HINT[k]}</kbd> : null}{on ? <Check className="dr-mcheck" aria-hidden /> : null}</>;
};
/* 块的菜单右边灰字写的快捷键（照 Notion），Mac 和别的系统写法不一样 */
const MAC = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const KEYS = MAC ? { dup: "⌘D", up: "⌥⇧↑", down: "⌥⇧↓", indent: "Tab", out: "⇧Tab", del: "Del" } : { dup: "Ctrl+D", up: "Alt+Shift+↑", down: "Alt+Shift+↓", indent: "Tab", out: "Shift+Tab", del: "Del" };
/* 斜杠菜单分三组：基础（字块）、媒体、证明 */
const GROUP = () => ({ basic: t("基础", { $ctx: "斜杠菜单的分组：文本、标题、列表这些字块" }), media: t("媒体", { $ctx: "斜杠菜单的分组：图片、视频、链接卡片、表格、页面" }), proof: t("证明", { $ctx: "斜杠菜单的分组：到场活动、所在的城这些证明块" }) });
const groupOf = (k) => (["stamps", "cities", "channels", "programs"].includes(k) ? "proof" : TURN.includes(k) ? "basic" : "media");

/* 斜杠菜单：名字（KIND，按现在的语言）、拼音首字母和英文都认。中文标点下斜杠键打出来的是「、」，也算。
   keys 是搜索用的别名，不显示；里面的中文是给打中文的人搜的，换了语言也照样认，不翻 */
const ITEMS = [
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
const SLASH = /^[/、](\S{0,12})$/, SLASH_HEAD = /^[/、]\S*/;
const filtered = (q) => {
  const names = KIND();
  return ITEMS.filter((x) => !q || names[x.k].toLowerCase().includes(q) || x.keys.split(" ").some((w) => w.startsWith(q)));
};
/* 能互相「变成」的几种字块 */
const TURN = ["paragraph", "h1", "h2", "h3", "bulletListItem", "numberedListItem", "checkListItem", "toggle", "quote", "codeBlock"];
/* 空块里的提示：正文是「写点什么」，别的就是种类的名字 */
const PH = (kind) => (kind === "paragraph" ? t("输入内容", { $ctx: "空的正文块里的提示" }) : TURN.includes(kind) ? KIND()[kind] : "");
const PROOF_NONE = () => ({ stamps: t("暂无到场记录"), cities: t("尚未加入任何城"), channels: t("暂无创建的专题"), programs: t("暂无驻留记录") });
/* 输入法正在拼字：回车是选词，不是换行。Safari 选词的那一下 isComposing 已经是 false，只剩 keyCode 229 */
const composingKey = (e) => e.isComposing || e.nativeEvent?.isComposing || e.keyCode === 229;
/* 一页叫什么：首页没有标题，就是名片上的名字 */
const nameOf = (d, id) => d.pages[id]?.title || (id === d.root ? d.profile?.name : "") || t("未命名");
const TITLE = "title";   // 光标要去页面标题（块的 id 是 6 位，撞不上）
const touch = () => matchMedia("(hover: none)").matches;
/* 提示字（data-ph）照屏幕上有没有字来显示，不照草稿：输入法拼字时草稿还没存，屏幕上已经有字了 */
const markEmpty = (el) => el.classList.toggle("empty", !el.textContent);
/* 主题落在最外面那一格：data-theme、data-font，挑过的颜色是 style 里的 --c-* */
function frameProps(style) {
  const { style: css, ...rest } = styleProps(style || {});
  return { ...rest, ...(css ? { style: Object.fromEntries(css.split(";").map((x) => [x.slice(0, x.indexOf(":")), x.slice(x.indexOf(":") + 1)])) } : {}) };
}

export function GardenView({ os, sub, api }) {
  const d = useSyncExternalStore(api.subscribe, api.draft);
  const tick = useTick(os, ["site/*", "id/*", "ev/*", "arc/*"], { also: [api.subscribe] });
  const parts = (sub || "").split("/"), [a, b] = parts;
  /* 打开园地：先去中继看一眼我在别的设备上发布过没有，看过了才分去处（#295） */
  useEffect(() => { if (!a || a === "prepared" || a === "upload") { api.load(api.me); void api.loadPrepared(); } }, [a]);
  if (a === "prepared") return <PreparedView api={api} />;
  if (a?.startsWith("@")) return <Named key={a} api={api} name={a.slice(1)} rest={parts.slice(1)} tick={tick} />;
  if (a === "choose") return <Choose api={api} />;
  if (a === "write") return <StartEditing api={api} />;
  if (a === "upload" && api.publicationReady()) return <Upload api={api} tick={tick} />;
  if (!a || a === "upload") {
    /* 本机草稿不能证明线上没有发布；新设备先等发布记录，失败时留在可重试的只读入口。 */
    if (!api.publicationReady() || !api.preparedReady()) {
      const failed = (!api.publicationReady() && api.checked()) || api.preparedError();
      return <div role="status" className="empty"><p>{failed ? t("操作未完成") : t("打开中…")}</p>{failed || !api.online() ? <button type="button" className="btn" onClick={() => void api.loadPrepared()}>{t("重试")}</button> : null}</div>;
    }
    if (api.preparedPublic()) return <PlotFrame api={api} owner={api.me} src={"/@" + (api.handle() || api.short) + "/"} title={"/@" + (api.handle() || api.short)} mine />;
    const mine = api.gardenOf(api.me);
    if (mine.plots.get("") || mine.hidden) return <Person key={api.me} api={api} owner={api.me} name={api.handle() || api.short} rest={[]} tick={tick} />;
    if (api.prepared()) return <PreparedView api={api} />;
    if (!d.rev) return api.checked() || !api.online() ? <Choose api={api} /> : null;
  }
  const pageId = a === "p" && D.pageOf(d, b) ? b : d.root;
  return <Editor api={api} d={d} pageId={pageId} tick={tick} />;
}

function StartEditing({ api }) {
  const [error, setError] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setError("");
    api.editNative(() => active).catch(() => { if (active) setError(t("操作未完成")); });
    return () => { active = false; };
  }, [api, attempt]);
  return <div className="empty" role="status"><a href="/garden">{t("返回")}</a><p>{error || t("打开中…")}</p>{error ? <button className="btn" type="button" onClick={() => retry(n => n + 1)}>{t("重试")}</button> : null}</div>;
}

/* ====================================================================================
   光标和选区：按字数算，换行（<br>）算一个字，和 run 的算法一样
   ==================================================================================== */
function charsTo(el, node, off) {
  const r = document.createRange();
  r.setStart(el, 0);
  try { r.setEnd(node, off); } catch (e) { return 0; }
  const frag = r.cloneContents();
  let n = 0;
  const walk = (x) => { for (const c of x.childNodes) { if (c.nodeType === 3) n += c.data.length; else if (c.nodeName === "BR") n += 1; else walk(c); } };
  walk(frag);
  return n;
}
function range(el) {
  const s = getSelection();
  if (!s.rangeCount || !el.contains(s.anchorNode)) return null;
  const r = s.getRangeAt(0);
  const a = charsTo(el, r.startContainer, r.startOffset), b = charsTo(el, r.endContainer, r.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}
function locate(el, at) {
  let n = 0;
  const it = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let x = it.nextNode(); x; x = it.nextNode()) {
    if (x.nodeType === 3) { if (n + x.data.length >= at) return [x, at - n]; n += x.data.length; }
    else if (x.nodeName === "BR") { if (n + 1 > at) return [x.parentNode, [...x.parentNode.childNodes].indexOf(x)]; n += 1; }
  }
  return [el, el.childNodes.length];
}
function select(el, start, end = start) {
  const s = getSelection(), r = document.createRange();
  const [a, ao] = locate(el, start), [b, bo] = locate(el, end);
  r.setStart(a, ao); r.setEnd(b, bo);
  s.removeAllRanges(); s.addRange(r);
}
/* 读回一个可编辑元素里的字：b/i/s/code/a 是样式，br 是换行；最后多垫的那个 br 不算。不换行空格当空格，零宽空格扔掉 */
function readRuns(el) {
  const out = [];
  const walk = (node, st) => {
    for (const x of node.childNodes) {
      if (x.nodeType === 3) { out.push({ ...st, text: x.data.replace(/ /g, " ").replace(/​/g, "") }); continue; }
      if (x.nodeType !== 1) continue;
      const tag = x.nodeName;
      if (tag === "BR") { out.push({ ...st, text: "\n" }); continue; }
      const s = { ...st };
      if (tag === "B" || tag === "STRONG") s.bold = true;
      if (tag === "I" || tag === "EM") s.italic = true;
      if (tag === "S" || tag === "DEL" || tag === "STRIKE") s.strike = true;
      if (tag === "CODE") s.code = true;
      if (tag === "A") s.href = x.getAttribute("href");
      if (tag === "SPAN") {
        if (/bold|[6-9]00/.test(x.style.fontWeight)) s.bold = true;
        if (x.style.fontStyle === "italic") s.italic = true;
        if (/line-through/.test(x.style.textDecorationLine || x.style.textDecoration)) s.strike = true;
      }
      if ((tag === "DIV" || tag === "P") && out.length && !D.plain(out).endsWith("\n")) out.push({ text: "\n" });
      walk(x, s);
    }
  };
  walk(el, {});
  let runs = D.normRuns(out);
  if (el.lastChild?.nodeName === "BR" && D.plain(runs).endsWith("\n")) runs = D.splitRuns(runs, D.lengthOf(runs) - 1)[0];
  return runs;
}
/* 光标在第一行、最后一行（上下键跨到别的块） */
function edgeLine(el, up) {
  const s = getSelection();
  if (!s.rangeCount) return true;
  const r = s.getRangeAt(0).cloneRange();
  r.collapse(up);
  const rect = r.getClientRects()[0];
  if (!rect) { const rg = range(el); return rg ? (up ? rg.start === 0 : rg.end >= D.lengthOf(readRuns(el))) : true; }
  const box = el.getBoundingClientRect(), line = parseFloat(getComputedStyle(el).lineHeight) || 24;
  return up ? rect.top - box.top < line * 0.8 : box.bottom - rect.bottom < line * 0.8;
}

/* ====================================================================================
   编辑器
   ==================================================================================== */
function Editor({ api, d, pageId, tick }) {
  const page = d.pages[pageId];
  const [nav, setNav] = useState(false);
  const [ghostSeen, setGhostSeen] = useState(false);   // 代写的提示关掉了（这次打开以内）；第一次发布后草稿里就没有代写标记了
  const [menu, setMenu] = useState(null);      // 斜杠菜单：{ id, q, sel }
  const [tool, setTool] = useState(null);      // 选中字以后的工具条：{ id, start, end, x, y }
  const [drag, setDrag] = useState(null);      // 正在拖的块和落点：{ id, over, before }
  const [picked, setPicked] = useState(null);  // 选中的几块（整块）：{ a, b } 从 a 到 b
  const [folded, setFolded] = useState(() => new Set(api.pref.folded || []));   // 收起来的折叠块
  const [styling, setStyling] = useState(false);
  const [editing, setEditing] = useState(null); // 手机上正在写的那一块（键盘上方的工具条跟着它）
  /* 下一次画完把光标放到哪：{ id, at, end? } 或 { title: 页面 }；带 page 的，换到那一页才放 */
  const want = useRef(null);
  const main = useRef(null), article = useRef(null);
  /* 编辑器那份最近发布的那一版（现在对外展示的可能是上传网页）：发布状态和它比 */
  const pub = useMemo(() => api.gardenPub(), [tick]);
  const blocks = page.blocks;

  useLayoutEffect(() => { main.current.scrollTop = 0; setNav(false); setMenu(null); setTool(null); setPicked(null); setStyling(false); }, [pageId]);
  useEffect(() => { api.load(api.me); }, []);

  /* 光标：先找块里的可编辑元素；没有（图片、分隔线、子页面）就选中整块 */
  const place = (id, at = 0, end) => {
    if (id === TITLE) {
      /* 首页没有标题：去第一行的开头 */
      const el = article.current?.querySelector(".dr-title");
      const first = el ? null : article.current?.querySelector("[data-text]");
      if (!el && !first) return false;
      (el || first).focus(); select(el || first, el ? el.textContent.length : 0);
      return true;
    }
    const box = article.current?.querySelector(`[data-block="${id}"]`);
    if (!box) return false;
    const el = box.querySelector("[data-text]");
    if (!el) { setPicked({ a: id, b: id }); box.focus(); return true; }
    el.focus();
    const len = D.lengthOf(readRuns(el)), clamp = (n) => Math.min(n === "end" ? len : n, len);
    select(el, clamp(at), end === undefined ? undefined : clamp(end));
    return true;
  };
  useLayoutEffect(() => {
    const w = want.current;
    if (!w) return;
    if ((w.page || w.title) && (w.page || w.title) !== pageId) return;
    want.current = null;
    if (w.title) {
      const el = article.current.querySelector(".dr-title");
      if (el) { el.focus(); select(el, el.textContent.length); }
      return;
    }
    place(w.id, w.at, w.end);
  });

  /* 撤销要知道每一步时光标在哪。光标每挪一下记一次（selectionchange 在打字的 input 之后才来，
     所以打字那一步记下的是打字之前的位置），告诉 index.js 来这里取 */
  const caret = useRef(null);
  const where = () => {
    const a = document.activeElement;
    if (!a || !article.current?.contains(a)) return null;
    if (a.classList.contains("dr-title")) return { title: pageId };
    const box = a.closest("[data-block]");
    if (!box) return null;
    const r = a.hasAttribute("data-text") ? range(a) : null;
    return { page: pageId, id: box.dataset.block, at: r ? r.start : 0 };
  };
  const whereNow = useRef(where);
  whereNow.current = where;
  useEffect(() => {
    caret.current = null;
    api.setHere(() => caret.current || where());
    return () => api.setHere(null);
  }, [pageId]);
  /* ⌘Z、⌘⇧Z：挂在整页上。撤销掉的那一块不在了、焦点落到了 body，照样接得住；撤销回别的页面就换过去 */
  useEffect(() => {
    const onKey = (e) => {
      const mod = e.metaKey || e.ctrlKey, k = e.key.toLowerCase();
      if (!mod || (k !== "z" && k !== "y")) return;
      if (e.target !== document.body && !article.current?.contains(e.target)) return;
      e.preventDefault();
      const put = (w) => {
        want.current = w;
        const to = w?.page || w?.title;
        if (to && to !== pageId) api.go(to === api.draft().root ? api.editorHome() : "garden/p/" + to);
      };
      (k === "y" || e.shiftKey ? api.redo : api.undo)(put);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pageId]);

  const ops = useMemo(() => makeOps(api, pageId, want, place), [pageId]);

  /* 选中字：一段字选中了就在上面浮一条工具条 */
  useEffect(() => {
    const onSel = () => {
      caret.current = whereNow.current();
      const s = getSelection(), n = s.anchorNode;
      const el = s.rangeCount && !s.isCollapsed && n ? (n.nodeType === 1 ? n : n.parentElement)?.closest("[data-text]") : null;
      if (!el || !article.current?.contains(el) || !el.contains(s.focusNode)) { setTool(null); return; }
      const r = range(el), rect = s.getRangeAt(0).getBoundingClientRect(), box = main.current.getBoundingClientRect();
      if (!r || r.start === r.end) { setTool(null); return; }
      setTool({ id: el.closest("[data-block]").dataset.block, start: r.start, end: r.end, x: rect.left + rect.width / 2 - box.left, y: rect.top - box.top + main.current.scrollTop });
    };
    document.addEventListener("selectionchange", onSel);
    return () => document.removeEventListener("selectionchange", onSel);
  }, []);

  /* ---------- 选中整块：Esc 选中这一块，Shift+上下多选，退格删、⌘C 复制、⌘X 剪切、Tab 缩进、⌥⇧上下挪 ---------- */
  const pickedIds = useMemo(() => {
    if (!picked) return [];
    const i = blocks.findIndex((b) => b.id === picked.a), j = blocks.findIndex((b) => b.id === picked.b);
    if (i < 0 || j < 0) return [];
    return blocks.slice(Math.min(i, j), Math.max(i, j) + 1).map((b) => b.id);
  }, [picked, blocks]);
  const pickedNow = useRef({ picked, pickedIds });
  pickedNow.current = { picked, pickedIds };
  useEffect(() => {
    const onKey = async (e) => {
      const { picked: p, pickedIds: ids } = pickedNow.current;
      if (!p || !ids.length || e.defaultPrevented) return;
      const tg = e.target;
      if (tg.isContentEditable || (tg !== document.body && !article.current?.contains(tg))) return;
      const bs = api.draft().pages[pageId]?.blocks || [], k = e.key, mod = e.metaKey || e.ctrlKey;
      const at = (id) => bs.findIndex((b) => b.id === id);
      const focusBox = (id) => article.current?.querySelector(`[data-block="${id}"]`)?.focus();
      if (k === "Escape") { e.preventDefault(); setPicked(null); return; }
      if (mod && k.toLowerCase() === "a") { e.preventDefault(); setPicked(ops.ends()); return; }
      if (mod && k.toLowerCase() === "d") { e.preventDefault(); const r = ops.duplicateRange(ids); if (r) setPicked(r); return; }
      if ((k === "ArrowUp" || k === "ArrowDown") && (mod || e.altKey) && e.shiftKey) { e.preventDefault(); ops.moveRange(ids, k === "ArrowUp" ? -1 : 1); return; }
      if (k === "ArrowUp" || k === "ArrowDown") {
        e.preventDefault();
        const next = bs[at(p.b) + (k === "ArrowUp" ? -1 : 1)];
        if (!next) return;
        if (e.shiftKey) { setPicked({ a: p.a, b: next.id }); focusBox(next.id); return; }
        if (D.isText(next)) { setPicked(null); place(next.id, k === "ArrowUp" ? "end" : 0); } else { setPicked({ a: next.id, b: next.id }); focusBox(next.id); }
        return;
      }
      if (k === "Backspace" || k === "Delete") { e.preventDefault(); setPicked(null); await ops.removeRange(ids); return; }
      if (k === "Tab") { e.preventDefault(); ops.indentRange(ids, e.shiftKey ? -1 : 1); return; }
      if (mod && (k === "c" || k === "x")) {
        e.preventDefault();
        /* 字（别处贴得进去）和带着这几块原样数据的 HTML（贴回园地照原样还原，贴到别的编辑器按段落、标题、列表分开） */
        const list = ids.map((id) => bs[at(id)]), d = api.draft();
        const text = D.blocksText(list, (pid) => nameOf(d, pid));
        const html = clipHtml(list, { site: d, href: (pid) => "/garden/p/" + pid, img: api.media });
        const blob = (type, x) => new Blob([x], { type });
        try { await navigator.clipboard.write([new ClipboardItem({ "text/plain": blob("text/plain", text), "text/html": blob("text/html", html) })]); }
        catch { try { await navigator.clipboard.writeText(text); } catch { api.toast(t("复制失败"), true); return; } }
        if (k === "x") { setPicked(null); await ops.removeRange(ids); } else api.toast(t("已复制 {n} 块", { n: ids.length }));
        return;
      }
      if (k === "Enter" && ids.length === 1) {
        e.preventDefault();
        const b = bs[at(ids[0])];
        setPicked(null);
        if (b.type === "pageLink") api.go("garden/p/" + b.props.pageId);
        else if (D.isText(b)) place(b.id, "end");
        else ops.insert(b.id, [D.para()]);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [pageId]);

  /* 拖着选字越过这一块的边界：换成整块选中（照 Notion：选区跨不过两块字，就整块整块地选），松开以后退格删、⌘C 复制、⌘X 剪切 */
  const sweep = useRef(null);
  useEffect(() => {
    const move = (e) => {
      const w = sweep.current;
      if (!w) return;
      if (!(e.buttons & 1)) { sweep.current = null; return; }
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest?.("[data-block]");
      if (!over || !article.current?.contains(over) || (!w.on && over.dataset.block === w.from)) return;
      if (!w.on) { w.on = true; article.current.classList.add("dr-sweeping"); article.current.querySelector(`[data-block="${w.from}"]`)?.focus({ preventScroll: true }); }
      getSelection().removeAllRanges();
      setPicked({ a: w.from, b: over.dataset.block });
    };
    const up = () => { sweep.current = null; article.current?.classList.remove("dr-sweeping"); };
    document.addEventListener("pointermove", move); document.addEventListener("pointerup", up);
    return () => { document.removeEventListener("pointermove", move); document.removeEventListener("pointerup", up); };
  }, [pageId]);

  /* 收起来的折叠块下面那几块不画 */
  const hidden = useMemo(() => {
    const out = new Set();
    for (const id of folded) for (const c of D.childrenOf(blocks, id)) out.add(c);
    return out;
  }, [folded, blocks]);
  const fold = (id) => setFolded((f) => { const n = new Set(f); n.has(id) ? n.delete(id) : n.add(id); api.setPref("folded", [...n].slice(-200)); return n; });

  /* 目录里点一个标题：同一页就把光标放过去（顺带滚到那里），别的页先换过去再放 */
  const jump = (pid, id) => {
    if (pid !== pageId) { want.current = { page: pid, id, at: 0 }; api.go(pid === d.root ? api.editorHome() : "garden/p/" + pid); return; }
    setNav(false);
    if (place(id, 0)) article.current.querySelector(`[data-block="${id}"]`)?.scrollIntoView({ block: "center" });
  };
  const path = D.pathTo(d, pageId), style = d.style || {}, cover = pageId === d.root && style.cover ? style.cover.src || api.media(style.cover.media) : "";
  const pickedSet = new Set(pickedIds), city = api.city();
  let num = 0;
  return (
    <div className="frame dr-frame" {...frameProps(style)}>
      <div className={"dr" + (nav ? " nav" : "")}>
        <aside className="dr-side" aria-label={t("目录")}>
          <Tree api={api} d={d} pageId={pageId} want={want} jump={jump} />
        </aside>
        <div className="dr-scrim" onClick={() => setNav(false)} />
        <div className="dr-main" ref={main}>
          <header className="dr-top">
            <button type="button" className="home dr-home dr-home-top" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} />
            <button type="button" className="home ghost dr-navbtn" aria-label={t("目录")} aria-expanded={nav} onClick={() => setNav(!nav)} dangerouslySetInnerHTML={{ __html: ICON.menu }} />
            {/* 面包屑只列自己的页面，返回桌面的按钮在左上。 */}
            <nav className="dr-crumbs" aria-label={t("位置", { $ctx: "园地编辑器顶上的面包屑" })}>
              {path.map((id, i) => <Fragment key={id}>
              {i ? <span className="dr-slash">/</span> : null}
              <a href={"/" + (id === d.root ? api.editorHome() : "garden/p/" + id)} aria-current={id === pageId ? "page" : undefined}>{nameOf(d, id)}</a>
            </Fragment>)}</nav>
            <EditorStatus api={api} d={d} pub={pub} />
            <span className="dr-break" />
            <Forms api={api} at="garden" />
            <button type="button" className="dr-tbtn" data-garden-guide="theme" aria-expanded={styling} onClick={() => setStyling(!styling)}>{t("主题")} ▾</button>
            {api.shown().kind && !api.shown().off ? <button type="button" className="dr-btn" onClick={() => api.share()}>{t("分享")}</button> : null}
            <button type="button" className="dr-tbtn dr-more" aria-label={t("更多")} onClick={() => api.more(pageId, "garden")} dangerouslySetInnerHTML={{ __html: ICON.more }} />
            {api.hosted() ? <button type="button" className="dr-btn primary" data-garden-guide="publish" disabled={api.busy()} onClick={api.confirmPublish}>{t("发布")}</button> : null}
          </header>
          <FormHint api={api} form="garden" />
          {styling ? <StylePanel api={api} d={d} close={() => setStyling(false)} /> : null}
          <article className="dr-page" ref={article} {...frameProps(style)}
            onFocus={(e) => { if (e.target.hasAttribute?.("data-text") || e.target.classList?.contains("dr-title")) { setPicked(null); setEditing(e.target.closest("[data-block]")?.dataset.block || null); } }}
            onBlur={() => setTimeout(() => { if (!article.current?.contains(document.activeElement)) setEditing(null); }, 120)}
            onPointerDown={(e) => {
              if (picked && !e.target.closest(".dr-grip") && !e.target.closest(".dr-b.picked")) setPicked(null);
              const from = e.pointerType === "mouse" && e.button === 0 && !e.shiftKey && e.target.closest("[data-text]")?.closest("[data-block]");
              sweep.current = from ? { from: from.dataset.block } : null;
            }}
            onDragOver={(e) => { const ty = [...e.dataTransfer.types]; if (ty.includes("Files") || (ty.includes("text/uri-list") && api.canLook())) e.preventDefault(); }} onDrop={(e) => {
              const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
              const over = e.target.closest?.("[data-block]")?.dataset.block || blocks[blocks.length - 1]?.id;
              if (files.length) { e.preventDefault(); ops.images(over, files); return; }
              /* 从别的网页拖来的图、链接：图取回来，链接放一张卡片 */
              const web = (u) => (/^https?:\/\/\S+$/i.test((u || "").trim()) ? D.cleanHref(u.trim()) : "");
              const pic = web(/<img[^>]+src="([^"]+)"/i.exec(e.dataTransfer.getData("text/html"))?.[1]?.replace(/&amp;/g, "&"));
              const link = web(e.dataTransfer.getData("text/uri-list").split(/\r?\n/).find((l) => l && !l.startsWith("#")));
              if (!api.canLook() || !(pic || link)) return;
              e.preventDefault();
              if (pic) ops.imageUrl(over, pic); else ops.bookmark(over, link, false);
            }}>
            {cover ? <div className="dr-cover dr-cover-edit"><img src={cover} alt="" /></div> : null}
            {pageId === d.root && d.meta?.ghost && !ghostSeen ? <p className="dr-card-hint dr-ghost" role="note">{t("此内容由他人代写，建议改成自己的表述")} <button type="button" className="link" onClick={() => setGhostSeen(true)}>{t("关闭", { $ctx: "按钮：关掉代写的提示" })}</button></p> : null}
            {pageId === d.root && d.meta?.converted ? <p className="dr-card-hint" role="note">{t("已从旧版园地转换，请检查后发布", { $note: "用旧的四步建站发布过的人：旧内容已经转成名片和正文放进草稿，发布以后这句话就没了" })}</p> : null}
            {pageId === d.root && !page.title ? null : <Plain key={"t" + pageId} className="dr-title" value={page.title} ph={t("未命名")} max={D.LIMIT.title}
              onChange={(v) => api.change((x) => D.withPage(x, pageId, (p) => ({ ...p, title: v })), "title:" + pageId)}
              onEnter={() => ops.top()} onKey={(e) => { if (e.key === "ArrowDown" && blocks[0]) { e.preventDefault(); place(blocks[0].id, 0); } }} />}
            <div className="dr-blocks" data-garden-guide="blocks">
              {blocks.map((b) => {
                if (hidden.has(b.id)) return null;
                num = b.type === "numberedListItem" ? num + 1 : 0;
                return <Block key={b.id} b={b} num={num} d={d} pageId={pageId} api={api} ops={ops} menu={menu} setMenu={setMenu} drag={drag} setDrag={setDrag} setTool={setTool}
                  picked={pickedSet.has(b.id)} setPicked={setPicked} folded={folded.has(b.id)} fold={fold} />;
              })}
            </div>
            <div className="dr-tail" onClick={() => ops.tail()} />
          </article>
          {tool ? <Toolbar tool={tool} setTool={setTool} api={api} ops={ops} d={d} pageId={pageId} /> : null}
          {api.syncState().state === "conflict" ? <ConflictBar api={api} /> : null}
        </div>
      </div>
      {editing && touch() ? <PhoneBar id={editing} ops={ops} setMenu={setMenu} /> : null}
    </div>
  );
}

/* 对草稿的一样样改动：变换本身在 lib/garden.js，这里接上草稿（api.change）和光标（want、place）。
   都在事件发生时从 api.draft() 拿最新的，不靠画的时候留下的旧值 */
function makeOps(api, pageId, want, place) {
  const blocks = () => api.draft().pages[pageId]?.blocks || [];
  const at = (id) => blocks().findIndex((b) => b.id === id);
  const edit = (fn, key) => api.change((d) => D.withBlocks(d, pageId, fn), key);
  const focus = (id, pos = 0, end) => { want.current = { id, at: pos, end }; };
  /* 一个变换：{ blocks, focus } 换进草稿，画完把光标放到 focus；草稿没变（不会重画）就当场放 */
  const apply = (fn) => {
    const before = api.draft();
    let f = null;
    edit((bs) => { const r = fn(bs); f = r.focus?.title ? { id: TITLE } : r.focus; return r.blocks; });
    if (f) { if (api.draft() === before) place(f.id, f.at); else want.current = f; }
  };
  /* 这几块里有下面还有东西的页面，删之前问一句 */
  const confirmPages = async (ids) => {
    const d = api.draft(), links = blocks().filter((b) => ids.includes(b.id) && b.type === "pageLink");
    for (const b of links) {
      const sub = D.pageOf(d, b.props.pageId), below = D.descendants(d, b.props.pageId).size;
      const full = sub && (below || sub.blocks.some((x) => !D.isText(x) || D.lengthOf(x.content)));
      if (full && !(await api.askDrop(sub.title, below))) return false;
    }
    return true;
  };
  const ops = {
    /* 光标挪过去，不改草稿（也就不进撤销） */
    select: (id, s, e) => place(id, s, e),
    /* 打字：DOM 已经是这个样子了，只存下来 */
    typed: (id, content) => edit((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b)), "t:" + id),
    /* 从外面换内容：整块重写，光标放到 pos（或者选中 pos..end） */
    setText: (id, content, pos, end) => { edit((bs) => bs.map((b) => (b.id === id ? { ...b, content } : b))); focus(id, pos, end); },
    set: (id, patch, key) => edit((bs) => bs.map((b) => (b.id === id ? { ...b, ...patch } : b)), key),
    turn: (id, k, content, pos = 0) => { edit((bs) => D.turn(bs, id, k, content)); focus(id, pos); },
    indent: (id, delta) => edit((bs) => D.indentBy(bs, id, delta)),
    indentRange: (ids, delta) => edit((bs) => ids.reduce((list, id) => D.indentBy(list, id, delta), bs)),
    split: (id, runs, s, e) => apply((bs) => D.split(bs, id, runs, s, e)),
    back: (id, runs) => apply((bs) => D.back(bs, id, runs)),
    forward: (id, runs) => apply((bs) => D.forward(bs, id, runs)),
    paste: (id, runs, s, e, lines) => apply((bs) => D.paste(bs, id, runs, s, e, lines)),
    /* 空的一行贴了一个网址：换成链接卡片，再去取标题、摘要、预览图（网址是一张图的，取回来换成图片） */
    bookmark(id, url, replace = true) {
      const nb = D.block("bookmark", { props: { url, title: "" } });
      apply((bs) => D.place(bs, id, [nb], replace));
      api.fillCard(nb.id, url);
    },
    /* 从别的网页拖进来的图：取回来放在 after 后面，取不到就放一张链接卡片 */
    async imageUrl(after, url) {
      try { const img = await api.imageFrom(url); apply((bs) => D.place(bs, after, [D.block("image", { props: { src: img.src, w: img.w, h: img.h, caption: "" } })], false)); }
      catch (e) { ops.bookmark(after, url, false); }
    },
    step(id, up) {
      const next = blocks()[at(id) + (up ? -1 : 1)];
      if (next) place(next.id, up ? "end" : 0);
      return !!next;
    },
    insert(after, add, focusId = add[0]?.id, pos = 0) { edit((bs) => D.insertAfter(bs, after, add)); if (focusId) focus(focusId, pos); },
    remove: (id) => ops.removeRange([id]),
    /* 整页所有块（第二次 ⌘A） */
    ends: () => { const bs = blocks(); return bs.length ? { a: bs[0].id, b: bs[bs.length - 1].id } : null; },
    async removeRange(ids) {
      if (!ids.length || !(await confirmPages(ids))) return;
      const bs = blocks(), i = at(ids[0]), j = at(ids[ids.length - 1]), near = bs[i - 1] || bs[j + 1];
      edit((list) => list.filter((x) => !ids.includes(x.id)));
      if (near) focus(near.id, D.isText(near) ? "end" : 0);
    },
    /* 转换为页面：开着那一页，光标放到新页面的标题末尾 */
    toPage(id) {
      const [x, nid] = D.blockToPage(api.draft(), pageId, id);
      if (!nid) return;
      api.change(() => x);
      want.current = { title: nid };
      api.go("garden/p/" + nid);
    },
    /* 移动到别的页面（连同下面缩进的几块），提示挪到了哪 */
    moveToPage(id, to) {
      const before = api.draft(), x = D.moveBlock(before, pageId, id, to);
      if (x === before) return;
      api.change(() => x);
      api.toast(t("已移到「{title}」", { title: nameOf(x, to) }));
    },
    /* 选中的几块复制一份接在后面，选中换成复制出来的那几块 */
    duplicateRange(ids) {
      const bs = blocks(), copies = ids.map((id) => bs[at(id)]).filter((b) => b && b.type !== "pageLink").map((b) => ({ ...structuredClone(b), id: D.newId(6) }));
      if (!copies.length) return null;
      edit((list) => D.insertAfter(list, ids[ids.length - 1], copies));
      return { a: copies[0].id, b: copies[copies.length - 1].id };
    },
    duplicate(id) {
      const b = blocks()[at(id)];
      if (!b || b.type === "pageLink") return;
      const copy = { ...structuredClone(b), id: D.newId(6) };
      ops.insert(id, [copy], copy.id);
    },
    move(id, delta) {
      edit((bs) => D.moveBy(bs, id, delta));
      const b = blocks()[at(id)];
      focus(id, b && D.isText(b) ? "end" : 0);
    },
    moveRange: (ids, delta) => edit((bs) => D.moveRange(bs, ids, delta)),
    moveTo: (id, target, before) => edit((bs) => D.moveTo(bs, id, target, before)),
    /* 表格：改一格、加减行列、首行做表头 */
    table: (id, fn, key) => edit((bs) => bs.map((b) => (b.id === id ? { ...b, props: { ...b.props, ...fn(b.props) } } : b)), key),
    /* 斜杠菜单选了一样：先把 /… 这几个字拿掉，再变成那一种，或者在这里放一块别的 */
    async pick(id, k) {
      const b = blocks()[at(id)];
      if (!b) return;
      const head = (SLASH_HEAD.exec(D.plain(b.content)) || [""])[0].length, rest = D.dropHead(b.content, head);
      if (TURN.includes(k)) { ops.turn(id, k, rest); return; }
      const empty = !D.lengthOf(rest), strip = (bs) => bs.map((x) => (x.id === id ? { ...x, content: rest } : x));
      const put = (nb) => apply((bs) => D.place(strip(bs), id, [nb], empty));
      if (k === "divider") return put(D.block("divider"));
      if (k === "table") return put(D.block("table", { props: { rows: [["", "", ""], ["", "", ""]], head: false } }));
      if (D.PROOF.includes(k)) return put(D.block(k));
      if (k === "page") {
        const [d, nid] = D.addPage(D.withBlocks(api.draft(), pageId, strip), pageId, id);
        api.change(() => (empty ? D.withBlocks(d, pageId, (bs) => bs.filter((x) => x.id !== id)) : d));
        want.current = { title: nid };
        api.go("garden/p/" + nid);
        return;
      }
      /* 视频、链接卡片、图片要先等一张纸或者选图：这之前先把 /… 拿掉 */
      edit(strip);
      focus(id, 0);
      if (k === "video" || k === "bookmark") {
        const got = k === "video" ? await api.askVideo() : await api.askBookmark();
        /* 传了一个视频文件：原样留在这台设备上（按内容的指纹），发布时传上去 */
        if (got?.file) {
          try { const media = await api.keepFile(got.file); apply((bs) => D.place(bs, id, [D.block("video", { props: { media } })], empty)); }
          catch (e) { api.toast(e.message, true); place(id, 0); }
          return;
        }
        if (got && k === "bookmark") ops.bookmark(id, got, empty);
        else if (got) apply((bs) => D.place(bs, id, [D.block(k, { props: { url: got } })], empty));
        else place(id, 0);
        return;
      }
      if (k === "image") {
        const files = await pickFiles();
        if (files.length) ops.images(id, files, empty);
      }
    },
    /* 放几张图：在 after 后面（replace 就换掉 after 那一块空的） */
    async images(after, files, replace = false) {
      try {
        const got = [];
        /* 页面上画压过的那张；原图（比它大的）原样留着，发布时一起传，访客点开看原图 */
        for (const f of files.slice(0, 12)) {
          const img = await api.shrink(f), orig = await api.keepOriginal(f, img);
          got.push(D.block("image", { props: { src: img.src, w: img.w, h: img.h, caption: "", ...(orig ? { orig } : {}) } }));
        }
        if (got.length) apply((bs) => D.place(bs, after, got, replace));
      } catch (e) { api.toast(e.message, true); }
    },
    /* 标题上回车：到第一块（第一块不是字就在最上面垫一块正文） */
    top() {
      const first = blocks()[0];
      if (first && D.isText(first)) { if (!place(first.id, 0)) focus(first.id, 0); return; }
      const nb = D.para();
      edit((bs) => [nb, ...bs]);
      focus(nb.id, 0);
    },
    /* 点页面下面的空白：最后一块是空的正文就到那里，不是就加一块 */
    tail() {
      const bs = blocks(), last = bs[bs.length - 1];
      if (last && last.type === "paragraph" && !D.lengthOf(last.content) && !D.indentOf(last)) { place(last.id, 0); return; }
      const nb = D.para();
      edit((list) => [...list, nb]);
      focus(nb.id, 0);
    },
    /* 手机键盘上的「+」：这一块是空的正文就在这里打开斜杠菜单，不是就在下面加一块再打开 */
    slash(id, setMenu) {
      const b = blocks()[at(id)];
      if (!b) return;
      if (b.type === "paragraph" && !D.lengthOf(b.content)) { ops.setText(id, [{ text: "/" }], 1); setMenu({ id, q: "", sel: 0 }); return; }
      const nb = { ...D.para("/"), ...(D.indentOf(b) ? { indent: D.indentOf(b) } : {}) };
      ops.insert(id, [nb], nb.id, 1);
      setMenu({ id: nb.id, q: "", sel: 0 });
    },
  };
  return ops;
}

/* 选图：取消了就什么都不回（慢的相册、要转码的照片不会被当成取消） */
const pickFiles = () => new Promise((done) => {
  const input = Object.assign(document.createElement("input"), { type: "file", accept: "image/*", multiple: true });
  input.onchange = () => done([...input.files]);
  input.addEventListener("cancel", () => done([]));
  input.click();
});

/* ---------- 一块 ---------- */
function Block({ b, num, d, pageId, api, ops, menu, setMenu, drag, setDrag, setTool, picked, setPicked, folded, fold }) {
  const [hand, setHand] = useState(false);     // 块左边的菜单
  const text = D.isText(b), n = D.indentOf(b);
  const cls = "dr-b dr-" + D.kindOf(b) + (picked ? " picked" : "") + (drag?.over === b.id ? (drag.before ? " drop-before" : " drop-after") : "") + (drag?.id === b.id ? " dragging" : "");
  const onDragOver = (e) => {
    if (!drag) return;
    e.preventDefault();
    const r = e.currentTarget.getBoundingClientRect(), before = e.clientY < r.top + r.height / 2;
    if (drag.over !== b.id || drag.before !== before) setDrag({ ...drag, over: b.id, before });
  };
  const onDrop = (e) => { if (!drag) return; e.preventDefault(); if (drag.over) ops.moveTo(drag.id, drag.over, drag.before); setDrag(null); };
  /* 点把手：按着 Shift 是把选中的范围接到这一块，不然打开这一块的菜单 */
  const grip = (e) => {
    if (e.shiftKey) { setPicked((p) => ({ a: p?.a || b.id, b: b.id })); e.currentTarget.closest("[data-block]").focus(); return; }
    setHand(!hand);
  };
  return (
    <div className={cls} data-block={b.id} style={n ? { "--indent": n } : undefined} onDragOver={onDragOver} onDrop={onDrop}
      tabIndex={text ? -1 : 0} onFocus={(e) => { if (!text && e.target === e.currentTarget && !picked) setPicked({ a: b.id, b: b.id }); }}>
      <div className="dr-gut">
        <button type="button" className="dr-plus" aria-label={t("在下方添加块")} tabIndex={-1} onClick={() => { const nb = { ...D.para("/"), ...(n ? { indent: n } : {}) }; ops.insert(b.id, [nb], nb.id, 1); setMenu({ id: nb.id, q: "", sel: 0 }); }} dangerouslySetInnerHTML={{ __html: ICON.plus }} />
        <button type="button" className="dr-grip" aria-label={t("块操作")} aria-haspopup="menu" tabIndex={-1} draggable
          onClick={grip}
          onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ""); e.dataTransfer.setDragImage(e.currentTarget.closest("[data-block]"), 0, 12); setDrag({ id: b.id }); setHand(false); }}
          onDragEnd={() => setDrag(null)} dangerouslySetInnerHTML={{ __html: ICON.grip }} />
      </div>
      <div className="dr-body">
        {text ? <TextBlock b={b} num={num} api={api} ops={ops} menu={menu?.id === b.id ? menu : null} setMenu={setMenu} setTool={setTool} setPicked={setPicked} folded={folded} fold={fold} />
          : b.type === "divider" ? <hr />
          : b.type === "image" ? <ImageBlock b={b} api={api} ops={ops} />
          : b.type === "video" ? (b.props.media ? <OwnVideo b={b} api={api} /> : <Video url={b.props.url} />)
          : b.type === "bookmark" ? <BookmarkBlock b={b} api={api} ops={ops} />
          : b.type === "table" ? <TableBlock b={b} ops={ops} />
          : D.PROOF.includes(b.type) ? <ProofBlock type={b.type} api={api} />
          : <a className="dr-plink" href={"/garden/p/" + b.props.pageId} tabIndex={-1}><Raw html={PAGE_ICON} /><span>{D.pageOf(d, b.props.pageId)?.title || t("未命名")}</span></a>}
      </div>
      {hand ? <HandMenu b={b} d={d} pageId={pageId} api={api} ops={ops} close={() => setHand(false)} /> : null}
      {menu?.id === b.id ? <SlashMenu menu={menu} setMenu={setMenu} ops={ops} id={b.id} /> : null}
    </div>
  );
}

/* 一块字。DOM 不受 React 管：打字时只把读回来的 run 存进草稿，shown 记着 DOM 现在是哪一份，
   内容从外面换了（不是这个元素打出来的）才整块重写 */
function TextBlock({ b, num, api, ops, menu, setMenu, setTool, setPicked, folded, fold }) {
  const ref = useRef(null), shown = useRef(null), composing = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (shown.current !== b.content) {
      if (shown.current === null || JSON.stringify(readRuns(el)) !== JSON.stringify(b.content)) el.innerHTML = D.runsToHtml(b.content);
      shown.current = b.content;
    }
    markEmpty(el);
  });
  const kind = D.kindOf(b), code = b.type === "codeBlock", ph = PH(kind);

  /* 回车、换行、开头退格、末尾删除：键盘上按的在 keydown 里接；安卓输入法的 keydown 多半是 229，
     接不住，就在 beforeinput 里按 inputType 再接一次（keydown 接住了会 preventDefault，这里不会再来）。
     代码块里回车就是换行 */
  const act = {
    newline: (s, end) => ops.setText(b.id, D.insertText(D.cutRuns(readRuns(ref.current), s, end), s, "\n"), s + 1),
    enter: (s, end) => (code ? act.newline(s, end) : ops.split(b.id, readRuns(ref.current), s, end)),
    back: () => ops.back(b.id, readRuns(ref.current)),
    forward: () => ops.forward(b.id, readRuns(ref.current)),
  };
  const latest = useRef(act);
  latest.current = act;
  useLayoutEffect(() => {
    const el = ref.current;
    const onBefore = (e) => {
      if (e.isComposing || composing.current) return;
      const r = range(el), ty = e.inputType;
      if (!r) return;
      const a = latest.current;
      if (ty === "insertParagraph") { e.preventDefault(); a.enter(r.start, r.end); }
      else if (ty === "insertLineBreak") { e.preventDefault(); a.newline(r.start, r.end); }
      else if (ty === "deleteContentBackward" && r.end === 0) { e.preventDefault(); a.back(); }
      else if (ty === "deleteContentForward" && r.start === r.end && r.end >= D.lengthOf(readRuns(el))) { e.preventDefault(); a.forward(); }
    };
    el.addEventListener("beforeinput", onBefore);
    return () => el.removeEventListener("beforeinput", onBefore);
  }, []);

  const onInput = () => {
    markEmpty(ref.current);
    if (composing.current) return;
    const el = ref.current, runs = readRuns(el), text = D.plain(runs);
    /* 开头的 markdown 记号：# 标题、- 列表、1. 编号、[] 待办、> 引用、``` 代码、--- 分隔线。只在这一下刚打出记号时认
       （原来就是「- 」开头的正文，在后面接着写不会变）；输入法、一次打进几个字也算 */
    if (b.type === "paragraph") {
      const s = D.shortcut(text), r = range(el), was = D.shortcut(D.plain(shown.current || []));
      if (s && r && r.start >= s.cut && !(was && was.cut === s.cut)) {
        ops.turn(b.id, s.type === "heading" ? "h" + s.props.level : s.type, D.dropHead(runs, s.cut), r.start - s.cut);
        if (s.type === "checkListItem" && s.props.checked) ops.set(b.id, { props: { checked: true } });
        setMenu(null);
        return;
      }
      if (D.isRule(text) && text.length === 3) { ops.setText(b.id, [], 0); ops.pick(b.id, "divider"); return; }
    }
    shown.current = runs;
    ops.typed(b.id, runs);
    const slash = code ? null : SLASH.exec(text);
    if (slash && filtered(slash[1].toLowerCase()).length) setMenu({ id: b.id, q: slash[1].toLowerCase(), sel: menu?.q === slash[1].toLowerCase() ? menu.sel : 0 });
    else if (menu) setMenu(null);
  };

  const onKeyDown = (e) => {
    if (composingKey(e) || composing.current) return;
    const el = ref.current, mod = e.metaKey || e.ctrlKey, k = e.key;
    const list = menu ? filtered(menu.q) : [];
    if (list.length) {
      if (k === "ArrowDown" || k === "ArrowUp") { e.preventDefault(); setMenu({ ...menu, sel: (menu.sel + (k === "ArrowDown" ? 1 : -1) + list.length) % list.length }); return; }
      if (k === "Enter" || k === "Tab") { e.preventDefault(); const item = list[menu.sel]; setMenu(null); if (item) ops.pick(b.id, item.k); return; }
      if (k === "Escape") { e.preventDefault(); setMenu(null); return; }
    }
    const r = range(el);
    if (!r) return;
    const { start: s, end } = r;
    /* ⌘A：第一次是这一块的字（浏览器自己选），这一块已经全选了（或者是空的）再按就是整页所有块 */
    if (mod && k.toLowerCase() === "a") {
      const len = D.lengthOf(readRuns(el));
      if (!len || (s === 0 && end === len)) { e.preventDefault(); const all = ops.ends(); if (all) { setPicked(all); el.closest("[data-block]").focus(); } }
      return;
    }
    if (mod && k.toLowerCase() === "d") { e.preventDefault(); ops.duplicate(b.id); return; }
    if (mod && ["b", "i", "e"].includes(k.toLowerCase()) && !code) {
      e.preventDefault();
      if (s === end) return;
      const key = { b: "bold", i: "italic", e: "code" }[k.toLowerCase()];
      ops.setText(b.id, D.styleRange(readRuns(el), s, end, key), s, end);
      return;
    }
    if (mod && e.shiftKey && k.toLowerCase() === "x" && !code) { e.preventDefault(); if (s !== end) ops.setText(b.id, D.styleRange(readRuns(el), s, end, "strike"), s, end); return; }
    if (mod && k.toLowerCase() === "k" && !code) { e.preventDefault(); if (s !== end) link(api, ops, b.id, readRuns(el), s, end); return; }
    if ((mod || e.altKey) && e.shiftKey && (k === "ArrowUp" || k === "ArrowDown")) { e.preventDefault(); ops.move(b.id, k === "ArrowUp" ? -1 : 1); return; }
    /* 代码块：⌘回车跳出来，下面接一块正文；Tab 是两个空格 */
    if (code && k === "Enter" && mod) { e.preventDefault(); const nb = D.para(); ops.insert(b.id, [nb], nb.id); return; }
    if (code && k === "Tab") { e.preventDefault(); ops.setText(b.id, D.insertText(D.cutRuns(readRuns(el), s, end), s, "  "), s + 2); return; }
    if (k === "Tab") { e.preventDefault(); ops.indent(b.id, e.shiftKey ? -1 : 1); return; }
    if (k === "Enter" && !e.shiftKey && !mod) { e.preventDefault(); act.enter(s, end); return; }
    if (k === "Enter" && e.shiftKey) { e.preventDefault(); act.newline(s, end); return; }
    if (k === "Backspace" && end === 0) { e.preventDefault(); act.back(); return; }
    if (k === "Delete" && s === end && end >= D.lengthOf(readRuns(el))) { e.preventDefault(); act.forward(); return; }
    if (k === "ArrowUp" && !e.shiftKey && edgeLine(el, true)) { if (ops.step(b.id, true)) e.preventDefault(); return; }
    if (k === "ArrowDown" && !e.shiftKey && edgeLine(el, false)) { if (ops.step(b.id, false)) e.preventDefault(); return; }
    /* Esc：不再打字，选中整块（再按一下取消选中，再按回桌面） */
    if (k === "Escape") { e.preventDefault(); setTool(null); setPicked({ a: b.id, b: b.id }); el.closest("[data-block]").focus(); }
  };

  /* 粘贴只收字：一行就插在光标处；几行就拆成几块（行首的 markdown 记号照认）；代码块里原样放进去；
     选着字贴一个网址就是加链接；空的一行贴一个网址变成链接卡片；贴图片就放图片 */
  const onPaste = (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length && !code) { e.preventDefault(); ops.images(b.id, files, b.type === "paragraph" && !D.lengthOf(readRuns(ref.current))); return; }
    const raw = e.clipboardData?.getData("text/plain");
    if (raw == null) return;
    e.preventDefault();
    const el = ref.current, r = range(el) || { start: 0, end: 0 }, runs = readRuns(el), clip = raw.replace(/\r\n?/g, "\n");
    if (code) { ops.setText(b.id, D.insertText(D.cutRuns(runs, r.start, r.end), r.start, clip), r.start + clip.length); return; }
    const url = /^https?:\/\/\S+$/.test(clip.trim()) ? D.cleanHref(clip.trim()) : "";
    if (url && r.end > r.start) { ops.setText(b.id, D.styleRange(runs, r.start, r.end, "href", url), r.start, r.end); return; }
    if (url && b.type === "paragraph" && !D.lengthOf(runs)) { ops.bookmark(b.id, url); return; }
    /* 网页上复制的带着结构（段落、标题、列表），照它分块；只有纯文字就按段落重排（PDF 折的行接回去） */
    const html = e.clipboardData.getData("text/html");
    const doc = html ? new DOMParser().parseFromString(html, "text/html").body : null;
    /* 从园地编辑器复制来的几块照原样还原（指着已经不在的页面的子页面链接不要） */
    const own = doc ? D.clipBlocks(doc).filter((x) => x.type !== "pageLink" || D.pageOf(api.draft(), x.props.pageId)) : [];
    const fromHtml = own.length ? own : doc ? D.htmlBlocks(doc) : [];
    ops.paste(b.id, runs, r.start, r.end, fromHtml.length ? fromHtml : D.reflow(clip));
  };

  /* 链接：按着 ⌘（Ctrl）点才打开，平时点进去是改字 */
  const onClick = (e) => {
    const a = e.target.closest("a[href]");
    if (a && (e.metaKey || e.ctrlKey)) { e.preventDefault(); window.open(a.getAttribute("href"), "_blank", "noopener"); }
    else if (a) e.preventDefault();
  };

  const Mark = b.type === "bulletListItem" ? <span className="dr-mark" contentEditable={false}>•</span>
    : b.type === "numberedListItem" ? <span className="dr-mark" contentEditable={false}>{num}.</span>
    : b.type === "checkListItem" ? <button type="button" className={"dr-check-box" + (b.props.checked ? " on" : "")} role="checkbox" aria-checked={b.props.checked} aria-label={t("已完成")}
        onMouseDown={(e) => e.preventDefault()} onClick={() => ops.set(b.id, { props: { checked: !b.props.checked } })} />
    : b.type === "toggle" ? <button type="button" className={"dr-fold-btn" + (folded ? "" : " open")} aria-expanded={!folded} aria-label={folded ? t("展开") : t("收起")}
        onMouseDown={(e) => e.preventDefault()} onClick={() => fold(b.id)} dangerouslySetInnerHTML={{ __html: ICON.tw }} />
    : null;
  return <>
    {Mark}
    <div ref={ref} data-text="" className={"dr-text" + (code ? " dr-code" : "") + (b.type === "checkListItem" && b.props.checked ? " done" : "")}
      contentEditable suppressContentEditableWarning spellCheck={false}
      role="textbox" aria-multiline="true" aria-label={ph || KIND().paragraph} data-ph={ph || undefined}
      onInput={onInput} onKeyDown={onKeyDown} onPaste={onPaste} onClick={onClick}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; onInput(); }}
      onBlur={() => { if (menu) setTimeout(() => setMenu((m) => (m?.id === b.id ? null : m)), 150); }} />
  </>;
}

/* 给选中的字加链接。取消了只把选区放回去，草稿不动（也就不进撤销） */
async function link(api, ops, id, runs, s, end) {
  const was = D.splitRuns(D.splitRuns(runs, s)[1], end - s)[0].find((r) => r.href)?.href || "";
  const url = await api.askLink(was);
  if (url === null) { ops.select(id, s, end); return; }
  ops.setText(id, D.styleRange(runs, s, end, "href", url), end);
}

function SlashMenu({ menu, setMenu, ops, id }) {
  const list = filtered(menu.q), ref = useRef(null), names = KIND();
  useLayoutEffect(() => { ref.current?.querySelector(".on")?.scrollIntoView({ block: "nearest" }); });
  if (!list.length) return null;
  const groups = GROUP();
  return (
    <div className="dr-pop dr-menu" ref={ref} role="listbox" aria-label={t("插入")} onMouseDown={(e) => e.preventDefault()}>
      {list.map((x, i) => <Fragment key={x.k}>
        {i === 0 || groupOf(list[i - 1].k) !== groupOf(x.k) ? <div className="dr-mgroup" role="presentation">{groups[groupOf(x.k)]}</div> : null}
        <button type="button" role="option" aria-selected={i === menu.sel} aria-label={names[x.k]} className={"dr-mrow" + (i === menu.sel ? " on" : "")}
          onMouseEnter={() => setMenu({ ...menu, sel: i })} onClick={() => { setMenu(null); ops.pick(id, x.k); }}><KindRow k={x.k} /></button>
      </Fragment>)}
    </div>
  );
}

/* 块左边的菜单：变成哪一种、缩进、上下挪、复制、删掉；子页面多一个「挪到别的页面下面」，表格多几样加减行列 */
function HandMenu({ b, d, api, ops, close, pageId }) {
  const ref = useRef(null), sub = useRef(null);
  const [moving, setMoving] = useState(false);
  const [turning, setTurning] = useState(false);
  /* 「转换为」的子菜单开在右边，右边放不下开在左边，下面放不下往上挪 */
  useLayoutEffect(() => {
    const el = sub.current;
    if (!el) return;
    el.classList.remove("left");
    if (el.getBoundingClientRect().right > innerWidth - 8) el.classList.add("left");
    const over = el.getBoundingClientRect().bottom - innerHeight + 8;
    el.style.top = over > 0 ? `${-over}px` : "";
  }, [turning]);
  /* 下面放不下就往上开（照 Notion）；上下都放不下就开在下面、把它滚进来 */
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.classList.remove("up");
    if (el.getBoundingClientRect().bottom <= innerHeight) return;
    el.classList.add("up");
    if (el.getBoundingClientRect().top < 0) { el.classList.remove("up"); el.scrollIntoView({ block: "nearest" }); }
  }, [moving]);
  useEffect(() => {
    /* 点别处就收起；点自己这一块的把手由把手自己开关 */
    const off = (e) => {
      const tg = e.target, own = ref.current?.closest("[data-block]");
      if (ref.current?.contains(tg) || (tg.closest?.(".dr-grip") && own?.contains(tg))) return;
      close();
    };
    const esc = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
    document.addEventListener("pointerdown", off, true); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off, true); document.removeEventListener("keydown", esc); };
  }, []);
  const act = (fn) => () => { close(); fn(); };
  /* 一行：图标、名字、右边灰字的快捷键；指到别的行就收起「转换为」的子菜单 */
  const row = (Icon, name, fn, key, cls = "") => <button type="button" role="menuitem" className={"dr-mrow " + cls} onMouseEnter={() => setTurning(false)} onClick={fn}>
    {Icon ? <Icon className="dr-mi" aria-hidden /> : null}<span className="dr-mname">{name}</span>{key ? <kbd className="dr-mkey">{key}</kbd> : null}</button>;
  if (moving) return <MovePicker b={b} d={d} pageId={pageId} ref={ref} pick={(to) => { close(); if (b.type === "pageLink") api.change((x) => D.movePage(x, b.props.pageId, to)); else ops.moveToPage(b.id, to); }} />;
  const tbl = b.type === "table" ? b.props : null, cols = tbl ? tbl.rows[0].length : 0, names = KIND();
  const turnName = t("转换为", { $ctx: "块的菜单：把这一块换成别的种类" });
  return (
    <div className="dr-pop dr-hand" ref={ref} role="menu" aria-label={t("块操作")}>
      {D.isText(b) ? <>
        {/* 指到就展开（照 Notion），手机上没有指，点也行 */}
        <button type="button" role="menuitem" aria-haspopup="menu" aria-expanded={turning} aria-label={turnName} className={"dr-mrow" + (turning ? " on" : "")}
          onMouseEnter={() => setTurning(true)} onClick={() => setTurning(!turning)}>
          <span className="dr-mname">{turnName}</span><span className="dr-mnow">{names[D.kindOf(b)]}</span><ChevronRight className="dr-mi" aria-hidden />
        </button>
        {turning ? <div className="dr-pop dr-sub" ref={sub} role="menu" aria-label={turnName}>
          {TURN.map((k) => <button key={k} type="button" role="menuitemradio" aria-checked={D.kindOf(b) === k} aria-label={names[k]} className="dr-mrow" onClick={act(() => ops.turn(b.id, k))}><KindRow k={k} on={D.kindOf(b) === k} /></button>)}
          <hr className="dr-msep" />
          <button type="button" role="menuitem" aria-label={names.page} className="dr-mrow" onClick={act(() => ops.toPage(b.id))}><KindRow k="page" /></button>
        </div> : null}
        <hr className="dr-msep" />
      </> : null}
      {tbl ? <>
        {row(null, t("添加行"), act(() => ops.table(b.id, (p) => ({ rows: p.rows.length < D.LIMIT.rows ? [...p.rows, Array(cols).fill("")] : p.rows }))))}
        {row(null, t("添加列"), act(() => ops.table(b.id, (p) => ({ rows: cols < D.LIMIT.cols ? p.rows.map((r) => [...r, ""]) : p.rows }))))}
        {row(null, t("删除末行"), act(() => ops.table(b.id, (p) => ({ rows: p.rows.length > 1 ? p.rows.slice(0, -1) : p.rows }))))}
        {row(null, t("删除末列"), act(() => ops.table(b.id, (p) => ({ rows: cols > 1 ? p.rows.map((r) => r.slice(0, -1)) : p.rows }))))}
        <button type="button" role="menuitemcheckbox" aria-checked={!!tbl.head} className="dr-mrow" onMouseEnter={() => setTurning(false)} onClick={act(() => ops.table(b.id, (p) => ({ head: !p.head })))}><span className="dr-mname">{t("首行作为表头")}</span>{tbl.head ? <Check className="dr-mcheck" aria-hidden /> : null}</button>
        <hr className="dr-msep" />
      </> : null}
      {b.type === "pageLink" ? null : row(Copy, t("复制块"), act(() => ops.duplicate(b.id)), KEYS.dup)}
      {row(FolderInput, t("移动到…"), () => setMoving(true))}
      {row(ArrowUp, t("上移"), act(() => ops.move(b.id, -1)), KEYS.up)}
      {row(ArrowDown, t("下移"), act(() => ops.move(b.id, 1)), KEYS.down)}
      {row(IndentIncrease, t("缩进"), act(() => ops.indent(b.id, 1)), KEYS.indent)}
      {D.indentOf(b) ? row(IndentDecrease, t("取消缩进"), act(() => ops.indent(b.id, -1)), KEYS.out) : null}
      {b.type === "bookmark" && api.canLook() ? row(RefreshCw, t("重新获取", { $ctx: "链接卡片的菜单：再去那个网站取一次标题、摘要、预览图" }), act(() => api.fillCard(b.id, b.props.url, true))) : null}
      {b.type === "bookmark" && (b.props.src || b.props.media) ? row(ImageOff, t("移除预览图"), act(() => ops.set(b.id, { props: D.bare(b.props) }))) : null}
      <hr className="dr-msep" />
      {row(Trash2, t("删除"), act(() => ops.remove(b.id)), KEYS.del, "danger")}
    </div>);
}

/* 「移动到…」（照 Notion 的 Move to）：上面一个搜索框，下面按目录次序列出页面、按层级缩进；回车挪到第一个。
   不列这一块现在所在的页；挪的是子页面（或者带着子页面）的，不列那些页面自己和它们下面的（会绕成圈） */
const MovePicker = forwardRef(function MovePicker({ b, d, pageId, pick }, ref) {
  const [q, setQ] = useState("");
  const page = d.pages[pageId].blocks, i = page.findIndex((x) => x.id === b.id);
  const moved = i < 0 ? [b] : page.slice(i, i + 1 + D.childrenOf(page, b.id).length);
  const skip = new Set([pageId]);
  for (const x of moved) if (x.type === "pageLink") { skip.add(x.props.pageId); for (const c of D.descendants(d, x.props.pageId)) skip.add(c); }
  const list = D.order(d).filter((p) => !skip.has(p) && nameOf(d, p).toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <div className="dr-pop dr-hand dr-long dr-pick" ref={ref} role="dialog" aria-label={t("移动到")}>
      <input className="dr-pick-q" autoFocus value={q} placeholder={t("搜索页面", { $ctx: "移动到…：在页面里搜" })} aria-label={t("搜索页面", { $ctx: "移动到…：在页面里搜" })}
        onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && list[0]) { e.preventDefault(); pick(list[0]); } }} />
      <div role="listbox" aria-label={t("移动到")}>
        {list.length ? list.map((p) => <button key={p} type="button" role="option" aria-selected={false} className="dr-mrow" style={{ paddingLeft: 8 + (q ? 0 : (D.pathTo(d, p).length - 1) * 14) }} onClick={() => pick(p)}>
          <FileText className="dr-mi" aria-hidden /><span className="dr-mname">{nameOf(d, p)}</span></button>)
          : <p className="dr-pick-none">{t("没有找到页面", { $ctx: "移动到…：搜不到" })}</p>}
      </div>
    </div>);
});

/* 选中字以后的工具条：粗体、斜体、删除线、代码、链接 */
function Toolbar({ tool, setTool, api, ops, d, pageId }) {
  const b = d.pages[pageId].blocks.find((x) => x.id === tool.id);
  if (!b || !D.isText(b) || b.type === "codeBlock") return null;
  const runs = b.content, { start: s, end } = tool;
  const on = (key) => D.hasStyle(runs, s, end, key);
  const style = (key) => ops.setText(b.id, D.styleRange(runs, s, end, key), s, end);
  const btn = (key, label, cls) => <button type="button" className={cls + (on(key) ? " on" : "")} aria-pressed={on(key)} onClick={() => style(key)}>{label}</button>;
  return (
    <div className="dr-tool" style={{ left: tool.x, top: tool.y }} onMouseDown={(e) => e.preventDefault()} role="toolbar" aria-label={t("样式", { $ctx: "选中字以后浮出来的工具条" })}>
      {btn("bold", "B", "b")}{btn("italic", "I", "i")}{btn("strike", "S", "s")}{btn("code", t("代码", { $ctx: "工具条：行内代码" }), "c")}
      <button type="button" className={on("href") ? "on" : ""} onClick={() => { setTool(null); link(api, ops, b.id, runs, s, end); }}>{t("链接", { $ctx: "工具条：给选中的字加链接" })}</button>
    </div>);
}

/* 手机上键盘上方的一条：插入、缩进、上下挪、收起键盘。贴着可见区域的底边（键盘弹起来时跟着上去） */
function PhoneBar({ id, ops, setMenu }) {
  const [bottom, setBottom] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const fit = () => setBottom(Math.max(0, window.innerHeight - vv.height - vv.offsetTop));
    fit();
    vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit);
    return () => { vv.removeEventListener("resize", fit); vv.removeEventListener("scroll", fit); };
  }, []);
  const tap = (fn) => ({ onPointerDown: (e) => e.preventDefault(), onClick: fn });
  return (
    <div className="dr-phonebar" style={{ bottom }} role="toolbar" aria-label={t("块操作")}>
      <button type="button" aria-label={t("插入")} {...tap(() => ops.slash(id, setMenu))} dangerouslySetInnerHTML={{ __html: ICON.plus }} />
      <button type="button" {...tap(() => ops.indent(id, 1))}>{t("缩进")}</button>
      <button type="button" {...tap(() => ops.indent(id, -1))}>{t("取消缩进", { $ctx: "手机工具条：取消缩进" })}</button>
      <button type="button" aria-label={t("上移")} {...tap(() => ops.move(id, -1))}>↑</button>
      <button type="button" aria-label={t("下移")} {...tap(() => ops.move(id, 1))}>↓</button>
      <button type="button" className="dr-done" {...tap(() => document.activeElement?.blur())}>{t("完成", { $ctx: "手机工具条：收起键盘" })}</button>
    </div>);
}

/* 样式：主题、三种颜色、标题字体、首页封面。几样挑好的，不开放任意 CSS */
function StylePanel({ api, d, close }) {
  const ref = useRef(null), style = d.style || {};
  useEffect(() => {
    const off = (e) => { if (!ref.current?.contains(e.target) && !e.target.closest?.(".dr-tbtn")) close(); };
    const esc = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
    document.addEventListener("pointerdown", off, true); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off, true); document.removeEventListener("keydown", esc); };
  }, []);
  const set = (patch, key) => api.change((x) => ({ ...x, style: { ...(x.style || {}), ...patch } }), key);
  const theme = style.theme || "paper", eff = D.colorsOf(D.cleanStyle(style)), font = style.font || D.THEME[theme].font;
  const color = (k) => (e) => set({ colors: { ...(style.colors || {}), [k]: e.target.value } }, "color:" + k);
  const cover = async () => {
    const [f] = await pickFiles();
    if (!f) return;
    try { const img = await api.shrink(f); set({ cover: { src: img.src, w: img.w, h: img.h } }); } catch (e) { api.toast(e.message, true); }
  };
  return (
    <div className="dr-pop dr-style" ref={ref} role="dialog" aria-label={t("主题")}>
      <div className="dr-themes" role="radiogroup" aria-label={t("主题")}>{D.THEMES.map((th) => <button key={th.id} type="button" role="radio" aria-checked={theme === th.id} title={th.about}
        className={"dr-theme-card" + (theme === th.id ? " on" : "")} data-theme={th.id} onClick={() => set({ theme: th.id, colors: undefined, accent: undefined, font: undefined })}><b>{th.name}</b>
        <span className="dr-theme-thumb" aria-hidden="true" inert dangerouslySetInnerHTML={{ __html: pageHtml(d, d.root, { href: () => "#", img: api.media, lite: true }) }} /></button>)}</div>
      <div className="dr-style-row">
        {[["bg", t("底色")], ["ink", t("字色")], ["accent", t("强调", { $ctx: "强调色" })]].map(([k, name]) => <label key={k} className="dr-color"><input type="color" value={eff[k]} onChange={color(k)} aria-label={name} /><span>{name}</span></label>)}
        {style.colors ? <button type="button" className="dr-btn" onClick={() => set({ colors: undefined })}>{t("使用主题配色")}</button> : null}
      </div>
      <div className="dr-style-row" role="radiogroup" aria-label={t("标题字体")}>{Object.entries(D.FONTS).map(([k, name]) => <button key={k} type="button" role="radio" aria-checked={font === k}
        className={"dr-fontbtn" + (font === k ? " on" : "")} data-font={k} onClick={() => set({ font: k })}>{name}</button>)}</div>
      <div className="dr-style-row"><button type="button" className="dr-btn" onClick={cover}>{style.cover ? t("更换封面") : t("添加封面")}</button>
        {style.cover ? <button type="button" className="dr-btn" onClick={() => set({ cover: undefined })}>{t("移除封面")}</button> : null}</div>
    </div>);
}

/* 一行字，不带样式（页面标题、图片说明、链接卡片的标题、表格的一格）。不用 live.jsx 的 Editable：那个停手 700ms 才存、存的是一条签名；
   这里每一下都进草稿和撤销，目录、面包屑跟着字变。value 从外面变了（撤销）且不在改的时候才换上 */
function Plain({ value, onChange, onEnter, onKey, ph, max = 0, className }) {
  const ref = useRef(null), composing = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el.textContent !== value && (document.activeElement !== el || el._v !== value)) el.textContent = value;
    markEmpty(el);
  }, [value]);
  const input = () => {
    markEmpty(ref.current);
    if (composing.current) return;
    const el = ref.current;
    let v = el.textContent.replace(/\n/g, " ");
    if (max && v.length > max) { v = v.slice(0, max); el.textContent = v; }
    el._v = v; onChange(v);
  };
  return <div ref={ref} className={className} data-ph={ph} contentEditable suppressContentEditableWarning spellCheck={false} role="textbox" aria-label={ph || t("一格", { $ctx: "表格里的一格" })}
    onInput={input}
    onCompositionStart={() => { composing.current = true; }}
    onCompositionEnd={() => { composing.current = false; input(); }}
    onKeyDown={(e) => {
      if (composingKey(e) || composing.current) return;
      if (e.key === "Enter") { e.preventDefault(); onEnter?.(); }
      else if (e.key === "Escape") { e.preventDefault(); ref.current.blur(); }
      else onKey?.(e);
    }}
    onPaste={(e) => { e.preventDefault(); document.execCommand("insertText", false, (e.clipboardData.getData("text/plain") || "").replace(/\s*\n\s*/g, " ")); }} />;
}

function ImageBlock({ b, api, ops }) {
  const src = b.props.src || api.media(b.props.media);
  return (
    <figure className="dr-img">
      {src ? <img src={src} width={b.props.w || undefined} height={b.props.h || undefined} alt={b.props.caption || ""} draggable={false} /> : <div className="dr-miss">{t("缺图")}</div>}
      <Plain className="dr-cap" value={b.props.caption || ""} ph={t("说明", { $ctx: "图片下面的说明" })} max={D.LIMIT.caption}
        onChange={(v) => ops.set(b.id, { props: { ...b.props, caption: v } }, "c:" + b.id)} onEnter={() => ops.insert(b.id, [D.para()])} />
    </figure>);
}

/* 视频：认得的几家放它们的播放器（关在 sandbox 里），视频文件点了播放才去取，别的给一个链接 */
function Video({ url }) {
  const v = D.videoEmbed(url);
  if (!v) return <a className="dr-vlink" href={url} target="_blank" rel="noopener noreferrer nofollow">{url}</a>;
  if (v.kind === "file") return <video className="dr-video" src={v.src} controls preload="none" playsInline />;
  return <div className="dr-video"><iframe src={v.src} title={t("视频", { $ctx: "块的种类" })} loading="lazy" allow="fullscreen; picture-in-picture; encrypted-media" allowFullScreen referrerPolicy="strict-origin-when-cross-origin"
    sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox" /></div>;
}

/* 自己传的视频：本机那份（草稿区里的 Blob）先画，没有就按指纹从服务器取 */
function OwnVideo({ b, api }) {
  useEffect(() => { api.want(b.props.media); }, [b.props.media]);
  const src = api.media(b.props.media);
  return src ? <video className="dr-video" src={src} controls preload="metadata" playsInline /> : <div className="dr-miss">{t("视频", { $ctx: "块的种类" })}</div>;
}

/* 链接卡片：网址、标题、摘要（都改得了）、预览图。标题、摘要、图由页面所在的服务器替你去那边取，那边看不到是谁（不是这里的居民就不取） */
function BookmarkBlock({ b, api, ops }) {
  let host = b.props.url;
  try { const u = new URL(b.props.url); host = u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : ""); } catch (e) { /* 城里的地址 */ }
  const src = b.props.src || api.media(b.props.media);
  /* 认得的平台（Instagram、X、小红书……）：和访客看到的一样，前面是它的图标，没写标题时显示账号，底下一行是平台名和账号 */
  const br = brandOf(b.props.url);
  const foot = br ? [br.name, b.props.title && br.handle ? br.handle : ""].filter(Boolean).join(" · ") : b.props.site && b.props.site !== b.props.title ? b.props.site + " · " + host : host;
  return (
    <div className={"dr-bookmark" + (br ? " dr-brand" : "") + (api.looking(b.id) ? " busy" : "")}>
      {br ? <Raw html={brandIcon(br)} /> : null}
      <div className="dr-bm-text">
        <Plain className="dr-bm-title" value={b.props.title || ""} ph={br ? br.handle || br.name : host} max={D.LIMIT.title}
          onChange={(v) => ops.set(b.id, { props: { ...b.props, title: v } }, "bm:" + b.id)} onEnter={() => ops.insert(b.id, [D.para()])} />
        {b.props.desc ? <Plain className="dr-bm-desc" value={b.props.desc} ph="" max={D.LIMIT.desc}
          onChange={(v) => ops.set(b.id, { props: { ...b.props, desc: v } }, "bd:" + b.id)} onEnter={() => ops.insert(b.id, [D.para()])} /> : null}
        <span className="dr-bm-host">{foot}</span>
      </div>
      {src ? <span className="dr-bm-pic"><img src={src} width={b.props.w || undefined} height={b.props.h || undefined} alt="" draggable={false} /></span> : null}
    </div>);
}

/* 表格：一格一格直接改；加减行列、表头在块的菜单里 */
function TableBlock({ b, ops }) {
  const { rows, head } = b.props;
  const cell = (i, j) => (v) => ops.table(b.id, (p) => ({ rows: p.rows.map((r, x) => (x === i ? r.map((c, y) => (y === j ? v.slice(0, D.LIMIT.cell) : c)) : r)) }), "cell:" + b.id + ":" + i + ":" + j);
  return (
    <div className="dr-table"><table><tbody>{rows.map((r, i) => <tr key={i}>{r.map((c, j) => {
      const C = head && i === 0 ? "th" : "td";
      return <C key={j}><Plain className="dr-cell" value={c} ph="" onChange={cell(i, j)} onEnter={() => {}} /></C>;
    })}</tr>)}</tbody></table></div>);
}

/* 证明块在编辑器里：和访客看到的一样画出来（用我手上全部的记录），上面一行写明会给谁看 */
function ProofBlock({ type, api }) {
  const html = proofHtml(type, api.proofPreview()), hint = t("发布后，有链接的人都能看", { $key: true });
  return (
    <div className="dr-proofblock" onClick={(e) => { if (e.target.closest("a")) e.preventDefault(); }}>
      <div className="dr-proofhead"><b>{KIND()[type]}</b><span className="dr-proofeye" role="img" aria-label={hint} title={hint} dangerouslySetInnerHTML={{ __html: ICON.eye }} /></div>
      {html ? <div dangerouslySetInnerHTML={{ __html: html }} /> : <p className="dr-proofnone">{PROOF_NONE()[type]}</p>}
    </div>);
}

/* 目录：从根往下，子页面按正文里的次序。拖一页：放在一页中间是挪进它下面，放在上下边上是和它并排。
   手机上拖不动、键盘也拖不了，所以每一页还有一个「···」：上移、下移、挪到别的页面下面（照上游 person-os 的目录） */
function Tree({ api, d, pageId, want, jump }) {
  const up = useMemo(() => D.parents(d), [d]);
  const path = new Set(D.pathTo(d, pageId));
  const [open, setOpen] = useState(api.pref.open || {});
  const [drag, setDrag] = useState(null);   // { id, over, where }
  const [menu, setMenu] = useState(null);   // 开着「···」的那一页
  const toggle = (id, v) => { const next = { ...open, [id]: v }; setOpen(next); api.setPref("open", next); };
  const add = (id) => {
    const [x, nid] = D.addPage(api.draft(), id);
    api.change(() => x);
    toggle(id, true);
    want.current = { title: nid };
    api.go("garden/p/" + nid);
  };
  /* 正文里的标题：不能拖、没有「···」，点了跳到那一块；下面挂着它后面的子页面 */
  const item = (pid, depth) => (n) => n.page ? row(n.page, depth) : (
    <li key={n.head.id}>
      <div className={"dr-row dr-hrow dr-hrow" + n.level} style={{ "--depth": depth }}>
        <span className="dr-tw" aria-hidden="true" />
        <a href={"/" + (pid === d.root ? api.editorHome() : "garden/p/" + pid)} draggable={false} onClick={(e) => { e.preventDefault(); jump(pid, n.head.id); }}>{D.plain(n.head.content)}</a>
      </div>
      {n.kids.length ? <ul>{n.kids.map(item(pid, depth + 1))}</ul> : null}
    </li>);
  /* 一页那一行：首页那一行就是目录的顶（返回按钮旁边、网站名只写这一次），下面直接是它的子页面和标题 */
  const head = (id, depth, kids, shown) => {
    const over = drag?.over === id ? " drop-" + drag.where : "", home = id === d.root;
    return (
        <div className={"dr-row" + (home ? " dr-rootrow" : "") + (id === pageId ? " on" : "") + over + (drag?.id === id ? " dragging" : "")} style={{ "--depth": depth }}
          draggable={id !== d.root}
          onDragStart={(e) => { e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", ""); setDrag({ id }); }}
          onDragEnd={() => setDrag(null)}
          onDragOver={(e) => {
            if (!drag || drag.id === id) return;
            e.preventDefault();
            const r = e.currentTarget.getBoundingClientRect(), y = (e.clientY - r.top) / r.height;
            const where = id === d.root ? "in" : y < 0.28 ? "before" : y > 0.72 ? "after" : "in";
            if (drag.over !== id || drag.where !== where) setDrag({ ...drag, over: id, where });
          }}
          onDrop={(e) => { if (!drag?.over) return; e.preventDefault(); const { id: moved, over: target, where } = drag; setDrag(null); api.change((x) => D.movePageAt(x, moved, target, where)); if (where === "in") toggle(target, true); }}>
          {home ? null : <button type="button" className={"dr-tw" + (shown ? " open" : "")} aria-label={shown ? t("收起") : t("展开")} disabled={!kids.length} onClick={() => toggle(id, !shown)} dangerouslySetInnerHTML={{ __html: kids.length ? ICON.tw : "" }} />}
          <a href={"/" + (id === d.root ? api.editorHome() : "garden/p/" + id)} aria-current={id === pageId ? "page" : undefined} draggable={false}>{nameOf(d, id)}</a>
          {id !== d.root ? <button type="button" className="dr-add dr-pmore" aria-label={t("移动此页")} aria-haspopup="menu" aria-expanded={menu === id} onClick={() => setMenu(menu === id ? null : id)} dangerouslySetInnerHTML={{ __html: ICON.more }} /> : null}
          <button type="button" className="dr-add" aria-label={t("添加子页面")} onClick={() => add(id)} dangerouslySetInnerHTML={{ __html: ICON.plus }} />
          {menu === id ? <PageMenu d={d} id={id} up={up} api={api} pageId={pageId} close={() => setMenu(null)} opened={(to) => toggle(to, true)} /> : null}
        </div>);
  };
  const row = (id, depth) => {
    const kids = D.outline(d, id, up), shown = open[id] ?? path.has(id);
    return <li key={id}>{head(id, depth, kids, shown)}{shown && kids.length ? <ul>{kids.map(item(id, depth + 1))}</ul> : null}</li>;
  };
  return <>
    <div className="dr-side-top">
      <button type="button" className="home dr-home" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} />
      {head(d.root, 0, [], true)}
    </div>
    <ul className="dr-tree">{D.outline(d, d.root, up).map(item(d.root, 0))}</ul>
  </>;
}

/* 目录里一页的「···」：和兄弟页换位置，或者挪到别的页面下面（接在那页正文末尾）。改的都是父页正文里那一块子页面链接 */
function PageMenu({ d, id, up, api, pageId, close, opened }) {
  const ref = useRef(null);
  const [moving, setMoving] = useState(false);
  useEffect(() => {
    /* 点别处就收起；点这一行自己的「···」由它自己开关 */
    const off = (e) => {
      const tg = e.target;
      if (ref.current?.contains(tg) || (tg.closest?.(".dr-pmore") && ref.current?.parentElement?.contains(tg))) return;
      close();
    };
    const esc = (e) => { if (e.key === "Escape") { e.preventDefault(); close(); } };
    document.addEventListener("pointerdown", off, true); document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("pointerdown", off, true); document.removeEventListener("keydown", esc); };
  }, []);
  const from = up.get(id), sibs = from ? D.childIds(d.pages[from]).filter((c) => D.pageOf(d, c) && up.get(c) === from) : [], i = sibs.indexOf(id);
  const go = (fn, to) => () => { close(); api.change(fn); if (to) opened(to); };
  /* 删除：和正文里删子页面那一块一样，拿掉父页里的链接，下面的页面跟着没了（prune）；有内容先问。正开着的那页没了就回父页 */
  const remove = async () => {
    close();
    const x = api.draft(), sub = D.pageOf(x, id), below = D.descendants(x, id).size;
    if (!sub || !from) return;
    if ((below || sub.blocks.some((b) => !D.isText(b) || D.lengthOf(b.content))) && !(await api.askDrop(sub.title, below))) return;
    const gone = pageId === id || D.descendants(x, id).has(pageId);
    api.change((y) => D.withBlocks(y, from, (bs) => bs.filter((b) => !(b.type === "pageLink" && b.props.pageId === id))));
    if (gone) api.go(from === x.root ? api.editorHome() : "garden/p/" + from);
  };
  if (moving) {
    const skip = new Set([id, ...D.descendants(d, id)]);
    return (
      <div className="dr-pop dr-rowmenu" ref={ref} role="menu" aria-label={t("移动到")}>
        {D.order(d).filter((p) => !skip.has(p) && p !== from).map((p) => <button key={p} type="button" role="menuitem"
          onClick={go((x) => D.movePage(x, id, p), p)}>{nameOf(d, p)}</button>)}
      </div>);
  }
  return (
    <div className="dr-pop dr-rowmenu" ref={ref} role="menu" aria-label={t("移动此页")}>
      <button type="button" role="menuitem" disabled={i <= 0} onClick={go((x) => D.movePageAt(x, id, sibs[i - 1], "before"))}>{t("上移")}</button>
      <button type="button" role="menuitem" disabled={i < 0 || i >= sibs.length - 1} onClick={go((x) => D.movePageAt(x, id, sibs[i + 1], "after"))}>{t("下移")}</button>
      <button type="button" role="menuitem" onClick={() => setMoving(true)}>{t("移动到…")}</button>
      <button type="button" role="menuitem" className="danger" onClick={remove}>{t("删除")}</button>
    </div>);
}

/* 别处有新草稿、这边也改过：不自动盖，由人挑。用那份，这边的留在撤销里；用这边的，那一份就被盖过去 */
function ConflictBar({ api }) {
  return (
    <div className="dr-pub" role="status">
      <span className="dr-chip">{t("其他设备上有更新的草稿", { $note: "同一个人在另一台设备上存过更新的草稿，这边的没盖过去" })}</span>
      <button type="button" className="dr-btn primary" onClick={api.keepTheirs}>{t("使用该草稿", { $ctx: "按钮：换成另一台设备上的草稿" })}</button>
      <button type="button" className="dr-btn" onClick={api.keepMine}>{t("使用本机草稿", { $ctx: "按钮：用这台设备上的草稿，盖过另一台的" })}</button>
    </div>);
}

/* 顶栏一粒状态标（forms.ts 的 chipOf）：离线 > 草稿同步（保存中、保存失败，点了再存一次）> 发布的状态 > 已发布，别的几样放在悬停的提示里。
   data-publish、data-sync 是发布、同步各自的状态（测试照它等，不看显示的是哪一样）。
   旁边是补发的动作：「上传未完成 · 重新上传」只补没确认的，不重签；别处发过新版时「使用该版本」（这边的改动留在撤销里），点「发布」就是用这边的盖过去 */
const LABEL = () => ({
  offline: t("离线"), saving: t("保存中", { $ctx: "小标记：草稿正在存到服务器上" }), saved: t("已保存", { $ctx: "小标记：草稿已经存到服务器上，别的设备打开是这一份" }),
  failed: t("保存失败", { $ctx: "小标记：草稿没存到服务器上，点了再试" }), busy: t("发布中"), unfinished: t("上传未完成"), draft: t("未发布"), off: t("仅自己可见"),
  theirs: t("别的设备发了新版"), changed: t("有改动未发布"), unsent: t("发布失败"), published: t("已发布", { $ctx: "小标记：发布的就是现在这样" }),
});
function Chip({ api, publish, act, form }) {
  const sync = api.syncOn() && form === "garden" ? api.syncState() : { state: "", why: "" };
  const on = sync.state === "conflict" ? "" : sync.state, key = chipOf({ online: api.online(), sync: on, publish }), label = LABEL();
  const tip = [...new Set([on && label[on], label[publish || "published"], sync.why])].filter((x) => x && x !== label[key]).join(" · ") || undefined;
  /* 「重新公开」：这一份发布过、现在对外展示的不是它（或者仅自己可见了），把它最近发布的那一版再签一版 */
  const s = api.preparedShown(), reshow = publish !== "draft" && publish !== "busy" && s.kind !== form && (form === "garden" ? !!api.gardenPub() : !!api.lastUpload());
  const attrs = { "data-publish": publish || "published", "data-sync": on, title: tip };
  return (
    <span className="dr-pubtop" role="status">
      {key === "failed" ? <button type="button" className="dr-chip dr-sync bad" {...attrs} onClick={api.syncNow}>{label.failed}</button>
        : <span className={"dr-chip" + (key === "offline" ? " dr-offline" : key === "saving" ? " dr-sync" : "")} {...attrs}>{label[key]}</span>}
      {act ? <button type="button" className="dr-tbtn" onClick={act[1]}>{act[0]}</button> : null}
      {reshow ? <button type="button" className="dr-tbtn" onClick={() => api.showForm(form)}>{t("重新公开")}</button> : null}
    </span>);
}
/* 编辑器那份的发布状态：和它最近发布的那一版（pub）比。仅自己可见的（整个园地撤下了）两份都标「仅自己可见」 */
function EditorStatus({ api, d, pub }) {
  const busy = api.busy();
  const same = useMemo(() => (d.rev === d.pubRev || D.sameAs(d, pub)) && !api.cardChanged(), [d, pub]);
  const unsent = pub && !api.sentHere().has(pub.id);
  const theirs = pub && pub.id !== d.based;
  /* 发布器还有没发完的包（断网、服务器停了，刷新以后也在）：「上传未完成 · 重新上传」，只补没确认的，不重签 */
  const unfinished = !busy && api.unfinished();
  const state = busy ? "busy" : unfinished && same ? "unfinished" : api.shown().off ? "off" : !pub ? "draft" : theirs ? "theirs" : !same ? "changed" : unsent ? "unsent" : "";
  const act = state === "unfinished" ? [t("重新上传", { $ctx: "按钮：发布没传完，照没传完的接着传" }), api.resume]
    : state === "unsent" ? [t("重新发布"), api.send]
    : state === "theirs" ? [t("使用该版本"), api.takeTheirs] : null;
  /* pol: a version written here and not yet kept by the city says so on itself (v02/unsent.tsx) */
  return <><Chip api={api} publish={state} act={act} form="garden" /><Unsent pending={!!pub?.pending} /></>;
}

/* 两份之间切换（ADR 0013 补充）：只换正在改的是哪一份，不发布；对外展示的那一份标「公开中」 */
function Forms({ api, at }) {
  const shown = api.preparedShown().kind;
  const seg = (form, label, to) => (
    <button type="button" className={"dr-tbtn dr-seg" + (at === form ? " on" : "")} aria-pressed={at === form} onClick={() => { if (at !== form) api.go(to); }}>
      {label}{shown === form ? <small className="dr-shown">{t("公开中")}</small> : null}
    </button>);
  return (
    <span className="dr-segs" role="group" aria-label={t("切换做法")} data-garden-guide="forms">
      {seg("garden", t("自己排版", { $ctx: "切换：用编辑器一块块排的那一份园地" }), api.editorHome())}{seg("static", t("上传网页"), "garden/upload")}
    </span>);
}
/* 换到不在对外展示的那一份时，一行小字说明发布了才换掉公开的那一页；关掉就记在这台设备上（草稿区），不签名 */
function FormHint({ api, form }) {
  const [seen, setSeen] = useState(!!api.pref.formHint);
  const s = api.shown();
  if (seen || !s.kind || s.kind === form) return null;
  return (
    <p className="dr-card-hint dr-form-hint" role="note">{t("发布后才会替换现在公开的页面")} <button type="button" className="link" onClick={() => { api.setPref("formHint", true); setSeen(true); }}>{t("关闭")}</button></p>);
}

/* 选制作工具：按钮点开一列，和插入、块操作同一种弹出框（.dr-pop），不用浏览器自带的下拉框。上下键换、回车选、Esc 和点别处收起 */
function ToolPick({ value, names, pick }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const shut = () => { setOpen(false); ref.current?.querySelector("button")?.focus(); };
  useEffect(() => {
    if (!open) return;
    ref.current?.querySelector('[aria-selected="true"]')?.focus();
    const off = (e) => { if (!ref.current?.contains(e.target)) setOpen(false); };
    document.addEventListener("pointerdown", off, true);
    return () => document.removeEventListener("pointerdown", off, true);
  }, [open]);
  const keys = (e) => {
    const items = [...ref.current.querySelectorAll('[role="option"]')], i = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); items[(i + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus(); }
    else if (e.key === "Escape" || e.key === "Tab") { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); } shut(); }
  };
  return (
    <div className="dr-toolpick" ref={ref} data-garden-guide="ai-tool" onKeyDown={open ? keys : undefined}>
      <button type="button" className="dr-tbtn" aria-haspopup="listbox" aria-expanded={open} aria-label={t("制作工具：{tool}", { tool: names[value] })} onClick={() => setOpen(!open)}>{names[value]}<ChevronDown aria-hidden size={14} /></button>
      {open ? <div className="dr-pop" role="listbox" aria-label={t("制作工具")}>
        {PROMPT_TOOLS.map((key) => <button key={key} type="button" role="option" aria-selected={key === value} className={key === value ? "on" : ""} onClick={() => { pick(key); shut(); }}>{names[key]}</button>)}
      </div> : null}
    </div>);
}

/* 上传网页那一份：最近上传的那一版（对外展示着的照服务器给的地址看，不然按指纹取回文件在框里看）、重新上传；没上传过的显示上传工作区。
   在园地里改不了，要改就再上传一版 */
function Upload({ api, tick }) {
  const last = useMemo(() => api.lastUpload(), [tick]);
  const uploads = useMemo(() => api.uploadVersions().map(v => ({ id: v.id, at: v.at, files: v.body.files })), [tick]);
  const prepared = api.prepared();
  const editions = useMemo(() => [prepared, ...(prepared?.history || [])].filter(Boolean).map((e, i) => ({ id: "prepared:" + (e.revision || i), html: e.html, label: i === 0 ? t("最新准备稿") : t("较早准备稿 {n}", { n: i }) })), [prepared]);
  const initial = api.preparedReady() && api.preparedPublic() ? editions[0] : null;
  const choices = [...uploads, ...editions];
  const [version, setVersion] = useState("");
  const saved = choices.find(v => v.id === version) || initial || uploads[0] || editions[0];
  const s = api.preparedShown(), live = !!saved && saved.id === last?.id && s.kind === "static" && api.sentHere().has(last.id) && !api.preparedPublic();
  const savedDocument = useMemo(() => saved?.html ? previewDocument(saved.html) : "", [saved?.html]);
  const box = useRef(null);
  const [selected, setSelected] = useState(false), [copied, setCopied] = useState(false);
  const showSavedFrame = !!saved && (selected !== "published" || saved.id !== last?.id);
  useEffect(() => { setVersion(""); }, [last?.id]);
  const [tool, setTool] = useState(() => promptTool(api.pref.promptTool));
  const [expanded, setExpanded] = useState(false);
  useEffect(() => { if (!copied) return; const timer = setTimeout(() => setCopied(false), 2500); return () => clearTimeout(timer); }, [copied]);
  useEffect(() => api.mountUpload(box.current, setSelected, last), []);
  const prompt = uploadPrompt(), launch = promptLaunch(tool, prompt);
  const tools = { codex: "Codex", "claude-desktop": "Claude Code · Desktop", "claude-terminal": "Claude Code · Terminal", "claude-web": "Claude · Web", chatgpt: "ChatGPT", gemini: "Gemini", other: t("其他工具") };
  const copy = async () => {
    try { await navigator.clipboard.writeText(prompt); setCopied(true); return true; }
    catch { api.toast(t("复制失败"), true); return false; }
  };
  const open = (event) => {
    if (!launch.copy) return;
    event.preventDefault();
    // Reserve a tab during the user gesture; navigate only after the full copy succeeds.
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    copy().then((ok) => { if (ok && tab) tab.location.replace(launch.url); else tab?.close(); });
  };
  const unsent = !!last && s.kind === "static" && !api.sentHere().has(last.id);
  const state = selected === true ? "draft" : initial ? "" : s.off ? "off" : !last ? "draft" : unsent ? "unsent" : "";
  const src = "/@" + (api.handle() || api.short) + "/";
  return (
    <div className={"frame dr-frame dr-plot dr-upload" + (selected || saved ? " dr-upload-full" : "") + (saved && (selected === true || (selected === "published" && saved.id !== last?.id)) ? " dr-upload-compare" : "")}>
      <div className="dr-main">
        <header className="dr-top">
          <button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} />
          <span className="dr-crumbs" />
          <Chip api={api} publish={state} act={state === "unsent" ? [t("重新发布"), api.send] : null} form="static" />
          <span className="dr-break" />
          <Forms api={api} at="static" />
          <button type="button" className="dr-tbtn" data-reupload hidden={!selected && !saved}>{t("重新上传")}</button>
          {api.shown().kind && !api.shown().off ? <button type="button" className="dr-btn" onClick={() => api.share()}>{t("分享")}</button> : null}
          <button type="button" className="dr-btn primary" data-upload-publish data-garden-guide="publish" disabled>{t("发布")}</button>
          <button type="button" className="dr-tbtn dr-more" aria-label={t("更多")} onClick={() => api.more(null, "static")} dangerouslySetInnerHTML={{ __html: ICON.more }} />
        </header>
        {!selected && !saved ? <FormHint api={api} form="static" /> : null}
        <main className="dr-page dr-upload-workspace">
          {!api.preparedReady() && api.preparedError() ? <p role="status">{t("操作未完成")} <button type="button" className="dr-btn" onClick={() => void api.loadPrepared()}>{t("重试")}</button></p> : null}
          <section className="dr-upload-help" hidden={!!selected || !!saved}>
            <h2>{t("让 AI 和你一起做个人网站")}</h2>
            <p>{t("复制或打开提示词，向 AI 提供资料，完成后返回这里上传")}</p>
            {/* 一行：选工具、复制、复制并打开；怎么用由第一次的引导讲（GardenGuide），这里不另写说明 */}
            <div className="dr-upload-actions" data-garden-guide="ai-prompt">
              <ToolPick value={tool} names={tools} pick={async (key) => { const next = promptTool(key); try { await api.setPref("promptTool", next); setTool(next); } catch (e) { api.toast(e.message, true); } }} />
              <button type="button" className="dr-tbtn dr-copy-prompt" data-prompt aria-label={copied ? t("已复制") : t("复制提示词")} title={copied ? t("已复制") : t("复制提示词")} onClick={copy}>{copied ? <Check aria-hidden /> : <Copy aria-hidden />}<span aria-hidden>{copied ? t("已复制") : t("复制提示词")}</span></button>
              {launch.url ? <a className="dr-btn primary" data-prompt-open href={launch.url} target="_blank" rel="noopener noreferrer" onClick={open}>{launch.copy ? t("复制并打开") : t("打开工具")}</a> : null}
            </div>
            <div className="dr-upload-promptbox">
              <p id="upload-prompt" className={"dr-upload-prompt" + (expanded ? "" : " dr-prompt-compact")}>{prompt}</p>
              <button type="button" className="link" aria-expanded={expanded} aria-controls="upload-prompt" onClick={() => setExpanded(!expanded)}>{expanded ? t("收起提示词") : t("展开提示词")}</button>
            </div>
            <span className="dr-copy-status" role="status">{copied ? t("已复制") : ""}</span>
          </section>
          <div className="dr-upload-selection" hidden={!selected && !!saved}>{selected ? <h2 className="dr-upload-caption">{selected === "published" ? LABEL().published : t("未发布")} · {t("HTML 网页")}</h2> : null}<div ref={box} /></div>
          {saved ? <section className={"dr-upload-saved" + (showSavedFrame ? "" : " dr-upload-summary")}><header className="dr-upload-history"><h2>{t("HTML 网页")}</h2><label>{t("历史版本")}<select aria-label={t("已发布的历史版本")} value={saved.id} onChange={e => setVersion(e.target.value)}>{uploads.map(v => <option key={v.id} value={v.id}>{fmt.dateTime(v.at, { year: "numeric", month: "numeric", day: "numeric", ...clockOpts(), second: "2-digit" })}</option>)}{editions.length ? <optgroup label={t("运营准备版本")}>{editions.map(e => <option key={e.id} value={e.id}>{e.label}</option>)}</optgroup> : null}</select></label><button type="button" className="dr-btn" onClick={api.historyPrepared}>{t("历史版本")}</button>{editions.length ? <a className="dr-btn" href="/garden/prepared">{t("版本与发布方式")}</a> : null}</header>{showSavedFrame ? live ? <iframe className="dr-plot-frame" src={src} title={src} sandbox={PLOT_SANDBOX} referrerPolicy="no-referrer" /> : saved.html ? <iframe className="dr-plot-frame" srcDoc={savedDocument} title={t("预览")} sandbox="" referrerPolicy="no-referrer" /> : <StaticPreview key={saved.id} api={api} files={saved.files} title={src} /> : null}</section> : null}
        </main>
      </div>
    </div>);
}
/* 一版上传网页，不是服务器照路径给的那一版：按指纹取回文件，排成和上传时一样的预览（index.js 的 staticPreview），关在不透明的框里 */
function StaticPreview({ api, files, title }) {
  const [shown, setShown] = useState({ document: "", err: "" });
  useEffect(() => {
    let alive = true, got = null;
    api.staticPreview(files).then((p) => { if (alive) { got = p; setShown({ document: p.document, err: "" }); } else p.close(); }, (e) => { if (alive) setShown({ document: "", err: e.message }); });
    return () => { alive = false; got?.close(); };
  }, [files]);
  if (!shown.document) return <p className="dr-none">{shown.err || t("打开中…")}</p>;
  return <iframe className="dr-plot-frame" srcDoc={shown.document} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" />;
}

/* ====================================================================================
   看一片园地：和访客页、阅读副本同一套画法（lib/garden-html.js）。园地里的链接在城里换页，活动、频道的链接打开城里的应用
   ==================================================================================== */
/* /@<短名>：先问名册归谁（api.resolve；账号不用问）。人就看他名下的网站，地址还是 /@<短名>；城就进这座城 */
function Named({ api, name, rest, tick }) {
  const [who, setWho] = useState(() => api.known(name));
  useEffect(() => {
    let alive = true;
    api.resolve(name).then((w) => { if (alive) setWho(w); });
    return () => { alive = false; };
  }, [name]);
  useEffect(() => { if (who?.kind === "city") api.visit(who.id); }, [who]);
  if (who?.kind === "person") return <Person key={who.id} api={api} owner={who.id} name={name} rest={rest} tick={tick} />;
  return (
    <div className="frame dr-read-frame">
      <div className="dr-read">
        <header className="dr-rhead"><button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /><span className="dr-site" /></header>
        <p className="dr-none">{!who || who.kind === "city" ? t("打开中…") : who.kind === "offline" ? t("无法连接") : t("没有这个园地")}</p>
      </div>
    </div>);
}

/* 一个人名下：第一段是他的一个代码网站（地块）就套框看，不然是他园地的一页。
   播客的地块去节目页（服务器给的访客页，套不进框）：换整页过去 */
function Person({ api, owner, name, rest, tick }) {
  useEffect(() => { api.load(owner); }, [owner]);
  const { plots, hidden } = useMemo(() => api.gardenOf(owner), [tick, owner]);
  const pod = rest[0] && plots.get(rest[0]) === "podcast" ? "/@" + name + "/" + rest[0] + "/" : plots.get("") === "podcast" ? "/@" + name + "/" : "";
  useEffect(() => { if (pod) location.assign(pod); }, [pod]);
  if (pod) return null;
  /* 我自己的、仅自己可见了的上传网页：服务器不再照路径给，按指纹取回来看，标明仅自己可见 */
  if (!rest[0] && hidden?.body.kind === "static") return <PlotFrame api={api} owner={owner} files={hidden.body.files} title={"/@" + name} mine />;
  if (rest[0] && plots.get(rest[0]) === "static") return <PlotFrame api={api} owner={owner} src={"/@" + name + "/" + rest[0] + "/" + rest.slice(1).join("/")} title={"/@" + name + "/" + rest[0]} />;
  /* pol 的主机把上传网页放在 /.well-known/pol-garden/site/<名字>/ 下（packages/garden host.ts），每个回应都带 sandbox */
  if (plots.get("") === "static") return <PlotFrame api={api} owner={owner} src={"/.well-known/pol-garden/site/" + encodeURIComponent(name) + "/" + rest.map(encodeURIComponent).join("/")} title={"/@" + name} mine={owner.slice(0, 16) === api.short} />;
  return <Reader api={api} gardenKey={owner} pageId={rest[0] || ""} tick={tick} base={"/@" + name} />;
}

/* 第一次打开园地：用编辑器排块，还是上传网页（#295）。只是挑去哪一份，不签名；顶上和别的应用一样有回桌面的「‹」 */
function Choose({ api }) {
  return (
    <div className="frame dr-read-frame">
      <div className="dr-read">
        <header className="dr-rhead"><button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /><span className="dr-site" /></header>
        <div className="dr-choose"><div className="dr-choose-actions" data-garden-guide="choice">
          <div className="dr-choose-opt">
            <button type="button" className="btn primary" onClick={() => api.go(api.editorHome())}>{t("自己排版", { $ctx: "按钮：第一次打开园地，选用编辑器一块块排自己的页面" })}</button>
            <p className="meta">{t("像写文档一样，点字就改", { $ctx: "说明：自己排版那一项下面的小字" })}</p>
          </div>
          <div className="dr-choose-opt">
            <button type="button" className="btn" onClick={() => api.go("garden/upload")}>{t("上传网页", { $ctx: "按钮：第一次打开园地，选上传自己做好的网页（一个文件夹）" })}</button>
            <p className="meta">{t("把做好的网页传上来", { $ctx: "说明：上传网页那一项下面的小字" })}</p>
          </div>
        </div></div>
      </div>
    </div>);
}

/* 个人网站返回应用首页。 */
function Back() {
  return <a className="dr-rhome" href="/" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} />;
}

/* 代码网站：套在框里看。服务器给的每个回应都带 sandbox（server/sites.py），框也再关一层：碰不到这个页面、存储和钥匙。
   files：我自己仅自己可见了的那一版，按指纹取回来看（StaticPreview），顶上标明仅自己可见 */
const PLOT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";
function PlotFrame({ api, owner, src = "", title, mine = false, files = null }) {
  const { profile } = api.gardenOf(owner);
  const label = profile?.name || t("园地", { $ctx: "应用名：园地，一个人的网站" });
  return (
    <div className="frame dr-read-frame dr-plot">
      <header className="dr-rhead">
        {mine ? <button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")} dangerouslySetInnerHTML={{ __html: CHEVRON }} /> : <Back />}
        <span className="dr-site" dir="auto">{label}</span>
        {mine ? <><a className="dr-mine" href="/garden/write">{t("编辑", { $ctx: "链接：改自己的园地" })}</a><button type="button" className="dr-mine" onClick={api.uploadRoot}>{t("更新", { $ctx: "按钮：给这个地块再上传一个文件夹" })}</button><button type="button" className="dr-btn" onClick={() => api.more(null, "static")}>{t("更多")}</button></> : null}
        {mine && api.prepared() ? <a className="dr-mine" href="/garden/prepared">{t("版本与发布方式")}</a> : null}
      </header>
      {files ? <><p className="dr-card-hint dr-hidden" role="note">{t("仅自己可见")}</p><StaticPreview api={api} files={files} title={title} /></>
        : <iframe className="dr-plot-frame" src={src} title={title} sandbox={PLOT_SANDBOX} referrerPolicy="no-referrer" />}
    </div>);
}

/* base：这片园地在地址栏里的样子，/@<短名> 或者 /@<账号>；园地里的链接照它走 */
function Reader({ api, gardenKey, pageId, tick, base = "" }) {
  useEffect(() => { api.load(gardenKey); }, [gardenKey]);
  const { status, site, owner, hidden } = useMemo(() => api.gardenOf(gardenKey), [tick, gardenKey]);
  /* 名片在顶上（设计稿第 2 屏）；页尾的上一位、下一位带名字（trail.ts） */
  const top = useRef(null);
  useLayoutEffect(() => { if (top.current) top.current.scrollTop = 0; }, [pageId, gardenKey]);
  const prefix = gardenKey.slice(0, 16), mine = prefix === api.short, home = base || "/@" + prefix;
  /* 这片园地画在里面那一层（主题落在它上面）；页尾的上一片、下一片在它外面，城的底色上：出了这片园地的墙，才是去下一片的路，
     别的园地的缩略也不会沾上这片园地的主题 */
  const shell = (body, s, after = null) => (
    <div className="frame dr-reader" ref={top}>
      <div className="dr-read-frame" {...(s ? frameProps(s.style) : {})}>
        <div className="dr-read">
          <header className="dr-rhead">
            <Back />
            {s ? <a className="dr-site" href={home}>{s.pages[s.root].title || s.name || t("未命名")}</a> : <span className="dr-site" />}
            {mine ? <a className="dr-mine" href="/garden/write">{t("编辑", { $ctx: "链接：改自己的园地" })}</a> : null}
          </header>
          {hidden ? <p className="dr-card-hint dr-hidden" role="note">{t("仅自己可见")}</p> : null}
          {body}
        </div>
      </div>
      {after}
    </div>);
  if (!site) return shell(<p className="dr-none">{status === "loading" ? t("打开中…") : status === "offline" ? t("无法连接") : t("暂无内容")}</p>);
  if (site.off) return shell(<p className="dr-none">{t("已下架")}</p>);
  const href = (p) => home + (p === site.root ? "" : "/" + p);
  const img = (m) => (m ? site.media.get(m) || (mine ? api.media(m) : api.fileUrl(prefix, m)) : "");
  const id = D.pageOf(site, pageId) ? pageId : site.root;
  return shell(<>
    <div dangerouslySetInnerHTML={{ __html: crumbsHtml(site, id, href) }} />
    <article className="dr-article" dangerouslySetInnerHTML={{ __html: pageHtml(site, id, { href, img }) }} />
    <div dangerouslySetInnerHTML={{ __html: signHtml(site, { sigil: sigil(owner || site.by, 22) }) }} />

  </>, site);
}

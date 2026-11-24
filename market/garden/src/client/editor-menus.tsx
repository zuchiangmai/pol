// Popover menus, floating formatting toolbars, and style panel for the garden editor.
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Copy,
  FileText,
  FolderInput,
  ImageOff,
  IndentDecrease,
  IndentIncrease,
  type LucideIcon,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Fragment, forwardRef, type PointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import type { Block, Draft, SiteStyle } from "../model.ts";
import { filtered, GROUP, groupOf, KIND, KindRow, keysOf, type MenuAt, nameOf, P, type ToolAt, TURN } from "./editor-meta.tsx";
import { link, type Ops } from "./editor-ops.ts";
import type { Env, T } from "./face.ts";
import { Plus } from "./icons.tsx";
import * as D from "./lib/blocks.ts";
import { blur } from "./lib/caret.ts";
import { useDocument } from "./lib/dom.ts";

export function SlashMenu({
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
export function HandMenu({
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
export function Toolbar({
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

/* 手机上键盘上方的一条：插入、标题切换、缩进、上下挪、收起键盘。贴着可见区域的底边 */
export function PhoneBar({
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
  const { t, face } = env;
  const bottom = env.useKeyboard((n) => n);
  const tap = (fn: () => void) => ({ onPointerDown: (e: PointerEvent) => e.preventDefault(), onClick: fn });
  const cycleHeading = (): void => {
    const d = face.draftNow();
    const blk = Object.values(d.pages)
      .flatMap((p) => p.blocks)
      .find((b) => b.id === id);
    if (!blk || !D.isText(blk)) return;
    const next = blk.type === "heading" ? ((blk.props?.level ?? 2) === 2 ? "h3" : "paragraph") : "h2";
    ops.turn(id, next);
  };
  return (
    <div className="dr-phonebar" style={{ bottom }} role="toolbar" aria-label={t("块操作")}>
      <button type="button" aria-label={t("插入")} {...tap(() => ops.slash(id, setMenu))}>
        <Plus />
      </button>
      <button type="button" aria-label={t("标题")} {...tap(cycleHeading)}>
        H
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

/* 纸张弹出卡：5 枚纸色圆点、标题字体、配色微调、首页封面。克制紧凑，不占整屏 */
export function StylePanel({ env, close }: { readonly env: Env; readonly close: () => void }): ReactNode {
  const { t, face, draft: d } = env;
  const ref = useRef<HTMLDivElement>(null);
  const style = d.style || {};
  useDocument(
    "pointerdown",
    (e) => {
      const tg = e.target as Element;
      if (!ref.current?.contains(tg) && !tg.closest?.("[data-paper-btn]")) close();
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
  const theme = style.theme || "polis";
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
  return (
    <div className="dr-pop dr-style" ref={ref} role="dialog" aria-label={t("纸张")}>
      <div className="dr-swatches">
        {D.THEMES.map((th) => {
          const colors = D.THEME[th.id];
          const label = t(th.name[0], { $ctx: th.name[1] });
          return (
            <button
              key={th.id}
              type="button"
              aria-pressed={theme === th.id}
              title={t(th.about)}
              className={`dr-swatch${theme === th.id ? " on" : ""}`}
              onClick={() => set({ theme: th.id, colors: undefined, accent: undefined, font: undefined })}
            >
              <span
                className="dr-swatch-dot"
                style={{ background: colors?.bg ?? "#fff", borderColor: colors?.ink ?? "#111" }}
                aria-hidden="true"
              >
                <span className="dr-swatch-ink" style={{ background: colors?.accent ?? colors?.ink ?? "#111" }} />
              </span>
              <span className="dr-swatch-name">{label}</span>
            </button>
          );
        })}
      </div>
      <div className="dr-style-row">
        {Object.entries(D.FONTS).map(([k, name]) => (
          <button
            key={k}
            type="button"
            aria-pressed={font === k}
            className={`dr-fontbtn${font === k ? " on" : ""}`}
            data-font={k}
            onClick={() => set({ font: k })}
          >
            {t(name, { $ctx: "标题字体" })}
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

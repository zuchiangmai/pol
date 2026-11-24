/* 花园的编辑器：我的网站，照 Notion 写（/garden/edit、/garden/p/<页面>）。左边目录（能拖），右边一页：封面、标题、一块块正文。
   每一块文字是一个可编辑的元素，DOM 不受 React 管（打字时光标不跳，lib/caret.ts），改动读回成 run 存进草稿；
   从外面换了内容（撤销、斜杠菜单、快捷方式）才整块重写。Esc 选中整块，Shift+上下多选几块，一起删、挪、复制。
   对正文的改动是 lib/blocks.ts 里的纯函数；草稿在模型里（change），这里只管画和打字。 */
import { Fragment, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Block } from "../model.ts";
import { Plain } from "./editor-blocks.tsx";
import { Contents } from "./editor-contents.tsx";
import { PhoneBar, StylePanel, Toolbar } from "./editor-menus.tsx";
import {
  CoverEdit,
  clipOf,
  type Drag,
  EDITOR,
  frameProps,
  type MenuAt,
  nameOf,
  P,
  type Picked,
  pageAddress,
  TITLE,
  type ToolAt,
  type Want,
} from "./editor-meta.tsx";
import { makeOps } from "./editor-ops.ts";
import { BlockView } from "./editor-text.tsx";
import type { Env } from "./face.ts";
import { Back, Menu, More as MoreIcon } from "./icons.tsx";
import * as D from "./lib/blocks.ts";
import { blockAt, focused, range, readRuns, select, selected, touch, unselect } from "./lib/caret.ts";
import { useDocument } from "./lib/dom.ts";
import { EditorStatus, FormHint, Forms } from "./status.tsx";

export { EDITOR, frameProps, nameOf, pageAddress };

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

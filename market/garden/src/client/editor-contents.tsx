// Sidebar page tree (Contents) and per-page move/delete menu (PageMenu) for the garden editor.
import { type CSSProperties, type MutableRefObject, type ReactNode, useMemo, useRef, useState } from "react";
import type { Draft } from "../model.ts";
import { nameOf, P, pageAddress, type Want } from "./editor-meta.tsx";
import type { Env } from "./face.ts";
import { Back, More as MoreIcon, Plus, Twist } from "./icons.tsx";
import * as D from "./lib/blocks.ts";
import { useDocument } from "./lib/dom.ts";

/* 目录：从根往下，子页面按正文里的次序。拖一页：放在一页中间是挪进它下面，放在上下边上是和它并排。
   手机上拖不动、键盘也拖不了，所以每一页还有一个「···」：上移、下移、挪到别的页面下面（照上游 person-os 的目录） */
export function Contents({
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

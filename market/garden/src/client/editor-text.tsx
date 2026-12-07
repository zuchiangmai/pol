import {
  type ClipboardEvent,
  type CSSProperties,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { Block, Run } from "../model.ts";
import { BookmarkBlock, ImageBlock, OwnVideo, ProofBlock, TableBlock, Video } from "./editor-blocks.tsx";
import { HandMenu, SlashMenu } from "./editor-menus.tsx";
import { composingKey, type Drag, filtered, KIND, type MenuAt, P, PH, type Picked, SLASH, type ToolAt } from "./editor-meta.tsx";
import { link, type Ops } from "./editor-ops.ts";
import { Grip, Plus, Twist } from "./icons.tsx";
import * as D from "./lib/blocks.ts";
import { useElement } from "./lib/dom.ts";
import {
  edgeLine,
  markEmpty,
  mountInlineEditor,
  ownBlocks,
  pastedBlocks,
  range,
  readRuns,
  showRuns,
  unmountInlineEditor,
} from "./lib/tiptap-inline.ts";
import { PageIcon } from "./site.tsx";
import type { Env } from "./store.ts";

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
export function BlockView({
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
  const [hand, setHand] = useState(false);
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
          aria-label={t("Add Block Below")}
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
          aria-label={t("Block actions")}
          aria-haspopup="menu"
          tabIndex={-1}
          draggable
          onClick={(e) => {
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
            <span>{D.pageOf(env.draft, p.pageId)?.title || t("No name")}</span>
          </a>
        )}
      </div>
      {hand ? <HandMenu b={b} env={env} pageId={pageId} ops={ops} close={() => setHand(false)} /> : null}
      {menu?.id === b.id ? <SlashMenu menu={menu} setMenu={setMenu} ops={ops} id={b.id} t={t} /> : null}
    </div>
  );
}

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
  const handleRunsRef = useRef<(runs: Run[]) => void>(() => {});
  const closing = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const kind = D.kindOf(b);
  const code = b.type === "codeBlock";
  const ph = PH(kind, t);
  const p = P(b);
  const el = (): HTMLDivElement => ref.current as HTMLDivElement;

  handleRunsRef.current = (runs: Run[]): void => {
    if (composing.current) return;
    const text = D.plain(runs);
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

  const initialRuns = useRef(b.content);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return undefined;
    mountInlineEditor(node, initialRuns.current, (nextRuns) => handleRunsRef.current(nextRuns));
    shown.current = initialRuns.current ?? [];
    return () => {
      unmountInlineEditor(node);
      clearTimeout(closing.current);
    };
  }, []);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    if (!node.querySelector(".ProseMirror")) {
      mountInlineEditor(node, b.content, (nextRuns) => handleRunsRef.current(nextRuns));
    } else if (shown.current !== b.content) {
      showRuns(node, b.content);
    }
    shown.current = b.content ?? [];
    markEmpty(node);
  });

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
    const node = el();
    markEmpty(node);
    if (composing.current) return;
    if (!node.querySelector(".ProseMirror")) {
      const fallbackRuns = readRuns(node);
      mountInlineEditor(node, fallbackRuns, (nextRuns) => handleRunsRef.current(nextRuns));
      handleRunsRef.current(fallbackRuns);
    }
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
    if (k === "Escape") {
      e.preventDefault();
      setTool(null);
      setPicked({ a: b.id, b: b.id });
      el().closest<HTMLElement>("[data-block]")?.focus();
    }
  };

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
    const html = e.clipboardData.getData("text/html");
    const got = pastedBlocks(html);
    const fromHtml = ownBlocks(html) ? got.filter((x) => x.type !== "pageLink" || D.pageOf(face.draftNow(), P(x).pageId)) : got;
    ops.paste(b.id, runs, r.start, r.end, fromHtml.length ? fromHtml : D.reflow(clip));
  };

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
        aria-label={t("Done", { $ctx: "checklist item checkbox" })}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => ops.set(b.id, { props: { checked: !p.checked } })}
      />
    ) : b.type === "toggle" ? (
      <button
        type="button"
        className={`dr-fold-btn${folded ? "" : " open"}`}
        aria-expanded={!folded}
        aria-label={folded ? t("Expand") : t("Collapse")}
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
          handleRunsRef.current(readRuns(el()));
        }}
        onBlur={() => {
          if (!menu) return;
          clearTimeout(closing.current);
          closing.current = setTimeout(() => setMenu((m) => (m?.id === b.id ? null : m)), 150);
        }}
      />
    </>
  );
}

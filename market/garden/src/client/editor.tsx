import { type MenuItem, Menu as UiMenu } from "@pol/ui-kit/menu";
import { Unsent } from "@pol/ui-kit/unsent";
import {
  Download,
  History as HistoryIcon,
  Link2,
  MoreHorizontal,
  Palette,
  Plus as PlusIcon,
  RotateCcw,
  Trash2,
  Upload as UploadIcon,
  X,
} from "lucide-react";
import { type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CardLink } from "../model.ts";
import { Plain } from "./editor-blocks.tsx";
import { PhoneBar, StylePanel, Toolbar } from "./editor-menus.tsx";
import {
  CoverEdit,
  clipOf,
  type Drag,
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
import * as D from "./lib/blocks.ts";
import { useDocument } from "./lib/dom.ts";
import { blockAt, focused, range, readRuns, select, selected, touch, unselect } from "./lib/tiptap-inline.ts";
import { formatSpace } from "./sheets.tsx";
import { Sigil } from "./site.tsx";
import { StudioBar } from "./studio-bar.tsx";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

function Masthead({ env, openCard }: { readonly env: Env; readonly openCard: () => void }): ReactNode {
  const { face, g, draft: d, t, toast, useFile } = env;
  const [addingLink, setAddingLink] = useState(false);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");

  const avatar = d.card.avatar;
  const fileAv = avatar && "file" in avatar ? avatar.file : null;
  const avSrc = useFile(fileAv?.hash ?? "", fileAv?.mime ?? "image/png");
  const links: readonly CardLink[] = d.card.links ?? g.people.get(g.me)?.card?.body.links ?? [];

  const pickAvatar = async (): Promise<void> => {
    const [f] = await face.pick("image/*", false);
    if (!f) return;
    try {
      const hash = await face.keepFile(f);
      await face.change((x) => ({ ...x, card: { ...x.card, avatar: { file: { hash, mime: f.type, size: f.size } } } }));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const addLink = (): void => {
    const clean = D.cleanHref(linkUrl.trim());
    const label = linkLabel.trim().slice(0, 40);
    if (!clean || !label) {
      toast(t("Enter a name and a valid URL."), true);
      return;
    }
    const next = [...links, { label, url: clean }].slice(0, 8);
    void face.change((x) => ({ ...x, card: { ...x.card, links: next } }));
    setLinkLabel("");
    setLinkUrl("");
    setAddingLink(false);
  };

  const removeLink = (index: number): void => {
    const next = links.filter((_, i) => i !== index);
    void face.change((x) => ({ ...x, card: { ...x.card, links: next } }));
  };

  return (
    <section className="dr-masthead" aria-label={t("Card")}>
      <div className="dr-mh-top">
        <button type="button" className="dr-mh-avatar" title={t("Change Avatar")} onClick={() => void pickAvatar()}>
          {fileAv ? (
            avSrc ? (
              <img src={avSrc} alt="" width={56} height={56} />
            ) : (
              <span className="dr-mh-avatar-loading" aria-hidden="true" />
            )
          ) : (
            <Sigil id={g.me || "draft"} size={56} />
          )}
        </button>
        <div className="dr-mh-id">
          <input
            type="text"
            className="dr-mh-name"
            value={d.profile.name}
            maxLength={40}
            placeholder={g.handle || t("Your name")}
            aria-label={t("Name")}
            onChange={(e) => void face.change((x) => ({ ...x, profile: { ...x.profile, name: e.target.value } }), "profile:name")}
          />
          {env.closed ? (
            g.handle ? (
              <span className="dr-mh-handle">@{g.handle}</span>
            ) : null
          ) : (
            <button type="button" className="dr-mh-handle" onClick={openCard}>
              {g.handle ? `@${g.handle}` : t("Claim @handle")}
            </button>
          )}
        </div>
      </div>

      <input
        type="text"
        className="dr-mh-bio"
        value={d.profile.bio}
        maxLength={400}
        placeholder={t("Write a short bio so people recognize you at a glance…")}
        aria-label={t("Bio")}
        onChange={(e) => void face.change((x) => ({ ...x, profile: { ...x.profile, bio: e.target.value } }), "profile:bio")}
      />

      <div className="dr-mh-links">
        {links.map((item, i) => (
          <span key={`${item.url}|${item.label}|${item.value ?? ""}`} className="dr-mh-chip">
            {item.url ? (
              <a href={item.url} target="_blank" rel="noopener noreferrer">
                {item.label}
              </a>
            ) : (
              <span>{item.value ? `${item.label} · ${item.value}` : item.label}</span>
            )}
            <button type="button" className="dr-mh-chip-x" aria-label={t("Delete Link")} onClick={() => removeLink(i)}>
              <X size={11} aria-hidden="true" />
            </button>
          </span>
        ))}
        {links.length < 8 && !addingLink ? (
          <button type="button" className="dr-mh-addlink" onClick={() => setAddingLink(true)}>
            <Link2 size={12} aria-hidden="true" />
            <span>{t("Links")}</span>
          </button>
        ) : null}
      </div>

      {addingLink ? (
        <form
          className="dr-mh-linkform"
          onSubmit={(e) => {
            e.preventDefault();
            addLink();
          }}
        >
          <input
            type="text"
            placeholder={t("Name, like GitHub")}
            value={linkLabel}
            maxLength={40}
            onChange={(e) => setLinkLabel(e.target.value)}
          />
          <input type="url" placeholder="https://…" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} />
          <button type="submit" className="dr-btn">
            {t("Add")}
          </button>
          <button type="button" className="dr-tbtn" onClick={() => setAddingLink(false)}>
            {t("Cancel")}
          </button>
        </form>
      ) : null}
    </section>
  );
}

function PageStrip({
  env,
  pageId,
  want,
}: {
  readonly env: Env;
  readonly pageId: string;
  readonly want: React.MutableRefObject<Want | null>;
}): ReactNode {
  const { face, draft: d, t, go, ask } = env;

  const ordered = useMemo(() => D.order(d), [d]);

  const addPage = (): void => {
    const [next, nid] = D.addPage(face.draftNow(), d.root);
    if (!nid) return;
    void face.change(() => next);
    want.current = { title: nid };
    go(pageAddress(next, nid));
  };

  const dropPage = async (id: string): Promise<void> => {
    const sub = D.pageOf(d, id);
    if (!sub) return;
    const below = D.descendants(d, id).size;
    if (!(await ask({ kind: "drop", title: sub.title, below }))) return;
    const cur = face.draftNow();
    const parentId = D.parents(cur).get(id) ?? cur.root;
    const next = D.withBlocks(cur, parentId, (bs) => bs.filter((b) => !(b.type === "pageLink" && P(b).pageId === id)));
    void face.change(() => next);
    if (pageId === id || !D.pageOf(next, pageId)) go(pageAddress(next, next.root));
  };

  return (
    <nav className="dr-tabs" aria-label={t("Pages")}>
      {ordered.map((id) => {
        const isRoot = id === d.root;
        const active = id === pageId;
        const label = isRoot
          ? t("Home", { $ctx: "site root page" })
          : d.pages[id]?.title || t("Untitled", { $ctx: "When no title is set" });
        return (
          <div key={id} className={`dr-tab-wrap${active ? " on" : ""}`}>
            <a
              className="dr-tab"
              href={pageAddress(d, id)}
              aria-current={active ? "page" : undefined}
              onClick={(e) => {
                if (e.metaKey || e.ctrlKey) return;
                e.preventDefault();
                go(pageAddress(d, id));
              }}
            >
              {label}
            </a>
            {!isRoot && active ? (
              <button type="button" className="dr-tab-x" aria-label={t("Delete Page")} onClick={() => void dropPage(id)}>
                <X size={11} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        );
      })}
      <button type="button" className="dr-tab-add" aria-label={t("New Page")} title={t("New Page")} onClick={addPage}>
        <PlusIcon size={13} aria-hidden="true" />
      </button>
    </nav>
  );
}

export function Editor({
  env,
  pageId,
  openCard,
}: {
  readonly env: Env;
  readonly pageId: string;
  readonly openCard: (mode?: "publish" | "share" | "static") => void;
}): ReactNode {
  const { face, g, draft: d, t, go, toast, ask } = env;
  const page = d.pages[pageId] ?? { title: "", blocks: [] };
  const [ghostSeen, setGhostSeen] = useState(false);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [tool, setTool] = useState<ToolAt | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set((g.pref.folded as string[] | undefined) || []));
  const styling = env.ui.stylingOpen;
  const setStyling = env.uiActions.setStylingOpen;
  const [editing, setEditing] = useState<string | null>(null);
  const want = useRef<Want | null>(null);
  const prevPage = useRef(pageId);
  const main = useRef<HTMLDivElement>(null);
  const article = useRef<HTMLElement>(null);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const blocks = page.blocks;

  useLayoutEffect(() => () => clearTimeout(leaving.current), []);

  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
    setMenu(null);
    setTool(null);
    setPicked(null);
    if (prevPage.current !== pageId) {
      prevPage.current = pageId;
      setStyling(false);
    }
  }, [pageId, setStyling]);

  const place = (id: string, at: number | "end" = 0, end?: number | "end"): boolean => {
    if (id === TITLE) {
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
        if (!p || !ids.length) return;
        const mod = e.metaKey || e.ctrlKey;
        const k = e.key.toLowerCase();
        const block = (): void => {
          e.preventDefault();
          e.stopPropagation();
        };
        if (e.key === "Escape") {
          block();
          setPicked(null);
          place(p.b, "end");
        } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          block();
          const cur = face.draftNow().pages[pageId]?.blocks || [];
          const step = e.key === "ArrowUp" ? -1 : 1;
          if (e.altKey && e.shiftKey) {
            ops.moveRange(ids, step);
            return;
          }
          const to = cur[cur.findIndex((b) => b.id === p.b) + step];
          if (to) setPicked(e.shiftKey ? { a: p.a, b: to.id } : { a: to.id, b: to.id });
        } else if (e.key === "Backspace" || e.key === "Delete") {
          block();
          setPicked(null);
          void ops.removeRange(ids);
        } else if (e.key === "Tab") {
          block();
          ops.indentRange(ids, e.shiftKey ? -1 : 1);
        } else if (mod && k === "a") {
          block();
          const ends = ops.ends();
          if (ends) setPicked(ends);
        } else if (mod && (k === "c" || k === "x")) {
          block();
          const cur = face.draftNow();
          const bs = (cur.pages[pageId]?.blocks || []).filter((b) => ids.includes(b.id));
          try {
            const text = D.blocksText(bs, (pid) => nameOf(cur, pid, t));
            await face.copyBlocks(text, clipOf(bs, cur, t));
          } catch {}
          if (k === "x") {
            setPicked(null);
            void ops.removeRange(ids);
          }
        } else if (mod && k === "d") {
          block();
          const dup = ops.duplicateRange(ids);
          if (dup) setPicked(dup);
        }
      })();
    },
    [pageId, ops],
  );

  const sweep = useRef<{ from: string; across?: boolean } | null>(null);
  useDocument(
    "pointermove",
    (e) => {
      const s = sweep.current;
      if (!s) return;
      if (!(e.buttons & 1)) {
        sweep.current = null;
        return;
      }
      const box = blockAt(e.clientX, e.clientY);
      const id = box?.dataset.block ?? "";
      if (!id || (id === s.from && !s.across)) return;
      if (!s.across) {
        s.across = true;
        unselect();
      }
      setPicked({ a: s.from, b: id });
    },
    [],
  );
  useDocument("pointerup", () => {
    sweep.current = null;
  }, []);

  const fold = (id: string): void => {
    const next = new Set(folded);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFolded(next);
    void face.setPref("folded", [...next]);
  };

  const hidden = new Set<string>();
  let cut: number | null = null;
  for (const b of blocks) {
    const ind = D.indentOf(b);
    if (cut !== null && ind > cut) {
      hidden.add(b.id);
      continue;
    }
    cut = b.type === "toggle" && folded.has(b.id) ? ind : null;
  }

  const doImport = async (): Promise<void> => {
    const [file] = await face.pick(".html,.htm,.json,.tar,text/html,application/json,application/x-tar", false);
    if (!file) return;
    let got: Awaited<ReturnType<typeof face.readImport>>;
    try {
      got = await face.readImport(file);
    } catch (e) {
      toast(said(e), true);
      return;
    }
    const ok = await ask({
      kind: "yesNo",
      title: t("Import and replace the draft?"),
      body: t("Your current draft will be replaced. Importing doesn’t publish automatically."),
      yes: t("Import"),
    });
    if (!ok) return;
    try {
      await face.swapIn(got.draft);
      toast(t("Imported to draft."));
    } catch (e) {
      toast(said(e), true);
    }
  };

  const live = g.shown.kind === "garden" && !g.shown.off;
  const dirty = !live || d.rev !== (d.pubRev ?? 0) || g.cardChanged;
  const pending = !!g.pub?.pending;
  const style = D.cleanStyle(d.style);
  const pickedSet = new Set(pickedIds);
  const spaceLabel = g.space ? `${t("Storage")} ${formatSpace(g.space.used, g.space.quota)}` : "";

  const menuItems: MenuItem[] = [
    {
      label: t("Open Garden Studio"),
      onSelect: () => env.go("/garden/studio"),
    },
    {
      label: t("Version History"),
      icon: <HistoryIcon size={15} aria-hidden="true" />,
      onSelect: () => void ask({ kind: "history" }),
    },
    {
      label: t("Export Webpage or Text"),
      icon: <Download size={15} aria-hidden="true" />,
      onSelect: () => void ask({ kind: "export", pageId }),
    },
    {
      label: t("Import Draft"),
      icon: <UploadIcon size={15} aria-hidden="true" />,
      onSelect: () => void doImport(),
    },
    ...(d.rev !== (d.pubRev ?? 0)
      ? [
          {
            label: g.pub ? t("Discard Unpublished Edits") : t("Reset to Default Template"),
            icon: <RotateCcw size={15} aria-hidden="true" />,
            onSelect: () =>
              void ask({
                kind: "yesNo",
                title: g.pub ? t("Discard unpublished edits?") : t("Reset draft?"),
                body: g.pub
                  ? t("Goes back to the last published version. You can undo this.")
                  : t("Resets to a blank template. You can undo this."),
                yes: t("OK"),
              }).then((ok) => {
                if (ok) void face.clearDraft();
              }),
          },
        ]
      : []),
    ...(spaceLabel
      ? [
          {
            label: spaceLabel,
            disabled: true,
            onSelect: () => {},
          },
        ]
      : []),
    ...(g.shown.kind && !g.shown.off && !env.closed
      ? [
          {
            label: t("Unpublish Garden"),
            icon: <Trash2 size={15} aria-hidden="true" />,
            danger: true,
            onSelect: () =>
              void ask({
                kind: "yesNo",
                title: t("Unpublish your garden?"),
                body: t("It’s removed from the gallery and others can’t open it. Your draft and version history are kept."),
                yes: t("Unpublish"),
                danger: true,
              }).then((ok) => {
                if (ok)
                  void face.unpublish().then(
                    () => toast(t("Unpublished")),
                    (e) => toast(said(e), true),
                  );
              }),
          },
        ]
      : []),
  ];

  const otherDevice = !!g.pub && d.based !== null && g.pub.id !== d.based;
  let num = 0;

  return (
    <div className="frame dr-studio">
      <StudioBar
        env={env}
        backHref={pageId !== d.root ? "/garden/edit" : "/garden"}
        {...(pageId !== d.root ? { subTitle: page.title || t("Untitled") } : {})}
        leftExtra={
          <>
            <Unsent pending={pending} />
            {!pending && dirty && live ? <span className="dr-dot-dirty">{t("Edited")}</span> : null}
            {otherDevice ? (
              <button type="button" className="dr-sync-pill" onClick={() => void face.takeTheirs()}>
                {t("Sync Newer Version")}
              </button>
            ) : null}
          </>
        }
        right={
          <>
            <button
              type="button"
              className={`dr-bar-btn${styling ? " on" : ""}`}
              data-paper-btn=""
              aria-expanded={styling}
              onClick={() => setStyling(!styling)}
            >
              <Palette size={14} aria-hidden="true" />
              <span className="dr-bar-btn-text">{t("Paper")}</span>
            </button>
            <UiMenu
              trigger={
                <button type="button" className="dr-bar-ico" aria-label={t("More")}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
              }
              items={menuItems}
            />
            {env.closed ? (
              <span className="dr-closed">{t("This city has closed. You can no longer publish.")}</span>
            ) : (
              <button
                type="button"
                className={dirty ? "dr-bar-pub" : "dr-bar-share"}
                disabled={g.busy}
                onClick={() => openCard(dirty ? "publish" : "share")}
              >
                {g.busy ? t("Publishing…") : dirty ? t("Publish") : t("Share")}
              </button>
            )}
          </>
        }
      />

      <div className="dr-workspace" ref={main}>
        {styling ? <StylePanel env={env} close={() => setStyling(false)} /> : null}

        <div className="dr-sheet-shell">
          <article
            className="dr-page dr-stationery"
            ref={article}
            {...frameProps(style)}
            onFocus={(e) => {
              const tg = e.target as HTMLElement;
              if (tg.hasAttribute?.("data-text") || tg.classList?.contains("dr-title")) {
                setPicked(null);
                setEditing(tg.closest<HTMLElement>("[data-block]")?.dataset.block || null);
              }
            }}
            onBlur={() => {
              clearTimeout(leaving.current);
              leaving.current = setTimeout(() => {
                if (!article.current?.contains(focused())) setEditing(null);
              }, 120);
            }}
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

            {pageId === d.root ? <Masthead env={env} openCard={() => openCard(dirty ? "publish" : "share")} /> : null}

            <PageStrip env={env} pageId={pageId} want={want} />

            {pageId === d.root && d.meta?.ghost && !ghostSeen ? (
              <p className="dr-card-hint dr-ghost" role="note">
                {t("Someone else wrote this. Consider rewriting it in your own words.")}{" "}
                <button type="button" className="link" onClick={() => setGhostSeen(true)}>
                  {t("Close", { $ctx: "Button: dismiss the ghostwriting hint" })}
                </button>
              </p>
            ) : null}

            {pageId !== d.root ? (
              <Plain
                key={`t${pageId}`}
                className="dr-title"
                value={page.title}
                ph={t("Untitled")}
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
            ) : null}

            <div className="dr-blocks">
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
            {/* biome-ignore lint/a11y/noStaticElementInteractions: click empty tail below blocks to append a paragraph */}
            {/* biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users reach the end with ArrowDown */}
            <div className="dr-tail" onClick={() => ops.tail()} />
          </article>
        </div>
        {tool ? <Toolbar tool={tool} setTool={setTool} env={env} ops={ops} pageId={pageId} /> : null}
      </div>
      {editing && touch() ? <PhoneBar env={env} id={editing} ops={ops} setMenu={setMenu} /> : null}
    </div>
  );
}

import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, mergeAttributes, Node, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  Bold,
  Eye,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Quote,
  Star,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { StudioArticle } from "../model.ts";
import { contactHref } from "./lib/blocks.ts";
import type { T } from "./store.ts";

const ArticleImage = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "img[src]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["img", mergeAttributes(HTMLAttributes)];
  },
});

function sanitizeArticleHtml(raw: string): string {
  return DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
  });
}

function toEditorHtml(html: string, mediaUrls: Readonly<Record<string, string>>): string {
  return html.replace(/(src=["'])(\/media\/[^"']+)(["'])/gi, (_m, pre: string, path: string, post: string) => {
    const resolved = mediaUrls[path];
    return resolved ? `${pre}${resolved}${post}` : `${pre}${path}${post}`;
  });
}

function fromEditorHtml(html: string, mediaUrls: Readonly<Record<string, string>>): string {
  const rev = new Map<string, string>();
  for (const [path, url] of Object.entries(mediaUrls)) {
    if (url) rev.set(url, path);
  }
  if (rev.size === 0) return html;
  return html.replace(/(src=["'])(data:[^"']+)(["'])/gi, (_m, pre: string, url: string, post: string) => {
    const path = rev.get(url);
    return path ? `${pre}${path}${post}` : `${pre}${url}${post}`;
  });
}

interface TiptapWriterProps {
  readonly article: StudioArticle;
  readonly resolvedSlug: string;
  readonly requestedSlug?: string;
  readonly slugConflict?: boolean;
  readonly handle: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly previewHtml: string;
  readonly zen: boolean;
  readonly closed: boolean;
  readonly t: T;
  readonly onChange: (patch: Partial<StudioArticle>) => void;
  readonly onBack: () => void;
  readonly onToggleZen: () => void;
  readonly onUploadImage: () => Promise<{ readonly path: string } | null>;
  readonly onAskUrl: (was: string) => Promise<string | null>;
}

export function TiptapArticleWriter({
  article,
  resolvedSlug,
  requestedSlug,
  slugConflict = false,
  handle,
  bg,
  ink,
  accent,
  mediaUrls,
  previewHtml,
  zen,
  closed,
  t,
  onChange,
  onBack,
  onToggleZen,
  onUploadImage,
  onAskUrl,
}: TiptapWriterProps): ReactNode {
  const [readerView, setReaderView] = useState(false);
  const [editingSlug, setEditingSlug] = useState(false);
  const mediaUrlsRef = useRef(mediaUrls);
  mediaUrlsRef.current = mediaUrls;

  const initialHtml = useMemo(() => toEditorHtml(article.html || "<p></p>", mediaUrls), [article.html, mediaUrls]);

  const editor = useEditor({
    editable: !closed,
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        link: { openOnClick: false },
      }),
      ArticleImage,
      Placeholder.configure({
        placeholder: t("Start writing here…"),
      }),
    ],
    content: initialHtml,
    onUpdate({ editor: ed }) {
      const restored = fromEditorHtml(ed.getHTML(), mediaUrlsRef.current);
      const clean = sanitizeArticleHtml(restored);
      onChange({ html: clean });
    },
  });

  useEffect(() => {
    if (!editor) return;
    const restored = sanitizeArticleHtml(fromEditorHtml(editor.getHTML(), mediaUrlsRef.current));
    if (article.html && restored !== article.html && !editor.isFocused) {
      editor.commands.setContent(toEditorHtml(article.html, mediaUrlsRef.current), { emitUpdate: false });
    }
  }, [article.html, editor]);

  const handleInsertLink = async (): Promise<void> => {
    if (!editor || closed) return;
    const prevHref = String(editor.getAttributes("link").href ?? "");
    const got = await onAskUrl(prevHref);
    if (got === null) return;
    const trimmed = got.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    const safe = contactHref(trimmed);
    if (!safe) return;
    editor.chain().focus().extendMarkRange("link").setLink({ href: safe }).run();
  };

  const handleInsertImage = async (): Promise<void> => {
    if (!editor || closed) return;
    const uploaded = await onUploadImage();
    if (!uploaded) return;
    const displaySrc = mediaUrlsRef.current[uploaded.path] ?? uploaded.path;
    editor
      .chain()
      .focus()
      .insertContent({ type: "image", attrs: { src: displaySrc, alt: "" } })
      .run();
  };

  const friendlyAddr = handle ? `/@${handle}/${resolvedSlug}` : `/${resolvedSlug}`;
  const slugTakenText = t("This name is taken.", { $ctx: "Garden name (URL /@name): already taken by someone else" });
  const paletteStyle = {
    "--gs-paper-bg": bg,
    "--gs-paper-ink": ink,
    "--gs-paper-accent": accent,
  } as CSSProperties;

  return (
    <div className="gs-writer-desk" style={paletteStyle}>
      <div className="gs-writer-topbar">
        <div className="gs-writer-left">
          <button
            type="button"
            className="gs-writer-pill gs-hide-mobile"
            aria-expanded={!zen}
            aria-label={zen ? t("Show Sidebar") : t("Hide Sidebar")}
            onClick={onToggleZen}
          >
            {zen ? <PanelLeftOpen size={13} aria-hidden="true" /> : <PanelLeftClose size={13} aria-hidden="true" />}
            <span>{zen ? t("Show Sidebar") : t("Hide Sidebar")}</span>
          </button>
          <button type="button" className="gs-writer-pill" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t("Back to Home Preview")}</span>
          </button>
        </div>

        {!readerView && !closed ? (
          <div className="gs-writer-tools" role="toolbar" aria-label={t("Formatting")}>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("heading", { level: 2 }) ? " on" : ""}`}
              aria-label={t("Heading 2")}
              title={t("Heading 2")}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <Heading2 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("heading", { level: 3 }) ? " on" : ""}`}
              aria-label={t("Heading 3")}
              title={t("Heading 3")}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              <Heading3 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("bold") ? " on" : ""}`}
              aria-label={t("Bold")}
              title={t("Bold")}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <Bold size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("italic") ? " on" : ""}`}
              aria-label={t("Italic")}
              title={t("Italic")}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <Italic size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("blockquote") ? " on" : ""}`}
              aria-label={t("Blockquote")}
              title={t("Blockquote")}
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            >
              <Quote size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("bulletList") ? " on" : ""}`}
              aria-label={t("Bullet list")}
              title={t("Bullet list")}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <List size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("orderedList") ? " on" : ""}`}
              aria-label={t("Numbered list")}
              title={t("Numbered list")}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("link") ? " on" : ""}`}
              aria-label={t("Insert Link")}
              title={t("Insert Link")}
              onClick={() => void handleInsertLink()}
            >
              <Link2 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="gs-fmt-btn"
              aria-label={t("Insert Image")}
              title={t("Insert Image")}
              onClick={() => void handleInsertImage()}
            >
              <ImagePlus size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="gs-fmt-btn"
              aria-label={t("Divider")}
              title={t("Divider")}
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <div className="gs-writer-actions">
          <button type="button" className="gs-writer-pill" onClick={() => setReaderView(!readerView)}>
            {readerView ? <PenLine size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
            <span>{readerView ? t("Keep Writing") : t("Reader View")}</span>
          </button>
        </div>
      </div>

      {readerView ? (
        <iframe
          className="gs-site-iframe"
          title={article.title || t("Reader View")}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={previewHtml}
        />
      ) : (
        <article className="gs-writer-article">
          <div className="gs-writer-meta">
            <input
              type="text"
              className="gs-writer-date-inp"
              value={article.date}
              maxLength={24}
              disabled={closed}
              aria-label={t("Date")}
              onChange={(e) => onChange({ date: e.target.value })}
            />
            {!closed ? (
              <>
                <button
                  type="button"
                  className={`gs-writer-chip${article.enabled ? " on" : ""}`}
                  onClick={() => onChange({ enabled: !article.enabled })}
                >
                  {article.enabled ? t("Public on Home") : t("Draft Only")}
                </button>
                <button
                  type="button"
                  className={`gs-writer-chip${article.pinned ? " on" : ""}`}
                  onClick={() => onChange({ pinned: !article.pinned })}
                >
                  <Star size={11} aria-hidden="true" />
                  <span>{article.pinned ? t("Pinned") : t("Pin")}</span>
                </button>
              </>
            ) : null}
            <span className="gs-writer-addr">{friendlyAddr}</span>
            {slugConflict ? (
              <span className="gs-pill-muted" role="status" data-slug-conflict={resolvedSlug}>
                {requestedSlug && requestedSlug !== resolvedSlug ? `${slugTakenText} → /${resolvedSlug}` : slugTakenText}
              </span>
            ) : null}
            {!closed ? (
              editingSlug ? (
                <input
                  type="text"
                  className="gs-writer-slug-inp"
                  value={article.slug}
                  maxLength={48}
                  aria-label={t("URL slug")}
                  onBlur={() => setEditingSlug(false)}
                  onChange={(e) => onChange({ slug: e.target.value })}
                />
              ) : (
                <button type="button" className="gs-writer-linkbtn" onClick={() => setEditingSlug(true)}>
                  {t("Edit URL")}
                </button>
              )
            ) : null}
            <span className="gs-writer-saved">{t("Saved automatically")}</span>
          </div>

          <input
            type="text"
            className="gs-writer-title-inp"
            value={article.title}
            maxLength={160}
            disabled={closed}
            placeholder={t("Essay title…")}
            aria-label={t("Article title")}
            onChange={(e) => onChange({ title: e.target.value })}
          />

          <textarea
            className="gs-writer-sum-inp"
            rows={2}
            value={article.summary}
            maxLength={400}
            disabled={closed}
            placeholder={t("Short subtitle (optional, shown on your home page)…")}
            aria-label={t("Article summary")}
            onChange={(e) => onChange({ summary: e.target.value })}
          />

          <div className="gs-tiptap-surface">
            <EditorContent editor={editor} />
          </div>
        </article>
      )}
    </div>
  );
}

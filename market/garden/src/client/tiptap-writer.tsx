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
import { normalizeSlug } from "../static-baker.ts";
import type { T } from "./face.ts";
import { cleanHref } from "./lib/blocks.ts";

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

/** Headless Tiptap (`@tiptap/react`) long-form article writer with inline photos, links, and reader preview. */
export function TiptapArticleWriter({
  article,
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
        placeholder: t("从这里开始写正文…"),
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
    const normalized = /^(https?:\/\/|mailto:|\/)/i.test(trimmed) ? trimmed : `https://${trimmed}`;
    const safe = cleanHref(normalized);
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

  const slug = normalizeSlug(article.slug, "post");
  const friendlyAddr = handle ? `/@${handle}/${slug}` : `/${slug}`;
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
            aria-label={zen ? t("展开侧边栏") : t("收起侧边栏")}
            onClick={onToggleZen}
          >
            {zen ? <PanelLeftOpen size={13} aria-hidden="true" /> : <PanelLeftClose size={13} aria-hidden="true" />}
            <span>{zen ? t("展开侧边栏") : t("收起侧边栏")}</span>
          </button>
          <button type="button" className="gs-writer-pill" onClick={onBack}>
            <ArrowLeft size={13} aria-hidden="true" />
            <span>{t("返回主页预览")}</span>
          </button>
        </div>

        {!readerView && !closed ? (
          <div className="gs-writer-tools" role="toolbar" aria-label={t("文章排版")}>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("heading", { level: 2 }) ? " on" : ""}`}
              aria-label={t("二级标题")}
              title={t("二级标题")}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <Heading2 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("heading", { level: 3 }) ? " on" : ""}`}
              aria-label={t("三级标题")}
              title={t("三级标题")}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              <Heading3 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("bold") ? " on" : ""}`}
              aria-label={t("粗体")}
              title={t("粗体")}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <Bold size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("italic") ? " on" : ""}`}
              aria-label={t("斜体")}
              title={t("斜体")}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <Italic size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("blockquote") ? " on" : ""}`}
              aria-label={t("引用")}
              title={t("引用")}
              onClick={() => editor?.chain().focus().toggleBlockquote().run()}
            >
              <Quote size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("bulletList") ? " on" : ""}`}
              aria-label={t("无序列表")}
              title={t("无序列表")}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <List size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("orderedList") ? " on" : ""}`}
              aria-label={t("有序列表")}
              title={t("有序列表")}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`gs-fmt-btn${editor?.isActive("link") ? " on" : ""}`}
              aria-label={t("插入链接")}
              title={t("插入链接")}
              onClick={() => void handleInsertLink()}
            >
              <Link2 size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="gs-fmt-btn"
              aria-label={t("插入图片")}
              title={t("插入图片")}
              onClick={() => void handleInsertImage()}
            >
              <ImagePlus size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="gs-fmt-btn"
              aria-label={t("分隔线")}
              title={t("分隔线")}
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
            >
              <Minus size={14} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        <div className="gs-writer-actions">
          <button type="button" className="gs-writer-pill" onClick={() => setReaderView(!readerView)}>
            {readerView ? <PenLine size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
            <span>{readerView ? t("继续写字") : t("预览读者视角")}</span>
          </button>
        </div>
      </div>

      {readerView ? (
        <iframe
          className="gs-site-iframe"
          title={article.title || t("预览读者视角")}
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
              aria-label={t("日期")}
              onChange={(e) => onChange({ date: e.target.value })}
            />
            {!closed ? (
              <>
                <button
                  type="button"
                  className={`gs-writer-chip${article.enabled ? " on" : ""}`}
                  onClick={() => onChange({ enabled: !article.enabled })}
                >
                  {article.enabled ? t("主页公开") : t("仅存草稿")}
                </button>
                <button
                  type="button"
                  className={`gs-writer-chip${article.pinned ? " on" : ""}`}
                  onClick={() => onChange({ pinned: !article.pinned })}
                >
                  <Star size={11} aria-hidden="true" />
                  <span>{article.pinned ? t("已置顶") : t("置顶")}</span>
                </button>
              </>
            ) : null}
            <span className="gs-writer-addr">{friendlyAddr}</span>
            {!closed ? (
              editingSlug ? (
                <input
                  type="text"
                  className="gs-writer-slug-inp"
                  value={article.slug}
                  maxLength={48}
                  aria-label={t("网址后缀")}
                  onBlur={() => setEditingSlug(false)}
                  onChange={(e) => onChange({ slug: e.target.value })}
                />
              ) : (
                <button type="button" className="gs-writer-linkbtn" onClick={() => setEditingSlug(true)}>
                  {t("改网址")}
                </button>
              )
            ) : null}
            <span className="gs-writer-saved">{t("草稿自动保存")}</span>
          </div>

          <input
            type="text"
            className="gs-writer-title-inp"
            value={article.title}
            maxLength={160}
            disabled={closed}
            placeholder={t("写下文章标题…")}
            aria-label={t("文章标题")}
            onChange={(e) => onChange({ title: e.target.value })}
          />

          <textarea
            className="gs-writer-sum-inp"
            rows={2}
            value={article.summary}
            maxLength={400}
            disabled={closed}
            placeholder={t("一句话导语（选填，显示在主页文章列表里）…")}
            aria-label={t("文章摘要")}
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

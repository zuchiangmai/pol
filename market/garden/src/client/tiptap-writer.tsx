import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  Bold,
  Code,
  ExternalLink,
  Heading2,
  Heading3,
  Italic,
  List,
  ListOrdered,
  Minus,
  Quote,
  Strikethrough,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect } from "react";
import type { StudioArticle } from "../model.ts";
import { normalizeSlug } from "../static-baker.ts";
import type { T } from "./face.ts";

function sanitizeArticleHtml(raw: string): string {
  return DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
  });
}

interface TiptapWriterProps {
  readonly article: StudioArticle;
  readonly handle: string;
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly t: T;
  readonly onChange: (patch: Partial<StudioArticle>) => void;
  readonly onBack: () => void;
  readonly onPreviewStatic: () => void;
}

/** Headless Tiptap (`@tiptap/react`) long-form article editor exporting sanitized semantic HTML for static baking. */
export function TiptapArticleWriter({
  article,
  handle,
  bg,
  ink,
  accent,
  t,
  onChange,
  onBack,
  onPreviewStatic,
}: TiptapWriterProps): ReactNode {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3] },
      }),
      Placeholder.configure({
        placeholder: t("在这里开始写正文…"),
      }),
    ],
    content: article.html || "<p></p>",
    onUpdate({ editor: ed }) {
      const clean = sanitizeArticleHtml(ed.getHTML());
      onChange({ html: clean });
    },
  });

  useEffect(() => {
    if (!editor) return;
    const current = sanitizeArticleHtml(editor.getHTML());
    if (article.html && current !== article.html && !editor.isFocused) {
      editor.commands.setContent(article.html, { emitUpdate: false });
    }
  }, [article.html, editor]);

  const slug = normalizeSlug(article.slug, "post");
  const addr = handle ? `/@${handle}/${slug}/index.html` : `/${slug}/index.html`;
  const paletteStyle = {
    "--gs-paper-bg": bg,
    "--gs-paper-ink": ink,
    "--gs-paper-accent": accent,
  } as CSSProperties;

  return (
    <div className="gs-writer-desk" style={paletteStyle}>
      <div className="gs-writer-topbar">
        <button type="button" className="gs-writer-pill" onClick={onBack}>
          <ArrowLeft size={13} aria-hidden="true" />
          <span>{t("回到首页预览")}</span>
        </button>
        <div className="gs-writer-tools" role="toolbar" aria-label={t("文章排版")}>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("heading", { level: 2 }) ? " on" : ""}`}
            aria-label={t("二级标题")}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          >
            <Heading2 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("heading", { level: 3 }) ? " on" : ""}`}
            aria-label={t("三级标题")}
            onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          >
            <Heading3 size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("bold") ? " on" : ""}`}
            aria-label={t("粗体")}
            onClick={() => editor?.chain().focus().toggleBold().run()}
          >
            <Bold size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("italic") ? " on" : ""}`}
            aria-label={t("斜体")}
            onClick={() => editor?.chain().focus().toggleItalic().run()}
          >
            <Italic size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("strike") ? " on" : ""}`}
            aria-label={t("删除线")}
            onClick={() => editor?.chain().focus().toggleStrike().run()}
          >
            <Strikethrough size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("blockquote") ? " on" : ""}`}
            aria-label={t("引用")}
            onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          >
            <Quote size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("bulletList") ? " on" : ""}`}
            aria-label={t("无序列表")}
            onClick={() => editor?.chain().focus().toggleBulletList().run()}
          >
            <List size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("orderedList") ? " on" : ""}`}
            aria-label={t("有序列表")}
            onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          >
            <ListOrdered size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`gs-fmt-btn${editor?.isActive("codeBlock") ? " on" : ""}`}
            aria-label={t("代码块")}
            onClick={() => editor?.chain().focus().toggleCodeBlock().run()}
          >
            <Code size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="gs-fmt-btn"
            aria-label={t("分隔线")}
            onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          >
            <Minus size={14} aria-hidden="true" />
          </button>
        </div>
        <button type="button" className="gs-writer-pill" onClick={onPreviewStatic}>
          <span>{t("查看静态文章页")}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </button>
      </div>

      <article className="gs-writer-article">
        <div className="gs-writer-meta">
          <span className="gs-writer-addr">{addr}</span>
          <label className="gs-writer-slug-lbl">
            <span>{t("短地址")}</span>
            <input
              type="text"
              className="gs-writer-slug-inp"
              value={article.slug}
              maxLength={48}
              aria-label={t("短地址")}
              onChange={(e) => onChange({ slug: e.target.value })}
            />
          </label>
          <input
            type="text"
            className="gs-writer-date-inp"
            value={article.date}
            maxLength={24}
            aria-label={t("日期")}
            onChange={(e) => onChange({ date: e.target.value })}
          />
        </div>

        <input
          type="text"
          className="gs-writer-title-inp"
          value={article.title}
          maxLength={160}
          placeholder={t("文章标题…")}
          aria-label={t("文章标题")}
          onChange={(e) => onChange({ title: e.target.value })}
        />

        <textarea
          className="gs-writer-sum-inp"
          rows={2}
          value={article.summary}
          maxLength={400}
          placeholder={t("一句话摘要（显示在静态首页卡片上）…")}
          aria-label={t("文章摘要")}
          onChange={(e) => onChange({ summary: e.target.value })}
        />

        <div className="gs-tiptap-surface">
          <EditorContent editor={editor} />
        </div>
      </article>
    </div>
  );
}

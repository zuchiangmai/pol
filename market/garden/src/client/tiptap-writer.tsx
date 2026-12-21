import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, mergeAttributes, Node, type NodeViewProps, NodeViewWrapper, ReactNodeViewRenderer, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import DOMPurify from "dompurify";
import {
  ArrowLeft,
  Bold,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Plus,
  Quote,
  RefreshCw,
  RotateCcw,
  Star,
} from "lucide-react";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { StudioArticle } from "../model.ts";
import { contactHref } from "./lib/blocks.ts";
import type { T } from "./store.ts";

function ArticleFigureView({ node, updateAttributes, editor }: NodeViewProps): ReactNode {
  const src = String(node.attrs.src ?? "");
  const alt = String(node.attrs.alt ?? "");
  const caption = String(node.attrs.caption ?? "");
  const editable = editor.isEditable;
  return (
    <NodeViewWrapper as="figure" className="gs-writer-figure">
      <img src={src} alt={alt} />
      {editable ? (
        <div className="gs-figure-fields">
          <input
            type="text"
            className="gs-field-inp"
            value={caption}
            maxLength={4000}
            placeholder="Caption (optional)"
            aria-label="Figure caption"
            onChange={(e) => updateAttributes({ caption: e.target.value })}
          />
          <input
            type="text"
            className="gs-field-inp"
            value={alt}
            maxLength={1000}
            placeholder="Alt text for screen readers"
            aria-label="Image alt text"
            onChange={(e) => updateAttributes({ alt: e.target.value })}
          />
        </div>
      ) : caption ? (
        <figcaption>{caption}</figcaption>
      ) : null}
    </NodeViewWrapper>
  );
}

const ArticleImage = Node.create({
  name: "image",
  group: "block",
  atom: true,
  draggable: true,
  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
      caption: { default: "" },
    };
  },
  parseHTML() {
    return [
      {
        tag: "figure",
        getAttrs: (dom) => {
          if (typeof dom === "string") return false;
          const img = dom.querySelector("img[src]");
          if (!img) return false;
          const cap = dom.querySelector("figcaption");
          return {
            src: img.getAttribute("src") ?? "",
            alt: img.getAttribute("alt") ?? "",
            caption: (cap?.textContent ?? img.getAttribute("data-caption") ?? "").trim(),
          };
        },
      },
      {
        tag: "img[src]",
        getAttrs: (dom) => {
          if (typeof dom === "string") return false;
          return {
            src: dom.getAttribute("src") ?? "",
            alt: dom.getAttribute("alt") ?? "",
            caption: (dom.getAttribute("data-caption") ?? "").trim(),
          };
        },
      },
    ];
  },
  renderHTML({ HTMLAttributes }) {
    const { caption, src, alt, ...rest } = HTMLAttributes as {
      caption?: string;
      src?: string;
      alt?: string;
      [k: string]: unknown;
    };
    const imgAttrs = mergeAttributes(rest, { src: src ?? "", alt: alt ?? "" });
    const cleanCaption = typeof caption === "string" ? caption.trim() : "";
    return cleanCaption ? ["figure", {}, ["img", imgAttrs], ["figcaption", {}, cleanCaption]] : ["figure", {}, ["img", imgAttrs]];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ArticleFigureView);
  },
});

const CitedBlockquote = Node.create({
  name: "blockquote",
  group: "block",
  content: "block+",
  defining: true,
  addAttributes() {
    return {
      cite: {
        default: "",
        parseHTML: (el) => el.getAttribute("data-cite") ?? "",
        renderHTML: (attrs) => (attrs.cite ? { "data-cite": String(attrs.cite) } : {}),
      },
    };
  },
  parseHTML() {
    return [{ tag: "blockquote" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["blockquote", mergeAttributes(HTMLAttributes), 0];
  },
});

function sanitizeArticleHtml(raw: string): string {
  if (typeof window === "undefined" || typeof document === "undefined" || typeof document.createElement !== "function") {
    return raw;
  }
  return DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    ADD_TAGS: ["figure", "figcaption"],
    ADD_ATTR: ["data-cite", "data-caption"],
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover"],
  });
}

function toEditorHtml(html: string, mediaUrls: Readonly<Record<string, string>>): string {
  return html.replace(/(src=["'])(\/(?:media|assets)\/[^"']+)(["'])/gi, (_m, pre: string, path: string, post: string) => {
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

const EDITION_LANG_OPTIONS: ReadonlyArray<{ readonly code: string; readonly label: string }> = [
  { code: "en", label: "EN" },
  { code: "zh-Hans", label: "简体" },
  { code: "zh-Hant", label: "繁體" },
  { code: "th", label: "ไทย" },
];

export type ArticlePublishUiState = "draft" | "publishing" | "verifying" | "published" | "unpublished";

interface TiptapWriterProps {
  readonly article: StudioArticle;
  readonly resolvedSlug: string;
  readonly requestedSlug?: string;
  readonly slugConflict?: boolean;
  readonly handle: string;
  readonly siteReady?: boolean;
  readonly publishState?: ArticlePublishUiState;
  readonly hasUnpublishedEdits?: boolean;
  readonly publicUrl?: string;
  readonly publishError?: string | null;
  readonly availableEditions?: readonly string[];
  readonly bg: string;
  readonly ink: string;
  readonly accent: string;
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly previewHtml: string;
  readonly zen: boolean;
  readonly closed: boolean;
  readonly t: T;
  readonly onChange: (patch: Partial<StudioArticle>) => void;
  readonly onSelectLang?: (lang: string) => void;
  readonly onPublishArticle?: () => void;
  readonly onUnpublishArticle?: () => void;
  readonly onRepublishArticle?: () => void;
  readonly onSetupSite?: () => void;
  readonly onCopyPublicLink?: (url: string) => void;
  readonly onOpenPublicUrl?: (url: string) => void;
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
  siteReady = false,
  publishState = "draft",
  hasUnpublishedEdits = false,
  publicUrl = "",
  publishError = null,
  availableEditions,
  bg,
  ink,
  accent,
  mediaUrls,
  previewHtml,
  zen,
  closed,
  t,
  onChange,
  onSelectLang,
  onPublishArticle,
  onUnpublishArticle,
  onRepublishArticle,
  onSetupSite,
  onCopyPublicLink,
  onOpenPublicUrl,
  onBack,
  onToggleZen,
  onUploadImage,
  onAskUrl,
}: TiptapWriterProps): ReactNode {
  const [readerView, setReaderView] = useState(false);
  const [editingSlug, setEditingSlug] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const mediaUrlsRef = useRef(mediaUrls);
  mediaUrlsRef.current = mediaUrls;

  const isStandalone = Boolean(article.workId);
  const activeLang = article.lang || "en";
  const canMountDom = typeof window !== "undefined" && typeof document !== "undefined" && typeof document.createElement === "function";

  const initialHtml = useMemo(() => toEditorHtml(article.html || "<p></p>", mediaUrls), [article.html, mediaUrls]);

  const editor = useEditor(
    {
      immediatelyRender: canMountDom,
      editable: !closed,
      extensions: [
        StarterKit.configure({
          heading: { levels: [2, 3] },
          link: { openOnClick: false },
          blockquote: false,
          codeBlock: false,
          code: false,
          strike: false,
          horizontalRule: false,
        }),
        CitedBlockquote,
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
    },
    [activeLang],
  );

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
    if (!safe || safe.startsWith("mailto:")) return;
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
      .insertContent({ type: "image", attrs: { src: displaySrc, alt: "", caption: "" } })
      .run();
  };

  const activeQuoteCite = editor?.isActive("blockquote") ? String(editor.getAttributes("blockquote").cite ?? "") : null;

  const friendlyAddr = isStandalone
    ? publicUrl || (handle ? `/@${handle}/articles/${article.lastPublishedSlug || resolvedSlug}` : `/articles/${resolvedSlug}`)
    : handle
      ? `/@${handle}/${resolvedSlug}`
      : `/${resolvedSlug}`;
  const slugTakenText = t("This name is taken.", { $ctx: "Garden name (URL /@name): already taken by someone else" });
  const paletteStyle = {
    "--gs-paper-bg": bg,
    "--gs-paper-ink": ink,
    "--gs-paper-accent": accent,
  } as CSSProperties;

  const editionSet = useMemo(() => {
    const codes = new Set<string>([activeLang, ...Object.keys(article.editions ?? {}), ...(availableEditions ?? [])]);
    return [...codes];
  }, [activeLang, article.editions, availableEditions]);

  const missingLangOptions = EDITION_LANG_OPTIONS.filter((opt) => !editionSet.includes(opt.code));

  const statusBadgeLabel =
    publishState === "publishing"
      ? t("Publishing…")
      : publishState === "verifying"
        ? t("Verifying…")
        : publishState === "unpublished"
          ? t("Unpublished")
          : publishState === "published"
            ? hasUnpublishedEdits
              ? t("Published · Draft edits")
              : t("Published")
            : t("Draft");

  const primaryPublishLabel =
    publishState === "publishing"
      ? t("Publishing…")
      : publishState === "verifying"
        ? t("Retry")
        : publishState === "published"
          ? t("Publish update")
          : t("Publish article");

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
              onClick={() => editor?.chain().focus().toggleWrap("blockquote").run()}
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
          </div>
        ) : null}

        <div className="gs-writer-actions">
          <span className="gs-pill-muted" role="status">
            {t("Preview — visible only to you")}
          </span>
          <button type="button" className="gs-writer-pill" onClick={() => setReaderView(!readerView)}>
            {readerView ? <PenLine size={12} aria-hidden="true" /> : <Eye size={12} aria-hidden="true" />}
            <span>{readerView ? t("Keep Writing") : t("Reader View")}</span>
          </button>
          {isStandalone && !closed ? (
            publishState === "unpublished" && onRepublishArticle ? (
              <button type="button" className="gs-send-btn" onClick={onRepublishArticle}>
                <RotateCcw size={12} aria-hidden="true" />
                <span>{t("Republish")}</span>
              </button>
            ) : onPublishArticle ? (
              <button
                type="button"
                className="gs-send-btn"
                disabled={publishState === "publishing"}
                onClick={onPublishArticle}
              >
                {publishState === "verifying" ? <RefreshCw size={12} aria-hidden="true" /> : null}
                <span>{primaryPublishLabel}</span>
              </button>
            ) : null
          ) : null}
        </div>
      </div>

      {isStandalone && !siteReady && !closed ? (
        <div className="gs-writer-meta" role="status">
          <span className="gs-pill-muted">{t("Publish your Garden site first to publish articles publicly.")}</span>
          {onSetupSite ? (
            <button type="button" className="gs-writer-linkbtn" onClick={onSetupSite}>
              {t("Set up site")}
            </button>
          ) : null}
        </div>
      ) : null}

      {publishError ? (
        <div className="gs-writer-meta" role="alert">
          <span className="gs-pill-muted">{publishError}</span>
        </div>
      ) : null}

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
            {isStandalone ? (
              <>
                <span className="gs-writer-chip on" role="status">
                  {statusBadgeLabel}
                </span>
                {onSelectLang ? (
                  <div className="gs-chip-row" role="group" aria-label={t("Editions")}>
                    {editionSet.map((code) => {
                      const label = EDITION_LANG_OPTIONS.find((o) => o.code === code)?.label ?? code;
                      return (
                        <button
                          key={code}
                          type="button"
                          className={`gs-writer-chip${activeLang === code ? " on" : ""}`}
                          onClick={() => onSelectLang(code)}
                        >
                          {label}
                        </button>
                      );
                    })}
                    {!closed && missingLangOptions[0] ? (
                      <button
                        type="button"
                        className="gs-writer-chip"
                        title={t("Add translation")}
                        onClick={() => onSelectLang(missingLangOptions[0]!.code)}
                      >
                        <Plus size={11} aria-hidden="true" />
                        <span>{missingLangOptions[0]!.label}</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                {publishState === "published" && publicUrl ? (
                  <>
                    {onOpenPublicUrl ? (
                      <button type="button" className="gs-writer-chip" onClick={() => onOpenPublicUrl(publicUrl)}>
                        <ExternalLink size={11} aria-hidden="true" />
                        <span>{t("View article")}</span>
                      </button>
                    ) : null}
                    {onCopyPublicLink ? (
                      <button
                        type="button"
                        className="gs-writer-chip"
                        onClick={() => {
                          onCopyPublicLink(publicUrl);
                          setCopiedLink(true);
                          setTimeout(() => setCopiedLink(false), 1800);
                        }}
                      >
                        {copiedLink ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
                        <span>{copiedLink ? t("Copied") : t("Copy link")}</span>
                      </button>
                    ) : null}
                    {!closed && onUnpublishArticle ? (
                      <button type="button" className="gs-writer-chip" onClick={onUnpublishArticle}>
                        <EyeOff size={11} aria-hidden="true" />
                        <span>{t("Unpublish")}</span>
                      </button>
                    ) : null}
                  </>
                ) : null}
              </>
            ) : !closed ? (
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
            {!isStandalone && slugConflict ? (
              <span className="gs-pill-muted" role="status" data-slug-conflict={resolvedSlug}>
                {requestedSlug && requestedSlug !== resolvedSlug ? `${slugTakenText} → /${resolvedSlug}` : slugTakenText}
              </span>
            ) : null}
            {!isStandalone && !closed ? (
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

          {!closed && activeQuoteCite !== null ? (
            <div className="gs-writer-meta">
              <input
                type="text"
                className="gs-field-inp"
                value={activeQuoteCite}
                maxLength={200}
                placeholder={t("Quote citation (optional)…")}
                aria-label={t("Quote citation")}
                onChange={(e) => editor?.chain().focus().updateAttributes("blockquote", { cite: e.target.value }).run()}
              />
            </div>
          ) : null}

          <input
            type="text"
            className="gs-writer-title-inp"
            value={article.title}
            maxLength={200}
            disabled={closed}
            placeholder={t("Essay title…")}
            aria-label={t("Article title")}
            onChange={(e) => onChange({ title: e.target.value })}
          />

          <textarea
            className="gs-writer-sum-inp"
            rows={2}
            value={article.summary}
            maxLength={4000}
            disabled={closed}
            placeholder={t("Short summary (optional)…")}
            aria-label={t("Article summary")}
            onChange={(e) => onChange({ summary: e.target.value })}
          />

          <div className="gs-tiptap-surface">{canMountDom ? <EditorContent editor={editor} /> : null}</div>
        </article>
      )}
    </div>
  );
}

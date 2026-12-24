import { CAMERA_IMAGE_ACCEPT, formatMaterialClock, isImageFileLike, newKey, recapCueHref } from "@pol/app-kit";
import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import Placeholder from "@tiptap/extension-placeholder";
import {
  type Editor,
  EditorContent,
  Extension,
  type JSONContent,
  mergeAttributes,
  Node,
  NodeViewWrapper,
  type ReactNodeViewProps,
  ReactNodeViewRenderer,
  useEditor,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  ArrowDown,
  ArrowUp,
  Bold,
  Check,
  ChevronDown,
  Columns2,
  Copy,
  Crop,
  FolderOpen,
  GripVertical,
  Heading2,
  Heading3,
  ImagePlus,
  Italic,
  Link2,
  List,
  ListOrdered,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
  Quote,
  Redo2,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Undo2,
  Upload,
  X,
} from "lucide-react";
import {
  type ClipboardEvent,
  createContext,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import { articleToThreadSegments, draftHasArticleContent } from "../article.ts";
import {
  type ArticleBlock,
  type ArticleFigureWidth,
  articleParts,
  hasSlidePages,
  isImportableArticleMaterial,
  isVideoMime,
  type MaterialItem,
  type MediaAttachment,
  type MediaOrigin,
  materialEvent,
  type PostDeckChapter,
  type PostDraft,
  resolvedMaterialWorkKind,
  type TapeQuote,
} from "../model.ts";
import {
  blocksToTiptapDoc,
  measureArticleReading,
  parseFigureGallery,
  parseFigureMedia,
  serializeFigureGallery,
  serializeFigureMedia,
  tiptapDocToBlocks,
} from "./article-doc.ts";
import { cleanMaterialDisplayTitle, DRAG_MATERIAL_MIME, decodeDragPayload, mediaAttachmentFromItem } from "./article-reference.tsx";
import type { ArticlePreviews } from "./content.ts";
import { hydrateMaterialArticleBlocks, resolveSlideAttachment } from "./deck-slides.ts";
import type { PostTranslate } from "./loupe.tsx";
import { useManuscript } from "./manuscript.tsx";
import { formatCreatorSummary, importArticleMaterialLabel, importedArticleMaterialToast } from "./page.tsx";

export interface ArticleEditorHandle {
  readonly insertMediaAtCursor: (media: MediaAttachment, caption?: string, fromRef?: string) => void;
  readonly insertQuoteAtCursor: (text: string, cite?: string, fromRef?: string) => void;
  readonly insertTextAtCursor: (text: string, fromRef?: string) => void;
  readonly focusBody: () => void;
  readonly openMaterials?: (tab?: "photos") => void;
}

interface FigureHostContextValue {
  readonly t: PostTranslate;
  readonly copiedKey: string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onCopyImage: (media: MediaAttachment, blockId: string, url?: string) => void;
  readonly onCropFigure: (blockId: string, media: MediaAttachment, caption?: string) => void;
  readonly onPairFromArchive: (pos: number, topOffset: number) => void;
  readonly onReplaceFromArchive: (pos: number, topOffset: number) => void;
}

const FigureHostContext = createContext<FigureHostContextValue | null>(null);

function FigureMediaSlot(props: {
  readonly media: MediaAttachment;
  readonly alt: string;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
}): ReactNode {
  const { media, alt, useFile, onRememberUrl } = props;
  const url = useFile(media.cid, media.mime);
  const posterUrl = useFile(media.posterCid ?? "", media.posterMime ?? "image/jpeg");

  useEffect(() => {
    if (url) onRememberUrl(media.cid, media.mime, url);
  }, [media.cid, media.mime, onRememberUrl, url]);

  if (isVideoMime(media.mime)) {
    return url ? <video src={url} poster={posterUrl} muted controls playsInline /> : null;
  }
  return url ? <img src={url} alt={alt} draggable={false} /> : null;
}

function FigureCopyButton(props: {
  readonly media: MediaAttachment;
  readonly blockId: string;
  readonly copied: boolean;
  readonly host: FigureHostContextValue;
}): ReactNode {
  const { media, blockId, copied, host } = props;
  const mediaUrl = host.useFile(media.cid, media.mime);
  return (
    <button type="button" className="ps-sub-fig-btn" onClick={() => host.onCopyImage(media, blockId, mediaUrl)}>
      {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
      <span>{copied ? host.t("Copied") : host.t("Copy")}</span>
    </button>
  );
}

function keyedFigureMedia(list: readonly MediaAttachment[]): ReadonlyArray<{ readonly key: string; readonly media: MediaAttachment }> {
  const counts = new Map<string, number>();
  return list.map((media) => {
    const seen = (counts.get(media.cid) ?? 0) + 1;
    counts.set(media.cid, seen);
    return { key: `${media.cid}::${seen}`, media };
  });
}

function topLevelFigureInfo(
  editor: Editor,
  getPos: (() => number | undefined) | boolean,
): { readonly pos: number; readonly index: number; readonly canMoveUp: boolean; readonly canMoveDown: boolean } | undefined {
  if (typeof getPos !== "function") return undefined;
  const pos = getPos();
  if (typeof pos !== "number" || pos < 0 || pos > editor.state.doc.content.size) return undefined;
  const $pos = editor.state.doc.resolve(pos);
  if ($pos.depth !== 0) return undefined;
  const index = $pos.index(0);
  const childCount = editor.state.doc.childCount;
  if (index < 0 || index >= childCount) return undefined;
  const lastIdx = childCount - 1;
  const lastChild = editor.state.doc.child(lastIdx);
  const hasAutoTrailingEmpty = index === lastIdx - 1 && lastChild.type.name === "paragraph" && lastChild.content.size === 0;
  return {
    pos,
    index,
    canMoveUp: index > 0,
    canMoveDown: index < lastIdx && !hasAutoTrailingEmpty,
  };
}

function ArticleFigureNodeView(props: ReactNodeViewProps): ReactNode {
  const { node, selected, updateAttributes, deleteNode, editor, getPos } = props;
  const host = useContext(FigureHostContext);
  const [hovered, setHovered] = useState(false);
  const [captionFocused, setCaptionFocused] = useState(false);
  const [, setDocTick] = useState(0);
  const captionRef = useRef<HTMLTextAreaElement>(null);

  const attrs = node.attrs as {
    readonly blockId?: string;
    readonly mediaJson?: string;
    readonly galleryJson?: string;
    readonly caption?: string;
    readonly width?: string;
  };

  const primary = useMemo(() => parseFigureMedia(attrs.mediaJson), [attrs.mediaJson]);
  const gallery = useMemo(() => parseFigureGallery(attrs.galleryJson), [attrs.galleryJson]);
  const blockId = attrs.blockId || "fig";
  const width: ArticleFigureWidth = attrs.width === "wide" ? "wide" : "column";
  const caption = attrs.caption ?? "";

  useEffect(() => {
    const bump = () => setDocTick((v) => v + 1);
    editor.on("update", bump);
    return () => {
      editor.off("update", bump);
    };
  }, [editor]);

  useEffect(() => {
    const el = captionRef.current;
    if (!el) return;
    el.style.height = "auto";
    if (el.scrollHeight > 0) el.style.height = `${el.scrollHeight}px`;
  });

  if (!host || !primary) {
    return <NodeViewWrapper className="ps-sub-figure" />;
  }

  const allPhotos = keyedFigureMedia([primary, ...gallery]);
  const isActive = selected || hovered || captionFocused;
  const copied = host.copiedKey === `blk-img-${blockId}`;
  const moveInfo = topLevelFigureInfo(editor, getPos);
  const canMoveUp = moveInfo?.canMoveUp ?? false;
  const canMoveDown = moveInfo?.canMoveDown ?? false;

  const handleSelectFigure = (): void => {
    const pos = typeof getPos === "function" ? getPos() : undefined;
    if (pos !== undefined) editor.commands.setNodeSelection(pos);
  };

  const handleMoveFigure = (direction: -1 | 1): void => {
    const info = topLevelFigureInfo(editor, getPos);
    if (!info) return;
    const { doc } = editor.state;
    const movedNode = doc.child(info.index);
    if (direction === -1) {
      if (!info.canMoveUp) return;
      const prevNode = doc.child(info.index - 1);
      const targetPos = info.pos - prevNode.nodeSize;
      const lastIdx = doc.childCount - 1;
      const lastChild = doc.child(lastIdx);
      const dropTrailingEmpty =
        info.index === lastIdx - 1 &&
        lastChild.type.name === "paragraph" &&
        lastChild.content.size === 0 &&
        prevNode.type.name !== "articleFigure" &&
        prevNode.type.name !== "horizontalRule";
      const deleteEnd = dropTrailingEmpty ? info.pos + movedNode.nodeSize + lastChild.nodeSize : info.pos + movedNode.nodeSize;
      const tr = editor.state.tr.delete(info.pos, deleteEnd).insert(targetPos, movedNode);
      editor.view.dispatch(tr);
      editor.commands.setNodeSelection(targetPos);
      return;
    }
    if (!info.canMoveDown) return;
    const nextNode = doc.child(info.index + 1);
    const targetPos = info.pos + nextNode.nodeSize;
    const tr = editor.state.tr.delete(info.pos, info.pos + movedNode.nodeSize).insert(targetPos, movedNode);
    editor.view.dispatch(tr);
    editor.commands.setNodeSelection(targetPos);
  };

  const handleSplitGallery = (): void => {
    if (gallery.length === 0) return;
    const pos = typeof getPos === "function" ? getPos() : undefined;
    const rest = gallery;
    updateAttributes({ galleryJson: "" });
    if (pos !== undefined) {
      const insertNodes: JSONContent[] = rest.map((m, idx) => ({
        type: "articleFigure",
        attrs: {
          blockId: `${blockId}-g${idx + 1}`,
          mediaJson: serializeFigureMedia(m),
          galleryJson: "",
          caption: "",
          width: "column",
        },
      }));
      editor
        .chain()
        .insertContentAt(pos + node.nodeSize, insertNodes)
        .run();
    }
  };

  const computeAnchorOffset = (el: HTMLElement): number => {
    const figRect = el.closest("figure")?.getBoundingClientRect();
    const wrapRect = el.closest(".ps-substack-body-wrap")?.getBoundingClientRect();
    return figRect && wrapRect ? Math.max(0, Math.round(figRect.bottom - wrapRect.top + 8)) : 0;
  };

  return (
    <NodeViewWrapper
      as="figure"
      className={`ps-sub-figure${width === "wide" ? " wide" : ""}${selected ? " selected" : ""}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <div
        role="application"
        aria-label={caption || primary.alt || host.t("Photo")}
        className={allPhotos.length > 1 ? "ps-sub-gallery" : "ps-sub-frame"}
        data-count={Math.min(allPhotos.length, 3)}
        data-drag-handle=""
        draggable
        onClick={handleSelectFigure}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            handleSelectFigure();
          }
        }}
      >
        {allPhotos.map((entry) => (
          <div key={entry.key} className="ps-sub-photo-cell">
            <FigureMediaSlot
              media={entry.media}
              alt={caption || entry.media.alt || ""}
              useFile={host.useFile}
              onRememberUrl={host.onRememberUrl}
            />
          </div>
        ))}
      </div>

      {isActive ? (
        <div
          role="toolbar"
          aria-label={host.t("Photo")}
          className="ps-sub-fig-bar"
          contentEditable={false}
          onMouseDown={(e) => {
            if (!(e.target instanceof Element && e.target.closest(".ps-sub-fig-drag"))) {
              e.stopPropagation();
            }
          }}
          onDragStart={(e) => {
            if (!(e.target instanceof Element && e.target.closest(".ps-sub-fig-drag"))) {
              e.preventDefault();
              e.stopPropagation();
            }
          }}
        >
          <span className="ps-sub-fig-drag" data-drag-handle="" draggable title={host.t("Drag to reorder")}>
            <GripVertical size={13} aria-hidden="true" />
          </span>
          <button
            type="button"
            className="ps-sub-fig-btn"
            aria-label={host.t("Move up")}
            title={host.t("Move up")}
            disabled={!canMoveUp}
            onClick={() => handleMoveFigure(-1)}
          >
            <ArrowUp size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="ps-sub-fig-btn"
            aria-label={host.t("Move down")}
            title={host.t("Move down")}
            disabled={!canMoveDown}
            onClick={() => handleMoveFigure(1)}
          >
            <ArrowDown size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={`ps-sub-fig-btn${width === "column" ? " on" : ""}`}
            title={host.t("Column width")}
            onClick={() => updateAttributes({ width: "column" })}
          >
            <Minimize2 size={12} aria-hidden="true" />
            <span>{host.t("Column")}</span>
          </button>
          <button
            type="button"
            className={`ps-sub-fig-btn${width === "wide" ? " on" : ""}`}
            title={host.t("Wide")}
            onClick={() => updateAttributes({ width: "wide" })}
          >
            <Maximize2 size={12} aria-hidden="true" />
            <span>{host.t("Wide")}</span>
          </button>
          <button
            type="button"
            className="ps-sub-fig-btn"
            title={host.t("Replace")}
            onClick={(e) => {
              const pos = typeof getPos === "function" ? getPos() : undefined;
              if (pos !== undefined) host.onReplaceFromArchive(pos, computeAnchorOffset(e.currentTarget));
            }}
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>{host.t("Replace")}</span>
          </button>
          {!isVideoMime(primary.mime) && gallery.length < 2 ? (
            <button
              type="button"
              className="ps-sub-fig-btn"
              title={host.t("Pair Photo")}
              onClick={(e) => {
                const pos = typeof getPos === "function" ? getPos() : undefined;
                if (pos !== undefined) host.onPairFromArchive(pos, computeAnchorOffset(e.currentTarget));
              }}
            >
              <Columns2 size={12} aria-hidden="true" />
              <span>{host.t("Pair")}</span>
            </button>
          ) : null}
          {gallery.length > 0 ? (
            <button type="button" className="ps-sub-fig-btn" onClick={handleSplitGallery}>
              <span>{host.t("Split")}</span>
            </button>
          ) : null}
          {!isVideoMime(primary.mime) ? (
            <>
              {gallery.length === 0 ? (
                <button type="button" className="ps-sub-fig-btn" onClick={() => host.onCropFigure(blockId, primary, caption)}>
                  <Crop size={12} aria-hidden="true" />
                  <span>{host.t("Crop")}</span>
                </button>
              ) : null}
              <FigureCopyButton media={primary} blockId={blockId} copied={copied} host={host} />
            </>
          ) : null}
          <button type="button" className="ps-sub-fig-btn" aria-label={host.t("Remove")} title={host.t("Remove")} onClick={deleteNode}>
            <X size={13} aria-hidden="true" />
          </button>
        </div>
      ) : null}

      {caption || isActive ? (
        <textarea
          ref={captionRef}
          rows={1}
          draggable={false}
          className="ps-sub-caption"
          value={caption}
          placeholder={host.t("Write a caption (optional)…")}
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onFocus={() => setCaptionFocused(true)}
          onBlur={() => setCaptionFocused(false)}
          onChange={(e) => updateAttributes({ caption: e.target.value.replace(/\r?\n/g, " ") })}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" || e.key === "ArrowDown") {
              e.preventDefault();
              const pos = typeof getPos === "function" ? getPos() : undefined;
              if (pos !== undefined) {
                const target = Math.min(editor.state.doc.content.size, pos + node.nodeSize + 1);
                requestAnimationFrame(() => editor.commands.focus(target));
              } else {
                requestAnimationFrame(() => editor.commands.focus());
              }
            }
          }}
        />
      ) : null}
    </NodeViewWrapper>
  );
}

const ArticleFigureExtension = Node.create({
  name: "articleFigure",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,
  addAttributes() {
    return {
      blockId: { default: "" },
      mediaJson: { default: "" },
      galleryJson: { default: "" },
      caption: { default: "" },
      width: { default: "column" },
      slide: { default: null },
      timeLabel: { default: "" },
    };
  },
  parseHTML() {
    return [{ tag: "figure[data-article-figure]" }];
  },
  renderHTML({ HTMLAttributes }) {
    return ["figure", mergeAttributes(HTMLAttributes, { "data-article-figure": "true" })];
  },
  addNodeView() {
    return ReactNodeViewRenderer(ArticleFigureNodeView, { trackNodeViewPosition: true });
  },
});

const RecordingAnchor = Extension.create({
  name: "recordingAnchor",
  addGlobalAttributes() {
    return [
      {
        types: ["paragraph", "heading", "blockquote"],
        attributes: {
          timeLabel: {
            default: null,
            keepOnSplit: false,
            parseHTML: () => null,
            renderHTML: (attrs) => (attrs.timeLabel ? { "data-recording-time": String(attrs.timeLabel) } : {}),
          },
          slide: { default: null, rendered: false, keepOnSplit: false, parseHTML: () => null },
        },
      },
    ];
  },
});

const CitedBlockquote =
  StarterKit.options?.blockquote !== false
    ? Node.create({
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
      })
    : undefined;

function recordedQuotes(quote: Node, recording: string, label: string) {
  return quote.extend({
    addNodeView() {
      return ({ node }) => {
        const dom = document.createElement("blockquote");
        if (node.attrs.cite) dom.dataset.cite = node.attrs.cite;
        const time = node.attrs.timeLabel;
        if (!time) return { dom, contentDOM: dom };
        const cue = document.createElement("a");
        cue.href = recapCueHref(recording, time);
        cue.textContent = time;
        cue.title = label;
        cue.className = "ps-quote-time";
        cue.setAttribute("contenteditable", "false");
        const contentDOM = document.createElement("div");
        dom.append(cue, contentDOM);
        return { dom, contentDOM };
      };
    },
  });
}

function blocksSignature(blocks: readonly ArticleBlock[] | undefined): string {
  if (!blocks || blocks.length === 0) return "empty";
  return blocks
    .map(
      (b) =>
        `${b.id}:${b.kind}:${b.cover ?? ""}:${b.level ?? ""}:${b.timeLabel ?? ""}:${b.slide ?? ""}:${b.width ?? ""}:${b.media?.cid ?? ""}:${(b.gallery ?? []).map((g) => g.cid).join(",")}:${b.caption ?? ""}:${b.cite ?? ""}:${b.html ?? b.text ?? ""}`,
    )
    .join("||");
}

type InlineArchiveTab = "photos" | "slides" | "videos" | "replays" | "recaps" | "articles" | "audio" | "text";

interface BubbleToolbarState {
  readonly top: number;
  readonly left: number;
}

interface SubstackArticleEditorProps {
  readonly recordingRef?: string;
  readonly editorRef?: { current: ArticleEditorHandle | null };
  readonly draft: PostDraft;
  readonly activeLang?: string;
  readonly articlePreviews?: ArticlePreviews;
  readonly now: number;
  readonly aiAvailable: boolean;
  readonly polishing: boolean;
  readonly archiveMaterials: readonly MaterialItem[];
  readonly privateMaterials: readonly MaterialItem[];
  readonly tapeQuotes: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly copiedKey: string;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly focused?: boolean;
  readonly onOpenSettings?: () => void;
  readonly onOpenSourceInSidebar: (item: MaterialItem) => void;
  readonly onChangeDraft: (next: PostDraft, undoLabel?: string) => void;
  readonly onPolishArticle: () => void;
  readonly onTriggerFileUpload: () => void;
  readonly onAttachFile: (file: File) => Promise<MediaAttachment>;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onLoadQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly onToast?: (message: string) => void;
  readonly onLoadDeckChapters?: (itemId: string, preferredLang?: string) => Promise<readonly PostDeckChapter[]>;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly onCopyImage: (media: MediaAttachment, blockId: string, url?: string) => void;
  readonly onCropFigure: (blockId: string, media: MediaAttachment, caption?: string) => void;
}

export function SubstackArticleEditor(props: SubstackArticleEditorProps): ReactNode {
  const {
    editorRef,
    draft,
    activeLang,
    articlePreviews,
    now,
    aiAvailable,
    polishing,
    archiveMaterials,
    privateMaterials,
    tapeQuotes,
    copiedKey,
    t,
    useFile,
    onRememberUrl,
    focused,
    onOpenSettings,
    onOpenSourceInSidebar,
    onChangeDraft,
    onPolishArticle,
    onTriggerFileUpload,
    onAttachFile,
    onSaveMedia,
    onLoadQuotes,
    onToast,
    onLoadDeckChapters,
    onReadMaterialFile,
    onCopyImage,
    onCropFigure,
  } = props;

  const titleRef = useRef<HTMLTextAreaElement>(null);
  const leadRef = useRef<HTMLTextAreaElement>(null);
  const bodyWrapRef = useRef<HTMLDivElement>(null);
  const pairFileInputRef = useRef<HTMLInputElement>(null);
  const inlineTrayRef = useRef<HTMLElement>(null);
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const lastDraftIdRef = useRef(draft.id);
  const lastEmittedSigRef = useRef(blocksSignature(draft.blocks));
  const emittedSigsRef = useRef<Set<string>>(new Set([blocksSignature(draft.blocks)]));
  const lastCursorPosRef = useRef<number | null>(null);
  const slashTriggeredRef = useRef(false);

  const [plusTop, setPlusTop] = useState(4);
  const [trayTop, setTrayTop] = useState(36);
  const [onEmptyLine, setOnEmptyLine] = useState(true);
  const [inlineTrayOpen, setInlineTrayOpen] = useState(false);
  const [inlineTab, setInlineTab] = useState<InlineArchiveTab>("photos");
  const [inlineSearch, setInlineSearch] = useState("");
  const [inlineLimit, setInlineLimit] = useState(12);
  const [moreOpen, setMoreOpen] = useState(false);
  const inlineTrigger = useRef<HTMLButtonElement | null>(null);
  const mainTabs = [
    ["photos", t("Photos")],
    ["replays", t("Replays")],
    ["audio", t("Audio")],
  ] as const;
  const otherTabs = [
    ["recaps", t("Recaps")],
    ["articles", t("Articles")],
    ["slides", t("Slides")],
    ["videos", t("Videos")],
    ["text", t("Text")],
  ] as const;
  const moreTab = otherTabs.find(([id]) => id === inlineTab);
  const selectTab = (tab: InlineArchiveTab) => {
    setInlineTab(tab);
    setMoreOpen(false);
    setInlineLimit(12);
    setExpandedDeckId("");
  };
  const closeTray = () => {
    setInlineTrayOpen(false);
    setPairTargetPos(null);
    setReplaceTargetPos(null);
    setMoreOpen(false);
    inlineTrigger.current?.focus({ preventScroll: true });
  };
  const [pairTargetPos, setPairTargetPos] = useState<number | null>(null);
  const [replaceTargetPos, setReplaceTargetPos] = useState<number | null>(null);
  const [expandedDeckId, setExpandedDeckId] = useState("");
  const [importingItemId, setImportingItemId] = useState("");
  const [inlineQuotesCache, setInlineQuotesCache] = useState<Readonly<Record<string, readonly TapeQuote[]>>>({});
  const [bubble, setBubble] = useState<BubbleToolbarState | null>(null);
  const [linkInputOpen, setLinkInputOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [activeQuotePos, setActiveQuotePos] = useState<number | null>(null);
  const [activeQuoteCite, setActiveQuoteCite] = useState("");
  const [dropActive, setDropActive] = useState(false);

  const syncEditorUiState = useCallback((ed: Editor) => {
    const { selection, doc } = ed.state;
    lastCursorPosRef.current = selection.from;
    const $from = selection.$from;

    let quoteFoundPos: number | null = null;
    let quoteCiteVal = "";
    for (let d = $from.depth; d >= 1; d--) {
      const ancestor = $from.node(d);
      if (ancestor.type.name === "blockquote") {
        quoteFoundPos = $from.before(d);
        quoteCiteVal = String(ancestor.attrs?.cite ?? "");
        break;
      }
    }
    setActiveQuotePos(quoteFoundPos);
    setActiveQuoteCite(quoteCiteVal);

    const parent = $from.parent;
    const isTopPara = $from.depth === 1 && parent.type.name === "paragraph";
    const textVal = parent.textContent;
    const emptyPara = isTopPara && textVal.length === 0;
    setOnEmptyLine(emptyPara);

    let computedLineTop = 4;
    const wrapEl = bodyWrapRef.current;
    if (wrapEl) {
      try {
        const coords = ed.view.coordsAtPos(selection.from);
        const wrapRect = wrapEl.getBoundingClientRect();
        if (coords.top > 0 && wrapRect.height > 0) {
          computedLineTop = Math.max(0, Math.round(coords.top - wrapRect.top - 2));
          setPlusTop(computedLineTop);
        }
      } catch {}
    }

    if (isTopPara && textVal === "/" && !slashTriggeredRef.current) {
      slashTriggeredRef.current = true;
      ed.commands.deleteRange({ from: $from.start(), to: $from.end() });
      setPairTargetPos(null);
      setReplaceTargetPos(null);
      setTrayTop(computedLineTop + 34);
      setInlineTrayOpen(true);
    } else if (textVal !== "/") {
      slashTriggeredRef.current = false;
    }

    const isNodeSel = "node" in selection && Boolean((selection as { node?: unknown }).node);
    const selectedText = !isNodeSel && !selection.empty ? doc.textBetween(selection.from, selection.to, " ").trim() : "";
    if (!isNodeSel && selectedText.length > 0 && wrapEl) {
      try {
        const startC = ed.view.coordsAtPos(selection.from);
        const endC = ed.view.coordsAtPos(selection.to);
        const wrapRect = wrapEl.getBoundingClientRect();
        if (startC.top > 0 && wrapRect.width > 0) {
          const midX = (startC.left + endC.right) / 2 - wrapRect.left;
          const topY = Math.min(startC.top, endC.top) - wrapRect.top - 52;
          setBubble({
            left: Math.max(88, Math.min(wrapRect.width - 88, Math.round(midX))),
            top: Math.round(topY),
          });
          return;
        }
      } catch {}
    }
    setBubble(null);
  }, []);

  const emitBlocksFromEditor = useCallback(
    (ed: Editor, extraFromRef?: string, undoLabel?: string) => {
      const cur = draftRef.current;
      const nextBlocks = tiptapDocToBlocks(ed.getJSON(), now || Date.now(), cur.blocks);
      const sig = blocksSignature(nextBlocks);
      lastEmittedSigRef.current = sig;
      const seen = emittedSigsRef.current;
      seen.add(sig);
      if (seen.size > 48) {
        const oldest = seen.values().next().value;
        if (oldest !== undefined) seen.delete(oldest);
      }
      const nextFrom = extraFromRef ? [...new Set([...(cur.from ?? []), extraFromRef])] : cur.from;
      onChangeDraft(
        {
          ...cur,
          blocks: nextBlocks,
          ...(nextFrom ? { from: nextFrom } : {}),
        },
        undoLabel,
      );
    },
    [now, onChangeDraft],
  );

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [2, 3] },
        ...(CitedBlockquote ? { blockquote: false } : {}),
        link: { openOnClick: false },
        dropcursor: {
          color: "var(--ui-accent)",
          width: 2,
          class: "ps-dropcursor",
        },
      }),
      ...(CitedBlockquote
        ? [props.recordingRef ? recordedQuotes(CitedBlockquote, props.recordingRef, t("Listen to quotes")) : CitedBlockquote]
        : []),
      ArticleFigureExtension,
      RecordingAnchor,
      Placeholder.configure({
        placeholder: t("Start writing, or press / to insert from Archive…"),
      }),
    ],
    [t, props.recordingRef],
  );

  const editor = useEditor({
    extensions,
    content: blocksToTiptapDoc(draft.blocks),
    onUpdate({ editor: ed }) {
      syncEditorUiState(ed);
      emitBlocksFromEditor(ed);
    },
    onSelectionUpdate({ editor: ed }) {
      syncEditorUiState(ed);
    },
  });

  useEffect(() => {
    if (!editor) return;
    const incomingSig = blocksSignature(draft.blocks);
    const switchedDraft = draft.id !== lastDraftIdRef.current;
    if (switchedDraft) {
      lastDraftIdRef.current = draft.id;
      lastEmittedSigRef.current = incomingSig;
      emittedSigsRef.current = new Set([incomingSig]);
      editor.commands.setContent(blocksToTiptapDoc(draft.blocks), { emitUpdate: false });
      setInlineTrayOpen(false);
      setPairTargetPos(null);
      setReplaceTargetPos(null);
      setBubble(null);
      return;
    }
    if (!editor.isFocused && !emittedSigsRef.current.has(incomingSig) && incomingSig !== lastEmittedSigRef.current) {
      lastEmittedSigRef.current = incomingSig;
      emittedSigsRef.current.add(incomingSig);
      editor.commands.setContent(blocksToTiptapDoc(draft.blocks), { emitUpdate: false });
      setPairTargetPos(null);
      setReplaceTargetPos(null);
      setBubble(null);
    }
  }, [draft.blocks, draft.id, editor]);

  const titleVal = draft.title ?? "";
  const leadVal = draft.lead ?? "";
  useEffect(() => {
    if (titleRef.current && titleVal.length >= 0) {
      titleRef.current.style.height = "auto";
      if (titleRef.current.scrollHeight > 0) titleRef.current.style.height = `${titleRef.current.scrollHeight}px`;
    }
    if (leadRef.current && leadVal.length >= 0) {
      leadRef.current.style.height = "auto";
      if (leadRef.current.scrollHeight > 0) leadRef.current.style.height = `${leadRef.current.scrollHeight}px`;
    }
  }, [leadVal, titleVal]);

  const insertMediaNode = useCallback(
    (media: MediaAttachment, caption?: string, fromRef?: string, explicitPos?: number) => {
      if (!editor) return;
      if (replaceTargetPos !== null) {
        const targetNode = editor.state.doc.nodeAt(replaceTargetPos);
        if (targetNode && targetNode.type.name === "articleFigure") {
          const tr = editor.state.tr.setNodeMarkup(replaceTargetPos, undefined, {
            ...targetNode.attrs,
            mediaJson: serializeFigureMedia(media),
          });
          editor.view.dispatch(tr);
          editor.commands.setNodeSelection(replaceTargetPos);
          setReplaceTargetPos(null);
          setPairTargetPos(null);
          setInlineTrayOpen(false);
          emitBlocksFromEditor(editor, fromRef ?? media.fromRef, t("Replaced image"));
          return;
        }
        setReplaceTargetPos(null);
      }
      if (pairTargetPos !== null && !isVideoMime(media.mime)) {
        const targetNode = editor.state.doc.nodeAt(pairTargetPos);
        if (targetNode && targetNode.type.name === "articleFigure") {
          const existingGallery = parseFigureGallery(targetNode.attrs.galleryJson);
          const nextGallery = [...existingGallery, media].slice(0, 2);
          const tr = editor.state.tr.setNodeMarkup(pairTargetPos, undefined, {
            ...targetNode.attrs,
            galleryJson: serializeFigureGallery(nextGallery),
          });
          editor.view.dispatch(tr);
          setPairTargetPos(null);
          setReplaceTargetPos(null);
          setInlineTrayOpen(false);
          emitBlocksFromEditor(editor, fromRef ?? media.fromRef, t("Paired photo"));
          return;
        }
      }

      const blockId = newKey((now || Date.now()) + Math.floor(Math.random() * 1000), "bi");
      const figNode: JSONContent = {
        type: "articleFigure",
        attrs: {
          blockId,
          mediaJson: serializeFigureMedia(media),
          galleryJson: "",
          caption: caption ?? "",
          width: "column",
        },
      };
      const targetPos = explicitPos ?? lastCursorPosRef.current;
      if (targetPos !== null && targetPos >= 0 && targetPos <= editor.state.doc.content.size) {
        editor
          .chain()
          .focus(targetPos)
          .insertContent([figNode, { type: "paragraph" }])
          .run();
      } else {
        editor
          .chain()
          .focus("end")
          .insertContent([figNode, { type: "paragraph" }])
          .run();
      }
      setInlineTrayOpen(false);
      setPairTargetPos(null);
      setReplaceTargetPos(null);
      emitBlocksFromEditor(editor, fromRef ?? media.fromRef, t("Inserted image"));
    },
    [editor, emitBlocksFromEditor, now, pairTargetPos, replaceTargetPos, t],
  );

  const insertQuoteNode = useCallback(
    (text: string, cite?: string, fromRef?: string, explicitPos?: number) => {
      if (!editor) return;
      const clean = text.trim().replace(/^[「“"]+|[」”"]+$/g, "");
      if (!clean) return;
      const quoteNode: JSONContent = {
        type: "blockquote",
        attrs: { cite: cite ?? "" },
        content: [{ type: "paragraph", content: [{ type: "text", text: clean }] }],
      };
      const targetPos = explicitPos ?? lastCursorPosRef.current;
      if (targetPos !== null && targetPos >= 0 && targetPos <= editor.state.doc.content.size) {
        editor
          .chain()
          .focus(targetPos)
          .insertContent([quoteNode, { type: "paragraph" }])
          .run();
      } else {
        editor
          .chain()
          .focus("end")
          .insertContent([quoteNode, { type: "paragraph" }])
          .run();
      }
      setInlineTrayOpen(false);
      emitBlocksFromEditor(editor, fromRef, t("Clipped to article"));
    },
    [editor, emitBlocksFromEditor, t],
  );

  const insertTextNode = useCallback(
    (text: string, fromRef?: string, explicitPos?: number) => {
      if (!editor) return;
      const clean = text.trim();
      if (!clean) return;
      const paras: JSONContent[] = clean
        .split(/\n{2,}/)
        .map((p) => p.trim())
        .filter(Boolean)
        .map((p) => ({
          type: "paragraph",
          content: [{ type: "text", text: p }],
        }));
      if (paras.length === 0) return;
      const targetPos = explicitPos ?? lastCursorPosRef.current;
      if (targetPos !== null && targetPos >= 0 && targetPos <= editor.state.doc.content.size) {
        editor.chain().focus(targetPos).insertContent(paras).run();
      } else {
        editor.chain().focus("end").insertContent(paras).run();
      }
      setInlineTrayOpen(false);
      emitBlocksFromEditor(editor, fromRef, t("Clipped to article"));
    },
    [editor, emitBlocksFromEditor, t],
  );

  useImperativeHandle(
    editorRef,
    () => ({
      insertMediaAtCursor: (media, caption, fromRef) => insertMediaNode(media, caption, fromRef),
      insertQuoteAtCursor: (text, cite, fromRef) => insertQuoteNode(text, cite, fromRef),
      insertTextAtCursor: (text, fromRef) => insertTextNode(text, fromRef),
      focusBody: () => {
        editor?.commands.focus("start");
      },
      openMaterials: (tab) => {
        setPairTargetPos(null);
        setReplaceTargetPos(null);
        if (tab) setInlineTab(tab);
        setInlineTrayOpen(true);
      },
    }),
    [editor, insertMediaNode, insertQuoteNode, insertTextNode],
  );

  const handleApplyLink = (): void => {
    if (!editor) return;
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      setLinkInputOpen(false);
      return;
    }
    const href = /^(?:https?:\/\/|mailto:|\/)/i.test(trimmed) ? trimmed : `https://${trimmed}`;
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
    setLinkInputOpen(false);
    setLinkDraft("");
  };

  const handleOpenLinkInput = (): void => {
    if (!editor) return;
    const currentHref = String(editor.getAttributes("link").href ?? "");
    setLinkDraft(currentHref);
    setLinkInputOpen((v) => !v);
  };

  const handleUpdateQuoteCite = (nextCite: string): void => {
    setActiveQuoteCite(nextCite);
    if (!editor || activeQuotePos === null) return;
    const node = editor.state.doc.nodeAt(activeQuotePos);
    if (node?.type.name !== "blockquote") return;
    const tr = editor.state.tr.setNodeMarkup(activeQuotePos, undefined, {
      ...node.attrs,
      cite: nextCite,
    });
    editor.view.dispatch(tr);
    emitBlocksFromEditor(editor);
  };

  const handlePaste = async (e: ClipboardEvent<HTMLDivElement>): Promise<void> => {
    const files = e.clipboardData?.files ? [...e.clipboardData.files] : [];
    const mediaFiles = files.filter((f) => isImageFileLike(f) || f.type.startsWith("video/"));
    if (mediaFiles.length === 0) return;
    e.preventDefault();
    for (const file of mediaFiles) {
      const uploaded = await onAttachFile(file);
      insertMediaNode(uploaded);
    }
  };

  const handleDrop = async (e: DragEvent<HTMLDivElement>): Promise<void> => {
    setDropActive(false);
    const hasArchive = e.dataTransfer?.types?.includes(DRAG_MATERIAL_MIME) ?? false;
    const files = e.dataTransfer?.files ? [...e.dataTransfer.files] : [];
    const mediaFiles = files.filter((f) => isImageFileLike(f) || f.type.startsWith("video/"));
    if (!hasArchive && mediaFiles.length === 0) return;

    let dropPos: number | undefined;
    if (editor) {
      try {
        const hit = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
        if (hit) dropPos = hit.pos;
      } catch {}
    }

    if (hasArchive) {
      const archivePayload = decodeDragPayload(e.dataTransfer);
      if (archivePayload) {
        e.preventDefault();
        if (archivePayload.kind === "media") {
          insertMediaNode(archivePayload.media, archivePayload.caption, archivePayload.media.fromRef, dropPos);
        } else if (archivePayload.kind === "quote") {
          insertQuoteNode(archivePayload.text, archivePayload.cite, archivePayload.fromRef, dropPos);
        } else {
          insertTextNode(archivePayload.text, archivePayload.fromRef, dropPos);
        }
      }
      return;
    }

    e.preventDefault();
    for (const file of mediaFiles) {
      const uploaded = await onAttachFile(file);
      insertMediaNode(uploaded, undefined, undefined, dropPos);
    }
  };

  const allMaterials = useMemo(() => [...archiveMaterials, ...privateMaterials], [archiveMaterials, privateMaterials]);

  const handleInlineImportArticleMaterial = useCallback(
    async (item: MaterialItem, preferredLang?: string): Promise<void> => {
      if (!isImportableArticleMaterial(item) || importingItemId) return;
      const sourceDraftId = draftRef.current.id;
      setImportingItemId(item.id);
      try {
        const ts = now || Date.now();
        const hydrated = await hydrateMaterialArticleBlocks({
          item,
          ...(preferredLang !== undefined ? { preferredLang } : {}),
          allMaterials,
          now: ts,
          ...(onLoadDeckChapters ? { loadDeckChapters: onLoadDeckChapters } : {}),
          ...(onReadMaterialFile ? { readMaterialFile: onReadMaterialFile } : {}),
          saveMedia: onSaveMedia,
        });
        const cur = draftRef.current;
        if (cur.id !== sourceDraftId) return;
        const mergedFrom = [...new Set([...(cur.from ?? []), ...hydrated.fromRefs])];
        const event = materialEvent(item);
        const toastMsg = importedArticleMaterialToast(item, t);

        if (!draftHasArticleContent(cur)) {
          const nextBlocks = hydrated.blocks;
          const sig = blocksSignature(nextBlocks);
          lastEmittedSigRef.current = sig;
          emittedSigsRef.current.add(sig);
          editor?.commands.setContent(blocksToTiptapDoc(nextBlocks), { emitUpdate: false });
          setInlineTrayOpen(false);
          setPairTargetPos(null);
          setReplaceTargetPos(null);
          const nextDraft: PostDraft = {
            ...cur,
            ...(cur.creator?.length || cur.creditText || cur.agent || cur.contributor || cur.translator ? {} : hydrated.credits),
            workKind: hydrated.workKind,
            ...(hydrated.lang ? { lang: hydrated.lang, editionSource: item.ref } : {}),
            format: "article",
            title: hydrated.title,
            subtitle: hydrated.subtitle ?? "",
            lead: hydrated.lead,
            blocks: nextBlocks,
            segments: articleToThreadSegments({ ...hydrated, segments: [] }, ts + 50),
            ...(event && !cur.event ? { event } : {}),
            from: mergedFrom,
          };
          onChangeDraft(nextDraft, toastMsg);
          onToast?.(toastMsg);
          return;
        }

        const inlineBlocks: ArticleBlock[] = [];
        if (hydrated.title && hydrated.title !== cur.title && hydrated.blocks[0]?.text !== hydrated.title) {
          inlineBlocks.push({
            id: newKey(ts + 1, "bh"),
            kind: "heading",
            level: 2,
            text: hydrated.title,
          });
        }
        for (const b of hydrated.blocks) {
          inlineBlocks.push(b.cover ? { ...b, cover: false } : b);
        }

        if (editor) {
          const docNodes = blocksToTiptapDoc(inlineBlocks).content ?? [];
          const targetPos = lastCursorPosRef.current;
          if (targetPos !== null && targetPos >= 0 && targetPos <= editor.state.doc.content.size) {
            editor.chain().focus(targetPos).insertContent(docNodes).run();
          } else {
            editor.chain().focus("end").insertContent(docNodes).run();
          }
          setInlineTrayOpen(false);
          setPairTargetPos(null);
          setReplaceTargetPos(null);
          const nextBlocks = tiptapDocToBlocks(editor.getJSON(), ts, [...(cur.blocks ?? []), ...inlineBlocks]);
          const sig = blocksSignature(nextBlocks);
          lastEmittedSigRef.current = sig;
          emittedSigsRef.current.add(sig);
          onChangeDraft(
            {
              ...cur,
              blocks: nextBlocks,
              from: mergedFrom,
            },
            toastMsg,
          );
          onToast?.(toastMsg);
          return;
        }

        setInlineTrayOpen(false);
        setPairTargetPos(null);
        setReplaceTargetPos(null);
        const combinedBlocks = [...(cur.blocks ?? []), ...inlineBlocks];
        onChangeDraft(
          {
            ...cur,
            blocks: combinedBlocks,
            from: mergedFrom,
          },
          toastMsg,
        );
        onToast?.(toastMsg);
      } catch (err) {
        onToast?.(err instanceof Error ? err.message : String(err));
      } finally {
        setImportingItemId("");
      }
    },
    [allMaterials, editor, importingItemId, now, onChangeDraft, onLoadDeckChapters, onReadMaterialFile, onSaveMedia, onToast, t],
  );

  const inlineFiltered = useMemo(() => {
    const q = inlineSearch.trim().toLowerCase();
    return allMaterials.filter((m) => {
      const wk = resolvedMaterialWorkKind(m);
      if (inlineTab === "photos" && (isImportableArticleMaterial(m) || hasSlidePages(m) || wk === "replay" || m.kind !== "image")) {
        return false;
      }
      if (inlineTab === "slides" && !hasSlidePages(m)) return false;
      if (inlineTab === "replays" && m.deck === undefined && wk !== "replay") return false;
      if (inlineTab === "videos" && m.kind !== "video") return false;
      if (inlineTab === "recaps" && (m.article === undefined || wk !== "recap")) return false;
      if (inlineTab === "articles" && ((m.article === undefined && m.publication === undefined) || wk !== "article")) return false;
      if (inlineTab === "audio" && m.kind !== "audio") return false;
      if (inlineTab === "text" && wk !== "text" && wk !== "transcript" && wk !== "link" && wk !== "file") return false;
      if (!q) return true;
      return (
        m.title.toLowerCase().includes(q) ||
        m.excerpt.toLowerCase().includes(q) ||
        Boolean(m.eventTitle?.toLowerCase().includes(q)) ||
        Boolean(m.channelTitle?.toLowerCase().includes(q)) ||
        (m.fullText?.toLowerCase().includes(q) ?? false) ||
        (m.inlineQuotes?.some((qt) => qt.text.toLowerCase().includes(q) || qt.speaker.toLowerCase().includes(q)) ?? false)
      );
    });
  }, [allMaterials, inlineSearch, inlineTab]);

  useEffect(() => {
    if (!inlineTrayOpen || inlineTab !== "audio") return;
    for (const item of inlineFiltered.slice(0, inlineLimit)) {
      if (tapeQuotes[item.id] || inlineQuotesCache[item.id]) continue;
      void onLoadQuotes(item.id)
        .then((loaded) => {
          setInlineQuotesCache((prev) => ({ ...prev, [item.id]: loaded }));
        })
        .catch(() => {});
    }
  }, [inlineFiltered, inlineLimit, inlineQuotesCache, inlineTab, inlineTrayOpen, onLoadQuotes, tapeQuotes]);

  const reading = useMemo(() => measureArticleReading(draft.title, draft.lead, draft.blocks), [draft.blocks, draft.lead, draft.title]);
  const { cover } = articleParts(draft.blocks);

  const figureHost = useMemo<FigureHostContextValue>(
    () => ({
      t,
      copiedKey,
      useFile,
      onRememberUrl,
      onCopyImage,
      onCropFigure,
      onPairFromArchive: (pos: number, topOffset: number) => {
        setReplaceTargetPos(null);
        setPairTargetPos(pos);
        setInlineTab("photos");
        if (topOffset > 0) setTrayTop(topOffset);
        setInlineTrayOpen(true);
      },
      onReplaceFromArchive: (pos: number, topOffset: number) => {
        setPairTargetPos(null);
        setReplaceTargetPos(pos);
        setInlineTab("photos");
        if (topOffset > 0) setTrayTop(topOffset);
        setInlineTrayOpen(true);
      },
    }),
    [copiedKey, onCopyImage, onCropFigure, onRememberUrl, t, useFile],
  );

  useEffect(() => {
    if (!inlineTrayOpen || focused || trayTop < 0) return;
    const tray = inlineTrayRef.current;
    if (!tray) return;
    tray.querySelector<HTMLButtonElement>(".ps-cat-pill.on, .ps-tray-more.on")?.focus({ preventScroll: true });
    tray.scrollIntoView?.({
      block: "nearest",
      behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }, [focused, inlineTrayOpen, trayTop]);

  const handleTitleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" || (e.key === "ArrowDown" && e.currentTarget.selectionStart === e.currentTarget.value.length)) {
      e.preventDefault();
      requestAnimationFrame(() => leadRef.current?.focus());
    }
  };

  const handleLeadKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" || (e.key === "ArrowDown" && e.currentTarget.selectionStart === e.currentTarget.value.length)) {
      e.preventDefault();
      requestAnimationFrame(() => editor?.commands.focus("start"));
      return;
    }
    if (e.key === "Backspace" && e.currentTarget.value === "") {
      e.preventDefault();
      const titleEl = titleRef.current;
      if (titleEl) {
        requestAnimationFrame(() => {
          titleEl.focus();
          titleEl.setSelectionRange(titleEl.value.length, titleEl.value.length);
        });
      }
    }
  };

  return (
    <div
      role="application"
      aria-label={t("Article")}
      className={`ps-substack-desk${dropActive ? " drop-active" : ""}${inlineTrayOpen ? " has-tray" : ""}`}
      onKeyDown={(e) => {
        if (
          e.key === "Escape" &&
          inlineTrayOpen &&
          !moreOpen &&
          !e.defaultPrevented &&
          e.target instanceof globalThis.Node &&
          inlineTrayRef.current?.contains(e.target)
        ) {
          e.stopPropagation();
          closeTray();
        }
      }}
      onDragOver={(e) => {
        if (e.dataTransfer.types.includes(DRAG_MATERIAL_MIME) || e.dataTransfer.types.includes("Files")) {
          e.preventDefault();
          setDropActive(true);
        }
      }}
      onDragLeave={(e) => {
        if (e.currentTarget === e.target) setDropActive(false);
      }}
      onDrop={(e) => void handleDrop(e)}
      onPaste={(e) => void handlePaste(e)}
    >
      <input
        ref={pairFileInputRef}
        type="file"
        accept={CAMERA_IMAGE_ACCEPT}
        style={{ display: "none" }}
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          void onAttachFile(file).then((uploaded) => {
            insertMediaNode(uploaded);
          });
        }}
      />
      <div className="ps-substack-main">
        <div className="ps-substack-bar" role="toolbar" aria-label={t("Formatting")}>
          <div className="ps-substack-fmt" data-hscroll="true">
            <button
              type="button"
              className="ps-ed-tool"
              title={t("Undo")}
              aria-label={t("Undo")}
              disabled={!editor?.can().undo()}
              onClick={() => editor?.chain().focus().undo().run()}
            >
              <Undo2 size={14.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ps-ed-tool"
              title={t("Redo")}
              aria-label={t("Redo")}
              disabled={!editor?.can().redo()}
              onClick={() => editor?.chain().focus().redo().run()}
            >
              <Redo2 size={14.5} aria-hidden="true" />
            </button>
            <span className="ps-ed-sep" />
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("heading", { level: 2 }) ? " on" : ""}`}
              title={t("Heading")}
              aria-label={t("Heading")}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
            >
              <Heading2 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("heading", { level: 3 }) ? " on" : ""}`}
              title={t("Subheading")}
              aria-label={t("Subheading")}
              onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
            >
              <Heading3 size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("bold") ? " on" : ""}`}
              title={t("Bold")}
              aria-label={t("Bold")}
              onClick={() => editor?.chain().focus().toggleBold().run()}
            >
              <Bold size={14.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("italic") ? " on" : ""}`}
              title={t("Italic")}
              aria-label={t("Italic")}
              onClick={() => editor?.chain().focus().toggleItalic().run()}
            >
              <Italic size={14.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("blockquote") ? " on" : ""}`}
              title={t("Quote")}
              aria-label={t("Quote")}
              onClick={() => editor?.chain().focus().toggleWrap("blockquote").run()}
            >
              <Quote size={14.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("bulletList") ? " on" : ""}`}
              title={t("Bullet list")}
              aria-label={t("Bullet list")}
              onClick={() => editor?.chain().focus().toggleBulletList().run()}
            >
              <List size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("orderedList") ? " on" : ""}`}
              title={t("Numbered list")}
              aria-label={t("Numbered list")}
              onClick={() => editor?.chain().focus().toggleOrderedList().run()}
            >
              <ListOrdered size={15} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`ps-ed-tool${editor?.isActive("link") || linkInputOpen ? " on" : ""}`}
              title={t("Link")}
              aria-label={t("Link")}
              onClick={handleOpenLinkInput}
            >
              <Link2 size={14.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="ps-ed-tool"
              title={t("Divider")}
              aria-label={t("Divider")}
              onClick={() => editor?.chain().focus().setHorizontalRule().run()}
            >
              <Minus size={14.5} aria-hidden="true" />
            </button>

            <span className="ps-ed-sep" />

            <button type="button" className="ps-ed-tool" title={t("Photo")} aria-label={t("Photo")} onClick={onTriggerFileUpload}>
              <ImagePlus size={14.5} aria-hidden="true" />
            </button>
            {aiAvailable ? (
              <>
                <span className="ps-ed-sep" />
                <button type="button" className="ps-ed-tool accent" disabled={polishing} onClick={onPolishArticle}>
                  <Sparkles size={14} aria-hidden="true" />
                  <span>{polishing ? t("Polishing…") : t("Polish")}</span>
                </button>
              </>
            ) : null}
          </div>

          <div className="ps-substack-bar-right">
            {reading.units > 0 ? <span className="ps-ed-meter ps-hide-mob">{t("{n} min read", { n: reading.minutes })}</span> : null}
          </div>
        </div>

        {linkInputOpen ? (
          <div className="ps-link-bar">
            <input
              type="url"
              className="ps-search-input"
              value={linkDraft}
              onChange={(e) => setLinkDraft(e.target.value)}
              placeholder="https://…"
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  handleApplyLink();
                } else if (e.key === "Escape") {
                  setLinkInputOpen(false);
                }
              }}
            />
            <button type="button" className="ps-mat-btn accent" onClick={handleApplyLink}>
              {t("Apply")}
            </button>
            {editor?.isActive("link") ? (
              <button
                type="button"
                className="ps-mat-btn"
                onClick={() => {
                  editor.chain().focus().extendMarkRange("link").unsetLink().run();
                  setLinkInputOpen(false);
                }}
              >
                {t("Remove")}
              </button>
            ) : null}
            <button type="button" className="ps-mat-btn" onClick={() => setLinkInputOpen(false)}>
              {t("Cancel")}
            </button>
          </div>
        ) : null}

        <article className="ps-substack-sheet">
          <textarea
            ref={titleRef}
            rows={1}
            className="ps-substack-title"
            value={draft.title ?? ""}
            onChange={(e) =>
              onChangeDraft({
                ...draft,
                title: e.target.value.replace(/^[\r\n]+|[\r\n]+$/g, "").replace(/\r?\n/g, " "),
              })
            }
            onKeyDown={handleTitleKeyDown}
            placeholder={t("Article headline…")}
          />

          {focused && draft.subtitle !== undefined ? (
            <textarea
              className="ps-substack-subtitle ps-subheading"
              value={draft.subtitle}
              rows={1}
              aria-label={t("Subtitle")}
              placeholder={t("Subtitle (optional)…")}
              onChange={(e) => onChangeDraft({ ...draft, subtitle: e.target.value.replace(/[\r\n]+/g, " ") })}
            />
          ) : null}
          <textarea
            ref={leadRef}
            rows={1}
            className="ps-substack-subtitle"
            value={draft.lead ?? ""}
            onChange={(e) =>
              onChangeDraft({
                ...draft,
                lead: e.target.value.replace(/^[\r\n]+|[\r\n]+$/g, "").replace(/\r?\n/g, " "),
              })
            }
            onKeyDown={handleLeadKeyDown}
            placeholder={focused ? t("Introduction") : t("Subtitle (optional)…")}
          />
          {cover?.media ? (
            <figure className="ps-sub-figure">
              <div className="ps-sub-frame">
                <FigureMediaSlot
                  media={cover.media}
                  alt={cover.caption || cover.media.alt || ""}
                  useFile={useFile}
                  onRememberUrl={onRememberUrl}
                />
              </div>
              {cover.caption ? <figcaption className="ps-sub-caption">{cover.caption}</figcaption> : null}
            </figure>
          ) : null}

          <div ref={bodyWrapRef} className={`ps-substack-body-wrap${inlineTrayOpen ? " tray-open" : ""}`}>
            {bubble && !inlineTrayOpen ? (
              <div className="ps-bubble-bar" style={{ left: `${bubble.left}px`, top: `${bubble.top}px` }}>
                <button
                  type="button"
                  className={`ps-sub-fig-btn${editor?.isActive("bold") ? " on" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    editor?.chain().focus().toggleBold().run();
                  }}
                >
                  <Bold size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`ps-sub-fig-btn${editor?.isActive("italic") ? " on" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    editor?.chain().focus().toggleItalic().run();
                  }}
                >
                  <Italic size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`ps-sub-fig-btn${editor?.isActive("heading", { level: 2 }) ? " on" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    editor?.chain().focus().toggleHeading({ level: 2 }).run();
                  }}
                >
                  H2
                </button>
                <button
                  type="button"
                  className={`ps-sub-fig-btn${editor?.isActive("blockquote") ? " on" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    editor?.chain().focus().toggleWrap("blockquote").run();
                  }}
                >
                  <Quote size={13} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={`ps-sub-fig-btn${editor?.isActive("link") ? " on" : ""}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    handleOpenLinkInput();
                  }}
                >
                  <Link2 size={13} aria-hidden="true" />
                </button>
              </div>
            ) : null}

            {onEmptyLine ? (
              <button
                type="button"
                className={`ps-margin-plus${inlineTrayOpen ? " open" : ""}`}
                style={{ top: `${plusTop}px` }}
                aria-label={t("Insert")}
                title={t("Insert")}
                aria-expanded={inlineTrayOpen}
                onClick={(e) => {
                  inlineTrigger.current = e.currentTarget;
                  setPairTargetPos(null);
                  setReplaceTargetPos(null);
                  setTrayTop(plusTop + 34);
                  setInlineTrayOpen((v) => !v);
                }}
              >
                <Plus size={16} aria-hidden="true" />
              </button>
            ) : null}

            {activeQuotePos !== null ? (
              <div className="ps-quote-cite-bar">
                <span>—</span>
                <input
                  type="text"
                  value={activeQuoteCite}
                  onChange={(e) => handleUpdateQuoteCite(e.target.value)}
                  placeholder={t("Speaker or source (optional)…")}
                />
              </div>
            ) : null}

            <FigureHostContext.Provider value={figureHost}>
              <EditorContent editor={editor} className="ps-substack-prose" data-transcript={draft.transcriptSlides ? "" : undefined} />
            </FigureHostContext.Provider>
          </div>
        </article>
      </div>

      {inlineTrayOpen ? (
        <section
          aria-label={t("Insert")}
          ref={inlineTrayRef}
          className="ps-inline-tray"
          style={focused ? undefined : { top: `${trayTop}px` }}
        >
          <div className="ps-inline-tray-nav">
            {pairTargetPos !== null ? (
              <span className="ps-inline-pair-lbl">{t("Choose a second photo to pair side by side")}</span>
            ) : replaceTargetPos !== null ? (
              <span className="ps-inline-pair-lbl">{t("Choose a photo to replace this image")}</span>
            ) : (
              <div className="ps-cat-pills">
                {mainTabs.map(([tabId, label]) => (
                  <button
                    key={tabId}
                    type="button"
                    aria-pressed={inlineTab === tabId}
                    className={`ps-cat-pill${inlineTab === tabId ? " on" : ""}`}
                    onClick={() => selectTab(tabId)}
                  >
                    {label}
                  </button>
                ))}
                <Popover open={moreOpen} onOpenChange={setMoreOpen}>
                  <PopoverTrigger asChild>
                    <button type="button" className={`ps-tray-more${moreTab ? " on" : ""}`}>
                      {moreTab?.[1] ?? t("More")}
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent className="ps-insert-options" align="end">
                    {otherTabs.map(([id, label]) => (
                      <button type="button" key={id} aria-pressed={inlineTab === id} onClick={() => selectTab(id)}>
                        {label}
                        {inlineTab === id ? <Check size={15} aria-hidden="true" /> : null}
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
              </div>
            )}
            <div className="ps-inline-actions">
              <div className="ps-inline-search">
                <Search size={15} aria-hidden="true" />
                <input
                  type="search"
                  value={inlineSearch}
                  onChange={(e) => {
                    setInlineSearch(e.target.value);
                    setInlineLimit(12);
                  }}
                  aria-label={t("Search archive…")}
                  placeholder={t("Search archive…")}
                />
              </div>
              <button
                type="button"
                className="ps-icon-btn"
                aria-label={t("Upload")}
                title={t("Upload")}
                onClick={() => {
                  if (pairTargetPos !== null || replaceTargetPos !== null) pairFileInputRef.current?.click();
                  else {
                    setInlineTrayOpen(false);
                    onTriggerFileUpload();
                  }
                }}
              >
                <Upload size={17} aria-hidden="true" />
              </button>
              <button type="button" className="ps-icon-btn" aria-label={t("Close")} onClick={closeTray}>
                <X size={17} aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="ps-inline-tray-body" key={inlineTab}>
            {inlineFiltered.length === 0 ? (
              <div className="ps-empty-note" role="status">
                {t("No matching materials.")}{" "}
                {inlineSearch ? (
                  <button type="button" className="ps-mat-btn" onClick={() => setInlineSearch("")}>
                    {t("Clear")}
                  </button>
                ) : null}
              </div>
            ) : inlineTab === "photos" || inlineTab === "videos" ? (
              <div className="ps-inline-photo-grid">
                {inlineFiltered.slice(0, inlineLimit).map((item) => (
                  <InlinePhotoCard
                    key={item.id}
                    used={
                      draft.blocks?.some((b) => b.media?.fromRef === item.ref || b.gallery?.some((m) => m.fromRef === item.ref)) ?? false
                    }
                    item={item}
                    t={t}
                    useFile={useFile}
                    onRememberUrl={onRememberUrl}
                    onPick={() => {
                      const media = mediaAttachmentFromItem(item);
                      if (media) insertMediaNode(media, undefined, item.ref);
                    }}
                  />
                ))}
              </div>
            ) : inlineTab === "slides" || inlineTab === "replays" ? (
              <div className="ps-inline-list">
                {inlineFiltered.slice(0, inlineLimit).map((item) => (
                  <InlineDeckPickerRow
                    key={item.id}
                    item={item}
                    expanded={expandedDeckId === item.id}
                    t={t}
                    useFile={useFile}
                    {...(onReadMaterialFile ? { onReadMaterialFile } : {})}
                    onSaveMedia={onSaveMedia}
                    onToggle={() => setExpandedDeckId((cur) => (cur === item.id ? "" : item.id))}
                    onOpenSideBySide={() => {
                      setInlineTrayOpen(false);
                      onOpenSourceInSidebar(item);
                    }}
                    onInsertSlide={(media, cap) => insertMediaNode(media, cap, item.ref)}
                  />
                ))}
              </div>
            ) : inlineTab === "audio" ? (
              <div className="ps-inline-list">
                {inlineFiltered.slice(0, inlineLimit).map((item) => {
                  const qs = tapeQuotes[item.id] ?? inlineQuotesCache[item.id] ?? item.inlineQuotes ?? [];
                  const displayTitle = cleanMaterialDisplayTitle(item);
                  return (
                    <div key={item.id} className="ps-inline-group">
                      <div className="ps-inline-group-head">
                        <strong>{displayTitle}</strong>
                        <button
                          type="button"
                          className="ps-mat-btn"
                          onClick={() => {
                            setInlineTrayOpen(false);
                            onOpenSourceInSidebar(item);
                          }}
                        >
                          {t("Open")}
                        </button>
                      </div>
                      {qs.slice(0, 3).map((q) => {
                        const clock = q.timeLabel || formatMaterialClock(q.timeMs);
                        const cite = [q.speaker, clock].filter(Boolean).join(" · ");
                        return (
                          <div key={`${item.id}-${q.timeMs}-${q.text.slice(0, 12)}`} className="ps-inline-quote-row">
                            <span>“{q.text}”</span>
                            <button
                              type="button"
                              className="ps-mat-btn accent"
                              onClick={() => insertQuoteNode(q.text, cite || displayTitle, item.ref)}
                            >
                              {t("Quote")}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            ) : inlineTab === "recaps" || inlineTab === "articles" ? (
              <div className="ps-inline-list">
                {inlineFiltered.slice(0, inlineLimit).map((item) => (
                  <InlineManuscript
                    key={item.id}
                    item={item}
                    {...(activeLang ? { activeLang } : {})}
                    {...(articlePreviews ? { articlePreviews } : {})}
                    t={t}
                    importingId={importingItemId}
                    onOpen={() => {
                      setInlineTrayOpen(false);
                      onOpenSourceInSidebar(item);
                    }}
                    onInsert={(lang) => void handleInlineImportArticleMaterial(item, lang)}
                  />
                ))}
              </div>
            ) : (
              <div className="ps-inline-list">
                {inlineFiltered.slice(0, inlineLimit).map((item) => {
                  const displayTitle = cleanMaterialDisplayTitle(item);
                  const body = (item.excerpt || item.fullText || item.title).trim();
                  return (
                    <div key={item.id} className="ps-inline-quote-row">
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ display: "block", fontSize: 13 }}>{displayTitle}</strong>
                        <span style={{ fontSize: 12.5, color: "var(--ps-ink-2)" }}>{body.slice(0, 120)}</span>
                      </div>
                      <div style={{ display: "flex", gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="ps-mat-btn"
                          onClick={() => {
                            setInlineTrayOpen(false);
                            onOpenSourceInSidebar(item);
                          }}
                        >
                          {t("Open")}
                        </button>
                        <button
                          type="button"
                          className="ps-mat-btn accent"
                          onClick={() => insertTextNode(item.url ? `${displayTitle}\n${item.url}` : body, item.ref)}
                        >
                          {t("Insert")}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            {inlineFiltered.length > inlineLimit ? (
              <button type="button" className="ps-mat-btn ps-load-more" onClick={() => setInlineLimit((n) => n + 12)}>
                {t("Show More")}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}

      <div className="ps-ed-corner-dock">
        <button
          type="button"
          className={inlineTrayOpen ? "ps-ed-dock-btn on" : "ps-ed-dock-btn"}
          aria-label={t("Materials")}
          title={t("Materials")}
          aria-expanded={inlineTrayOpen}
          aria-pressed={inlineTrayOpen}
          onClick={(e) => {
            inlineTrigger.current = e.currentTarget;
            setPairTargetPos(null);
            setReplaceTargetPos(null);
            setTrayTop(plusTop + 34);
            setInlineTrayOpen((v) => !v);
          }}
        >
          <FolderOpen size={17} aria-hidden="true" />
        </button>
        {onOpenSettings ? (
          <button type="button" className="ps-ed-dock-btn" aria-label={t("Settings")} title={t("Settings")} onClick={onOpenSettings}>
            <Settings size={17} aria-hidden="true" />
          </button>
        ) : null}
      </div>
    </div>
  );
}

function InlineManuscript({
  item,
  activeLang,
  articlePreviews,
  t,
  importingId,
  onOpen,
  onInsert,
}: {
  readonly item: MaterialItem;
  readonly activeLang?: string;
  readonly articlePreviews?: ArticlePreviews;
  readonly t: PostTranslate;
  readonly importingId: string;
  readonly onOpen: () => void;
  readonly onInsert: (lang?: string) => void;
}): ReactNode {
  const { preferredLang, resolvedEdition, selector } = useManuscript(item, t, activeLang);
  const candidatePreview = resolvedEdition && articlePreviews?.get(resolvedEdition.cid);
  const matchedPreview = candidatePreview && (!preferredLang || candidatePreview.lang === preferredLang) ? candidatePreview : undefined;
  const title = matchedPreview?.title?.trim() || cleanMaterialDisplayTitle(item);
  const credit = formatCreatorSummary(item, t);
  return (
    <div className="ps-inline-work">
      <button className="ps-inline-work-title" type="button" onClick={onOpen}>
        <strong>{title}</strong>
        {credit ? <span>{credit}</span> : null}
      </button>
      {selector}
      <button type="button" className="ps-mat-btn accent" disabled={Boolean(importingId)} onClick={() => onInsert(preferredLang)}>
        {importingId === item.id ? t("Importing…") : importArticleMaterialLabel(item, t)}
      </button>
    </div>
  );
}

function InlinePhotoCard(props: {
  readonly used: boolean;
  readonly item: MaterialItem;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onRememberUrl: (cid: string, mime: string, url: string) => void;
  readonly onPick: () => void;
}): ReactNode {
  const { item, used, t, useFile, onRememberUrl, onPick } = props;
  const cid = item.posterCid ?? item.cid ?? item.fileCid ?? "";
  const mime = item.posterMime ?? item.mime ?? item.fileMime ?? "image/jpeg";
  const url = useFile(cid, mime);
  const title = cleanMaterialDisplayTitle(item);

  useEffect(() => {
    if (cid && url) onRememberUrl(cid, mime, url);
  }, [cid, mime, onRememberUrl, url]);

  return (
    <button
      type="button"
      className="ps-inline-photo"
      disabled={!item.cid && !item.fileCid}
      onClick={onPick}
      title={t("Insert")}
      aria-label={`${t("Insert")} · ${title}${used ? ` · ${t("Used")}` : ""}`}
    >
      {used ? <span className="ps-contact-used">{t("Used")}</span> : null}
      <div className="ps-inline-photo-box">{url ? <img src={url} alt={title} /> : <span>{title.slice(0, 16)}</span>}</div>
      <span className="ps-inline-photo-lbl">{title}</span>
    </button>
  );
}

function InlineDeckPickerRow(props: {
  readonly item: MaterialItem;
  readonly expanded: boolean;
  readonly t: PostTranslate;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly onReadMaterialFile?: (cid: string) => Promise<Uint8Array | undefined>;
  readonly onSaveMedia: (
    bytes: Uint8Array,
    mime: string,
    alt?: string,
    opts?: { readonly origin?: MediaOrigin; readonly fromRef?: string; readonly width?: number; readonly height?: number },
  ) => Promise<MediaAttachment>;
  readonly onToggle: () => void;
  readonly onOpenSideBySide: () => void;
  readonly onInsertSlide: (media: MediaAttachment, caption: string) => void;
}): ReactNode {
  const { item, expanded, t, useFile, onReadMaterialFile, onSaveMedia, onToggle, onOpenSideBySide, onInsertSlide } = props;
  const [opened, setOpened] = useState<OpenedDeckSlides>();
  const [busyPage, setBusyPage] = useState(0);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [offset, setOffset] = useState(0);
  const live = useRef(false);
  const files = useMemo(
    () => item.deck?.files ?? (item.article?.slides ? [item.article.slides] : []),
    [item.article?.slides, item.deck?.files],
  );
  const images = useMemo(() => files.filter((f) => f.type.toLowerCase().startsWith("image/")), [files]);
  const totalPages = opened?.count || images.length || item.deck?.pages || item.article?.pages || 0;
  const title = cleanMaterialDisplayTitle(item);
  const size = 6;
  const first = Math.max(0, Math.min(offset, Math.floor((totalPages - 1) / size) * size));
  const end = Math.min(totalPages, first + size);
  const read = useRef(onReadMaterialFile);
  read.current = onReadMaterialFile;
  useEffect(() => {
    live.current = expanded;
    setOpened(undefined);
    setFailed(false);
    setLoading(false);
    if (!expanded) return;
    if (attempt > 0) setOffset(0);
    let cancelled = false;
    let active: OpenedDeckSlides | undefined;
    const f = files[0];
    if (f && !f.type.toLowerCase().startsWith("image/") && read.current) {
      setLoading(true);
      void read
        .current(f.cid)
        .then(async (bytes) => {
          if (!bytes || cancelled) return;
          active = await openDeckSlides(bytes, f.type);
          if (cancelled) active?.close();
          else setOpened(active);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }
    return () => {
      live.current = false;
      cancelled = true;
      active?.close();
    };
  }, [expanded, files, attempt]);
  const pickSlide = async (page: number) => {
    if (busyPage) return;
    setBusyPage(page);
    setFailed(false);
    try {
      const media = await resolveSlideAttachment(item, page, opened, images[page - 1], onSaveMedia);
      if (!live.current) return;
      if (!media) {
        setFailed(true);
        return;
      }
      onInsertSlide(media, `${title} · P${page}`);
    } catch {
      setFailed(true);
    } finally {
      setBusyPage(0);
    }
  };
  return (
    <div className="ps-inline-group">
      <div className="ps-inline-group-head">
        <button
          type="button"
          className="ps-inline-deck-btn"
          disabled={busyPage !== 0}
          aria-expanded={expanded}
          onClick={files.length ? onToggle : onOpenSideBySide}
        >
          {files.length ? <ChevronDown size={16} aria-hidden="true" /> : null}
          <strong>{title}</strong>
          {totalPages ? <span>{t("{n} slides", { n: totalPages })}</span> : null}
        </button>
        <button type="button" className="ps-mat-btn" onClick={onOpenSideBySide}>
          {t("Open")}
        </button>
      </div>
      {expanded ? (
        loading ? (
          <div role="status" className="ps-empty-note">
            {t("Loading image…")}
          </div>
        ) : !opened && !images.length ? (
          <div className="ps-slide-error" role="status">
            {t("Slide unavailable.")}{" "}
            <button type="button" className="ps-mat-btn" onClick={() => setAttempt((v) => v + 1)}>
              {t("Retry")}
            </button>
          </div>
        ) : (
          <>
            <div className="ps-inline-deck-grid" aria-busy={busyPage !== 0}>
              {Array.from({ length: end - first }, (_, i) => first + i + 1).map((page) => (
                <InlineSlide
                  key={page}
                  page={page}
                  slides={opened}
                  image={images[page - 1]}
                  useFile={useFile}
                  busyPage={busyPage}
                  onInsert={() => void pickSlide(page)}
                  t={t}
                />
              ))}
            </div>
            {failed ? (
              <div role="alert" className="ps-slide-error">
                {t("Couldn’t finish. Try again.")}
              </div>
            ) : null}
            {totalPages > size ? (
              <div className="ps-inline-pages">
                <button type="button" className="ps-mat-btn" disabled={first === 0 || !!busyPage} onClick={() => setOffset(first - size)}>
                  {t("Previous")}
                </button>
                <span role="status">
                  {first + 1}–{end} / {totalPages}
                </span>
                <button type="button" className="ps-mat-btn" disabled={end === totalPages || !!busyPage} onClick={() => setOffset(end)}>
                  {t("Next")}
                </button>
              </div>
            ) : null}
          </>
        )
      ) : null}
    </div>
  );
}

function InlineSlide({
  page,
  slides,
  image,
  useFile,
  busyPage,
  onInsert,
  t,
}: {
  readonly page: number;
  readonly slides: OpenedDeckSlides | undefined;
  readonly image: { readonly cid: string; readonly type: string } | undefined;
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly busyPage: number;
  readonly onInsert: () => void;
  readonly t: PostTranslate;
}): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [missing, setMissing] = useState(false);
  const url = useFile(image?.cid ?? "", image?.type ?? "image/jpeg");
  useEffect(() => {
    setMissing(false);
    let ignored = false;
    if (slides && canvas.current)
      void slides.drawToCanvas(page, canvas.current, 360).catch(() => {
        if (!ignored) setMissing(true);
      });
    return () => {
      ignored = true;
    };
  }, [page, slides]);
  const available = Boolean(slides || url) && !missing;
  return (
    <button
      type="button"
      className="ps-inline-slide"
      aria-label={`${t("Insert Slide")} · ${page}`}
      disabled={!available || !!busyPage}
      onClick={onInsert}
    >
      <span className="ps-slide-thumb">{slides ? <canvas ref={canvas} /> : url ? <img src={url} alt="" /> : null}</span>
      <span>{busyPage === page ? t("Loading image…") : available ? t("Slide {n}", { n: page }) : t("Slide unavailable.")}</span>
    </button>
  );
}

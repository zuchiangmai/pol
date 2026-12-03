import { MaterialPicker, type MaterialPickerLabels, type PickerMaterialItem, type PickerTapeQuote } from "@pol/ui-kit/material-picker";
import { type MenuItem, Menu as UiMenu } from "@pol/ui-kit/menu";
import { Sheet } from "@pol/ui-kit/sheet";
import idiomorphScript from "idiomorph/dist/idiomorph.min.js?raw";
import {
  Camera,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  History as HistoryIcon,
  Home,
  Link2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PenLine,
  Plus,
  RotateCcw,
  Share2,
  Sparkles,
  Star,
  Trash2,
  X,
} from "lucide-react";
import { type CSSProperties, type DragEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { CardLink, StudioArticle, StudioCuration, StudioCurationItem } from "../model.ts";
import { applyStudioTextEdit, bakeStaticSite, FOUNDATION_STYLES, normalizeSlug } from "../static-baker.ts";
import type { Env, StudioTab, T } from "./face.ts";
import { cleanHref } from "./lib/blocks.ts";
import { type PromptTool, promptLaunch, promptTool, uploadPrompt } from "./lib/prompt.ts";
import { writeZip } from "./lib/zip.ts";
import { formatSpace } from "./sheets.tsx";
import { Sigil } from "./site.tsx";
import { StudioBar } from "./studio-bar.tsx";
import { TiptapArticleWriter } from "./tiptap-writer.tsx";
import "./studio.css";

/** Sandbox permissions allowed for visitor and studio static site iframes. */
export const PLOT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

function injectIdiomorphBridge(previewHtml: string): string {
  const morphReceiver = `<script data-garden-studio="1">
${idiomorphScript}
window.addEventListener("message",function(ev){
  var d=ev&&ev.data;
  if(!d||d.type!=="garden:morph"||typeof d.html!=="string")return;
  try{
    var next=new DOMParser().parseFromString(d.html,"text/html");
    if(window.Idiomorph&&next&&next.body){
      window.Idiomorph.morph(document.body,next.body,{morphStyle:"innerHTML",ignoreActiveValue:true});
    }
  }catch(_e){}
});
</script>`;
  return previewHtml.includes("</body>") ? previewHtml.replace("</body>", `${morphReceiver}</body>`) : `${previewHtml}${morphReceiver}`;
}

function gardenPickerLabels(t: T): MaterialPickerLabels {
  return {
    sourcesAria: t("素材来源"),
    archiveTab: t("公共档案馆"),
    privateTab: t("我的私密素材"),
    privateHint: t("仅自己可见的录音、笔记与图片素材"),
    channelFilterAria: t("专题筛选"),
    allChannels: t("全部专题"),
    dateButton: t("按日期"),
    clearDate: t("清除日期"),
    dateHint: t("按活动或记录日期筛选"),
    searchAria: t("搜索素材"),
    searchPlaceholder: t("搜索标题或正文…"),
    allTags: t("全部标签"),
    allKinds: t("全部类型"),
    kindAudio: t("音频"),
    kindImage: t("图片"),
    kindVideo: t("视频"),
    kindFile: t("文件"),
    kindText: t("笔记"),
    kindLink: t("链接"),
    privateBadge: t("私密"),
    loadingQuotes: t("正在读取录音摘句…"),
    emptyArchive: t("档案馆暂无可引用素材"),
    emptyPrivate: t("暂无个人私密素材"),
  };
}

/** Creator-first single-track Garden Studio (`/garden/studio`): Home card & modules, Tiptap writing, and bespoke Style. */
export function Studio({
  env,
  openCard,
  defaultStyleTab = false,
}: {
  readonly env: Env;
  readonly openCard: (mode?: "publish" | "share" | "static") => void;
  readonly defaultStyleTab?: boolean;
}): ReactNode {
  const { face, g, draft, studio, ui, uiActions, closed, t, toast, ask, useFile, go } = env;
  const [tabTouched, setTabTouched] = useState(false);
  const tab: StudioTab = !tabTouched && defaultStyleTab ? "style" : ui.studioTab;
  const selectTab = (next: StudioTab): void => {
    setTabTouched(true);
    uiActions.setStudioTab(next);
    if (next !== "write") {
      uiActions.setActiveArticleId(null);
    }
  };

  const activeArticleId = ui.activeArticleId;
  const setActiveArticleId = uiActions.setActiveArticleId;
  const zen = ui.zenWriting;
  const setZen = uiActions.setZenWriting;
  const phonePreview = ui.phonePreview;
  const setPhonePreview = uiActions.setPhonePreview;
  const drawerOpen = ui.mobileDrawerOpen;
  const setDrawerOpen = uiActions.setMobileDrawerOpen;
  const showPrompt = ui.showPrompt;
  const setShowPrompt = uiActions.setShowPrompt;

  const [chatText, setChatText] = useState("");
  const [attachments, setAttachments] = useState<readonly { readonly id: string; readonly label: string; readonly text: string }[]>([]);
  const [pickerTarget, setPickerTarget] = useState<
    { readonly kind: "chat" } | { readonly kind: "curation"; readonly curationId?: string } | null
  >(null);
  const [expandedCurId, setExpandedCurId] = useState<string | null>(null);
  const [addingLink, setAddingLink] = useState(false);
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");
  const [tapeQuotes, setTapeQuotes] = useState<Readonly<Record<string, readonly PickerTapeQuote[]>>>({});
  const [visitorSlug, setVisitorSlug] = useState<string | null | false>(false);
  const [dragging, setDragging] = useState(false);
  const [tool, setTool] = useState<PromptTool>(() => promptTool(g.pref.promptTool));
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const htmlInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
  const avatarInputRef = useRef<HTMLInputElement>(null);
  const mountedRef = useRef<{ sig: string; srcDoc: string }>({ sig: "", srcDoc: "" });
  const latestHtmlRef = useRef<string>("");

  useEffect(() => {
    void face.openStudio();
  }, [face]);

  useEffect(() => {
    if (!copiedPrompt) return undefined;
    const timer = setTimeout(() => setCopiedPrompt(false), 2000);
    return () => clearTimeout(timer);
  }, [copiedPrompt]);

  const fallbackLinks = useMemo(() => draft.card.links ?? g.people.get(g.me)?.card?.body.links ?? [], [draft.card.links, g.people, g.me]);
  const effectiveLinks = studio.links ?? fallbackLinks;

  const cardAvatarFile = draft.card.avatar && "file" in draft.card.avatar ? draft.card.avatar.file : null;
  const avatarCidSrc = useFile(
    studio.profile.avatarCid || cardAvatarFile?.hash || "",
    studio.profile.avatarMime || cardAvatarFile?.mime || "image/png",
  );
  const avatarPreviewSrc = (studio.profile.avatarPath ? g.studioMediaUrls[studio.profile.avatarPath] : undefined) || avatarCidSrc;

  const previewMediaUrls = useMemo(() => {
    if (studio.profile.avatarPath && avatarPreviewSrc && !g.studioMediaUrls[studio.profile.avatarPath]) {
      return { ...g.studioMediaUrls, [studio.profile.avatarPath]: avatarPreviewSrc };
    }
    return g.studioMediaUrls;
  }, [g.studioMediaUrls, studio.profile.avatarPath, avatarPreviewSrc]);

  const bakedPreview = useMemo(
    () => bakeStaticSite(studio, g.hostedEvents, effectiveLinks, { preview: true, mediaUrls: previewMediaUrls }),
    [studio, g.hostedEvents, effectiveLinks, previewMediaUrls],
  );

  const bakedClean = useMemo(
    () => bakeStaticSite(studio, g.hostedEvents, effectiveLinks, { preview: false }),
    [studio, g.hostedEvents, effectiveLinks],
  );

  const styleSignature = `${studio.styleId}\0${studio.bg}\0${studio.ink}\0${studio.homeTemplate}\0${studio.externalHtml ?? ""}`;
  latestHtmlRef.current = bakedPreview.homeHtml;
  if (mountedRef.current.sig !== styleSignature) {
    mountedRef.current = { sig: styleSignature, srcDoc: injectIdiomorphBridge(bakedPreview.homeHtml) };
  }

  useEffect(() => {
    iframeRef.current?.contentWindow?.postMessage({ type: "garden:morph", html: bakedPreview.homeHtml }, "*");
  }, [bakedPreview.homeHtml]);

  useEffect(() => {
    return face.onPreviewMessage((data) => {
      if (data.type === "garden:text" && typeof data.value === "string") {
        const bind = typeof data.bind === "string" ? data.bind : "";
        const editId = typeof data.editId === "string" ? data.editId : "";
        void face.changeStudio(
          (cur) => applyStudioTextEdit(cur, { bind, editId, value: data.value as string }),
          `inline:${bind || editId}`,
        );
        if (data.done === true) {
          toast(t("已保存修改"));
        }
      } else if (data.type === "garden:open-article" && typeof data.id === "string") {
        setTabTouched(true);
        uiActions.setStudioTab("write");
        setActiveArticleId(data.id);
      }
    });
  }, [face, setActiveArticleId, uiActions, t, toast]);

  const sortedArticles = useMemo(
    () => [...studio.articles].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    [studio.articles],
  );

  const activeArticle = useMemo(
    () => (activeArticleId ? (studio.articles.find((a) => a.id === activeArticleId) ?? null) : null),
    [studio.articles, activeArticleId],
  );

  const activeArticlePreviewHtml = useMemo(() => {
    if (!activeArticle) return "";
    const slug = normalizeSlug(activeArticle.slug, "post");
    return bakedPreview.articleHtmlBySlug[slug] ?? bakedPreview.homeHtml;
  }, [activeArticle, bakedPreview]);

  const addNewArticle = (): void => {
    if (closed) return;
    const id = `art-${Date.now().toString(36)}`;
    const nextIdx = studio.articles.length + 1;
    const today = new Date().toISOString().slice(0, 10);
    const created: StudioArticle = {
      id,
      slug: `note-${nextIdx}`,
      date: today,
      title: "",
      summary: "",
      html: "<p></p>",
      enabled: true,
    };
    void face.changeStudio((cur) => ({ ...cur, articles: [created, ...cur.articles] }), `new-art:${id}`);
    setTabTouched(true);
    uiActions.setStudioTab("write");
    setActiveArticleId(id);
    setDrawerOpen(false);
  };

  const updateArticle = (id: string, patch: Partial<StudioArticle>): void => {
    void face.changeStudio(
      (cur) => ({
        ...cur,
        articles: cur.articles.map((a) => (a.id === id ? { ...a, ...patch } : a)),
      }),
      `art:${id}`,
    );
  };

  const deleteArticle = (art: StudioArticle): void => {
    const doRemove = (): void => {
      if (activeArticleId === art.id) {
        setActiveArticleId(null);
        setZen(false);
      }
      void face.changeStudio((cur) => ({ ...cur, articles: cur.articles.filter((a) => a.id !== art.id) }), `del-art:${art.id}`);
    };
    if (art.title.trim() || art.html.replace(/<[^>]+>/g, "").trim().length > 20) {
      void ask({
        kind: "yesNo",
        title: t("删除这篇文章？"),
        body: t("删除后可以通过顶部撤回按钮找回。"),
        yes: t("删除"),
        danger: true,
      }).then((ok) => {
        if (ok) doRemove();
      });
      return;
    }
    doRemove();
  };

  const updateCuration = (id: string, patch: Partial<StudioCuration>): void => {
    void face.changeStudio(
      (cur) => ({
        ...cur,
        curations: cur.curations.map((c) => (c.id === id ? { ...c, ...patch } : c)),
      }),
      `cur-edit:${id}`,
    );
  };

  const handleAvatarFiles = async (files: readonly File[]): Promise<void> => {
    const file = files[0];
    if (!file || closed) return;
    try {
      const stored = await face.keepStudioImage(file);
      await face.changeStudio(
        (cur) => ({
          ...cur,
          coverCid: stored.cid,
          coverFocal: stored.focal,
          profile: {
            ...cur.profile,
            avatarPath: stored.path,
            avatarCid: stored.cid,
            avatarMime: stored.mime,
            avatarSize: stored.size,
          },
        }),
        "profile:avatar",
      );
      toast(t("头像已更新"));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const handleUploadInlineArticleImage = async (): Promise<{ readonly path: string } | null> => {
    if (closed) return null;
    try {
      const picked = await face.pick("image/png,image/jpeg,image/webp,image/gif", false);
      const file = picked[0];
      if (!file) return null;
      const stored = await face.keepStudioImage(file);
      return { path: stored.path };
    } catch (err) {
      toast(said(err), true);
      return null;
    }
  };

  const handleAddSocialLink = (): void => {
    const label = linkLabel.trim();
    const rawUrl = linkUrl.trim();
    if (!label || !rawUrl) return;
    const normalized = /^(https?:\/\/|mailto:|\/)/i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const safeUrl = cleanHref(normalized);
    if (!safeUrl) {
      toast(t("请输入有效的网址（如 https://...）"), true);
      return;
    }
    const nextLinks: readonly CardLink[] = [...effectiveLinks, { label, url: safeUrl }].slice(0, 8);
    void face.changeStudio((cur) => ({ ...cur, links: nextLinks }), "profile:links");
    setLinkLabel("");
    setLinkUrl("");
    setAddingLink(false);
  };

  const handleRemoveSocialLink = (idx: number): void => {
    const nextLinks = effectiveLinks.filter((_, i) => i !== idx);
    void face.changeStudio((cur) => ({ ...cur, links: nextLinks }), "profile:links");
  };

  const sendPrompt = async (rawInput?: string): Promise<void> => {
    if (closed || g.aiBusy) return;
    const text = (rawInput ?? chatText).trim();
    if (!text && !ui.inspireDna && attachments.length === 0) return;
    setChatText("");
    const materialsText = attachments.map((a) => `【${a.label}】\n${a.text}`).join("\n\n");
    const inspireDna = ui.inspireDna;
    const inspireAuthor = ui.inspireAuthor;
    setAttachments([]);
    if (inspireDna) uiActions.setInspiration("", "");
    setActiveArticleId(null);
    setZen(false);
    setDrawerOpen(false);
    try {
      await face.generateStudioSite({
        prompt: text,
        ...(inspireDna ? { inspireDna } : {}),
        ...(inspireAuthor ? { inspireAuthor } : {}),
        ...(materialsText ? { materialsText } : {}),
      });
    } catch (err) {
      toast(said(err), true);
    }
  };

  const liveStatic = g.shown.kind === "static" && !g.shown.off;
  const studioDirty = !liveStatic || studio.rev !== (studio.pubRev ?? 0);

  const doPublish = async (): Promise<void> => {
    if (closed || g.busy) return;
    if (!studioDirty && liveStatic && g.handle) {
      openCard("share");
      return;
    }
    if (!g.handle) {
      const ok = await ask({ kind: "card", mode: "static" });
      if (!ok) return;
    }
    try {
      const res = await face.publishStudioSite();
      if (res.status === "done") {
        toast(t("花园已发布"));
        openCard("share");
      }
    } catch (err) {
      toast(said(err), true);
    }
  };

  const handleImportFiles = async (files: readonly File[]): Promise<void> => {
    if (!files.length || closed) return;
    try {
      const firstImage = files.find((f) => f.type.startsWith("image/"));
      if (firstImage && files.every((f) => f.type.startsWith("image/"))) {
        await handleAvatarFiles([firstImage]);
        return;
      }
      const parsed = await face.siteFiles(files);
      await face.importStudioFiles(parsed);
      setActiveArticleId(null);
      toast(t("已导入自定义网页，点击右侧文字即可微调"));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const handlePdfPick = async (files: readonly File[]): Promise<void> => {
    const pdf = files[0];
    if (!pdf) return;
    try {
      const extracted = await face.extractPdfText(pdf);
      if (!extracted.trim()) {
        toast(t("未能从 PDF 中提取到可识别文字"), true);
        return;
      }
      setAttachments((prev) => [...prev, { id: `pdf-${Date.now()}`, label: pdf.name, text: extracted }]);
      toast(t("已读取简历文字（仅在本机处理）"));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const exportStaticZip = (): void => {
    const zipBytes = writeZip(bakedClean.files);
    const name = `${g.handle || "garden"}.zip`;
    face.downloadBytes(name, zipBytes, "application/zip");
    toast(t("已下载网站备份包"));
  };

  const promptText = uploadPrompt(t);
  const launch = promptLaunch(tool, promptText);
  const toolNames: Record<PromptTool, string> = {
    codex: "Codex",
    "claude-desktop": "Claude Code",
    "claude-terminal": "Claude CLI",
    "claude-web": "Claude",
    chatgpt: "ChatGPT",
    gemini: "Gemini",
    other: t("其他"),
  };

  const copyExternalPrompt = async (): Promise<boolean> => {
    try {
      await face.copy(promptText);
      setCopiedPrompt(true);
      toast(t("提示词已复制"));
      return true;
    } catch {
      toast(t("复制失败"), true);
      return false;
    }
  };

  const openExternalAi = (e: MouseEvent): void => {
    if (!launch.copy) return;
    e.preventDefault();
    face.openAfter(launch.url, copyExternalPrompt);
  };

  const spaceLabel = g.space ? `${t("空间")} ${formatSpace(g.space.used, g.space.quota)}` : "";
  const hasClassicStationery = g.shown.kind === "garden" || draft.rev > 0;
  const menuItems: MenuItem[] = [
    {
      label: t("预览公开效果"),
      icon: <Eye size={15} aria-hidden="true" />,
      onSelect: () => setVisitorSlug(null),
    },
    ...(g.handle && !closed
      ? [
          {
            label: t("分享与名片二维码"),
            icon: <Share2 size={15} aria-hidden="true" />,
            onSelect: () => openCard("share"),
          },
        ]
      : []),
    ...(!closed && g.studioCanUndo
      ? [
          {
            label: t("撤回上一步"),
            icon: <RotateCcw size={15} aria-hidden="true" />,
            onSelect: () => {
              void face.studioUndo();
            },
          },
        ]
      : []),
    {
      label: t("历史版本"),
      icon: <HistoryIcon size={15} aria-hidden="true" />,
      onSelect: () => void ask({ kind: "history" }),
    },
    {
      label: t("导出网站备份 (.zip)"),
      icon: <Download size={15} aria-hidden="true" />,
      onSelect: exportStaticZip,
    },
    ...(hasClassicStationery
      ? [
          {
            label: t("打开经典信纸页"),
            onSelect: () => go("/garden/edit"),
          },
        ]
      : []),
    ...(spaceLabel ? [{ label: spaceLabel, disabled: true, onSelect: () => {} }] : []),
    ...(g.shown.kind && !g.shown.off && !closed
      ? [
          {
            label: t("撤下花园"),
            icon: <Trash2 size={15} aria-hidden="true" />,
            danger: true,
            onSelect: () =>
              void ask({
                kind: "yesNo",
                title: t("撤下花园？"),
                body: t("撤下后将从展厅隐去，他人无法访问；历史版本仍会保留。"),
                yes: t("撤下"),
                danger: true,
              }).then((ok) => {
                if (ok) {
                  void face.unpublish().then(
                    () => toast(t("已撤下")),
                    (e) => toast(said(e), true),
                  );
                }
              }),
          },
        ]
      : []),
  ];

  const onDropCanvas = (e: DragEvent<HTMLElement>): void => {
    e.preventDefault();
    setDragging(false);
    if (closed) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (files.length > 0) void handleImportFiles(files);
  };

  const addMaterialToChat = (item: PickerMaterialItem): void => {
    const snippet = [item.title, item.fullText || item.excerpt, item.url || ""].filter(Boolean).join("\n");
    setAttachments((prev) => [...prev, { id: `mat-${item.id}-${Date.now()}`, label: item.title, text: snippet }]);
    setPickerTarget(null);
    toast(t("已加入参考资料"));
  };

  const addItemsAsCuration = (items: readonly PickerMaterialItem[], targetCurationId?: string): void => {
    if (!items.length) return;
    const mapped: StudioCurationItem[] = items.map((it) => ({
      ref: it.ref,
      title: it.title,
      ...(it.url ? { url: it.url } : {}),
      ...(it.excerpt ? { excerpt: it.excerpt } : {}),
      ...(it.cid ? { cid: it.cid } : {}),
      ...(it.mime ? { mime: it.mime } : {}),
    }));
    if (targetCurationId) {
      void face.changeStudio(
        (cur) => ({
          ...cur,
          curations: cur.curations.map((c) => {
            if (c.id !== targetCurationId) return c;
            const seen = new Set(c.items.map((x) => x.ref));
            const extra = mapped.filter((x) => !seen.has(x.ref));
            return { ...c, items: [...c.items, ...extra] };
          }),
        }),
        `cur-append:${targetCurationId}`,
      );
      setPickerTarget(null);
      setExpandedCurId(targetCurationId);
      toast(t("已添加到策展单"));
      return;
    }
    const id = `cur-${Date.now().toString(36)}`;
    void face.changeStudio(
      (cur) => ({
        ...cur,
        curations: [
          {
            id,
            title: items[0]?.channelTitle || t("我的推荐单"),
            note: items
              .map((x) => x.title)
              .slice(0, 3)
              .join(" · "),
            enabled: true,
            items: mapped,
          },
          ...cur.curations,
        ],
      }),
      `cur:${id}`,
    );
    setPickerTarget(null);
    selectTab("home");
    setExpandedCurId(id);
    toast(t("已新建策展单，可填写标题和推荐语"));
  };

  const handleLoadQuotes = async (itemId: string): Promise<readonly PickerTapeQuote[]> => {
    const got = await face.loadTapeQuotes(itemId);
    setTapeQuotes((prev) => ({ ...prev, [itemId]: got }));
    return got;
  };

  const visitorHtml =
    visitorSlug === false
      ? ""
      : visitorSlug === null
        ? bakedClean.homeHtml
        : (bakedClean.articleHtmlBySlug[visitorSlug] ?? bakedClean.homeHtml);

  const publishLabel = g.busy ? t("发布中…") : !liveStatic ? t("发布") : studioDirty ? t("发布更新") : t("分享");

  return (
    <div className="frame gs-studio-shell">
      <StudioBar
        env={env}
        leftExtra={
          <>
            {!closed ? (
              <button type="button" className="gs-handle-pill gs-hide-mobile" onClick={() => openCard(g.handle ? "share" : "static")}>
                {g.handle ? `@${g.handle}` : t("设置 @名字")}
              </button>
            ) : g.handle ? (
              <span className="gs-handle-text gs-hide-mobile">@{g.handle}</span>
            ) : null}
            {!closed && liveStatic && studioDirty ? <span className="gs-dirty-hint gs-hide-mobile">{t("未发布更改")}</span> : null}
          </>
        }
        right={
          <>
            {!closed ? (
              <button
                type="button"
                className="dr-bar-ico gs-hide-mobile"
                aria-label={t("撤回")}
                title={t("撤回")}
                disabled={!g.studioCanUndo}
                onClick={() => void face.studioUndo()}
              >
                <RotateCcw size={15} aria-hidden="true" />
              </button>
            ) : null}

            <UiMenu
              trigger={
                <button type="button" className="dr-bar-ico" aria-label={t("更多")}>
                  <MoreHorizontal size={16} aria-hidden="true" />
                </button>
              }
              items={menuItems}
            />

            {!closed ? (
              <button
                type="button"
                className={!liveStatic || studioDirty ? "dr-bar-pub" : "dr-bar-share"}
                disabled={g.busy}
                onClick={() => void doPublish()}
              >
                {publishLabel}
              </button>
            ) : null}
          </>
        }
      />

      {closed ? <div className="gs-closed-banner dr-closed">{t("这座城已关闭，不能再发布。")}</div> : null}

      <input
        ref={avatarInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void handleAvatarFiles(files);
        }}
      />
      <input
        ref={htmlInputRef}
        type="file"
        accept=".html,.htm,.zip,image/*"
        multiple
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void handleImportFiles(files);
        }}
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          void handlePdfPick(files);
        }}
      />

      <main className={`gs-grid${zen ? " zen" : ""}${drawerOpen ? " drawer-open" : ""}`}>
        <section className="gs-left-col" aria-label={t("花园工作台")}>
          <div className="gs-drawer-head">
            <span>{t("编辑我的花园")}</span>
            <button type="button" className="gs-mini-btn" onClick={() => setDrawerOpen(false)}>
              {t("看页面效果")}
            </button>
          </div>

          <div className="gs-mod-head">
            <div className="gs-mod-tabs" role="tablist" aria-label={t("花园栏目")}>
              <button type="button" role="tab" className="gs-mod-tab" aria-selected={tab === "home"} onClick={() => selectTab("home")}>
                <Home size={13} aria-hidden="true" />
                <span>{t("主页")}</span>
              </button>
              <button type="button" role="tab" className="gs-mod-tab" aria-selected={tab === "write"} onClick={() => selectTab("write")}>
                <PenLine size={13} aria-hidden="true" />
                <span>{t("写文章")}</span>
                {studio.articles.length > 0 ? <span className="gs-tab-cnt">{studio.articles.length}</span> : null}
              </button>
              <button type="button" role="tab" className="gs-mod-tab" aria-selected={tab === "style"} onClick={() => selectTab("style")}>
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("风格")}</span>
              </button>
            </div>
            <button
              type="button"
              className="gs-collapse-btn gs-hide-mobile"
              aria-label={t("收起侧边栏")}
              title={t("收起侧边栏")}
              onClick={() => setZen(true)}
            >
              <PanelLeftClose size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="gs-left-body">
            {tab === "home" ? (
              <>
                {studio.externalHtml ? (
                  <div className="gs-inspire-banner">
                    <span>{t("当前使用自定义导入网页。点击右侧文字可直接修改，或切回智能模板。")}</span>
                    {!closed ? (
                      <button
                        type="button"
                        className="gs-mini-btn"
                        onClick={() =>
                          void face.changeStudio((cur) => {
                            const { externalHtml: _ext, ...rest } = cur;
                            return rest;
                          }, "reset:template")
                        }
                      >
                        {t("切回模板")}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="gs-card-sec">
                  <div className="gs-sec-title">{t("我的名片")}</div>
                  <div className="gs-profile-row">
                    <button
                      type="button"
                      className="gs-avatar-btn"
                      disabled={closed}
                      aria-label={t("更换头像")}
                      title={t("更换头像")}
                      onClick={() => avatarInputRef.current?.click()}
                    >
                      {avatarPreviewSrc ? (
                        <img src={avatarPreviewSrc} alt="" style={{ objectPosition: `${studio.coverFocal.x}% ${studio.coverFocal.y}%` }} />
                      ) : (
                        <Sigil id={g.me || "garden"} size={52} />
                      )}
                      {!closed ? (
                        <span className="gs-avatar-badge" aria-hidden="true">
                          <Camera size={11} />
                        </span>
                      ) : null}
                    </button>
                    <div className="gs-profile-inputs">
                      <input
                        type="text"
                        className="gs-field-inp gs-field-strong"
                        value={studio.profile.name}
                        maxLength={60}
                        disabled={closed}
                        placeholder={t("你的名字")}
                        aria-label={t("名字")}
                        onChange={(e) =>
                          void face.changeStudio((s) => ({ ...s, profile: { ...s.profile, name: e.target.value } }), "profile:name")
                        }
                      />
                      <input
                        type="text"
                        className="gs-field-inp"
                        value={studio.profile.kicker}
                        maxLength={60}
                        disabled={closed}
                        placeholder={t("一句近况或所在城市（选填）")}
                        aria-label={t("近况或城市")}
                        onChange={(e) =>
                          void face.changeStudio((s) => ({ ...s, profile: { ...s.profile, kicker: e.target.value } }), "profile:kicker")
                        }
                      />
                    </div>
                  </div>

                  <textarea
                    className="gs-field-ta"
                    rows={2}
                    value={studio.profile.tagline}
                    maxLength={400}
                    disabled={closed}
                    placeholder={t("写一两句介绍，让来访的人认识你…")}
                    aria-label={t("个人简介")}
                    onChange={(e) =>
                      void face.changeStudio((s) => ({ ...s, profile: { ...s.profile, tagline: e.target.value } }), "profile:tagline")
                    }
                  />

                  <div className="gs-chip-row">
                    {effectiveLinks.map((item, idx) => (
                      <span key={`${item.url}-${item.label}`} className="gs-link-chip">
                        <span>{item.label}</span>
                        {!closed ? (
                          <button
                            type="button"
                            className="gs-chip-del"
                            aria-label={t("删除链接")}
                            onClick={() => handleRemoveSocialLink(idx)}
                          >
                            <X size={11} aria-hidden="true" />
                          </button>
                        ) : null}
                      </span>
                    ))}
                    {!closed && effectiveLinks.length < 8 && !addingLink ? (
                      <button type="button" className="gs-mini-btn" onClick={() => setAddingLink(true)}>
                        <Link2 size={12} aria-hidden="true" />
                        <span>{t("添加社交链接")}</span>
                      </button>
                    ) : null}
                  </div>

                  {addingLink && !closed ? (
                    <form
                      className="gs-inline-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        handleAddSocialLink();
                      }}
                    >
                      <input
                        type="text"
                        className="gs-field-inp"
                        value={linkLabel}
                        maxLength={32}
                        placeholder={t("名称（如 GitHub / 小红书）")}
                        aria-label={t("链接名称")}
                        onChange={(e) => setLinkLabel(e.target.value)}
                      />
                      <input
                        type="text"
                        className="gs-field-inp"
                        value={linkUrl}
                        placeholder="https://..."
                        aria-label={t("链接网址")}
                        onChange={(e) => setLinkUrl(e.target.value)}
                      />
                      <div className="gs-chip-row">
                        <button type="submit" className="gs-mini-btn on">
                          {t("添加")}
                        </button>
                        <button type="button" className="gs-mini-btn" onClick={() => setAddingLink(false)}>
                          {t("取消")}
                        </button>
                      </div>
                    </form>
                  ) : null}
                </div>

                <div className="gs-card-sec">
                  <div className="gs-sec-row">
                    <span className="gs-sec-title">{t("文章与随笔")}</span>
                    {!closed ? (
                      <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                        <Plus size={12} aria-hidden="true" />
                        <span>{t("写新文章")}</span>
                      </button>
                    ) : null}
                  </div>
                  {sortedArticles.length === 0 ? (
                    <span className="gs-sec-hint">{t("还没有文章。写下的长文会收录在你的花园主页里。")}</span>
                  ) : (
                    <div className="gs-compact-list">
                      {sortedArticles.slice(0, 4).map((art) => (
                        <button
                          key={art.id}
                          type="button"
                          className="gs-compact-row"
                          onClick={() => {
                            setTabTouched(true);
                            uiActions.setStudioTab("write");
                            setActiveArticleId(art.id);
                            setDrawerOpen(false);
                          }}
                        >
                          <span className="gs-compact-title">{art.title.trim() || t("未命名草稿")}</span>
                          <span className="gs-compact-badges">
                            {art.pinned ? <span className="gs-pill-tag">{t("精选")}</span> : null}
                            {!art.enabled ? <span className="gs-pill-muted">{t("草稿")}</span> : null}
                          </span>
                        </button>
                      ))}
                      {sortedArticles.length > 4 ? (
                        <button type="button" className="gs-link-more" onClick={() => selectTab("write")}>
                          {t("查看全部 {n} 篇文章", { n: sortedArticles.length })}
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                <div className="gs-card-sec">
                  <div className="gs-sec-row">
                    <span className="gs-sec-title">{t("我的策展")}</span>
                    {!closed ? (
                      <button type="button" className="gs-mini-btn on" onClick={() => setPickerTarget({ kind: "curation" })}>
                        <Plus size={12} aria-hidden="true" />
                        <span>{t("挑选素材")}</span>
                      </button>
                    ) : null}
                  </div>

                  {g.materialChannels.length > 0 && !closed ? (
                    <div className="gs-chip-row">
                      {g.materialChannels.slice(0, 5).map((ch) => {
                        const already = studio.curations.some((c) => c.channelRef === ch.id);
                        return (
                          <button
                            key={ch.id}
                            type="button"
                            className={`gs-mini-btn${already ? " on" : ""}`}
                            onClick={() => {
                              if (already) return;
                              const chanItems = g.archiveMaterials
                                .filter((m) => m.channelRef === ch.id)
                                .slice(0, 12)
                                .map((m) => ({
                                  ref: m.ref,
                                  title: m.title,
                                  ...(m.url ? { url: m.url } : {}),
                                  ...(m.excerpt ? { excerpt: m.excerpt } : {}),
                                }));
                              const id = `chan-${Date.now().toString(36)}`;
                              void face.changeStudio(
                                (cur) => ({
                                  ...cur,
                                  curations: [
                                    {
                                      id,
                                      title: ch.title,
                                      note: t("来自档案馆专题，共 {n} 条内容", { n: chanItems.length }),
                                      enabled: true,
                                      channelRef: ch.id,
                                      items: chanItems,
                                    },
                                    ...cur.curations,
                                  ],
                                }),
                                `chan:${ch.id}`,
                              );
                              setExpandedCurId(id);
                            }}
                          >
                            <span>+ {ch.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  {studio.curations.length === 0 ? (
                    <span className="gs-sec-hint">{t("把档案馆里的好文章、录音摘句整理成你的推荐单。")}</span>
                  ) : null}

                  {studio.curations.map((cur) => {
                    const expanded = expandedCurId === cur.id;
                    return (
                      <div key={cur.id} className={`gs-mod-card${cur.enabled ? "" : " off"}`}>
                        <div className="gs-mod-top">
                          <span className="gs-mod-tag">{t("{n} 条推荐", { n: cur.items.length })}</span>
                          <div className="gs-chip-row">
                            {!closed ? (
                              <>
                                <button
                                  type="button"
                                  className={`gs-mini-btn${cur.pinned ? " on" : ""}`}
                                  aria-label={t("置顶策展")}
                                  title={t("置顶")}
                                  onClick={() => updateCuration(cur.id, { pinned: !cur.pinned })}
                                >
                                  <Star size={11} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className={`gs-mini-btn${cur.enabled ? " on" : ""}`}
                                  onClick={() => updateCuration(cur.id, { enabled: !cur.enabled })}
                                >
                                  {cur.enabled ? t("公开") : t("隐藏")}
                                </button>
                              </>
                            ) : null}
                            <button type="button" className="gs-mini-btn" onClick={() => setExpandedCurId(expanded ? null : cur.id)}>
                              {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                              <span>{expanded ? t("收起") : t("编辑")}</span>
                            </button>
                            {!closed ? (
                              <button
                                type="button"
                                className="gs-mini-btn danger"
                                aria-label={t("删除策展")}
                                onClick={() =>
                                  void face.changeStudio((s) => ({
                                    ...s,
                                    curations: s.curations.filter((c) => c.id !== cur.id),
                                  }))
                                }
                              >
                                <Trash2 size={12} aria-hidden="true" />
                              </button>
                            ) : null}
                          </div>
                        </div>

                        {expanded && !closed ? (
                          <div className="gs-cur-editor">
                            <input
                              type="text"
                              className="gs-field-inp gs-field-strong"
                              value={cur.title}
                              maxLength={120}
                              placeholder={t("策展单标题…")}
                              aria-label={t("策展标题")}
                              onChange={(e) => updateCuration(cur.id, { title: e.target.value })}
                            />
                            <textarea
                              className="gs-field-ta"
                              rows={2}
                              value={cur.note}
                              maxLength={400}
                              placeholder={t("写几句你的推荐理由…")}
                              aria-label={t("推荐理由")}
                              onChange={(e) => updateCuration(cur.id, { note: e.target.value })}
                            />
                            {cur.items.length > 0 ? (
                              <ul className="gs-cur-items">
                                {cur.items.map((it, idx) => (
                                  <li key={`${it.ref}-${it.title}`} className="gs-cur-item-row">
                                    <span>{it.title}</span>
                                    <button
                                      type="button"
                                      className="gs-chip-del"
                                      aria-label={t("移除条目")}
                                      onClick={() =>
                                        updateCuration(cur.id, {
                                          items: cur.items.filter((_, i) => i !== idx),
                                        })
                                      }
                                    >
                                      <X size={12} aria-hidden="true" />
                                    </button>
                                  </li>
                                ))}
                              </ul>
                            ) : null}
                            <button
                              type="button"
                              className="gs-mini-btn"
                              onClick={() => setPickerTarget({ kind: "curation", curationId: cur.id })}
                            >
                              <Plus size={12} aria-hidden="true" />
                              <span>{t("继续添加素材")}</span>
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="gs-mod-title">{cur.title}</div>
                            {cur.note ? <div className="gs-mod-sub">{cur.note}</div> : null}
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>

                <div className="gs-card-sec">
                  <div className="gs-sec-title">{t("我主持的活动")}</div>
                  {g.hostedEvents.length === 0 ? (
                    <span className="gs-sec-hint">{t("你在「活动」里发起或主持过的聚会，会自动出现在这里供你勾选展示。")}</span>
                  ) : null}
                  {g.hostedEvents.map((ev) => (
                    <div key={ev.id} className={`gs-mod-card${ev.enabled ? "" : " off"}`}>
                      <div className="gs-mod-top">
                        <span className="gs-mod-tag">
                          {ev.date}
                          {ev.place ? ` · ${ev.place}` : ""}
                        </span>
                        <button
                          type="button"
                          className={`gs-mini-btn${ev.enabled ? " on" : ""}`}
                          disabled={closed}
                          onClick={() =>
                            void face.changeStudio((s) => {
                              const prev = s.eventOverrides[ev.id];
                              return {
                                ...s,
                                eventOverrides: {
                                  ...s.eventOverrides,
                                  [ev.id]: { ...prev, enabled: !ev.enabled },
                                },
                              };
                            })
                          }
                        >
                          {ev.enabled ? t("公开") : t("隐藏")}
                        </button>
                      </div>
                      <div className="gs-mod-title">{ev.title}</div>
                      {ev.enabled && !closed ? (
                        <input
                          type="text"
                          className="gs-field-inp"
                          value={ev.note}
                          maxLength={120}
                          placeholder={t("补充一句你的主持角色或回顾…")}
                          aria-label={t("活动备注")}
                          onChange={(e) =>
                            void face.changeStudio((s) => {
                              const prev = s.eventOverrides[ev.id];
                              return {
                                ...s,
                                eventOverrides: {
                                  ...s.eventOverrides,
                                  [ev.id]: { ...prev, enabled: true, note: e.target.value },
                                },
                              };
                            })
                          }
                        />
                      ) : ev.note ? (
                        <div className="gs-mod-sub">{ev.note}</div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </>
            ) : null}

            {tab === "write" ? (
              <>
                <div className="gs-sec-row">
                  <span className="gs-sec-title">{t("文章目录")}</span>
                  {!closed ? (
                    <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                      <Plus size={12} aria-hidden="true" />
                      <span>{t("写新文章")}</span>
                    </button>
                  ) : null}
                </div>

                {sortedArticles.length === 0 ? (
                  <div className="gs-mod-card">
                    <span className="gs-mod-sub">{t("还没有文章，点击右上角「写新文章」即可开始动笔。")}</span>
                  </div>
                ) : null}

                {sortedArticles.map((art) => {
                  const isOpen = activeArticleId === art.id;
                  return (
                    <div key={art.id} className={`gs-mod-card gs-art-card${art.enabled ? "" : " off"}${isOpen ? " active" : ""}`}>
                      <div className="gs-mod-top">
                        <span className="gs-mod-tag">{art.date}</span>
                        <div className="gs-chip-row">
                          {!closed ? (
                            <>
                              <button
                                type="button"
                                className={`gs-mini-btn${art.pinned ? " on" : ""}`}
                                aria-label={t("置顶文章")}
                                title={t("置顶")}
                                onClick={() => updateArticle(art.id, { pinned: !art.pinned })}
                              >
                                <Star size={11} aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className={`gs-mini-btn${art.enabled ? " on" : ""}`}
                                onClick={() => updateArticle(art.id, { enabled: !art.enabled })}
                              >
                                {art.enabled ? t("公开") : t("草稿")}
                              </button>
                              <button
                                type="button"
                                className="gs-mini-btn danger"
                                aria-label={t("删除文章")}
                                onClick={() => deleteArticle(art)}
                              >
                                <Trash2 size={12} aria-hidden="true" />
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="gs-art-open"
                        onClick={() => {
                          setActiveArticleId(art.id);
                          setDrawerOpen(false);
                        }}
                      >
                        <span className="gs-mod-title">{art.title.trim() || t("未命名草稿")}</span>
                        {art.summary.trim() ? <span className="gs-mod-sub">{art.summary}</span> : null}
                      </button>
                    </div>
                  );
                })}
              </>
            ) : null}

            {tab === "style" ? (
              <>
                {ui.inspireDna ? (
                  <div className="gs-inspire-banner">
                    <span>
                      {t("正在借鉴 @{author} 的版式气质（仅参考排版，不复制对方内容）", { author: ui.inspireAuthor || "garden" })}
                    </span>
                    <button type="button" className="gs-mini-btn" onClick={() => uiActions.setInspiration("", "")}>
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                <div className="gs-card-sec">
                  <div className="gs-sec-title">{t("精选版式")}</div>
                  <div className="gs-style-grid">
                    {FOUNDATION_STYLES.map((st) => {
                      const active = studio.styleId === st.id && !studio.externalHtml;
                      const swStyle = {
                        "--sw-bg": st.bg,
                        "--sw-ink": st.ink,
                        "--sw-accent": st.accent,
                      } as CSSProperties;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          className={`gs-style-card${active ? " on" : ""}`}
                          style={swStyle}
                          disabled={closed}
                          onClick={() => {
                            void face.changeStudio((cur) => {
                              const { externalHtml: _ext, ...rest } = cur;
                              return {
                                ...rest,
                                styleId: st.id,
                                styleLabel: st.label,
                                styleDna: st.dna,
                                bg: st.bg,
                                ink: st.ink,
                                accent: st.accent,
                                homeTemplate: st.homeTemplate,
                                postTemplate: st.postTemplate,
                              };
                            }, `preset:${st.id}`);
                            setActiveArticleId(null);
                          }}
                        >
                          <div className="gs-style-top">
                            <span className="gs-style-dots" aria-hidden="true">
                              <i className="gs-dot-bg" />
                              <i className="gs-dot-ink" />
                              <i className="gs-dot-acc" />
                            </span>
                            <span className="gs-style-name">{t(st.label)}</span>
                            {active ? <Check size={13} aria-hidden="true" /> : null}
                          </div>
                          <span className="gs-style-desc">{t(st.desc)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="gs-card-sec">
                  <div className="gs-sec-row">
                    <span className="gs-sec-title">{t("让 AI 定制风格")}</span>
                    <span className="gs-ai-status">{g.aiAvailable ? t("AI 在线") : t("预设匹配")}</span>
                  </div>

                  {studio.turns.length === 0 ? (
                    <div className="gs-turn ai">
                      <div className="gs-bubble">
                        {t("发一段自我介绍、贴上简历，或者描述你想要的氛围（比如水墨、海面夜色、极简留白），我会为你调整整站气质。")}
                      </div>
                    </div>
                  ) : null}

                  {studio.turns.map((turn) => (
                    <div key={turn.id} className={`gs-turn ${turn.role}`}>
                      <div className="gs-bubble">{turn.text}</div>
                      {turn.canUndo && g.studioCanUndo && !closed ? (
                        <button type="button" className="gs-mini-btn" onClick={() => void face.studioUndo()}>
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{t("撤回上一版")}</span>
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>

                <details className="gs-adv-box">
                  <summary>{t("高级：导入自定义网页或用外部 AI 制作")}</summary>
                  <div className="gs-adv-body">
                    <span className="gs-sec-hint">{t("如果你用 Claude Code、Codex 等工具做好了网页，可以直接导入 .html 或 .zip。")}</span>
                    {!closed ? (
                      <div className="gs-chip-row">
                        <button type="button" className="gs-mini-btn" onClick={() => htmlInputRef.current?.click()}>
                          <FileCode2 size={12} aria-hidden="true" />
                          <span>{t("导入网页 (.html / .zip)")}</span>
                        </button>
                        <button
                          type="button"
                          className="gs-mini-btn"
                          onClick={() => void face.pickFolder().then((list) => handleImportFiles(list))}
                        >
                          <FolderOpen size={12} aria-hidden="true" />
                          <span>{t("上传文件夹")}</span>
                        </button>
                      </div>
                    ) : null}
                    <div className="gs-chip-row">
                      {(["codex", "claude-desktop", "chatgpt", "gemini"] as const).map((k) => (
                        <button
                          key={k}
                          type="button"
                          className={`gs-mini-btn${tool === k ? " on" : ""}`}
                          onClick={() => {
                            setTool(k);
                            void face.setPref("promptTool", k);
                          }}
                        >
                          {toolNames[k]}
                        </button>
                      ))}
                    </div>
                    <div className="gs-chip-row">
                      <button type="button" className="gs-mini-btn" onClick={() => void copyExternalPrompt()}>
                        {copiedPrompt ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                        <span>{copiedPrompt ? t("已复制") : t("复制建站提示词")}</span>
                      </button>
                      <button type="button" className="gs-mini-btn" onClick={() => setShowPrompt(!showPrompt)}>
                        <span>{showPrompt ? t("收起提示词") : t("查看提示词")}</span>
                      </button>
                      {launch.url ? (
                        <a className="gs-mini-btn" href={launch.url} target="_blank" rel="noopener noreferrer" onClick={openExternalAi}>
                          <span>{t("在 {tool} 中打开", { tool: toolNames[tool] })}</span>
                          <ExternalLink size={11} aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                    {showPrompt ? <pre className="gs-ext-prompt dr-ai-prompt">{promptText}</pre> : null}
                  </div>
                </details>
              </>
            ) : null}
          </div>

          {!closed && tab === "style" ? (
            <div className="gs-composer">
              {attachments.length > 0 ? (
                <div className="gs-attach-strip">
                  {attachments.map((att) => (
                    <span key={att.id} className="gs-attach-pill">
                      <span>{att.label}</span>
                      <button
                        type="button"
                        aria-label={t("移除参考资料")}
                        onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== att.id))}
                      >
                        <X size={11} aria-hidden="true" />
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="gs-composer-box">
                <textarea
                  className="gs-composer-ta"
                  rows={2}
                  value={chatText}
                  placeholder={t("说说你想要的氛围，或粘贴一段自我介绍…")}
                  aria-label={t("风格描述")}
                  onChange={(e) => setChatText(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      void sendPrompt();
                    }
                  }}
                />
                <div className="gs-composer-bar">
                  <div className="gs-tool-row">
                    <button type="button" className="gs-tool-btn" onClick={() => setPickerTarget({ kind: "chat" })}>
                      <Plus size={12} aria-hidden="true" />
                      <span>{t("引用素材")}</span>
                    </button>
                    <button type="button" className="gs-tool-btn" onClick={() => pdfInputRef.current?.click()}>
                      <FileText size={12} aria-hidden="true" />
                      <span>{t("简历 PDF")}</span>
                    </button>
                  </div>
                  <button type="button" className="gs-send-btn" disabled={g.aiBusy} onClick={() => void sendPrompt()}>
                    {g.aiBusy ? t("生成中…") : t("生成风格")}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        <section
          className={`gs-right-col${dragging ? " dragging" : ""}`}
          aria-label={t("个人花园实时画布")}
          onDragOver={(e) => {
            if (!closed) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDropCanvas}
        >
          <div className="gs-canvas-stage">
            {!activeArticle ? (
              <div className="gs-canvas-bar gs-hide-mobile">
                <div className="gs-canvas-left">
                  <button type="button" className="gs-mini-btn" aria-expanded={!zen} onClick={() => setZen(!zen)}>
                    {zen ? <PanelLeftOpen size={13} aria-hidden="true" /> : <PanelLeftClose size={13} aria-hidden="true" />}
                    <span>{zen ? t("展开侧边栏") : t("收起侧边栏")}</span>
                  </button>
                  <span className="gs-canvas-hint">{closed ? t("当前为只读预览") : t("点击页面上的文字可直接修改")}</span>
                </div>
                <div className="gs-canvas-tools">
                  <fieldset className="gs-bar-seg" aria-label={t("预览尺寸")}>
                    <button type="button" aria-pressed={!phonePreview} onClick={() => setPhonePreview(false)}>
                      {t("桌面")}
                    </button>
                    <button type="button" aria-pressed={phonePreview} onClick={() => setPhonePreview(true)}>
                      {t("手机")}
                    </button>
                  </fieldset>
                  <button type="button" className="gs-mini-btn" onClick={() => setVisitorSlug(null)}>
                    <Eye size={12} aria-hidden="true" />
                    <span>{t("预览公开效果")}</span>
                  </button>
                </div>
              </div>
            ) : null}

            <div className={`gs-canvas-paper${!activeArticle && phonePreview ? " phone" : ""}`}>
              <iframe
                ref={iframeRef}
                id="gs-site-iframe"
                className="gs-site-iframe"
                title={t("我的花园预览")}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={mountedRef.current.srcDoc}
                onLoad={() => {
                  iframeRef.current?.contentWindow?.postMessage({ type: "garden:morph", html: latestHtmlRef.current }, "*");
                }}
              />

              {activeArticle ? (
                <TiptapArticleWriter
                  key={activeArticle.id}
                  article={activeArticle}
                  handle={g.handle}
                  bg={studio.bg}
                  ink={studio.ink}
                  accent={studio.accent}
                  mediaUrls={previewMediaUrls}
                  previewHtml={activeArticlePreviewHtml}
                  zen={zen}
                  closed={closed}
                  t={t}
                  onChange={(patch) => updateArticle(activeArticle.id, patch)}
                  onBack={() => {
                    setActiveArticleId(null);
                  }}
                  onToggleZen={() => setZen(!zen)}
                  onUploadImage={handleUploadInlineArticleImage}
                  onAskUrl={async (was) => {
                    const ans = await ask({
                      kind: "url",
                      title: t("插入链接"),
                      ph: "https://...",
                      was,
                    });
                    return typeof ans === "string" ? ans : null;
                  }}
                />
              ) : null}
            </div>
          </div>

          {!closed ? (
            <nav className="gs-mobile-dock" aria-label={t("移动端快捷操作")}>
              <button
                type="button"
                className={`gs-dock-btn${drawerOpen && tab === "home" ? " on" : ""}`}
                onClick={() => {
                  selectTab("home");
                  setDrawerOpen(true);
                }}
              >
                <Home size={13} aria-hidden="true" />
                <span>{t("主页")}</span>
              </button>
              <button
                type="button"
                className={`gs-dock-btn${drawerOpen && tab === "write" ? " on" : ""}`}
                onClick={() => {
                  selectTab("write");
                  setDrawerOpen(true);
                }}
              >
                <PenLine size={13} aria-hidden="true" />
                <span>{t("文章")}</span>
              </button>
              <button
                type="button"
                className={`gs-dock-btn${drawerOpen && tab === "style" ? " on" : ""}`}
                onClick={() => {
                  selectTab("style");
                  setDrawerOpen(true);
                }}
              >
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("风格")}</span>
              </button>
              <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                <Plus size={12} aria-hidden="true" />
                <span>{t("写新文章")}</span>
              </button>
            </nav>
          ) : null}
        </section>
      </main>

      {pickerTarget ? (
        <Sheet
          open
          onOpenChange={(on) => {
            if (!on) setPickerTarget(null);
          }}
          title={pickerTarget.kind === "chat" ? t("选择参考素材") : t("从档案馆挑选推荐内容")}
          closeLabel={t("关闭")}
          closable
        >
          <MaterialPicker
            archiveItems={g.archiveMaterials}
            privateItems={g.privateMaterials}
            channels={g.materialChannels}
            selectable={pickerTarget.kind === "curation"}
            tapeQuotes={tapeQuotes}
            onLoadTapeQuotes={handleLoadQuotes}
            useFile={useFile}
            labels={gardenPickerLabels(t)}
            {...(pickerTarget.kind === "curation"
              ? {
                  renderBatchBar: (sel, clear) => (
                    <div className="gs-sec-row">
                      <span>{t("已选 {n} 条内容", { n: sel.length })}</span>
                      <div className="gs-chip-row">
                        <button type="button" className="gs-mini-btn" onClick={clear}>
                          {t("清空")}
                        </button>
                        <button type="button" className="gs-send-btn" onClick={() => addItemsAsCuration(sel, pickerTarget.curationId)}>
                          {t("完成添加")}
                        </button>
                      </div>
                    </div>
                  ),
                }
              : {})}
            renderItemActions={(item) =>
              pickerTarget.kind === "chat" ? (
                <button type="button" className="gs-mini-btn on" onClick={() => addMaterialToChat(item)}>
                  {t("加入参考")}
                </button>
              ) : (
                <button type="button" className="gs-mini-btn on" onClick={() => addItemsAsCuration([item], pickerTarget.curationId)}>
                  {t("加入推荐")}
                </button>
              )
            }
          />
        </Sheet>
      ) : null}

      {visitorSlug !== false ? (
        <div className="gs-visitor-overlay" role="dialog" aria-label={t("公开效果预览")}>
          <iframe
            className="gs-site-iframe"
            title={t("公开效果预览")}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={visitorHtml}
          />
          <nav className="gs-visitor-bar">
            <span>
              /@{g.handle || "garden"}
              {visitorSlug ? `/${visitorSlug}` : ""}
            </span>
            {visitorSlug ? (
              <button type="button" className="gs-mini-btn" onClick={() => setVisitorSlug(null)}>
                {t("回到花园首页")}
              </button>
            ) : null}
            <button type="button" className="gs-mini-btn on" onClick={() => setVisitorSlug(false)}>
              {t("返回编辑")}
            </button>
          </nav>
        </div>
      ) : null}
    </div>
  );
}

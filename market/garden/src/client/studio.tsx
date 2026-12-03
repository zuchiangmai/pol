import { MaterialPicker, type MaterialPickerLabels, type PickerMaterialItem, type PickerTapeQuote } from "@pol/ui-kit/material-picker";
import { type MenuItem, Menu as UiMenu } from "@pol/ui-kit/menu";
import { Sheet } from "@pol/ui-kit/sheet";
import idiomorphScript from "idiomorph/dist/idiomorph.min.js?raw";
import {
  Calendar,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileText,
  FolderOpen,
  History as HistoryIcon,
  Layers,
  MoreHorizontal,
  PenLine,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { type DragEvent, type MouseEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { StudioArticle, StudioCurationItem } from "../model.ts";
import { applyStudioTextEdit, bakeStaticSite, FOUNDATION_STYLES, normalizeSlug } from "../static-baker.ts";
import type { Env, StudioTab, T } from "./face.ts";
import { type PromptTool, promptLaunch, promptTool, uploadPrompt } from "./lib/prompt.ts";
import { writeZip } from "./lib/zip.ts";
import { formatSpace } from "./sheets.tsx";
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

/** Left-Chat + Content Modules + Right-Live-Static-Canvas & Tiptap Article Writer Studio (`/garden/studio`). */
export function Studio({
  env,
  openCard,
}: {
  readonly env: Env;
  readonly openCard: (mode?: "publish" | "share" | "static") => void;
}): ReactNode {
  const { face, g, draft, studio, ui, uiActions, closed, t, toast, ask, useFile } = env;
  const tab = ui.studioTab;
  const setTab = uiActions.setStudioTab;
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
  const [mobileText, setMobileText] = useState("");
  const [attachments, setAttachments] = useState<readonly { readonly id: string; readonly label: string; readonly text: string }[]>([]);
  const [pickerMode, setPickerMode] = useState<"chat" | "curation" | null>(null);
  const [tapeQuotes, setTapeQuotes] = useState<Readonly<Record<string, readonly PickerTapeQuote[]>>>({});
  const [visitorSlug, setVisitorSlug] = useState<string | null | false>(false);
  const [dragging, setDragging] = useState(false);
  const [tool, setTool] = useState<PromptTool>(() => promptTool(g.pref.promptTool));
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const htmlInputRef = useRef<HTMLInputElement>(null);
  const pdfInputRef = useRef<HTMLInputElement>(null);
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

  const cardLinks = useMemo(() => draft.card.links ?? g.people.get(g.me)?.card?.body.links ?? [], [draft.card.links, g.people, g.me]);

  const bakedPreview = useMemo(
    () => bakeStaticSite(studio, g.hostedEvents, cardLinks, { preview: true }),
    [studio, g.hostedEvents, cardLinks],
  );

  const bakedClean = useMemo(
    () => bakeStaticSite(studio, g.hostedEvents, cardLinks, { preview: false }),
    [studio, g.hostedEvents, cardLinks],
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
          toast(t("文字已写回静态页"));
        }
      } else if (data.type === "garden:open-article" && typeof data.id === "string") {
        setActiveArticleId(data.id);
        setTab("articles");
      }
    });
  }, [face, setActiveArticleId, setTab, t, toast]);

  const activeArticle = useMemo(
    () => (activeArticleId ? (studio.articles.find((a) => a.id === activeArticleId) ?? null) : null),
    [studio.articles, activeArticleId],
  );

  const addNewArticle = (): void => {
    if (closed) return;
    const id = `art-${Date.now().toString(36)}`;
    const nextIdx = studio.articles.length + 1;
    const today = new Date().toISOString().slice(0, 10);
    const created: StudioArticle = {
      id,
      slug: `post-${nextIdx}`,
      date: today,
      title: t("新写的一篇随笔"),
      summary: t("一句话概括这篇文章…"),
      html: `<p>${t("在这里写正文，保存与发布时自动烘焙为纯静态页面。")}</p>`,
      enabled: true,
    };
    void face.changeStudio((cur) => ({ ...cur, articles: [created, ...cur.articles] }), `new-art:${id}`);
    setActiveArticleId(id);
    setTab("articles");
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

  const deleteArticle = (id: string): void => {
    if (activeArticleId === id) {
      setActiveArticleId(null);
      setZen(false);
    }
    void face.changeStudio((cur) => ({ ...cur, articles: cur.articles.filter((a) => a.id !== id) }), `del-art:${id}`);
  };

  const sendPrompt = async (rawInput?: string): Promise<void> => {
    if (closed || g.aiBusy) return;
    const text = (rawInput ?? chatText).trim();
    if (!text && !ui.inspireDna && attachments.length === 0) return;
    setChatText("");
    setMobileText("");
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

  const doPublish = async (): Promise<void> => {
    if (closed || g.busy) return;
    if (!g.handle) {
      const ok = await ask({ kind: "card", mode: "static" });
      if (!ok) return;
    }
    try {
      const res = await face.publishStudioSite();
      if (res.status === "done") {
        toast(t("纯静态花园已发布"));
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
        const focal = await face.detectPortraitFocal(firstImage);
        const cid = await face.keepFile(firstImage);
        await face.changeStudio((cur) => ({ ...cur, coverCid: cid, coverFocal: focal }), "cover:focal");
        toast(t("已导入图片并自动对齐人像焦点"));
        return;
      }
      const parsed = await face.siteFiles(files);
      await face.importStudioFiles(parsed);
      setActiveArticleId(null);
      toast(t("已导入静态网页，可直接点击右侧文字微调"));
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
      toast(t("已在本机提取 PDF 文本，原文件不会上传"));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const exportStaticZip = (): void => {
    const zipBytes = writeZip(bakedClean.files);
    const name = `${g.handle || "garden"}-static.zip`;
    face.downloadBytes(name, zipBytes, "application/zip");
    toast(t("已导出纯静态网站压缩包"));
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
  const menuItems: MenuItem[] = [
    ...(!closed && g.studioCanUndo
      ? [
          {
            label: t("撤回上一版"),
            icon: <RotateCcw size={15} aria-hidden="true" />,
            onSelect: () => {
              void face.studioUndo();
            },
          },
        ]
      : []),
    {
      label: t("查看生成的纯静态页"),
      icon: <Eye size={15} aria-hidden="true" />,
      onSelect: () => setVisitorSlug(null),
    },
    {
      label: t("导出整站静态 .zip"),
      icon: <Download size={15} aria-hidden="true" />,
      onSelect: exportStaticZip,
    },
    {
      label: t("上传文件夹"),
      icon: <FolderOpen size={15} aria-hidden="true" />,
      onSelect: () => {
        void face.pickFolder().then((list) => handleImportFiles(list));
      },
    },
    ...(g.pub && g.shown.kind === "static" && !closed
      ? [
          {
            label: t("切回展示写作版花园"),
            onSelect: () =>
              void face.showForm("garden").then(
                () => toast(t("已切换回写作版")),
                (e) => toast(said(e), true),
              ),
          },
        ]
      : []),
    {
      label: t("历史版本"),
      icon: <HistoryIcon size={15} aria-hidden="true" />,
      onSelect: () => void ask({ kind: "history" }),
    },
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
    setPickerMode(null);
    toast(t("已加入对话素材"));
  };

  const addItemsAsCuration = (items: readonly PickerMaterialItem[]): void => {
    if (!items.length) return;
    const mapped: StudioCurationItem[] = items.map((it) => ({
      ref: it.ref,
      title: it.title,
      ...(it.url ? { url: it.url } : {}),
      ...(it.excerpt ? { excerpt: it.excerpt } : {}),
      ...(it.cid ? { cid: it.cid } : {}),
      ...(it.mime ? { mime: it.mime } : {}),
    }));
    const id = `cur-${Date.now().toString(36)}`;
    void face.changeStudio(
      (cur) => ({
        ...cur,
        curations: [
          {
            id,
            title: items[0]?.channelTitle || t("精选策展集"),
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
    setPickerMode(null);
    setTab("curations");
    setActiveArticleId(null);
    toast(t("已加入策展并烘焙进静态预览"));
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

  return (
    <div className="frame gs-studio-shell">
      <StudioBar
        env={env}
        mode="web"
        right={
          <>
            {!closed ? (
              <button type="button" className="gs-bar-pill gs-hide-mobile" onClick={addNewArticle}>
                <Plus size={13} aria-hidden="true" />
                <span>{t("写文章")}</span>
              </button>
            ) : null}

            {activeArticle ? (
              <button type="button" className="gs-mini-btn gs-hide-mobile" onClick={() => setZen(!zen)}>
                <span>{zen ? t("展开左栏") : t("专注写字")}</span>
              </button>
            ) : (
              <fieldset className="gs-bar-seg gs-hide-mobile" aria-label={t("预览尺寸")}>
                <button type="button" aria-pressed={!phonePreview} onClick={() => setPhonePreview(false)}>
                  {t("桌面")}
                </button>
                <button type="button" aria-pressed={phonePreview} onClick={() => setPhonePreview(true)}>
                  {t("手机")}
                </button>
              </fieldset>
            )}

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
              <button type="button" className="dr-bar-pub" disabled={g.busy} onClick={() => void doPublish()}>
                {g.busy ? t("发布中…") : t("发布")}
              </button>
            ) : null}
          </>
        }
      />

      {closed ? <div className="gs-closed-banner dr-closed">{t("这座城已关闭，不能再发布。")}</div> : null}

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

      <main className={`gs-grid${activeArticle && zen ? " zen" : ""}${drawerOpen ? " drawer-open" : ""}`}>
        <section className="gs-left-col" aria-label={t("对话与内容模块")}>
          <div className="gs-drawer-head">
            <span>{t("对话与内容模块")}</span>
            <button type="button" className="gs-mini-btn" onClick={() => setDrawerOpen(false)}>
              {t("返回预览")}
            </button>
          </div>

          <div className="gs-mod-tabs" role="tablist" aria-label={t("内容模块")}>
            {(
              [
                { id: "ai", label: t("AI 对话"), icon: <Sparkles size={13} aria-hidden="true" />, cnt: null },
                {
                  id: "articles",
                  label: t("文章"),
                  icon: <PenLine size={13} aria-hidden="true" />,
                  cnt: studio.articles.filter((a) => a.enabled).length,
                },
                {
                  id: "curations",
                  label: t("策展"),
                  icon: <Layers size={13} aria-hidden="true" />,
                  cnt: studio.curations.filter((c) => c.enabled).length,
                },
                {
                  id: "events",
                  label: t("活动"),
                  icon: <Calendar size={13} aria-hidden="true" />,
                  cnt: g.hostedEvents.filter((ev) => ev.enabled).length,
                },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                className="gs-mod-tab"
                aria-selected={tab === item.id}
                onClick={() => setTab(item.id as StudioTab)}
              >
                {item.icon}
                <span>{item.label}</span>
                {item.cnt !== null ? <span className="gs-tab-cnt">{item.cnt}</span> : null}
              </button>
            ))}
          </div>

          <div className="gs-left-body">
            {tab === "ai" ? (
              <>
                {ui.inspireDna ? (
                  <div className="gs-inspire-banner">
                    <span>{t("已载入 @{author} 的排版气质（不复制其私人文字与照片）", { author: ui.inspireAuthor || "garden" })}</span>
                    <button type="button" className="gs-mini-btn" onClick={() => uiActions.setInspiration("", "")}>
                      <X size={12} aria-hidden="true" />
                    </button>
                  </div>
                ) : null}

                <div className="gs-chip-row">
                  {FOUNDATION_STYLES.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      className={`gs-mini-btn${studio.styleId === st.id ? " on" : ""}`}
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
                      <span>{t(st.label)}</span>
                    </button>
                  ))}
                </div>

                {studio.turns.length === 0 ? (
                  <div className="gs-turn ai">
                    <div className="gs-bubble">
                      {t("视觉与动效由 AI 按你的个人气质生成纯静态网页；右侧画布上的任何文字点击即可原地修改，无需调用 AI。")}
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

                <div className="gs-ext-card dr-ai-card">
                  <div className="gs-ext-head">
                    <span className="dr-ai-title">{t("用 AI 协作做一个专属网页")}</span>
                    <button type="button" className="gs-mini-btn" onClick={() => setShowPrompt(!showPrompt)}>
                      <span>{showPrompt ? t("收起提示词") : t("查看提示词")}</span>
                    </button>
                  </div>
                  <span className="gs-sec-hint">
                    {g.aiAvailable
                      ? t("当前已连接 AI 服务，也可复制提示词到外部 Claude Code / Codex 生成 .html 或 .zip 拖回。")
                      : t("当前离线或未配置城邦 AI：可一键复制提示词去外部 AI 工具生成，完成后拖回 .html 或 .zip。")}
                  </span>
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
                      <span>{copiedPrompt ? t("已复制") : t("复制提示词")}</span>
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
              </>
            ) : null}

            {tab === "articles" ? (
              <>
                <div className="gs-sec-row">
                  <span className="gs-sec-hint">{t("每篇文章自动烘焙为独立纯静态子页面")}</span>
                  {!closed ? (
                    <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                      <Plus size={12} aria-hidden="true" />
                      <span>{t("写新文章")}</span>
                    </button>
                  ) : null}
                </div>
                {studio.articles.map((art) => {
                  const slug = normalizeSlug(art.slug, "post");
                  return (
                    <div key={art.id} className={`gs-mod-card${art.enabled ? "" : " off"}`}>
                      <div className="gs-mod-top">
                        <span className="gs-mod-tag">/{slug}/index.html</span>
                        <div className="gs-chip-row">
                          <button
                            type="button"
                            className={`gs-mini-btn${art.enabled ? " on" : ""}`}
                            disabled={closed}
                            onClick={() => updateArticle(art.id, { enabled: !art.enabled })}
                          >
                            {art.enabled ? t("展示") : t("隐藏")}
                          </button>
                          <button
                            type="button"
                            className="gs-mini-btn"
                            onClick={() => {
                              setActiveArticleId(art.id);
                              setDrawerOpen(false);
                            }}
                          >
                            {t("编辑全文")}
                          </button>
                          {!closed && studio.articles.length > 1 ? (
                            <button
                              type="button"
                              className="gs-mini-btn danger"
                              aria-label={t("删除文章")}
                              onClick={() => deleteArticle(art.id)}
                            >
                              <Trash2 size={12} aria-hidden="true" />
                            </button>
                          ) : null}
                        </div>
                      </div>
                      <div className="gs-mod-title">{art.title}</div>
                      <div className="gs-mod-sub">{art.summary}</div>
                    </div>
                  );
                })}
              </>
            ) : null}

            {tab === "curations" ? (
              <>
                <div className="gs-sec-row">
                  <span className="gs-sec-hint">{t("勾选展示，右侧画布可直接点击修改策展按语")}</span>
                  {!closed ? (
                    <button type="button" className="gs-bar-pill" onClick={() => setPickerMode("curation")}>
                      <Plus size={12} aria-hidden="true" />
                      <span>{t("选素材建策展")}</span>
                    </button>
                  ) : null}
                </div>
                {g.materialChannels.length > 0 && !closed ? (
                  <div className="gs-chip-row">
                    {g.materialChannels.slice(0, 6).map((ch) => {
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
                            void face.changeStudio(
                              (cur) => ({
                                ...cur,
                                curations: [
                                  {
                                    id: `chan-${Date.now().toString(36)}`,
                                    title: ch.title,
                                    note: t("来自档案馆专题，共 {n} 条记录", { n: chanItems.length }),
                                    enabled: true,
                                    channelRef: ch.id,
                                    items: chanItems,
                                  },
                                  ...cur.curations,
                                ],
                              }),
                              `chan:${ch.id}`,
                            );
                            setActiveArticleId(null);
                          }}
                        >
                          <span>+ {ch.title}</span>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {studio.curations.length === 0 ? (
                  <div className="gs-mod-card">
                    <span className="gs-mod-sub">{t("尚未添加策展。可从档案馆挑选录音、文章或专题生成你的个人策展单。")}</span>
                  </div>
                ) : null}

                {studio.curations.map((cur) => (
                  <div key={cur.id} className={`gs-mod-card${cur.enabled ? "" : " off"}`}>
                    <div className="gs-mod-top">
                      <span className="gs-mod-tag">{t("{n} 条目", { n: cur.items.length })}</span>
                      <div className="gs-chip-row">
                        <button
                          type="button"
                          className={`gs-mini-btn${cur.enabled ? " on" : ""}`}
                          disabled={closed}
                          onClick={() =>
                            void face.changeStudio((s) => ({
                              ...s,
                              curations: s.curations.map((c) => (c.id === cur.id ? { ...c, enabled: !c.enabled } : c)),
                            }))
                          }
                        >
                          {cur.enabled ? t("展示") : t("隐藏")}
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
                    <div className="gs-mod-title">{cur.title}</div>
                    <div className="gs-mod-sub">{cur.note}</div>
                  </div>
                ))}
              </>
            ) : null}

            {tab === "events" ? (
              <>
                <span className="gs-sec-hint">{t("自动读取你在本城主持的活动，开启即可烘焙进纯静态首页")}</span>
                {g.hostedEvents.length === 0 ? (
                  <div className="gs-mod-card">
                    <span className="gs-mod-sub">{t("暂无你主持的活动记录。在「活动」应用发起或联席主持后会自动出现在这里。")}</span>
                  </div>
                ) : null}
                {g.hostedEvents.map((ev) => (
                  <div key={ev.id} className={`gs-mod-card${ev.enabled ? "" : " off"}`}>
                    <div className="gs-mod-top">
                      <span className="gs-mod-tag">{ev.date}</span>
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
                        {ev.enabled ? t("展示") : t("隐藏")}
                      </button>
                    </div>
                    <div className="gs-mod-title">{ev.title}</div>
                    <div className="gs-mod-sub">
                      {ev.place} · {ev.note}
                    </div>
                  </div>
                ))}
              </>
            ) : null}
          </div>

          {!closed ? (
            <div className="gs-composer">
              {attachments.length > 0 ? (
                <div className="gs-attach-strip">
                  {attachments.map((att) => (
                    <span key={att.id} className="gs-attach-pill">
                      <span>{att.label}</span>
                      <button
                        type="button"
                        aria-label={t("移除素材")}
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
                  placeholder={t("发资料或说想要什么感觉（视觉效果由 AI 量身生成）…")}
                  aria-label={t("给 AI 的建站要求")}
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
                    <button type="button" className="gs-tool-btn" onClick={() => setPickerMode("chat")}>
                      <Plus size={12} aria-hidden="true" />
                      <span>{t("档案馆/Pod")}</span>
                    </button>
                    <button type="button" className="gs-tool-btn" onClick={() => pdfInputRef.current?.click()}>
                      <FileText size={12} aria-hidden="true" />
                      <span>{t("PDF 简历")}</span>
                    </button>
                    <button type="button" className="gs-tool-btn" onClick={() => htmlInputRef.current?.click()}>
                      <FileCode2 size={12} aria-hidden="true" />
                      <span>{t("导入 HTML")}</span>
                    </button>
                  </div>
                  <button type="button" className="gs-send-btn" disabled={g.aiBusy} onClick={() => void sendPrompt()}>
                    {g.aiBusy ? t("生成中…") : t("发送")}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        <section
          className={`gs-right-col${dragging ? " dragging" : ""}`}
          aria-label={t("纯静态个人网站画布")}
          onDragOver={(e) => {
            if (!closed) {
              e.preventDefault();
              setDragging(true);
            }
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDropCanvas}
        >
          <div className={`gs-canvas-paper${!activeArticle && phonePreview ? " phone" : ""}`}>
            <iframe
              ref={iframeRef}
              id="gs-site-iframe"
              className="gs-site-iframe"
              title={t("个人网站静态预览")}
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
                t={t}
                onChange={(patch) => updateArticle(activeArticle.id, patch)}
                onBack={() => {
                  setActiveArticleId(null);
                  setZen(false);
                }}
                onPreviewStatic={() => setVisitorSlug(normalizeSlug(activeArticle.slug, "post"))}
              />
            ) : null}
          </div>

          {!closed ? (
            <div className="gs-mobile-dock">
              <button type="button" className="gs-mini-btn" onClick={() => setDrawerOpen(true)}>
                {t("内容/对话")}
              </button>
              <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                <Plus size={12} aria-hidden="true" />
                <span>{t("写文章")}</span>
              </button>
              <input
                type="text"
                value={mobileText}
                placeholder={t("跟 AI 说怎么改视觉…")}
                aria-label={t("给 AI 的建站要求")}
                onChange={(e) => setMobileText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    void sendPrompt(mobileText);
                  }
                }}
              />
              <button type="button" className="gs-send-btn" disabled={g.aiBusy} onClick={() => void sendPrompt(mobileText)}>
                {t("发送")}
              </button>
            </div>
          ) : null}
        </section>
      </main>

      {pickerMode ? (
        <Sheet
          open
          onOpenChange={(on) => {
            if (!on) setPickerMode(null);
          }}
          title={pickerMode === "chat" ? t("从档案馆或个人库引用素材") : t("挑选素材新建策展")}
          closeLabel={t("关闭")}
          closable
        >
          <MaterialPicker
            archiveItems={g.archiveMaterials}
            privateItems={g.privateMaterials}
            channels={g.materialChannels}
            selectable={pickerMode === "curation"}
            tapeQuotes={tapeQuotes}
            onLoadTapeQuotes={handleLoadQuotes}
            useFile={useFile}
            labels={gardenPickerLabels(t)}
            {...(pickerMode === "curation"
              ? {
                  renderBatchBar: (sel, clear) => (
                    <div className="gs-sec-row">
                      <span>{t("已选 {n} 条素材", { n: sel.length })}</span>
                      <div className="gs-chip-row">
                        <button type="button" className="gs-mini-btn" onClick={clear}>
                          {t("清空")}
                        </button>
                        <button type="button" className="gs-send-btn" onClick={() => addItemsAsCuration(sel)}>
                          {t("生成策展")}
                        </button>
                      </div>
                    </div>
                  ),
                }
              : {})}
            renderItemActions={(item) =>
              pickerMode === "chat" ? (
                <button type="button" className="gs-mini-btn on" onClick={() => addMaterialToChat(item)}>
                  {t("加入对话")}
                </button>
              ) : (
                <button type="button" className="gs-mini-btn on" onClick={() => addItemsAsCuration([item])}>
                  {t("加入策展")}
                </button>
              )
            }
          />
        </Sheet>
      ) : null}

      {visitorSlug !== false ? (
        <div className="gs-visitor-overlay" role="dialog" aria-label={t("纯静态公开页预览")}>
          <iframe
            className="gs-site-iframe"
            title={t("纯静态公开页预览")}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={visitorHtml}
          />
          <nav className="gs-visitor-bar">
            <span>
              /@{g.handle || "garden"}/{visitorSlug ? `${visitorSlug}/index.html` : "index.html"}
            </span>
            {visitorSlug ? (
              <button type="button" className="gs-mini-btn" onClick={() => setVisitorSlug(null)}>
                {t("静态首页")}
              </button>
            ) : null}
            <button type="button" className="gs-mini-btn on" onClick={() => setVisitorSlug(false)}>
              {t("返回工作台")}
            </button>
          </nav>
        </div>
      ) : null}
    </div>
  );
}

import { isPublicOriginalArticleCandidate, resolvePublicOriginalArticles, translationLang } from "@pol/app-kit";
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
import { hasRetiredBlock } from "../live-template.ts";
import type { StudioArticle, StudioCuration, StudioCurationItem } from "../model.ts";
import {
  applyStudioTextEdit,
  bakeStaticSite,
  createStudioArticleDraft,
  FOUNDATION_STYLES,
  inspectStudioPublicationSupport,
  isLegacyBakedStudioArticle,
  type ResolvedArticleSlug,
  renderStudioArticlePreview,
  resolveStudioArticleSlugs,
  type StudioPublicationSupport,
  upgradeStudioWithArticlesSection,
} from "../static-baker.ts";
import { cleanCardLinks } from "./lib/blocks.ts";
import { type PromptTool, promptLaunch, promptTool, uploadPrompt } from "./lib/prompt.ts";
import { writeZip } from "./lib/zip.ts";
import { formatSpace } from "./sheets.tsx";
import { Sigil } from "./site.tsx";
import type { Env, StudioTab, T } from "./store.ts";
import { StudioBar } from "./studio-bar.tsx";
import { type ArticlePublishUiState, TiptapArticleWriter } from "./tiptap-writer.tsx";
import "./studio.css";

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
    sourcesAria: t("Material sources"),
    archiveTab: t("City Archive"),
    privateTab: t("My Private Items"),
    privateHint: t("Audio, text, and photos visible only to you"),
    channelFilterAria: t("Filter by collection"),
    allChannels: t("All collections"),
    dateButton: t("By date"),
    clearDate: t("Clear date"),
    dateHint: t("Filter by event or record date"),
    searchAria: t("Search materials"),
    searchPlaceholder: t("Search title or text…"),
    allTags: t("All tags"),
    allKinds: t("All types"),
    kindAudio: t("Audio"),
    kindImage: t("Images"),
    kindVideo: t("Videos"),
    kindFile: t("Files"),
    kindText: t("Text"),
    kindLink: t("Links"),
    kindReplay: t("Replay"),
    kindRecap: t("Recap"),
    kindArticle: t("Article"),
    kindTranscript: t("Transcript"),
    privateBadge: t("Private"),
    loadingQuotes: t("Loading transcript quotes…"),
    emptyArchive: t("No items in the City Archive yet"),
    emptyPrivate: t("No private items yet"),
  };
}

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
  const mountedRef = useRef<{ sig: string; srcDoc: string; gen: number }>({ sig: "", srcDoc: "", gen: 0 });
  const loadedGenRef = useRef(-1);
  const latestHtmlRef = useRef<string>("");

  useEffect(() => {
    void face.openStudio();
  }, [face]);

  useEffect(() => {
    if (!copiedPrompt) return undefined;
    const timer = setTimeout(() => setCopiedPrompt(false), 2000);
    return () => clearTimeout(timer);
  }, [copiedPrompt]);

  const effectiveLinks = useMemo(
    () => cleanCardLinks(studio.links ?? g.people.get(g.me)?.card?.body.links ?? []).filter((link) => link.url !== ""),
    [studio.links, g.people, g.me],
  );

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

  const publicationSupport: StudioPublicationSupport = useMemo(() => inspectStudioPublicationSupport(studio), [studio]);
  const outdatedLists = hasRetiredBlock(studio.externalHtml || studio.homeTemplate);
  const [previewingArticlesUpgrade, setPreviewingArticlesUpgrade] = useState(false);

  useEffect(() => {
    if (publicationSupport.status !== "custom-unconnected" && previewingArticlesUpgrade) {
      setPreviewingArticlesUpgrade(false);
    }
  }, [publicationSupport.status, previewingArticlesUpgrade]);

  const previewTargetStudio = useMemo(
    () =>
      previewingArticlesUpgrade && publicationSupport.status === "custom-unconnected" ? upgradeStudioWithArticlesSection(studio) : studio,
    [previewingArticlesUpgrade, publicationSupport.status, studio],
  );

  const siteReadyForArticles = Boolean(g.handle && g.shown.kind && !g.shown.off);

  const publicArticlesByWork = useMemo(() => {
    const resolved = resolvePublicOriginalArticles(
      g.archiveMaterials.filter((m) => isPublicOriginalArticleCandidate(m) && (m.origin?.by === g.me || m.authorDid === g.me)),
      g.handle
        ? {
            siteOfDid: (did) =>
              did === g.me
                ? {
                    did: g.me,
                    handle: g.handle,
                    active: siteReadyForArticles,
                  }
                : undefined,
          }
        : undefined,
    );
    const map = new Map<string, (typeof resolved)[number]>();
    for (const art of resolved) {
      const cleanWork = art.workRef.replace(/^work:/, "");
      map.set(cleanWork, art);
    }
    return map;
  }, [g.archiveMaterials, g.me, g.handle, siteReadyForArticles]);

  const previewWorks = useMemo(() => {
    const editing = new Map(studio.articles.map((article) => [article.workId?.replace(/^work:/, ""), article.id]));
    return [...publicArticlesByWork].map(([workId, article]) => ({
      id: editing.get(workId) ?? workId,
      kind: "article" as const,
      title: article.defaultTitle,
      summary: article.defaultAbout ?? "",
      at: article.publishedAt,
    }));
  }, [studio.articles, publicArticlesByWork]);

  const bakedPreview = useMemo(
    () =>
      bakeStaticSite(previewTargetStudio, g.hostedEvents, effectiveLinks, {
        preview: true,
        mediaUrls: previewMediaUrls,
        works: previewWorks,
        now: Date.now(),
      }),
    [previewTargetStudio, g.hostedEvents, effectiveLinks, previewMediaUrls, previewWorks],
  );

  const bakedClean = useMemo(
    () => bakeStaticSite(studio, g.hostedEvents, effectiveLinks, { preview: false, works: previewWorks, now: Date.now() }),
    [studio, g.hostedEvents, effectiveLinks, previewWorks],
  );

  const styleSignature = `${previewTargetStudio.styleId}\0${previewTargetStudio.bg}\0${previewTargetStudio.ink}\0${previewTargetStudio.homeTemplate}\0${previewTargetStudio.externalHtml ?? ""}`;
  latestHtmlRef.current = bakedPreview.homeHtml;
  if (mountedRef.current.sig !== styleSignature) {
    mountedRef.current = { sig: styleSignature, srcDoc: injectIdiomorphBridge(bakedPreview.homeHtml), gen: mountedRef.current.gen + 1 };
  }
  const previewGen = mountedRef.current.gen;

  useEffect(() => {
    if (loadedGenRef.current !== previewGen) return;
    iframeRef.current?.contentWindow?.postMessage({ type: "garden:morph", html: bakedPreview.homeHtml }, "*");
  }, [bakedPreview.homeHtml, previewGen]);

  useEffect(() => {
    return face.onPreviewMessage((data, source) => {
      if (!source || source !== iframeRef.current?.contentWindow) return;
      if (data.type === "garden:text" && typeof data.value === "string") {
        const bind = typeof data.bind === "string" ? data.bind : "";
        const editId = typeof data.editId === "string" ? data.editId : "";
        void face.changeStudio(
          (cur) => applyStudioTextEdit(cur, { bind, editId, value: data.value as string }),
          `inline:${bind || editId}`,
        );
        if (data.done === true) {
          toast(t("Changes saved"));
        }
      } else if (data.type === "garden:open-article" && typeof data.id === "string") {
        setTabTouched(true);
        uiActions.setStudioTab("write");
        setActiveArticleId(data.id);
      }
    });
  }, [face, setActiveArticleId, uiActions, t, toast]);

  const resolvedArticleSlugs = useMemo(() => resolveStudioArticleSlugs(studio.articles), [studio.articles]);
  const slugByArticleId = useMemo(() => {
    const map = new Map<string, ResolvedArticleSlug>();
    for (const entry of resolvedArticleSlugs) {
      if (!map.has(entry.id)) map.set(entry.id, entry);
    }
    return map;
  }, [resolvedArticleSlugs]);

  const sortedArticles = useMemo(
    () => [...studio.articles].sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned))),
    [studio.articles],
  );

  const activeArticle = useMemo(
    () => (activeArticleId ? (studio.articles.find((a) => a.id === activeArticleId) ?? null) : null),
    [studio.articles, activeArticleId],
  );

  const activeSlugInfo = activeArticle ? slugByArticleId.get(activeArticle.id) : undefined;

  const activeArticlePreviewHtml = useMemo(() => {
    if (!activeArticle) return "";
    if (!activeArticle.workId && activeSlugInfo && bakedPreview.articleHtmlBySlug[activeSlugInfo.slug]) {
      return bakedPreview.articleHtmlBySlug[activeSlugInfo.slug] ?? "";
    }
    return renderStudioArticlePreview(previewTargetStudio, activeArticle, previewMediaUrls);
  }, [activeArticle, activeSlugInfo, bakedPreview, previewTargetStudio, previewMediaUrls]);

  const [inFlightWork, setInFlightWork] = useState<Readonly<Record<string, "publishing" | "verifying">>>({});
  const [articlePublishErrors, setArticlePublishErrors] = useState<Readonly<Record<string, string>>>({});
  const [verifiedUrlsByWork, setVerifiedUrlsByWork] = useState<Readonly<Record<string, string>>>({});

  useEffect(() => {
    const verifyingWorks = Object.entries(inFlightWork)
      .filter(([, state]) => state === "verifying")
      .map(([workId]) => workId);
    if (verifyingWorks.length === 0 || !g.me || !face.watchPortfolio) return;
    return face.watchPortfolio(g.me, (portfolio) => {
      const confirmedPaths = new Set<string>();
      for (const item of portfolio.articles) {
        if (item.primaryPath) confirmedPaths.add(item.primaryPath.split("?")[0] ?? item.primaryPath);
      }
      if (confirmedPaths.size === 0) return;
      const settled: [string, string][] = [];
      for (const workId of verifyingWorks) {
        const pub = publicArticlesByWork.get(workId);
        if (pub?.primaryHandle && pub.primaryPath && confirmedPaths.has(pub.primaryPath)) {
          settled.push([workId, pub.primaryPath]);
        }
      }
      if (settled.length === 0) return;
      setInFlightWork((prev) => {
        const next = { ...prev };
        for (const [workId] of settled) delete next[workId];
        return next;
      });
      setVerifiedUrlsByWork((prev) => {
        const next = { ...prev };
        for (const [workId, url] of settled) next[workId] = url;
        return next;
      });
      toast(t("Article published"));
    });
  }, [inFlightWork, g.me, face.watchPortfolio, publicArticlesByWork, toast, t]);

  const hiddenOwnByWork = useMemo(() => {
    const map = new Map<string, (typeof g.privateMaterials)[number]>();
    for (const item of [...(g.hiddenMaterials ?? []), ...g.privateMaterials]) {
      if (item.workKind !== "article" || !item.article) continue;
      const cleanWork = (item.article.workKey || item.ref).replace(/^work:/, "");
      if (!cleanWork || publicArticlesByWork.has(cleanWork)) continue;
      map.set(cleanWork, item);
    }
    return map;
  }, [g.hiddenMaterials, g.privateMaterials, publicArticlesByWork]);

  const remoteRecoverableWorks = useMemo(() => {
    const localWorks = new Set(studio.articles.map((a) => a.workId?.replace(/^work:/, "")).filter(Boolean));
    const list: {
      readonly workId: string;
      readonly title: string;
      readonly summary: string;
      readonly date: string;
      readonly hidden: boolean;
      readonly languages: readonly string[];
      readonly publicUrl: string;
    }[] = [];
    for (const [workId, pub] of publicArticlesByWork) {
      if (localWorks.has(workId)) continue;
      list.push({
        workId,
        title: pub.defaultTitle,
        summary: pub.defaultAbout ?? "",
        date: new Date(pub.publishedAt).toISOString().slice(0, 10),
        hidden: false,
        languages: pub.editions.map((e) => e.lang),
        publicUrl: pub.primaryHandle ? pub.primaryPath : "",
      });
    }
    for (const [workId, priv] of hiddenOwnByWork) {
      if (localWorks.has(workId)) continue;
      list.push({
        workId,
        title: priv.title,
        summary: priv.excerpt,
        date: new Date(priv.at).toISOString().slice(0, 10),
        hidden: true,
        languages: (priv.article?.articles ?? []).map((e) => (e.lang.trim() === "" ? "en" : translationLang(e.lang.trim()))),
        publicUrl: "",
      });
    }
    return list;
  }, [studio.articles, publicArticlesByWork, hiddenOwnByWork]);

  const getArticleUiState = (
    art: StudioArticle,
  ): {
    readonly state: ArticlePublishUiState;
    readonly publicUrl: string;
    readonly hasUnpublishedEdits: boolean;
    readonly availableEditions: readonly string[];
  } => {
    const workId = art.workId?.replace(/^work:/, "") ?? "";
    if (!workId) {
      return { state: art.enabled ? "published" : "draft", publicUrl: "", hasUnpublishedEdits: false, availableEditions: [] };
    }
    const flight = inFlightWork[workId];
    const pub = publicArticlesByWork.get(workId);
    const hidden = hiddenOwnByWork.get(workId);
    const activeLang = art.lang || "en";
    const edMeta = art.editions?.[activeLang];
    const dirtySincePublish = Boolean(pub && (!edMeta?.publishedRev || studio.rev > (art.publishedRev ?? 0)));
    const liveUrl = verifiedUrlsByWork[workId] || (pub?.primaryHandle ? pub.primaryPath : "");
    const remoteLangs = pub
      ? pub.editions.map((e) => e.lang)
      : (hidden?.article?.articles ?? []).map((e) => (e.lang.trim() === "" ? "en" : translationLang(e.lang.trim())));
    if (flight === "publishing") {
      return { state: "publishing", publicUrl: liveUrl, hasUnpublishedEdits: dirtySincePublish, availableEditions: remoteLangs };
    }
    if (flight === "verifying") {
      return { state: "verifying", publicUrl: "", hasUnpublishedEdits: dirtySincePublish, availableEditions: remoteLangs };
    }
    if (hidden && !pub) {
      return { state: "unpublished", publicUrl: "", hasUnpublishedEdits: false, availableEditions: remoteLangs };
    }
    if (pub && liveUrl) {
      return { state: "published", publicUrl: liveUrl, hasUnpublishedEdits: dirtySincePublish, availableEditions: remoteLangs };
    }
    return { state: "draft", publicUrl: "", hasUnpublishedEdits: false, availableEditions: remoteLangs };
  };

  const handleSelectArticleLang = async (art: StudioArticle, nextLangRaw: string): Promise<void> => {
    const nextLang = translationLang(nextLangRaw.trim() || "en");
    const currentLang = art.lang || "en";
    if (nextLang === currentLang) return;
    const savedCurrent = {
      title: art.title,
      summary: art.summary,
      html: art.html,
      ...(art.editions?.[currentLang]?.publishedRev !== undefined ? { publishedRev: art.editions[currentLang]!.publishedRev } : {}),
    };
    let targetDraft = art.editions?.[nextLang];
    if (!targetDraft && art.workId) {
      try {
        const loaded = await face.loadArticleEdition(art.workId, nextLang);
        if (loaded.lang === nextLang) {
          targetDraft = {
            title: loaded.title,
            summary: loaded.summary,
            html: loaded.html,
          };
        }
      } catch {}
    }
    const nextFields = targetDraft ?? { title: "", summary: "", html: "<p></p>" };
    void face.changeStudio(
      (cur) => ({
        ...cur,
        articles: cur.articles.map((a) =>
          a.id === art.id
            ? {
                ...a,
                lang: nextLang,
                title: nextFields.title,
                summary: nextFields.summary,
                html: nextFields.html,
                editions: {
                  ...(a.editions ?? {}),
                  [currentLang]: savedCurrent,
                  [nextLang]: nextFields,
                },
              }
            : a,
        ),
      }),
      `art-lang:${art.id}:${nextLang}`,
    );
  };

  const handleOpenRemoteArticle = async (workId: string, lang?: string): Promise<void> => {
    try {
      const loaded = await face.loadArticleEdition(workId, lang);
      const existing = studio.articles.find((a) => a.workId?.replace(/^work:/, "") === workId);
      if (existing) {
        setActiveArticleId(existing.id);
        setDrawerOpen(false);
        return;
      }
      const id = `art-${workId.slice(0, 32)}`;
      const hydrated: StudioArticle = {
        id,
        slug: "",
        date: new Date().toISOString().slice(0, 10),
        title: loaded.title,
        summary: loaded.summary,
        html: loaded.html,
        enabled: false,
        workId,
        lang: loaded.lang,
        editions: {
          [loaded.lang]: {
            title: loaded.title,
            summary: loaded.summary,
            html: loaded.html,
          },
        },
      };
      await face.changeStudio((cur) => ({ ...cur, articles: [hydrated, ...cur.articles] }), `recover:${workId}`);
      setTabTouched(true);
      uiActions.setStudioTab("write");
      setActiveArticleId(id);
      setDrawerOpen(false);
    } catch (err) {
      toast(said(err), true);
    }
  };

  const handlePublishStandaloneArticle = async (art: StudioArticle): Promise<void> => {
    if (closed) return;
    const workId = (art.workId ?? `article-${art.id}`).replace(/^work:/, "");
    if (inFlightWork[workId] === "publishing") return;
    if (!siteReadyForArticles) {
      setArticlePublishErrors((prev) => ({
        ...prev,
        [workId]: t("Publish your Garden site first to publish articles publicly."),
      }));
      toast(t("Publish your Garden site before publishing articles."), true);
      return;
    }
    const lang = art.lang || "en";
    const authorName = studio.profile.name.trim() || `@${g.handle}`;
    const alreadyLive = publicArticlesByWork.has(workId);
    const confirmed = await ask({
      kind: "yesNo",
      title: alreadyLive ? t("Publish article update?") : t("Publish article?"),
      body: t("Publishes as {author} on /@{handle} ({lang}). Visible publicly on your site, RSS, and City Archive.", {
        author: authorName,
        handle: g.handle,
        lang,
      }),
      yes: alreadyLive ? t("Publish update") : t("Publish article"),
    });
    if (!confirmed) return;

    setArticlePublishErrors((prev) => {
      const next = { ...prev };
      delete next[workId];
      return next;
    });
    setInFlightWork((prev) => ({ ...prev, [workId]: "publishing" }));
    try {
      const out = await face.publishArticle({ articleId: art.id, lang });
      if (out.status === "published" && out.url) {
        setInFlightWork((prev) => {
          const next = { ...prev };
          delete next[workId];
          return next;
        });
        setVerifiedUrlsByWork((prev) => ({ ...prev, [workId]: out.url }));
        toast(t("Article published"));
      } else {
        setInFlightWork((prev) => ({ ...prev, [workId]: "verifying" }));
        toast(t("Saved locally — waiting to verify public URL"));
      }
    } catch (err) {
      setInFlightWork((prev) => {
        const next = { ...prev };
        delete next[workId];
        return next;
      });
      const msg = said(err);
      setArticlePublishErrors((prev) => ({ ...prev, [workId]: msg }));
      toast(msg, true);
    }
  };

  const handleUnpublishStandaloneArticle = async (art: StudioArticle): Promise<void> => {
    const workId = art.workId?.replace(/^work:/, "");
    if (!workId || closed) return;
    const ok = await ask({
      kind: "yesNo",
      title: t("Unpublish this article?"),
      body: t(
        "Hides all language editions from your site, RSS feeds, and City Archive. Your work stays recoverable so you can edit or republish anytime.",
      ),
      yes: t("Unpublish"),
      danger: true,
    });
    if (!ok) return;
    try {
      await face.unpublishArticle(workId);
      setVerifiedUrlsByWork((prev) => {
        const next = { ...prev };
        delete next[workId];
        return next;
      });
      toast(t("Article unpublished"));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const handleRepublishStandaloneArticle = async (workIdRaw: string): Promise<void> => {
    const workId = workIdRaw.replace(/^work:/, "");
    if (!workId || closed) return;
    if (!siteReadyForArticles) {
      toast(t("Publish your Garden site before publishing articles."), true);
      return;
    }
    try {
      const out = await face.republishArticle(workId);
      if (out.status === "published" && out.url) {
        setVerifiedUrlsByWork((prev) => ({ ...prev, [workId]: out.url! }));
        toast(t("Article republished"));
      } else {
        setInFlightWork((prev) => ({ ...prev, [workId]: "verifying" }));
        toast(t("Republishing — verifying public URL"));
      }
    } catch (err) {
      toast(said(err), true);
    }
  };

  const slugTakenText = t("This name is taken.", { $ctx: "Garden name (URL /@name): already taken by someone else" });

  const addNewArticle = (): void => {
    if (closed) return;
    const now = Date.now();
    let id = `art-${now.toString(36)}`;
    let suffix = 2;
    while (studio.articles.some((a) => a.id === id)) {
      id = `art-${now.toString(36)}-${suffix}`;
      suffix += 1;
    }
    const created = createStudioArticleDraft({ id, now });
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
        title: t("Delete this article?"),
        body: t("You can restore it using the Undo button at the top."),
        yes: t("Delete"),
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
      toast(t("Avatar updated"));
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

  const handleAddContact = async (): Promise<void> => {
    const [link] = cleanCardLinks([{ label: linkLabel.trim(), url: linkUrl.trim() }]);
    if (!link) {
      toast(t("Enter a label and a valid email address or website."), true);
      return;
    }
    try {
      await face.setStudioLinks([...effectiveLinks, link]);
      setLinkLabel("");
      setLinkUrl("");
      setAddingLink(false);
    } catch (err) {
      toast(said(err), true);
    }
  };

  const handleRemoveContact = (idx: number): void => {
    void face.setStudioLinks(effectiveLinks.filter((_, i) => i !== idx)).catch((err) => toast(said(err), true));
  };

  const sendPrompt = async (rawInput?: string): Promise<void> => {
    if (closed || g.aiBusy) return;
    const text = (rawInput ?? chatText).trim();
    if (!text && attachments.length === 0) return;
    setChatText("");
    const materialsText = attachments.map((a) => `【${a.label}】\n${a.text}`).join("\n\n");
    setAttachments([]);
    setActiveArticleId(null);
    setZen(false);
    setDrawerOpen(false);
    try {
      await face.generateStudioSite({
        prompt: text,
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
        toast(t("Garden published"));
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
      toast(t("Custom webpage imported. Click any text on the right to fine-tune it."));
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
        toast(t("No readable text could be extracted from this PDF."), true);
        return;
      }
      setAttachments((prev) => [...prev, { id: `pdf-${Date.now()}`, label: pdf.name, text: extracted }]);
      toast(t("Extracted resume text locally on your device"));
    } catch (err) {
      toast(said(err), true);
    }
  };

  const exportStaticZip = (): void => {
    const readable = {
      path: "/index.html",
      bytes: new TextEncoder().encode(bakedClean.homeHtml),
      type: "text/html; charset=utf-8",
    };
    const zipBytes = writeZip([readable, ...bakedClean.files.filter(({ path }) => path !== readable.path)]);
    const name = `${g.handle || "garden"}.zip`;
    face.downloadBytes(name, zipBytes, "application/zip");
    toast(t("Downloaded site backup (.zip)"));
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
    other: t("Other"),
  };

  const copyExternalPrompt = async (): Promise<boolean> => {
    try {
      await face.copy(promptText);
      setCopiedPrompt(true);
      toast(t("Prompt copied."));
      return true;
    } catch {
      toast(t("Couldn’t copy."), true);
      return false;
    }
  };

  const openExternalAi = (e: MouseEvent): void => {
    if (!launch.copy) return;
    e.preventDefault();
    face.openAfter(launch.url, copyExternalPrompt);
  };

  const spaceLabel = g.space ? `${t("Storage")} ${formatSpace(g.space.used, g.space.quota)}` : "";
  const hasClassicStationery = g.shown.kind === "garden" || draft.rev > 0;
  const menuItems: MenuItem[] = [
    {
      label: t("Preview Public Site"),
      icon: <Eye size={15} aria-hidden="true" />,
      onSelect: () => setVisitorSlug(null),
    },
    ...(g.handle && !closed
      ? [
          {
            label: t("Share & QR Card"),
            icon: <Share2 size={15} aria-hidden="true" />,
            onSelect: () => openCard("share"),
          },
        ]
      : []),
    ...(!closed && g.studioCanUndo
      ? [
          {
            label: t("Undo Last Step"),
            icon: <RotateCcw size={15} aria-hidden="true" />,
            onSelect: () => {
              void face.studioUndo();
            },
          },
        ]
      : []),
    {
      label: t("Version History"),
      icon: <HistoryIcon size={15} aria-hidden="true" />,
      onSelect: () => void ask({ kind: "history" }),
    },
    {
      label: t("Export Site Backup (.zip)"),
      icon: <Download size={15} aria-hidden="true" />,
      onSelect: exportStaticZip,
    },
    ...(hasClassicStationery
      ? [
          {
            label: t("Open Classic Stationery"),
            onSelect: () => go("/garden/edit"),
          },
        ]
      : []),
    ...(spaceLabel ? [{ label: spaceLabel, disabled: true, onSelect: () => {} }] : []),
    ...(g.shown.kind && !g.shown.off && !closed
      ? [
          {
            label: t("Unpublish Garden"),
            icon: <Trash2 size={15} aria-hidden="true" />,
            danger: true,
            onSelect: () =>
              void ask({
                kind: "yesNo",
                title: t("Unpublish your garden?"),
                body: t("Unpublishing hides this from the gallery so others can’t view it. Previous versions are kept."),
                yes: t("Unpublish"),
                danger: true,
              }).then((ok) => {
                if (ok) {
                  void face.unpublish().then(
                    () => toast(t("Unpublished")),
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
    toast(t("Added to references"));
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
      toast(t("Added to curation"));
      return;
    }
    const id = `cur-${Date.now().toString(36)}`;
    void face.changeStudio(
      (cur) => ({
        ...cur,
        curations: [
          {
            id,
            title: items[0]?.channelTitle || t("My Picks"),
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
    toast(t("Created curation list — add a title and note"));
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

  const editInAssistant = env.canEditInAssistant && (
    <button type="button" className="gs-mini-btn on" onClick={() => go("/demos/garden")}>
      <Sparkles size={13} aria-hidden="true" />
      {t("Edit in Assistant")}
    </button>
  );

  const publishLabel = g.busy ? t("Publishing…") : !liveStatic ? t("Publish") : studioDirty ? t("Publish Update") : t("Share");

  return (
    <div className="frame gs-studio-shell">
      <StudioBar
        env={env}
        leftExtra={
          <>
            {!closed ? (
              <button type="button" className="gs-handle-pill gs-hide-mobile" onClick={() => openCard(g.handle ? "share" : "static")}>
                {g.handle ? `@${g.handle}` : t("Claim @handle")}
              </button>
            ) : g.handle ? (
              <span className="gs-handle-text gs-hide-mobile">@{g.handle}</span>
            ) : null}
            {!closed && liveStatic && studioDirty ? <span className="gs-dirty-hint gs-hide-mobile">{t("Unpublished changes")}</span> : null}
          </>
        }
        right={
          <>
            {!closed ? (
              <button
                type="button"
                className="dr-bar-ico gs-hide-mobile"
                aria-label={t("Undo")}
                title={t("Undo")}
                disabled={!g.studioCanUndo}
                onClick={() => void face.studioUndo()}
              >
                <RotateCcw size={15} aria-hidden="true" />
              </button>
            ) : null}

            <UiMenu
              trigger={
                <button type="button" className="dr-bar-ico" aria-label={t("More")}>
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

      {closed ? <div className="gs-closed-banner dr-closed">{t("This city has closed. You can no longer publish.")}</div> : null}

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
        <section className="gs-left-col" aria-label={t("Garden Studio")}>
          <div className="gs-drawer-head">
            <span>{t("Edit My Garden")}</span>
            <button type="button" className="gs-mini-btn" onClick={() => setDrawerOpen(false)}>
              {t("View Page")}
            </button>
          </div>

          <div className="gs-mod-head">
            <div className="gs-mod-tabs" role="tablist" aria-label={t("Garden Sections")}>
              <button type="button" role="tab" className="gs-mod-tab" aria-selected={tab === "home"} onClick={() => selectTab("home")}>
                <Home size={13} aria-hidden="true" />
                <span>{t("Home")}</span>
              </button>
              <button type="button" role="tab" className="gs-mod-tab" aria-selected={tab === "write"} onClick={() => selectTab("write")}>
                <PenLine size={13} aria-hidden="true" />
                <span>{t("Write")}</span>
                {studio.articles.length > 0 ? <span className="gs-tab-cnt">{studio.articles.length}</span> : null}
              </button>
              <button type="button" role="tab" className="gs-mod-tab" aria-selected={tab === "style"} onClick={() => selectTab("style")}>
                <Sparkles size={13} aria-hidden="true" />
                <span>{t("Style")}</span>
              </button>
            </div>
            <button
              type="button"
              className="gs-collapse-btn gs-hide-mobile"
              aria-label={t("Hide Sidebar")}
              title={t("Hide Sidebar")}
              onClick={() => setZen(true)}
            >
              <PanelLeftClose size={15} aria-hidden="true" />
            </button>
          </div>

          <div className="gs-left-body">
            {publicationSupport.status === "conflict" ? (
              <p className="gs-sec-hint" role="status" data-studio-publication-conflict>
                {t("Existing site path {paths} takes priority; public articles remain readable on Archive.", {
                  paths: publicationSupport.conflictingPaths.join(", "),
                })}
              </p>
            ) : publicationSupport.status === "custom-unconnected" && !closed ? (
              <div className="gs-mod-card" data-studio-publication-upgrade>
                <span className="gs-sec-hint">
                  {previewingArticlesUpgrade
                    ? outdatedLists
                      ? t("Previewing your homepage with lists that update by themselves. Apply to keep them.")
                      : t("Previewing the articles section on your custom homepage. Apply to keep it.")
                    : outdatedLists
                      ? t("This page’s event and article lists no longer update. Update the lists, then publish.")
                      : t("Your custom HTML has no articles section yet.")}
                </span>
                <div className="gs-chip-row">
                  {previewingArticlesUpgrade ? (
                    <>
                      <button
                        type="button"
                        className="gs-mini-btn on"
                        data-studio-upgrade-apply
                        onClick={() => {
                          setPreviewingArticlesUpgrade(false);
                          void face.changeStudio((cur) => upgradeStudioWithArticlesSection(cur), "upgrade:articles-section");
                        }}
                      >
                        {t("Apply")}
                      </button>
                      <button
                        type="button"
                        className="gs-mini-btn"
                        data-studio-upgrade-cancel
                        onClick={() => setPreviewingArticlesUpgrade(false)}
                      >
                        {t("Cancel")}
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="gs-mini-btn on"
                      data-studio-upgrade-preview
                      onClick={() => setPreviewingArticlesUpgrade(true)}
                    >
                      {outdatedLists ? t("Preview updated lists") : t("Preview articles section")}
                    </button>
                  )}
                </div>
              </div>
            ) : null}
            {tab === "home" ? (
              <>
                {editInAssistant}
                {studio.externalHtml ? (
                  <div className="gs-import-banner">
                    <span>{t("Using an imported custom webpage. Click text on the right to edit, or switch back to a template.")}</span>
                    {!closed ? (
                      <button
                        type="button"
                        className="gs-mini-btn"
                        onClick={() =>
                          void face.changeStudio((cur) => {
                            const { externalHtml: _ext, ...rest } = cur;
                            return { ...rest, textOverrides: {} };
                          }, "reset:template")
                        }
                      >
                        {t("Use Template")}
                      </button>
                    ) : null}
                  </div>
                ) : null}

                <div className="gs-card-sec">
                  <div className="gs-sec-title">{t("My Card")}</div>
                  <div className="gs-profile-row">
                    <button
                      type="button"
                      className="gs-avatar-btn"
                      disabled={closed}
                      aria-label={t("Change Avatar")}
                      title={t("Change Avatar")}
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
                        placeholder={t("Your name")}
                        aria-label={t("Name")}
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
                        placeholder={t("Current focus or city (optional)")}
                        aria-label={t("Focus or city")}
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
                    placeholder={t("Write a short bio so visitors know who you are…")}
                    aria-label={t("Bio", { $ctx: "studio bio field" })}
                    onChange={(e) =>
                      void face.changeStudio((s) => ({ ...s, profile: { ...s.profile, tagline: e.target.value } }), "profile:tagline")
                    }
                  />
                </div>
                {!studio.externalHtml ? (
                  <div className="gs-card-sec">
                    <div className="gs-sec-title">{t("Website Contacts")}</div>
                    <div className="gs-chip-row">
                      {effectiveLinks.map((item, idx) => (
                        <span key={`${item.url}-${item.label}`} className="gs-link-chip" title={item.url}>
                          <span>{item.label}</span>
                          {!closed ? (
                            <button
                              type="button"
                              className="gs-chip-del"
                              aria-label={t("Delete Link")}
                              onClick={() => handleRemoveContact(idx)}
                            >
                              <X size={11} aria-hidden="true" />
                            </button>
                          ) : null}
                        </span>
                      ))}
                      {!closed && effectiveLinks.length < 8 && !addingLink ? (
                        <button type="button" className="gs-mini-btn" onClick={() => setAddingLink(true)}>
                          <Link2 size={12} aria-hidden="true" />
                          <span>{t("Add Contact")}</span>
                        </button>
                      ) : null}
                    </div>

                    {addingLink && !closed ? (
                      <form
                        className="gs-inline-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleAddContact();
                        }}
                      >
                        <input
                          type="text"
                          className="gs-field-inp"
                          value={linkLabel}
                          maxLength={32}
                          placeholder={t("Label, like Business inquiries")}
                          aria-label={t("Link label")}
                          onChange={(e) => setLinkLabel(e.target.value)}
                        />
                        <input
                          type="text"
                          className="gs-field-inp"
                          value={linkUrl}
                          placeholder={t("Email or website")}
                          aria-label={t("Email or website")}
                          onChange={(e) => setLinkUrl(e.target.value)}
                        />
                        <div className="gs-chip-row">
                          <button type="submit" className="gs-mini-btn on">
                            {t("Add")}
                          </button>
                          <button type="button" className="gs-mini-btn" onClick={() => setAddingLink(false)}>
                            {t("Cancel")}
                          </button>
                        </div>
                      </form>
                    ) : null}
                  </div>
                ) : null}

                <div className="gs-card-sec">
                  <div className="gs-sec-row">
                    <span className="gs-sec-title">{t("Articles")}</span>
                    {!closed ? (
                      <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                        <Plus size={12} aria-hidden="true" />
                        <span>{t("New article")}</span>
                      </button>
                    ) : null}
                  </div>
                  {sortedArticles.length === 0 ? (
                    <span className="gs-sec-hint">{t("No articles yet. Anything you write appears on your garden home.")}</span>
                  ) : (
                    <div className="gs-compact-list">
                      {sortedArticles.slice(0, 4).map((art) => {
                        const slugInfo = slugByArticleId.get(art.id);
                        const hasConflict = slugInfo?.conflictWithId !== undefined;
                        return (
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
                            <span className="gs-compact-title">{art.title.trim() || t("Untitled draft")}</span>
                            <span className="gs-compact-badges">
                              {hasConflict && slugInfo ? (
                                <span className="gs-pill-muted" role="status" data-slug-conflict={slugInfo.slug}>
                                  {slugInfo.slug !== slugInfo.baseSlug ? `${slugTakenText} → /${slugInfo.slug}` : slugTakenText}
                                </span>
                              ) : null}
                              {art.pinned ? <span className="gs-pill-tag">{t("Featured")}</span> : null}
                              {!art.enabled ? <span className="gs-pill-muted">{t("Draft")}</span> : null}
                            </span>
                          </button>
                        );
                      })}
                      {sortedArticles.length > 4 ? (
                        <button type="button" className="gs-link-more" onClick={() => selectTab("write")}>
                          {t("View all {n} articles", { n: sortedArticles.length })}
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                <div className="gs-card-sec">
                  <div className="gs-sec-row">
                    <span className="gs-sec-title">{t("My Curations")}</span>
                    {!closed ? (
                      <button type="button" className="gs-mini-btn on" onClick={() => setPickerTarget({ kind: "curation" })}>
                        <Plus size={12} aria-hidden="true" />
                        <span>{t("Pick Items")}</span>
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
                                      note: t("From Archive channel · {n} items", { n: chanItems.length }),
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
                    <span className="gs-sec-hint">{t("Curate favorite Archive posts and audio quotes into personal reading lists.")}</span>
                  ) : null}

                  {studio.curations.map((cur) => {
                    const expanded = expandedCurId === cur.id;
                    return (
                      <div key={cur.id} className={`gs-mod-card${cur.enabled ? "" : " off"}`}>
                        <div className="gs-mod-top">
                          <span className="gs-mod-tag">{t("{n} picks", { n: cur.items.length })}</span>
                          <div className="gs-chip-row">
                            {!closed ? (
                              <>
                                <button
                                  type="button"
                                  className={`gs-mini-btn${cur.pinned ? " on" : ""}`}
                                  aria-label={t("Pin curation")}
                                  title={t("Pin")}
                                  onClick={() => updateCuration(cur.id, { pinned: !cur.pinned })}
                                >
                                  <Star size={11} aria-hidden="true" />
                                </button>
                                <button
                                  type="button"
                                  className={`gs-mini-btn${cur.enabled ? " on" : ""}`}
                                  onClick={() => updateCuration(cur.id, { enabled: !cur.enabled })}
                                >
                                  {cur.enabled ? t("Public") : t("Hidden")}
                                </button>
                              </>
                            ) : null}
                            <button type="button" className="gs-mini-btn" onClick={() => setExpandedCurId(expanded ? null : cur.id)}>
                              {expanded ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                              <span>{expanded ? t("Collapse") : t("Edit")}</span>
                            </button>
                            {!closed ? (
                              <button
                                type="button"
                                className="gs-mini-btn danger"
                                aria-label={t("Delete curation")}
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
                              placeholder={t("Curation title…")}
                              aria-label={t("Curation title")}
                              onChange={(e) => updateCuration(cur.id, { title: e.target.value })}
                            />
                            <textarea
                              className="gs-field-ta"
                              rows={2}
                              value={cur.note}
                              maxLength={400}
                              placeholder={t("Why you recommend these…")}
                              aria-label={t("Recommendation note")}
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
                                      aria-label={t("Remove item")}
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
                              <span>{t("Add More Items")}</span>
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
                  <div className="gs-sec-title">{t("Events")}</div>
                  {g.hostedEvents.length === 0 ? (
                    <span className="gs-sec-hint">
                      {t("Events you host or speak at appear here automatically so you can feature them.")}
                    </span>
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
                          {ev.enabled ? t("Public") : t("Hidden")}
                        </button>
                      </div>
                      <div className="gs-mod-title">{ev.title}</div>
                      {ev.enabled && !closed ? (
                        <input
                          type="text"
                          className="gs-field-inp"
                          value={ev.note}
                          maxLength={120}
                          placeholder={t("Add a short note on your role or recap…")}
                          aria-label={t("Event note")}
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
                  <span className="gs-sec-title">{t("All Articles")}</span>
                  {!closed ? (
                    <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                      <Plus size={12} aria-hidden="true" />
                      <span>{t("New article")}</span>
                    </button>
                  ) : null}
                </div>

                {sortedArticles.length === 0 && remoteRecoverableWorks.length === 0 ? (
                  <div className="gs-mod-card">
                    <span className="gs-mod-sub">{t("No articles yet — tap New article to start writing.")}</span>
                  </div>
                ) : null}

                {sortedArticles.map((art) => {
                  const isOpen = activeArticleId === art.id;
                  const slugInfo = slugByArticleId.get(art.id);
                  const isLegacy = !art.workId;
                  const hasConflict = isLegacy && slugInfo?.conflictWithId !== undefined;
                  const uiInfo = getArticleUiState(art);
                  return (
                    <div
                      key={art.id}
                      className={`gs-mod-card gs-art-card${isLegacy ? (art.enabled ? "" : " off") : uiInfo.state === "published" ? "" : " off"}${isOpen ? " active" : ""}`}
                    >
                      <div className="gs-mod-top">
                        <span className="gs-mod-tag">{art.date}</span>
                        <div className="gs-chip-row">
                          {hasConflict && slugInfo ? (
                            <span className="gs-pill-muted" role="status" data-slug-conflict={slugInfo.slug}>
                              {slugInfo.slug !== slugInfo.baseSlug ? `${slugTakenText} → /${slugInfo.slug}` : slugTakenText}
                            </span>
                          ) : null}
                          {!isLegacy ? (
                            <span className="gs-pill-muted">
                              {uiInfo.state === "published"
                                ? uiInfo.hasUnpublishedEdits
                                  ? t("Published · Draft edits")
                                  : t("Published")
                                : uiInfo.state === "unpublished"
                                  ? t("Unpublished")
                                  : uiInfo.state === "verifying"
                                    ? t("Verifying…")
                                    : t("Draft")}
                            </span>
                          ) : null}
                          {!closed ? (
                            <>
                              {isLegacy ? (
                                <>
                                  <button
                                    type="button"
                                    className={`gs-mini-btn${art.pinned ? " on" : ""}`}
                                    aria-label={t("Pin article")}
                                    title={t("Pin")}
                                    onClick={() => updateArticle(art.id, { pinned: !art.pinned })}
                                  >
                                    <Star size={11} aria-hidden="true" />
                                  </button>
                                  <button
                                    type="button"
                                    className={`gs-mini-btn${art.enabled ? " on" : ""}`}
                                    onClick={() => updateArticle(art.id, { enabled: !art.enabled })}
                                  >
                                    {art.enabled ? t("Public") : t("Draft")}
                                  </button>
                                </>
                              ) : null}
                              <button
                                type="button"
                                className="gs-mini-btn danger"
                                aria-label={t("Delete article")}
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
                        <span className="gs-mod-title">{art.title.trim() || t("Untitled draft")}</span>
                        {art.summary.trim() ? <span className="gs-mod-sub">{art.summary}</span> : null}
                      </button>
                    </div>
                  );
                })}

                {remoteRecoverableWorks.map((rem) => (
                  <div key={rem.workId} className={`gs-mod-card gs-art-card${rem.hidden ? " off" : ""}`}>
                    <div className="gs-mod-top">
                      <span className="gs-mod-tag">{rem.date}</span>
                      <div className="gs-chip-row">
                        <span className="gs-pill-muted">{rem.hidden ? t("Unpublished") : t("Published")}</span>
                        {rem.hidden && !closed ? (
                          <button
                            type="button"
                            className="gs-mini-btn on"
                            onClick={() => void handleRepublishStandaloneArticle(rem.workId)}
                          >
                            {t("Republish")}
                          </button>
                        ) : null}
                      </div>
                    </div>
                    <button
                      type="button"
                      className="gs-art-open"
                      onClick={() => void handleOpenRemoteArticle(rem.workId, rem.languages[0])}
                    >
                      <span className="gs-mod-title">{rem.title || t("Untitled draft")}</span>
                      {rem.summary ? <span className="gs-mod-sub">{rem.summary}</span> : null}
                    </button>
                  </div>
                ))}
              </>
            ) : null}

            {tab === "style" ? (
              <>
                <div className="gs-card-sec">
                  <div className="gs-sec-title">{t("Curated Styles")}</div>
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
                                textOverrides: {},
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
                  {editInAssistant}
                  {!studio.externalHtml && (
                    <div className="gs-sec-row">
                      <span className="gs-sec-title">{t("Customize Style with AI")}</span>
                      <span className="gs-ai-status">{g.aiAvailable ? t("AI Ready") : t("Smart Presets")}</span>
                    </div>
                  )}
                  {!studio.externalHtml && studio.turns.length === 0 ? (
                    <div className="gs-turn ai">
                      <div className="gs-bubble">
                        {t("Share a short intro, attach a resume, or describe the mood you want — I’ll tailor your site’s look and feel.")}
                      </div>
                    </div>
                  ) : null}

                  {studio.turns.map((turn) => (
                    <div key={turn.id} className={`gs-turn ${turn.role}`}>
                      <div className="gs-bubble">{turn.text}</div>
                      {turn.canUndo && g.studioCanUndo && !closed ? (
                        <button type="button" className="gs-mini-btn" onClick={() => void face.studioUndo()}>
                          <RotateCcw size={11} aria-hidden="true" />
                          <span>{t("Undo last version")}</span>
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>

                <details className="gs-adv-box">
                  <summary>{t("Advanced: Import custom HTML or build with external AI")}</summary>
                  <div className="gs-adv-body">
                    <span className="gs-sec-hint">{t("Built a site in Claude Code or Codex? Import your .html or .zip directly.")}</span>
                    {!closed ? (
                      <div className="gs-chip-row">
                        <button type="button" className="gs-mini-btn" onClick={() => htmlInputRef.current?.click()}>
                          <FileCode2 size={12} aria-hidden="true" />
                          <span>{t("Import Webpage (.html / .zip)")}</span>
                        </button>
                        <button
                          type="button"
                          className="gs-mini-btn"
                          onClick={() => void face.pickFolder().then((list) => handleImportFiles(list))}
                        >
                          <FolderOpen size={12} aria-hidden="true" />
                          <span>{t("Upload folder")}</span>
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
                        <span>{copiedPrompt ? t("Copied") : t("Copy Site Prompt")}</span>
                      </button>
                      <button type="button" className="gs-mini-btn" onClick={() => setShowPrompt(!showPrompt)}>
                        <span>{showPrompt ? t("Hide Prompt") : t("View Prompt")}</span>
                      </button>
                      {launch.url ? (
                        <a className="gs-mini-btn" href={launch.url} target="_blank" rel="noopener noreferrer" onClick={openExternalAi}>
                          <span>{t("Open in {tool}", { tool: toolNames[tool] })}</span>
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

          {!closed && tab === "style" && !studio.externalHtml ? (
            <div className="gs-composer">
              {attachments.length > 0 ? (
                <div className="gs-attach-strip">
                  {attachments.map((att) => (
                    <span key={att.id} className="gs-attach-pill">
                      <span>{att.label}</span>
                      <button
                        type="button"
                        aria-label={t("Remove reference")}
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
                  placeholder={t("Describe the mood you want, or paste a short self-intro…")}
                  aria-label={t("Style prompt")}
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
                      <span>{t("Cite Archive")}</span>
                    </button>
                    <button type="button" className="gs-tool-btn" onClick={() => pdfInputRef.current?.click()}>
                      <FileText size={12} aria-hidden="true" />
                      <span>{t("Resume PDF")}</span>
                    </button>
                  </div>
                  <button type="button" className="gs-send-btn" disabled={g.aiBusy} onClick={() => void sendPrompt()}>
                    {g.aiBusy ? t("Generating…") : t("Apply Style")}
                  </button>
                </div>
              </div>
            </div>
          ) : null}
        </section>

        <section
          className={`gs-right-col${dragging ? " dragging" : ""}`}
          aria-label={t("Live Garden Canvas")}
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
                    <span>{zen ? t("Show Sidebar") : t("Hide Sidebar")}</span>
                  </button>
                  <span className="gs-canvas-hint">
                    {closed ? t("Read-only preview") : t("Click any text on the page to edit directly")}
                  </span>
                </div>
                <div className="gs-canvas-tools">
                  <fieldset className="gs-bar-seg" aria-label={t("Preview size")}>
                    <button type="button" aria-pressed={!phonePreview} onClick={() => setPhonePreview(false)}>
                      {t("Desktop")}
                    </button>
                    <button type="button" aria-pressed={phonePreview} onClick={() => setPhonePreview(true)}>
                      {t("Mobile")}
                    </button>
                  </fieldset>
                  <button type="button" className="gs-mini-btn" onClick={() => setVisitorSlug(null)}>
                    <Eye size={12} aria-hidden="true" />
                    <span>{t("Preview Public Site")}</span>
                  </button>
                </div>
              </div>
            ) : null}

            <div className={`gs-canvas-paper${!activeArticle && phonePreview ? " phone" : ""}`}>
              <iframe
                key={previewGen}
                ref={iframeRef}
                id="gs-site-iframe"
                className="gs-site-iframe"
                title={t("My Garden Preview")}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={mountedRef.current.srcDoc}
                onLoad={() => {
                  loadedGenRef.current = previewGen;
                  iframeRef.current?.contentWindow?.postMessage({ type: "garden:morph", html: latestHtmlRef.current }, "*");
                }}
              />

              {activeArticle
                ? (() => {
                    const activeUi = getArticleUiState(activeArticle);
                    const cleanWork = activeArticle.workId?.replace(/^work:/, "") ?? "";
                    return (
                      <TiptapArticleWriter
                        key={activeArticle.id}
                        article={activeArticle}
                        resolvedSlug={activeSlugInfo?.slug ?? activeArticle.id}
                        requestedSlug={activeSlugInfo?.baseSlug ?? ""}
                        slugConflict={isLegacyBakedStudioArticle(activeArticle) && activeSlugInfo?.conflictWithId !== undefined}
                        handle={g.handle}
                        siteReady={siteReadyForArticles}
                        publishState={activeUi.state}
                        hasUnpublishedEdits={activeUi.hasUnpublishedEdits}
                        publicUrl={activeUi.publicUrl}
                        publishError={cleanWork ? (articlePublishErrors[cleanWork] ?? null) : null}
                        availableEditions={activeUi.availableEditions}
                        bg={studio.bg}
                        ink={studio.ink}
                        accent={studio.accent}
                        mediaUrls={previewMediaUrls}
                        previewHtml={activeArticlePreviewHtml}
                        zen={zen}
                        closed={closed}
                        t={t}
                        onChange={(patch) => {
                          const activeLang = activeArticle.lang || "en";
                          const mergedEditions =
                            activeArticle.workId && (patch.title !== undefined || patch.summary !== undefined || patch.html !== undefined)
                              ? {
                                  ...(activeArticle.editions ?? {}),
                                  [activeLang]: {
                                    title: patch.title ?? activeArticle.title,
                                    summary: patch.summary ?? activeArticle.summary,
                                    html: patch.html ?? activeArticle.html,
                                    ...(activeArticle.editions?.[activeLang]?.publishedRev !== undefined
                                      ? { publishedRev: activeArticle.editions[activeLang]!.publishedRev }
                                      : {}),
                                  },
                                }
                              : undefined;
                          updateArticle(activeArticle.id, {
                            ...patch,
                            ...(mergedEditions ? { editions: mergedEditions } : {}),
                          });
                        }}
                        onSelectLang={(lang) => void handleSelectArticleLang(activeArticle, lang)}
                        onPublishArticle={() => void handlePublishStandaloneArticle(activeArticle)}
                        onUnpublishArticle={() => void handleUnpublishStandaloneArticle(activeArticle)}
                        onRepublishArticle={() =>
                          activeArticle.workId ? void handleRepublishStandaloneArticle(activeArticle.workId) : undefined
                        }
                        onSetupSite={() => {
                          if (!g.handle) {
                            openCard("static");
                          } else {
                            void doPublish();
                          }
                        }}
                        onCopyPublicLink={(url) => {
                          const full = face.origin ? `${face.origin}${url}` : url;
                          void face.copy(full).then(
                            () => toast(t("Link copied")),
                            () => toast(t("Couldn’t copy."), true),
                          );
                        }}
                        onOpenPublicUrl={(url) => go(url)}
                        onBack={() => {
                          setActiveArticleId(null);
                        }}
                        onToggleZen={() => setZen(!zen)}
                        onUploadImage={handleUploadInlineArticleImage}
                        onAskUrl={async (was) => {
                          const ans = await ask({
                            kind: "url",
                            title: t("Insert Link"),
                            ph: t("Email or website"),
                            was,
                          });
                          return typeof ans === "string" ? ans : null;
                        }}
                      />
                    );
                  })()
                : null}
            </div>
          </div>

          {!closed ? (
            <nav className="gs-mobile-dock" aria-label={t("Mobile quick actions")}>
              <button
                type="button"
                className={`gs-dock-btn${drawerOpen && tab === "home" ? " on" : ""}`}
                onClick={() => {
                  selectTab("home");
                  setDrawerOpen(true);
                }}
              >
                <Home size={13} aria-hidden="true" />
                <span>{t("Home")}</span>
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
                <span>{t("Articles")}</span>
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
                <span>{t("Style")}</span>
              </button>
              <button type="button" className="gs-bar-pill" onClick={addNewArticle}>
                <Plus size={12} aria-hidden="true" />
                <span>{t("New article")}</span>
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
          title={pickerTarget.kind === "chat" ? t("Choose Reference Material") : t("Pick Items from Archive")}
          closeLabel={t("Close")}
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
                      <span>{t("{n} selected", { n: sel.length })}</span>
                      <div className="gs-chip-row">
                        <button type="button" className="gs-mini-btn" onClick={clear}>
                          {t("Clear")}
                        </button>
                        <button type="button" className="gs-send-btn" onClick={() => addItemsAsCuration(sel, pickerTarget.curationId)}>
                          {t("Add Selected")}
                        </button>
                      </div>
                    </div>
                  ),
                }
              : {})}
            renderItemActions={(item) =>
              pickerTarget.kind === "chat" ? (
                <button type="button" className="gs-mini-btn on" onClick={() => addMaterialToChat(item)}>
                  {t("Use as Reference")}
                </button>
              ) : (
                <button type="button" className="gs-mini-btn on" onClick={() => addItemsAsCuration([item], pickerTarget.curationId)}>
                  {t("Add to Picks")}
                </button>
              )
            }
          />
        </Sheet>
      ) : null}

      {visitorSlug !== false ? (
        <div className="gs-visitor-overlay" role="dialog" aria-label={t("Public Site Preview")}>
          <iframe
            className="gs-site-iframe"
            title={t("Public Site Preview")}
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
                {t("Back to Garden Home")}
              </button>
            ) : null}
            <button type="button" className="gs-mini-btn on" onClick={() => setVisitorSlug(false)}>
              {t("Back to Studio")}
            </button>
          </nav>
        </div>
      ) : null}
    </div>
  );
}

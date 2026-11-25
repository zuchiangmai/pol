// Pure-props Material Studio (`素材库`) component for `@pol-market/post`:
// lets creators browse, filter, multi-select, quote, and zero-copy attach
// materials from the City Archive (`档案馆`), Personal Pod (`个人 Pod`), and Local files (`本机`).

import type { MainProps } from "@pol/ui";
import { type FormEvent, type ReactNode, useLayoutEffect, useState } from "react";
import type { MaterialChannel, MaterialItem, MaterialKind, MaterialPrefs, TapeQuote } from "../model.ts";
import type { PostFace, PostNames } from "./page.tsx";
import { type PostPodView, podMediaToMaterialItem } from "./pod-bridge.ts";
import type { PostTranslate } from "./rail.tsx";
import "./tray.css";

export type TraySource = "archive" | "pod" | "local";
type ArchiveKindFilter = "all" | "audio" | "image" | "text" | "link";

/** Sanitizes legacy label `"园地"` from external Pod app metadata so Post UI stays consistent. */
function cleanPodLabel(raw: string): string {
  return raw.replaceAll("园地", "个人空间");
}

function kindBadgeLabel(kind: MaterialKind, t: PostTranslate): string {
  if (kind === "audio") return t("录音转写");
  if (kind === "image") return t("图片");
  if (kind === "link") return t("链接");
  if (kind === "file") return t("文件");
  return t("手记");
}

export interface MaterialTrayProps {
  readonly initialSource?: TraySource;
  readonly targetSegIdx: number;
  readonly segmentIds: readonly string[];
  readonly onSelectTargetSeg: (idx: number) => void;
  readonly channels: readonly MaterialChannel[];
  readonly archiveMaterials: readonly MaterialItem[];
  readonly podVaultMaterials: readonly MaterialItem[];
  readonly podView: PostPodView;
  readonly prefs: MaterialPrefs;
  readonly tapeQuotes: Readonly<Record<string, readonly TapeQuote[]>>;
  readonly names: PostNames;
  readonly useFile: MainProps<PostFace, "post">["useFile"];
  readonly onRememberMediaUrl: (cid: string, url: string) => void;
  readonly onLoadTapeQuotes: (itemId: string) => Promise<readonly TapeQuote[]>;
  readonly onInsertItem: (item: MaterialItem, mode: "attach" | "append") => void;
  readonly onSplitItem: (item: MaterialItem) => Promise<void>;
  readonly onInsertQuote: (item: MaterialItem, quote: TapeQuote) => void;
  readonly onMakeWaveCard: (item: MaterialItem, quote: TapeQuote) => Promise<void>;
  readonly onBatchMerge: (items: readonly MaterialItem[]) => void;
  readonly onBatchSplit: (items: readonly MaterialItem[]) => void;
  readonly onInsertPodEntry: (entryId: string) => Promise<void>;
  readonly onSplitPodEntry: (entryId: string) => Promise<void>;
  readonly onSavePodClip: (title: string, text: string) => Promise<void>;
  readonly onRemovePodClip: (id: string) => Promise<void>;
  readonly onUpdatePrefs: (patch: Partial<MaterialPrefs>) => Promise<void>;
  readonly onPickLocalFile: () => void;
  readonly go: (path: string) => void;
  readonly t: PostTranslate;
}

export function MaterialTray(props: MaterialTrayProps): ReactNode {
  const {
    initialSource = "archive",
    targetSegIdx,
    segmentIds,
    onSelectTargetSeg,
    channels,
    archiveMaterials,
    podVaultMaterials,
    podView,
    prefs,
    tapeQuotes,
    names,
    useFile,
    onRememberMediaUrl,
    onLoadTapeQuotes,
    onInsertItem,
    onSplitItem,
    onInsertQuote,
    onMakeWaveCard,
    onBatchMerge,
    onBatchSplit,
    onInsertPodEntry,
    onSplitPodEntry,
    onSavePodClip,
    onRemovePodClip,
    onUpdatePrefs,
    onPickLocalFile,
    go,
    t,
  } = props;

  const [source, setSource] = useState<TraySource>(initialSource);
  const [channelFilter, setChannelFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<ArchiveKindFilter>("all");
  const [query, setQuery] = useState("");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [expandedAudioId, setExpandedAudioId] = useState("");
  const [loadingAudioId, setLoadingAudioId] = useState("");
  const [localQuotes, setLocalQuotes] = useState<Readonly<Record<string, readonly TapeQuote[]>>>({});
  const [podFilter, setPodFilter] = useState("all");
  const [clipOpen, setClipOpen] = useState(false);
  const [clipTitle, setClipTitle] = useState("");
  const [clipText, setClipText] = useState("");
  const [busyId, setBusyId] = useState("");

  const needle = query.trim().toLowerCase();
  const filteredArchive = archiveMaterials.filter((m) => {
    if (channelFilter && m.channelRef !== channelFilter && m.eventRef !== channelFilter) return false;
    if (kindFilter !== "all") {
      if (kindFilter === "text" && m.kind !== "text" && m.kind !== "file") return false;
      if (kindFilter !== "text" && m.kind !== kindFilter) return false;
    }
    if (!needle) return true;
    const author = m.authorNameOverride ?? (m.authorDid ? names.of(m.authorDid) : "");
    return (
      m.title.toLowerCase().includes(needle) ||
      m.excerpt.toLowerCase().includes(needle) ||
      (m.channelTitle ?? "").toLowerCase().includes(needle) ||
      author.toLowerCase().includes(needle)
    );
  });

  const selectedItems = archiveMaterials.filter((m) => selectedIds.includes(m.id));
  const podTotalCount = podVaultMaterials.length + podView.entries.length + podView.mediaItems.length;

  const toggleSelect = (id: string): void => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAudio = async (item: MaterialItem): Promise<void> => {
    if (expandedAudioId === item.id) {
      setExpandedAudioId("");
      return;
    }
    setExpandedAudioId(item.id);
    if (!tapeQuotes[item.id] && !localQuotes[item.id]) {
      setLoadingAudioId(item.id);
      try {
        const fetched = await onLoadTapeQuotes(item.id);
        setLocalQuotes((prev) => ({ ...prev, [item.id]: fetched }));
      } finally {
        setLoadingAudioId("");
      }
    }
  };

  const submitClip = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!clipTitle.trim() && !clipText.trim()) return;
    setBusyId("clip");
    try {
      await onSavePodClip(clipTitle.trim(), clipText.trim());
      setClipTitle("");
      setClipText("");
      setClipOpen(false);
    } finally {
      setBusyId("");
    }
  };

  const filteredVault = podVaultMaterials.filter((m) => {
    if (podFilter !== "all" && podFilter !== "vault") return false;
    if (!needle) return true;
    return m.title.toLowerCase().includes(needle) || m.excerpt.toLowerCase().includes(needle);
  });

  const filteredPodMedia = podView.mediaItems
    .filter((m) => {
      if (podFilter !== "all" && podFilter !== "media") return false;
      if (!needle) return true;
      return m.word.toLowerCase().includes(needle) || m.cid.toLowerCase().includes(needle);
    })
    .map(podMediaToMaterialItem);

  const filteredPodEntries = podView.entries.filter((e) => {
    if (podFilter !== "all" && podFilter !== e.groupId) return false;
    if (podFilter === "vault" || podFilter === "media") return false;
    if (!needle) return true;
    return e.title.toLowerCase().includes(needle) || e.sub.toLowerCase().includes(needle);
  });

  const segNum = targetSegIdx + 1;

  return (
    <div className="ps-tray">
      <div className="ps-tray-top">
        <span className="ps-tray-target">
          <span>{t("调入目标：第 #{n} 段", { n: segNum })}</span>
        </span>
        {segmentIds.length > 1 ? (
          <nav className="ps-tray-seg-pills" aria-label={t("目标段落")}>
            {segmentIds.map((segId, idx) => (
              <button
                key={segId}
                type="button"
                className={`ps-tray-seg-pill${idx === targetSegIdx ? " on" : ""}`}
                onClick={() => onSelectTargetSeg(idx)}
              >
                #{idx + 1}
              </button>
            ))}
          </nav>
        ) : null}
      </div>

      <div className="ps-tray-sources" role="tablist" aria-label={t("素材来源")}>
        <button
          type="button"
          role="tab"
          aria-selected={source === "archive"}
          className={`ps-tray-src${source === "archive" ? " on" : ""}`}
          onClick={() => setSource("archive")}
        >
          <span>{t("档案馆")}</span>
          <span className="ps-tray-count">{archiveMaterials.length}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={source === "pod"}
          className={`ps-tray-src pod${source === "pod" ? " on" : ""}`}
          onClick={() => setSource("pod")}
        >
          <span>{t("个人 Pod")}</span>
          <span className="ps-tray-count">{podTotalCount}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={source === "local"}
          className={`ps-tray-src${source === "local" ? " on" : ""}`}
          onClick={() => setSource("local")}
        >
          <span>{t("本机")}</span>
        </button>
      </div>

      {source === "archive" ? (
        <>
          <div className="ps-tray-filters">
            <div className="ps-tray-row">
              <select
                className="ps-tray-select"
                aria-label={t("筛选活动或议题")}
                value={channelFilter}
                onChange={(e) => setChannelFilter(e.target.value)}
              >
                <option value="">{t("全部活动与议题")}</option>
                {channels.map((ch) => (
                  <option key={ch.id} value={ch.id}>
                    {ch.kind === "event" ? "◈ " : "# "}
                    {ch.title}
                  </option>
                ))}
              </select>
              <input
                type="search"
                className="ps-tray-search"
                aria-label={t("搜索素材")}
                placeholder={t("搜索标题、引文或作者…")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            <div className="ps-tray-pills">
              {(
                [
                  ["all", t("全部")],
                  ["audio", t("录音转写")],
                  ["image", t("图片")],
                  ["text", t("手记")],
                  ["link", t("链接")],
                ] as const
              ).map(([k, label]) => (
                <button key={k} type="button" className={`ps-tray-pill${kindFilter === k ? " on" : ""}`} onClick={() => setKindFilter(k)}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          {selectedItems.length > 0 ? (
            <div className="ps-tray-batch">
              <b>{t("已选 {n} 件素材", { n: selectedItems.length })}</b>
              <div className="ps-tray-batch-btns">
                <button
                  type="button"
                  className="ps-mat-btn primary"
                  onClick={() => {
                    onBatchMerge(selectedItems);
                    setSelectedIds([]);
                  }}
                >
                  ＋ {t("并入第 #{n} 段", { n: segNum })}
                </button>
                <button
                  type="button"
                  className="ps-mat-btn"
                  onClick={() => {
                    onBatchSplit(selectedItems);
                    setSelectedIds([]);
                  }}
                >
                  ✦ {t("按件拆成连帖")}
                </button>
                <button type="button" className="ps-mat-btn" onClick={() => setSelectedIds([])}>
                  {t("清空")}
                </button>
              </div>
            </div>
          ) : null}

          {filteredArchive.length === 0 ? (
            <div className="ps-tray-empty">
              <span>{t("当前筛选下暂无城内档案素材")}</span>
              <button type="button" className="ps-mat-btn primary" onClick={() => go("/archive")}>
                {t("打开档案馆 ↗")}
              </button>
            </div>
          ) : (
            <div className="ps-mat-list">
              {filteredArchive.map((item) => {
                const checked = selectedIds.includes(item.id);
                const author = item.authorNameOverride ?? (item.authorDid ? names.of(item.authorDid) : "");
                const quotes = tapeQuotes[item.id] ?? localQuotes[item.id] ?? item.inlineQuotes ?? [];
                const isExpanded = expandedAudioId === item.id;
                return (
                  <article key={item.id} className={`ps-mat-card${checked ? " selected" : ""}`}>
                    <div className="ps-mat-head">
                      <input
                        type="checkbox"
                        className="ps-mat-check"
                        checked={checked}
                        aria-label={t("选择素材 {title}", { title: item.title })}
                        onChange={() => toggleSelect(item.id)}
                      />
                      <span className="ps-mat-badge arc">{item.badge ? t(item.badge) : kindBadgeLabel(item.kind, t)}</span>
                      {item.cid && item.kind === "image" ? <span className="ps-mat-badge">CID</span> : null}
                      {item.channelTitle ? <span className="ps-mat-chan">◈ {item.channelTitle}</span> : null}
                      {author ? <span className="ps-mat-author">@{author}</span> : null}
                    </div>

                    <div className="ps-mat-body">
                      {item.kind === "image" && item.cid ? (
                        <TrayThumb
                          cid={item.cid}
                          mime={item.mime ?? "image/jpeg"}
                          alt={item.title}
                          useFile={useFile}
                          onRememberMediaUrl={onRememberMediaUrl}
                        />
                      ) : null}
                      <div className="ps-mat-copy">
                        <h4 className="ps-mat-title">{item.title}</h4>
                        {item.excerpt && item.excerpt !== item.title ? <p className="ps-mat-excerpt">{item.excerpt}</p> : null}
                      </div>
                    </div>

                    {item.kind === "audio" && isExpanded ? (
                      <div className="ps-tape-box">
                        <WaveformMini wave={item.tapeWave} />
                        {loadingAudioId === item.id ? <span>{t("正在读取转写时间轴…")}</span> : null}
                        {quotes.map((q) => (
                          <div key={`${item.id}-${q.timeMs}-${q.text.slice(0, 8)}`} className="ps-quote-item">
                            <div className="ps-quote-meta">
                              <span className="ps-quote-ts">[{q.timeLabel}]</span>
                              {q.speaker ? <b>{q.speaker}</b> : null}
                              {q.marked ? <span>★</span> : null}
                            </div>
                            <p className="ps-quote-text">「{q.text}」</p>
                            <div className="ps-mat-actions">
                              <button type="button" className="ps-mat-btn primary" onClick={() => onInsertQuote(item, q)}>
                                ❝ {t("插入金句")}
                              </button>
                              <button
                                type="button"
                                className="ps-mat-btn"
                                disabled={busyId === `${item.id}:${q.timeMs}`}
                                onClick={() => {
                                  const key = `${item.id}:${q.timeMs}`;
                                  setBusyId(key);
                                  void onMakeWaveCard(item, q).finally(() => setBusyId(""));
                                }}
                              >
                                ▣ {t("生成声波卡")}
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    ) : null}

                    <div className="ps-mat-actions">
                      {item.kind === "audio" ? (
                        <>
                          <button type="button" className="ps-mat-btn primary" onClick={() => void toggleAudio(item)}>
                            {isExpanded ? t("收起金句") : t("展开金句与时间轴")}
                          </button>
                          <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(item, "attach")}>
                            ＋ {t("插入摘要")}
                          </button>
                        </>
                      ) : item.kind === "image" ? (
                        <>
                          <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                            ＋ {t("配入第 #{n} 段", { n: segNum })}
                          </button>
                          <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(item, "append")}>
                            ＋ {t("新段配图")}
                          </button>
                        </>
                      ) : (
                        <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                          ＋ {t("插入第 #{n} 段", { n: segNum })}
                        </button>
                      )}
                      {item.kind !== "image" ? (
                        <button
                          type="button"
                          className="ps-mat-btn"
                          disabled={busyId === item.id}
                          onClick={() => {
                            setBusyId(item.id);
                            void onSplitItem(item).finally(() => setBusyId(""));
                          }}
                        >
                          ✦ {t("拆成连帖")}
                        </button>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </>
      ) : source === "pod" ? (
        <>
          <div className="ps-pod-guard">
            <span>🔒 {t("调入草稿仍只锁在本机；点「发布」前，Pod 内的私人原件不会对外公开。")}</span>
            <div className="ps-pod-guard-actions">
              <button type="button" className="ps-mat-btn pod-primary" onClick={() => setClipOpen((v) => !v)}>
                {clipOpen ? t("收起速记") : `＋ ${t("记入个人 Pod")}`}
              </button>
              <button type="button" className="ps-tool-link" onClick={() => go("/settings/vault")}>
                {t("管理个人 Pod ↗")}
              </button>
            </div>
          </div>

          {clipOpen ? (
            <form className="ps-pod-clip-box" onSubmit={(e) => void submitClip(e)}>
              <input
                type="text"
                className="ps-tray-search"
                aria-label={t("私仓速记标题")}
                placeholder={t("标题（可选，如：清迈圆桌灵感）")}
                value={clipTitle}
                onChange={(e) => setClipTitle(e.target.value)}
              />
              <textarea
                className="ps-pod-clip-area"
                aria-label={t("私仓速记正文")}
                placeholder={t("记下私人草稿片段、灵感或备忘，仅加密保存在你的个人 Pod…")}
                value={clipText}
                onChange={(e) => setClipText(e.target.value)}
              />
              <div className="ps-mat-actions">
                <button
                  type="submit"
                  className="ps-mat-btn pod-primary"
                  disabled={busyId === "clip" || (!clipTitle.trim() && !clipText.trim())}
                >
                  {t("保存至个人 Pod")}
                </button>
              </div>
            </form>
          ) : null}

          <div className="ps-tray-filters">
            <input
              type="search"
              className="ps-tray-search"
              aria-label={t("搜索个人 Pod")}
              placeholder={t("搜索个人 Pod 笔记、加密私仓或缓存照片…")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="ps-tray-pills">
              <button type="button" className={`ps-tray-pill${podFilter === "all" ? " on" : ""}`} onClick={() => setPodFilter("all")}>
                {t("全部")}
              </button>
              <button type="button" className={`ps-tray-pill${podFilter === "vault" ? " on" : ""}`} onClick={() => setPodFilter("vault")}>
                {t("私密手记")}
              </button>
              <button type="button" className={`ps-tray-pill${podFilter === "media" ? " on" : ""}`} onClick={() => setPodFilter("media")}>
                {t("Pod 照片")}
              </button>
              {podView.groups.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={`ps-tray-pill${podFilter === g.id ? " on" : ""}`}
                  onClick={() => setPodFilter(g.id)}
                >
                  {cleanPodLabel(g.name)}
                </button>
              ))}
            </div>
          </div>

          {filteredVault.length === 0 && filteredPodMedia.length === 0 && filteredPodEntries.length === 0 ? (
            <div className="ps-tray-empty">
              <span>{t("个人 Pod 中暂无匹配条目，可点击上方「记入个人 Pod」随时沉淀私人素材")}</span>
            </div>
          ) : (
            <div className="ps-mat-list">
              {filteredVault.map((item) => (
                <article key={item.id} className="ps-mat-card">
                  <div className="ps-mat-head">
                    <span className="ps-mat-badge pod">🔒 {item.badge ? t(item.badge) : t("私密")}</span>
                    {item.channelTitle ? <span className="ps-mat-chan">{cleanPodLabel(item.channelTitle)}</span> : null}
                  </div>
                  <div className="ps-mat-body">
                    {item.cid && item.kind === "image" ? (
                      <TrayThumb
                        cid={item.cid}
                        mime={item.mime ?? "image/jpeg"}
                        alt={item.title}
                        useFile={useFile}
                        onRememberMediaUrl={onRememberMediaUrl}
                      />
                    ) : null}
                    <div className="ps-mat-copy">
                      <h4 className="ps-mat-title">{cleanPodLabel(item.title)}</h4>
                      {item.excerpt && item.excerpt !== item.title ? <p className="ps-mat-excerpt">{cleanPodLabel(item.excerpt)}</p> : null}
                    </div>
                  </div>
                  <div className="ps-mat-actions">
                    <button type="button" className="ps-mat-btn pod-primary" onClick={() => onInsertItem(item, "attach")}>
                      ＋ {item.kind === "image" ? t("配入第 #{n} 段", { n: segNum }) : t("插入第 #{n} 段", { n: segNum })}
                    </button>
                    {item.kind !== "image" ? (
                      <button type="button" className="ps-mat-btn" onClick={() => void onSplitItem(item)}>
                        ✦ {t("拆成连帖")}
                      </button>
                    ) : null}
                    {(item.id.startsWith("pod:") && !item.id.startsWith("pod:priv:")) || item.id.startsWith("podclip:") ? (
                      <button type="button" className="ps-mat-btn" onClick={() => void onRemovePodClip(item.id)}>
                        {t("移除")}
                      </button>
                    ) : null}
                  </div>
                </article>
              ))}

              {filteredPodMedia.map((mediaItem) => (
                <article key={mediaItem.id} className="ps-mat-card">
                  <div className="ps-mat-head">
                    <span className="ps-mat-badge pod">Pod · CID</span>
                    <span className="ps-mat-chan">{cleanPodLabel(mediaItem.excerpt)}</span>
                  </div>
                  <div className="ps-mat-body">
                    {mediaItem.cid ? (
                      <TrayThumb
                        cid={mediaItem.cid}
                        mime={mediaItem.mime ?? "image/jpeg"}
                        alt={mediaItem.title}
                        useFile={useFile}
                        onRememberMediaUrl={onRememberMediaUrl}
                      />
                    ) : null}
                    <div className="ps-mat-copy">
                      <h4 className="ps-mat-title">{cleanPodLabel(mediaItem.title)}</h4>
                    </div>
                  </div>
                  <div className="ps-mat-actions">
                    <button type="button" className="ps-mat-btn pod-primary" onClick={() => onInsertItem(mediaItem, "attach")}>
                      ＋ {t("配入第 #{n} 段", { n: segNum })}
                    </button>
                    <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(mediaItem, "append")}>
                      ＋ {t("新段配图")}
                    </button>
                  </div>
                </article>
              ))}

              {filteredPodEntries.map((entry) => (
                <article key={entry.id} className="ps-mat-card">
                  <div className="ps-mat-head">
                    <span className="ps-mat-badge pod">{cleanPodLabel(entry.badge)}</span>
                    <span className="ps-mat-chan">{cleanPodLabel(entry.sub)}</span>
                  </div>
                  <div className="ps-mat-copy">
                    <h4 className="ps-mat-title">{cleanPodLabel(entry.title)}</h4>
                  </div>
                  <div className="ps-mat-actions">
                    <button
                      type="button"
                      className="ps-mat-btn pod-primary"
                      disabled={busyId === entry.id}
                      onClick={() => {
                        setBusyId(entry.id);
                        void onInsertPodEntry(entry.id).finally(() => setBusyId(""));
                      }}
                    >
                      ＋ {t("插入第 #{n} 段", { n: segNum })}
                    </button>
                    <button
                      type="button"
                      className="ps-mat-btn"
                      disabled={busyId === `split:${entry.id}`}
                      onClick={() => {
                        setBusyId(`split:${entry.id}`);
                        void onSplitPodEntry(entry.id).finally(() => setBusyId(""));
                      }}
                    >
                      ✦ {t("拆成连帖")}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </>
      ) : (
        <>
          <button type="button" className="ps-local-drop" onClick={onPickLocalFile}>
            <b>▣ {t("从本机选择照片配入第 #{n} 段", { n: segNum })}</b>
            <span>{t("支持 PNG / JPEG / WebP，也可直接粘贴或拖拽图片到左侧段落框")}</span>
          </button>

          <div className="ps-pref-list">
            <label className="ps-pref-row">
              <input
                type="checkbox"
                checked={prefs.saveUploadsToPod}
                onChange={(e) => void onUpdatePrefs({ saveUploadsToPod: e.target.checked })}
              />
              <span>{t("上传本机图片时同步收入个人 Pod（方便日后跨设备复用）")}</span>
            </label>
            <label className="ps-pref-row">
              <input type="checkbox" checked={prefs.autoCredit} onChange={(e) => void onUpdatePrefs({ autoCredit: e.target.checked })} />
              <span>{t("引用档案馆他人素材时自动附作者署名")}</span>
            </label>
          </div>
        </>
      )}
    </div>
  );
}

function TrayThumb({
  cid,
  mime,
  alt,
  useFile,
  onRememberMediaUrl,
}: {
  readonly cid: string;
  readonly mime: string;
  readonly alt: string;
  readonly useFile: MainProps<PostFace, "post">["useFile"];
  readonly onRememberMediaUrl: (cid: string, url: string) => void;
}): ReactNode {
  const src = useFile(cid, mime);
  useLayoutEffect(() => {
    if (src) onRememberMediaUrl(cid, src);
  }, [cid, src, onRememberMediaUrl]);
  return <div className="ps-mat-thumb">{src ? <img src={src} alt={alt} /> : <span>CID</span>}</div>;
}

function WaveformMini({ wave }: { readonly wave: string | undefined }): ReactNode {
  const digits = wave && wave.length > 0 ? wave.slice(0, 28) : "2574896358742695378462589436";
  const bars = Array.from({ length: digits.length }, (_, idx) => {
    const lv = Number.parseInt(digits[idx] ?? "5", 10);
    const pct = Number.isFinite(lv) ? Math.max(18, Math.min(100, lv * 11)) : 45;
    return { key: `w-${idx + 1}`, pct };
  });
  return (
    <div className="ps-wave-bars" aria-hidden="true">
      {bars.map((b) => (
        <span key={b.key} className="ps-wave-bar" style={{ height: `${b.pct}%` }} />
      ))}
    </div>
  );
}

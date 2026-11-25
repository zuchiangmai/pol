// Pure-props full-viewport `.frame` studio for `@pol-market/podcast`: supports
// desktop and mobile on-device production across four stages (`采集`, `剪辑`,
// `包装`, `发布`), mounting optional self-hosting plugins such as
// `@pol-market/podcast-r2` inside the `podcast.host` slot in the Publish hub.

import type { EntryProps, Source } from "@pol/ui";
import { Chevron } from "@pol/ui-kit/chevron";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ChangeEvent, type FormEvent, type ReactNode, useRef, useState } from "react";
import {
  APPLE_CATEGORIES,
  type ChapterItem,
  type CompiledFeedArtifacts,
  type EpisodeDraft,
  type EpisodeKind,
  type OutlineItem,
  type PodcastPlaces,
  type PodcastSnapshot,
  type ShowInput,
  type SoundKit,
  type TrackStem,
  type TranscriptUnit,
} from "../model.ts";
import type { AudioInputInfo, LiveRecorderState } from "./audio.ts";
import type { PlaybackState } from "./browser.ts";
import "./podcast.css";

export interface PodcastFace {
  readonly hooks: {
    readonly studio: Source<PodcastSnapshot>;
    readonly recorder: Source<LiveRecorderState>;
    readonly playback: Source<PlaybackState>;
    readonly devices: Source<readonly AudioInputInfo[]>;
  };
  readonly refreshDevices: () => Promise<void>;
  readonly startRecording: (deviceId?: string) => Promise<void>;
  readonly markRecording: () => number;
  readonly stopRecordingToDraft: (draft: EpisodeDraft, speaker: string, source: "hardware" | "mic") => Promise<void>;
  readonly importAudioFiles: (draft: EpisodeDraft, files: readonly File[], source: "hardware" | "file") => Promise<void>;
  readonly importTapeTake: (takeKey: string) => Promise<string>;
  readonly uploadCover: (file: File) => Promise<EpisodeDraft["cover"]>;
  readonly uploadShowCover: (file: File) => Promise<EpisodeDraft["cover"]>;
  readonly uploadSoundSlot: (slot: "intro" | "jingle" | "outro", file: File, kit: SoundKit) => Promise<void>;
  readonly createDraft: (title?: string) => Promise<string>;
  readonly saveDraft: (draft: EpisodeDraft) => Promise<void>;
  readonly deleteDraft: (draftId: string) => Promise<void>;
  readonly saveShow: (input: ShowInput) => Promise<void>;
  readonly extractNotes: (draftId: string) => Promise<{ readonly about: string; readonly chapters: readonly ChapterItem[] }>;
  readonly compilePreview: (draft: EpisodeDraft, baseUrl?: string) => CompiledFeedArtifacts;
  readonly togglePreviewPlay: (draft: EpisodeDraft, startMs?: number) => Promise<void>;
  readonly cycleSpeed: () => number;
  readonly renderMasterAudio: (
    draft: EpisodeDraft,
  ) => Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly durationSec: number }>;
  readonly readStemBytes: (cid: string) => Promise<Uint8Array | undefined>;
  readonly exportEpisodeAudio: (draft: EpisodeDraft, preferShare: boolean) => Promise<void>;
  readonly exportQuoteCard: (draft: EpisodeDraft, showTitle: string, preferShare: boolean) => Promise<void>;
  readonly publishToCity: (
    draft: EpisodeDraft,
    external?: {
      readonly audioUrl: string;
      readonly feedUrl: string;
      readonly audioBytes: Uint8Array;
      readonly audioMime: string;
      readonly durationSec: number;
    },
  ) => Promise<void>;
  readonly takeDownEpisode: (key: string) => Promise<void>;
  readonly copy: (text: string) => Promise<boolean>;
}

export type PodcastProps = EntryProps<"main", PodcastFace, keyof PodcastPlaces, "podcast">;
type Stage = "capture" | "edit" | "pack" | "publish";
type CaptureTab = "hardware" | "mic" | "file";
type EditMode = "cut" | "text";
type PreviewTab = "xyz" | "xmly" | "xml" | "wechat";

function stampOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(total / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(total / 3600)).padStart(2, "0");
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, "0");
  const s = String(total % 60).padStart(2, "0");
  return `${h}:${m}:${s}`;
}

export function PodcastPage(props: PodcastProps): ReactNode {
  const {
    useStudio,
    useRecorder,
    usePlayback,
    useDevices,
    useApps,
    renderSlot,
    go,
    toast,
    t,
    refreshDevices,
    startRecording,
    markRecording,
    stopRecordingToDraft,
    importAudioFiles,
    importTapeTake,
    uploadCover,
    uploadShowCover,
    uploadSoundSlot,
    createDraft,
    saveDraft,
    saveShow,
    extractNotes,
    compilePreview,
    togglePreviewPlay,
    cycleSpeed,
    renderMasterAudio,
    readStemBytes,
    exportEpisodeAudio,
    exportQuoteCard,
    publishToCity,
    takeDownEpisode,
    copy,
  } = props;

  const snap = useStudio((s) => s);
  const rec = useRecorder((r) => r);
  const play = usePlayback((p) => p);
  const devices = useDevices((d) => d);
  const appTitle = useApps((apps) => apps.find((a) => a.name === "podcast")?.title ?? t("播客"));

  const [railOpen, setRailOpen] = useState(true);
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [selectedDraftId, setSelectedDraftId] = useState("");
  const [stageOverride, setStageOverride] = useState<Stage | null>(() =>
    props.sub === "capture" || props.sub === "edit" || props.sub === "pack" || props.sub === "publish" ? props.sub : null,
  );
  const [capTab, setCapTab] = useState<CaptureTab>("hardware");
  const [selectedDeviceId, setSelectedDeviceId] = useState("");
  const [recSpeaker, setRecSpeaker] = useState("主讲");
  const [outlineInput, setOutlineInput] = useState("");

  const [editMode, setEditMode] = useState<EditMode>("cut");
  const [selectedUnitId, setSelectedUnitId] = useState("");
  const [lanesOpen, setLanesOpen] = useState(true);
  const [polishOpen, setPolishOpen] = useState(false);
  const [renameUnit, setRenameUnit] = useState<TranscriptUnit | null>(null);
  const [speakerNameInput, setSpeakerNameInput] = useState("");

  const [packRightTab, setPackRightTab] = useState<"chapters" | "card">("chapters");
  const [previewTab, setPreviewTab] = useState<PreviewTab>("xyz");
  const [showSheetOpen, setShowSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  // Show form state
  const [showTitle, setShowTitle] = useState("");
  const [showAbout, setShowAbout] = useState("");
  const [showAuthor, setShowAuthor] = useState("");
  const [showEmail, setShowEmail] = useState("");
  const [showCategory, setShowCategory] = useState<string>("Technology");
  const [showVerify, setShowVerify] = useState("");
  const [showFeedUrl, setShowFeedUrl] = useState("");
  const [showExplicit, setShowExplicit] = useState(false);
  const [showCoverAsset, setShowCoverAsset] = useState<EpisodeDraft["cover"]>(undefined);

  const hwFilesRef = useRef<HTMLInputElement>(null);
  const extFilesRef = useRef<HTMLInputElement>(null);
  const epCoverRef = useRef<HTMLInputElement>(null);
  const showCoverRef = useRef<HTMLInputElement>(null);
  const kitFileRef = useRef<HTMLInputElement>(null);
  const [kitSlotTarget, setKitSlotTarget] = useState<"intro" | "jingle" | "outro">("intro");

  const activeDraft: EpisodeDraft | undefined = snap.drafts.find((d) => d.id === selectedDraftId) ?? snap.drafts[0];
  const hasMedia = Boolean(activeDraft && (activeDraft.tracks.length > 0 || activeDraft.units.length > 0));
  const stage: Stage = stageOverride ?? (hasMedia ? "edit" : "capture");
  const setStage = (next: Stage): void => setStageOverride(next);
  const selectedUnit: TranscriptUnit | undefined = activeDraft?.units.find((u) => u.id === selectedUnitId) ?? activeDraft?.units[0];

  const runSafe = (fn: () => Promise<void>) => async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const patchDraft = (patch: Partial<EpisodeDraft>): void => {
    if (!activeDraft) return;
    void saveDraft({ ...activeDraft, ...patch });
  };

  const openShowSheet = (): void => {
    setShowTitle(snap.show?.title ?? appTitle);
    setShowAbout(snap.show?.about ?? "");
    setShowAuthor(snap.show?.author ?? "");
    setShowEmail(snap.show?.email ?? "");
    setShowCategory(snap.show?.category ?? "Technology");
    setShowVerify(snap.show?.appleVerify ?? "");
    setShowFeedUrl(snap.show?.feedUrl ?? "");
    setShowExplicit(snap.show?.explicit ?? false);
    setShowCoverAsset(snap.show?.cover);
    setMobileRailOpen(false);
    setShowSheetOpen(true);
  };

  const handleSaveShow = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    await runSafe(async () => {
      await saveShow({
        title: showTitle || appTitle,
        about: showAbout,
        author: showAuthor,
        email: showEmail,
        lang: snap.show?.lang ?? "zh-CN",
        category: showCategory,
        explicit: showExplicit,
        appleVerify: showVerify,
        feedUrl: showFeedUrl,
        ...(showCoverAsset ? { cover: showCoverAsset } : {}),
      });
      setShowSheetOpen(false);
      toast(t("已保存节目设置"));
    })();
  };

  const onPickAudioFiles =
    (source: "hardware" | "file") =>
    async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
      const fileList = e.target.files ? Array.from(e.target.files) : [];
      e.target.value = "";
      if (!activeDraft || fileList.length === 0) return;
      await runSafe(async () => {
        await importAudioFiles(activeDraft, fileList, source);
        toast(t("已导入并对齐音轨"));
        setStage("edit");
      })();
    };

  const onPickKitAudio = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await runSafe(async () => {
      await uploadSoundSlot(kitSlotTarget, file, snap.soundKit);
      toast(t("已更新声音模板"));
    })();
  };

  const onToggleRecord = (source: "hardware" | "mic"): (() => Promise<void>) =>
    runSafe(async () => {
      if (!activeDraft) return;
      if (rec.active) {
        await stopRecordingToDraft(activeDraft, recSpeaker, source);
        toast(t("已保存录音"));
        setStage("edit");
      } else {
        await startRecording(selectedDeviceId || undefined);
      }
    });

  const stampOutlineItem = (item: OutlineItem): void => {
    if (!activeDraft) return;
    const atMs = rec.active ? markRecording() : play.positionMs;
    const outline = activeDraft.outline.map((o) => (o.id === item.id ? { ...o, stampedMs: atMs } : o));
    const chapters: ChapterItem[] = [...activeDraft.chapters, { id: `ch-${item.id}`, startMs: atMs, title: item.text }];
    patchDraft({ outline, chapters });
    toast(t("已记为章节"));
  };

  const addOutlineItem = (): void => {
    if (!activeDraft || !outlineInput.trim()) return;
    const next: OutlineItem = { id: `out-${activeDraft.outline.length + 1}-${outlineInput.length}`, text: outlineInput.trim() };
    patchDraft({ outline: [...activeDraft.outline, next] });
    setOutlineInput("");
  };

  const toggleCutSelected = (): void => {
    if (!activeDraft || !selectedUnit) return;
    const units = activeDraft.units.map((u) => (u.id === selectedUnit.id ? { ...u, cut: !u.cut } : u));
    patchDraft({ units });
  };

  const toggleColdOpen = (): void => {
    if (!activeDraft || !selectedUnit) return;
    const nextId = activeDraft.coldOpenUnitId === selectedUnit.id ? undefined : selectedUnit.id;
    const { coldOpenUnitId: _removed, ...rest } = activeDraft;
    void saveDraft(nextId ? { ...rest, coldOpenUnitId: nextId } : rest);
    toast(nextId ? t("已提为片头金句") : t("已取消片头金句"));
  };

  const toggleJingleBefore = (): void => {
    if (!activeDraft || !selectedUnit) return;
    const units = activeDraft.units.map((u) => (u.id === selectedUnit.id ? { ...u, jingleBefore: !u.jingleBefore } : u));
    patchDraft({ units });
    toast(t("已更新转场音"));
  };

  const markChapterFromSelected = (): void => {
    if (!activeDraft || !selectedUnit) return;
    const title =
      selectedUnit.text
        .replace(/[，。！？,.!?]/g, "")
        .trim()
        .slice(0, 18) || t("新章节");
    const chapters: ChapterItem[] = [...activeDraft.chapters, { id: `ch-${selectedUnit.id}`, startMs: selectedUnit.startMs, title }];
    patchDraft({ chapters });
    toast(t("已设章节"));
  };

  const batchToggleFillers = (): void => {
    if (!activeDraft) return;
    const hasOpen = activeDraft.units.some((u) => u.filler && !u.cut);
    const units = activeDraft.units.map((u) => (u.filler ? { ...u, cut: hasOpen } : u));
    patchDraft({ units });
    toast(hasOpen ? t("已清理语气词") : t("已恢复语气词"));
  };

  const toggleGuestBleedMute = (): void => {
    if (!activeDraft) return;
    const guestTrack = activeDraft.tracks[1] ?? activeDraft.tracks[0];
    if (!guestTrack) {
      toast(t("请先录制或导入音轨"), true);
      return;
    }
    const at = selectedUnit?.startMs ?? play.positionMs;
    const has = guestTrack.muteSpans.length > 0;
    const nextSpans = has ? [] : [{ id: `m-${at}`, startMs: at, endMs: at + 2500 }];
    const tracks: TrackStem[] = activeDraft.tracks.map((tr) => (tr.id === guestTrack.id ? { ...tr, muteSpans: nextSpans } : tr));
    patchDraft({ tracks });
    toast(has ? t("已取消局部静音") : t("已抹静该段串音"));
  };

  const compiled = activeDraft ? compilePreview(activeDraft) : undefined;
  const coldOpenUnit = activeDraft?.units.find((u) => u.id === activeDraft.coldOpenUnitId);
  const hardwareDevices = devices.filter((d) => d.isExternalHardware);
  const fillerCount = activeDraft ? activeDraft.units.filter((u) => u.filler && !u.cut).length : 0;
  const totalDurationMs = activeDraft
    ? Math.max(
        ...activeDraft.tracks.map((tr) => tr.durationMs),
        activeDraft.units.reduce((m, u) => Math.max(m, u.endMs), 0),
        0,
      )
    : 0;

  const slotOwner = {
    show: snap.show,
    activeDraft,
    episodes: snap.episodes,
    compiled,
    compileForBaseUrl: (baseUrl: string) => (activeDraft ? compilePreview(activeDraft, baseUrl) : undefined),
    renderMasterAudio: async () => {
      if (!activeDraft) throw new Error(t("请先新建单集"));
      return renderMasterAudio(activeDraft);
    },
    readStemBytes,
    onExternalPublished: async (info: {
      readonly audioUrl: string;
      readonly feedUrl: string;
      readonly audioBytes: Uint8Array;
      readonly audioMime: string;
      readonly durationSec: number;
    }) => {
      if (!activeDraft) return;
      await publishToCity(activeDraft, info);
    },
  };

  const meterPercent = Math.max(4, Math.min(100, Math.round(((rec.levelDb + 60) / 60) * 100)));

  return (
    <div className="frame pcast-shell">
      {/* Hidden native file pickers triggered via React refs */}
      <input ref={hwFilesRef} type="file" accept="audio/*" multiple hidden onChange={onPickAudioFiles("hardware")} />
      <input ref={extFilesRef} type="file" accept="audio/*" multiple hidden onChange={onPickAudioFiles("file")} />
      <input
        ref={epCoverRef}
        type="file"
        accept="image/jpeg,image/png"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f || !activeDraft) return;
          await runSafe(async () => {
            const asset = await uploadCover(f);
            if (asset) patchDraft({ cover: asset });
            toast(t("已更新单集封面"));
          })();
        }}
      />
      <input
        ref={showCoverRef}
        type="file"
        accept="image/jpeg,image/png"
        hidden
        onChange={async (e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          await runSafe(async () => {
            const asset = await uploadShowCover(f);
            setShowCoverAsset(asset);
            toast(t("已载入节目封面"));
          })();
        }}
      />
      <input ref={kitFileRef} type="file" accept="audio/*" hidden onChange={onPickKitAudio} />

      {mobileRailOpen ? (
        <button type="button" className="pcast-mobile-mask" aria-label={t("关闭")} onClick={() => setMobileRailOpen(false)} />
      ) : null}

      {/* ================================================================= */}
      {/* Left Episode & Sound Kit Rail                                     */}
      {/* ================================================================= */}
      <aside className={`pcast-rail${railOpen ? "" : " closed"}${mobileRailOpen ? " mobile-open" : ""}`}>
        <div className="pcast-rail-top">
          {props.renderFactorySlot("city.switcher", {
            title: snap.show?.title || appTitle,
            picture: { app: { icon: "a-wave", color: "clay" } },
            named: false,
            compact: false,
          }) ?? (
            <div className="pcast-rail-brand">
              <button type="button" className="pcast-icon-btn" data-home onClick={() => go("/")} aria-label={t("返回桌面")}>
                <Chevron />
              </button>
              <span>{snap.show?.title || appTitle}</span>
            </div>
          )}
          <button
            type="button"
            className="pcast-icon-btn"
            aria-label={t("新建单集")}
            onClick={runSafe(async () => {
              const id = await createDraft();
              setSelectedDraftId(id);
              setStage("capture");
              setMobileRailOpen(false);
            })}
          >
            +
          </button>
        </div>

        <div className="pcast-rail-scroll">
          <div>
            <div className="pcast-group-hd">
              <span>{t("单集")}</span>
            </div>
            <div className="pcast-ep-list">
              {snap.drafts.map((d) => (
                <button
                  key={d.id}
                  type="button"
                  className={`pcast-ep-item ${activeDraft?.id === d.id ? "on" : ""}`}
                  onClick={() => {
                    setSelectedDraftId(d.id);
                    setStageOverride(null);
                    setMobileRailOpen(false);
                  }}
                >
                  <span className="pcast-ep-name">{`E${d.episodeNumber} · ${d.title}`}</span>
                  <span className="pcast-ep-meta">{d.publishedKey ? t("已发") : t("草稿")}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="pcast-kit-list">
            <div className="pcast-group-hd">
              <span>{t("声音模板")}</span>
            </div>
            {(
              [
                ["intro", t("片头曲"), snap.soundKit.intro],
                ["jingle", t("转场音"), snap.soundKit.jingle],
                ["outro", t("片尾曲"), snap.soundKit.outro],
              ] as const
            ).map(([slot, label, item]) => (
              <button
                key={slot}
                type="button"
                className="pcast-kit-row"
                onClick={() => {
                  setKitSlotTarget(slot);
                  kitFileRef.current?.click();
                }}
              >
                <span style={{ display: "flex", alignItems: "center", gap: "8px", minWidth: 0 }}>
                  <i className="pcast-dot kit" />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                    {item ? `${label} · ${item.label}` : label}
                  </span>
                </span>
                <span style={{ color: "var(--ui-muted)", fontSize: "12px", flexShrink: 0 }}>
                  {item ? stampOf(item.durationMs) : t("上传")}
                </span>
              </button>
            ))}
          </div>
        </div>

        <div className="pcast-rail-foot">
          <button type="button" className="pcast-show-btn" onClick={openShowSheet}>
            <span>{t("节目设置与平台认领")}</span>
            <span style={{ fontSize: "12px", color: "var(--ui-muted)" }}>{t("认领")}</span>
          </button>
        </div>
      </aside>

      {/* ================================================================= */}
      {/* Main Studio Workspace                                             */}
      {/* ================================================================= */}
      <div className="pcast-main">
        <header className="pcast-topbar">
          <div className="pcast-topbar-left">
            <button
              type="button"
              className="pcast-icon-btn"
              aria-label={t("切换侧栏")}
              onClick={() => {
                setRailOpen((v) => !v);
                setMobileRailOpen((v) => !v);
              }}
            >
              ☰
            </button>
            <span className="pcast-topbar-title">{activeDraft ? `E${activeDraft.episodeNumber} · ${activeDraft.title}` : appTitle}</span>
          </div>

          <nav className="pcast-seg" aria-label={t("制作步骤")}>
            <button
              type="button"
              className={stage === "capture" ? "on" : ""}
              onClick={() => {
                setStage("capture");
                void refreshDevices();
              }}
            >
              {t("采集")}
            </button>
            <button type="button" className={stage === "edit" ? "on" : ""} onClick={() => setStage("edit")}>
              {t("剪辑")}
            </button>
            <button type="button" className={stage === "pack" ? "on" : ""} onClick={() => setStage("pack")}>
              {t("包装")}
            </button>
            <button type="button" className={stage === "publish" ? "on" : ""} onClick={() => setStage("publish")}>
              {t("发布")}
            </button>
          </nav>

          <div className="pcast-topbar-right">
            {activeDraft && hasMedia ? (
              <span style={{ fontSize: "12px", fontFamily: "var(--ui-font-mono, monospace)", color: "var(--ui-ok)" }}>
                {`${activeDraft.polish.targetLufs} LUFS`}
              </span>
            ) : null}
            {stage === "publish" && activeDraft ? (
              <button type="button" className="pcast-btn sm" onClick={runSafe(() => exportEpisodeAudio(activeDraft, true))}>
                {t("导出音频")}
              </button>
            ) : null}
          </div>
        </header>

        {/* =============================================================== */}
        {/* STAGE 1: CAPTURE (Hardware / Device Mic / File + Live Outline)  */}
        {/* =============================================================== */}
        {stage === "capture" && activeDraft ? (
          <main className="pcast-split">
            <section className="pcast-pane">
              <div className="pcast-pane-inner">
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
                  <div className="pcast-seg">
                    <button
                      type="button"
                      className={capTab === "hardware" ? "on" : ""}
                      onClick={() => {
                        setCapTab("hardware");
                        void refreshDevices();
                      }}
                    >
                      {t("专用录音设备")}
                    </button>
                    <button
                      type="button"
                      className={capTab === "mic" ? "on" : ""}
                      onClick={() => {
                        setCapTab("mic");
                        void refreshDevices();
                      }}
                    >
                      {t("本机麦克风")}
                    </button>
                    <button type="button" className={capTab === "file" ? "on" : ""} onClick={() => setCapTab("file")}>
                      {t("导入文件")}
                    </button>
                  </div>
                </div>

                {capTab === "hardware" ? (
                  <div className="pcast-console-card">
                    {hardwareDevices.length > 0 ? (
                      <div style={{ width: "100%", maxWidth: "440px" }}>
                        <select
                          className="pcast-select"
                          value={selectedDeviceId}
                          onChange={(e) => setSelectedDeviceId(e.target.value)}
                          aria-label={t("专用录音设备")}
                        >
                          {hardwareDevices.map((d) => (
                            <option key={d.deviceId} value={d.deviceId}>
                              {d.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}

                    <div className="pcast-clock">{clockOf(rec.elapsedMs)}</div>

                    <button
                      type="button"
                      className={`pcast-rec-trigger ${rec.active ? "on" : ""}`}
                      aria-label={rec.active ? t("停止录音") : t("开始录音")}
                      onClick={onToggleRecord("hardware")}
                    >
                      <i />
                    </button>

                    <div className="pcast-meter-row">
                      <input
                        type="text"
                        className="pcast-input"
                        style={{ width: "104px", flex: "none" }}
                        value={recSpeaker}
                        onChange={(e) => setRecSpeaker(e.target.value)}
                        aria-label={t("说话人")}
                      />
                      <div className="pcast-meter-bar">
                        <div className="pcast-meter-fill" style={{ width: `${meterPercent}%` }} />
                      </div>
                      <span
                        style={{
                          width: "52px",
                          textAlign: "end",
                          flex: "none",
                          whiteSpace: "nowrap",
                          fontFamily: "var(--ui-font-mono, monospace)",
                          color: "var(--ui-muted)",
                        }}
                      >
                        {`${rec.levelDb} dB`}
                      </span>
                    </div>

                    <div className="pcast-console-foot">
                      <span>{t("自动读取多轨 WAV 与硬件实体按键打点，或直接作 USB 声卡分轨直录")}</span>
                      <button type="button" className="pcast-btn primary" onClick={() => hwFilesRef.current?.click()}>
                        {t("导入设备内录音")}
                      </button>
                    </div>
                  </div>
                ) : null}

                {capTab === "hardware" && snap.tapeTakes.length > 0 ? (
                  <div>
                    <div className="pcast-group-hd" style={{ padding: 0 }}>
                      <span>{t("现场录音")}</span>
                    </div>
                    <div className="pcast-rows">
                      {snap.tapeTakes.slice(0, 4).map((tk) => (
                        <div key={tk.key} className="pcast-row">
                          <div className="pcast-row-main">
                            <strong>{tk.title}</strong>
                            <span className="pcast-row-sub">{`${stampOf(tk.durationMs)} · ${tk.marks.length} ${t("标记")}`}</span>
                          </div>
                          <button
                            type="button"
                            className="pcast-btn sm"
                            onClick={runSafe(async () => {
                              const newId = await importTapeTake(tk.key);
                              setSelectedDraftId(newId);
                              setStage("edit");
                            })}
                          >
                            {t("转入本集")}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {capTab === "mic" ? (
                  <div className="pcast-console-card">
                    {devices.length > 0 ? (
                      <div style={{ width: "100%", maxWidth: "440px" }}>
                        <label className="pcast-field">
                          <span>{t("输入声源")}</span>
                          <select className="pcast-select" value={selectedDeviceId} onChange={(e) => setSelectedDeviceId(e.target.value)}>
                            <option value="">{t("默认麦克风")}</option>
                            {devices.map((d) => (
                              <option key={d.deviceId} value={d.deviceId}>
                                {d.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    ) : null}

                    <div className="pcast-clock">{clockOf(rec.elapsedMs)}</div>

                    <button
                      type="button"
                      className={`pcast-rec-trigger ${rec.active ? "on" : ""}`}
                      aria-label={rec.active ? t("停止录音") : t("开始录音")}
                      onClick={onToggleRecord("mic")}
                    >
                      <i />
                    </button>

                    <div className="pcast-meter-row">
                      <input
                        type="text"
                        className="pcast-input"
                        style={{ width: "104px", flex: "none" }}
                        value={recSpeaker}
                        onChange={(e) => setRecSpeaker(e.target.value)}
                        aria-label={t("说话人")}
                      />
                      <div className="pcast-meter-bar">
                        <div className="pcast-meter-fill" style={{ width: `${meterPercent}%` }} />
                      </div>
                      <span
                        style={{
                          width: "52px",
                          textAlign: "end",
                          flex: "none",
                          whiteSpace: "nowrap",
                          fontFamily: "var(--ui-font-mono, monospace)",
                          color: "var(--ui-muted)",
                        }}
                      >
                        {`${rec.levelDb} dB`}
                      </span>
                    </div>

                    <div className="pcast-console-foot">
                      <span>{t("播客干音档：已关闭系统回声消除与自动增益，建议佩戴耳机")}</span>
                    </div>
                  </div>
                ) : null}

                {capTab === "file" ? (
                  <div className="pcast-dropzone">
                    <strong style={{ fontSize: "15px" }}>{t("导入多轨音频文件 (WAV / MP3 / M4A / FLAC)")}</strong>
                    <span style={{ fontSize: "13px", color: "var(--ui-muted)", maxWidth: "420px" }}>
                      {t("支持手机与电脑本机解码，多文件按声波互相关自动毫秒级对轨")}
                    </span>
                    <button
                      type="button"
                      className="pcast-btn primary"
                      style={{ marginTop: "8px" }}
                      onClick={() => extFilesRef.current?.click()}
                    >
                      {t("选择音频文件")}
                    </button>
                  </div>
                ) : null}

                {activeDraft.tracks.length > 0 ? (
                  <div className="pcast-rows">
                    {activeDraft.tracks.map((tr) => (
                      <div key={tr.id} className="pcast-row">
                        <span>{`${tr.speaker} · ${tr.label}`}</span>
                        <span style={{ fontFamily: "var(--ui-font-mono, monospace)", color: "var(--ui-ok)", flexShrink: 0 }}>
                          {`${tr.offsetMs >= 0 ? "+" : ""}${tr.offsetMs}ms · ${stampOf(tr.durationMs)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            </section>

            {/* Right Inspector: Live Episode Outline & Cue Marks */}
            <aside className="pcast-pane side">
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "baseline", gap: "8px" }}>
                <strong style={{ fontSize: "14px" }}>{t("访谈提纲")}</strong>
                <span style={{ fontSize: "12px", color: "var(--ui-muted)" }}>{t("点击打点即设为章节")}</span>
              </div>
              <div className="pcast-rows">
                {activeDraft.outline.map((item) => (
                  <div key={item.id} className="pcast-row">
                    <span style={{ minWidth: 0 }}>{item.text}</span>
                    <button type="button" className="pcast-btn sm" onClick={() => stampOutlineItem(item)}>
                      {item.stampedMs !== undefined ? stampOf(item.stampedMs) : t("打点")}
                    </button>
                  </div>
                ))}
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  className="pcast-input"
                  value={outlineInput}
                  onChange={(e) => setOutlineInput(e.target.value)}
                  placeholder={t("添加提纲条目…")}
                  aria-label={t("提纲条目")}
                />
                <button type="button" className="pcast-btn" onClick={addOutlineItem}>
                  {t("添加")}
                </button>
              </div>
            </aside>
          </main>
        ) : null}

        {/* =============================================================== */}
        {/* STAGE 2: EDIT (Cut vs Typo Mode + Cold Open + Multitrack Dock)  */}
        {/* =============================================================== */}
        {stage === "edit" && activeDraft ? (
          activeDraft.units.length === 0 && activeDraft.tracks.length === 0 ? (
            <main className="pcast-edit-wrap">
              <div className="pcast-empty-state">
                <strong style={{ fontSize: "15px" }}>{t("暂无文稿，请先采集或导入音频")}</strong>
                <button type="button" className="pcast-btn primary" onClick={() => setStage("capture")}>
                  {t("前往采集")}
                </button>
              </div>
            </main>
          ) : (
            <main className="pcast-edit-wrap">
              <div className="pcast-edit-strip">
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  <div className="pcast-seg">
                    <button type="button" className={editMode === "cut" ? "on" : ""} onClick={() => setEditMode("cut")}>
                      {t("剪音频")}
                    </button>
                    <button type="button" className={editMode === "text" ? "on" : ""} onClick={() => setEditMode("text")}>
                      {t("改错字")}
                    </button>
                  </div>
                  <button type="button" className="pcast-btn sm" disabled={!selectedUnit} onClick={toggleCutSelected}>
                    {selectedUnit?.cut ? t("恢复") : t("删减")}
                  </button>
                  <button type="button" className="pcast-btn sm" disabled={!selectedUnit} onClick={toggleColdOpen}>
                    {t("提为片头")}
                  </button>
                  <button type="button" className="pcast-btn sm" disabled={!selectedUnit} onClick={toggleJingleBefore}>
                    {t("插转场音")}
                  </button>
                  <button type="button" className="pcast-btn sm" disabled={!selectedUnit} onClick={markChapterFromSelected}>
                    {t("设章节")}
                  </button>
                </div>

                <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                  {fillerCount > 0 ? (
                    <button type="button" className="pcast-btn sm" onClick={batchToggleFillers}>
                      {`${t("去口癖")} (${fillerCount})`}
                    </button>
                  ) : null}
                  <button type="button" className="pcast-btn sm" onClick={toggleGuestBleedMute}>
                    {t("局部静音")}
                  </button>
                </div>
              </div>

              <div className="pcast-script-scroll">
                <div className="pcast-script-sheet">
                  <div className="pcast-slot-banner">
                    <div style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
                      <strong>{t("片头先导与片头曲")}</strong>
                      <span style={{ color: "var(--ui-muted)", fontFamily: "var(--ui-font-mono, monospace)" }}>
                        {`${snap.soundKit.duckDb}dB ${t("自动压低")}`}
                      </span>
                    </div>
                    <span style={{ color: "var(--ui-muted)" }}>
                      {coldOpenUnit ? `「${coldOpenUnit.text}」` : t("在正文中选中精彩句点「提为片头」即可置顶先导")}
                    </span>
                  </div>

                  {activeDraft.units.map((u, idx) => {
                    const prev = activeDraft.units[idx - 1];
                    const showSpeaker = !prev || prev.speaker !== u.speaker || u.jingleBefore;
                    const nearChapter = activeDraft.chapters.find((c) => c.startMs >= (prev?.endMs ?? 0) && c.startMs <= u.startMs);
                    return (
                      <div key={u.id} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                        {u.jingleBefore ? (
                          <div className="pcast-slot-banner" style={{ flexDirection: "row", justifyContent: "space-between" }}>
                            <span>{t("转场音效")}</span>
                            <span style={{ fontFamily: "var(--ui-font-mono, monospace)", color: "var(--ui-muted)" }}>
                              {snap.soundKit.jingle?.label ?? "2.5s"}
                            </span>
                          </div>
                        ) : null}
                        {nearChapter ? (
                          <div className="pcast-chap-divider">
                            <strong>{`# ${nearChapter.title}`}</strong>
                            <span style={{ fontFamily: "var(--ui-font-mono, monospace)", color: "var(--ui-muted)" }}>
                              {stampOf(nearChapter.startMs)}
                            </span>
                          </div>
                        ) : null}
                        <div className="pcast-turn">
                          {showSpeaker ? (
                            <button
                              type="button"
                              className="pcast-spk"
                              onClick={() => {
                                setRenameUnit(u);
                                setSpeakerNameInput(u.speaker);
                              }}
                            >
                              <i className={`pcast-dot ${u.trackId === activeDraft.tracks[0]?.id ? "host" : "guest"}`} />
                              <span>{u.speaker}</span>
                            </button>
                          ) : (
                            <span />
                          )}
                          <div className="pcast-prose">
                            {editMode === "text" && selectedUnitId === u.id ? (
                              <input
                                type="text"
                                className="pcast-input"
                                value={u.text}
                                aria-label={t("修改文字")}
                                onChange={(e) => {
                                  const units = activeDraft.units.map((x) => (x.id === u.id ? { ...x, text: e.target.value } : x));
                                  patchDraft({ units });
                                }}
                              />
                            ) : (
                              <button
                                type="button"
                                className={`pcast-tok ${selectedUnitId === u.id ? "sel" : ""} ${u.cut ? "cut" : ""}`}
                                onClick={() => setSelectedUnitId(u.id)}
                              >
                                {u.text}
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              <section className="pcast-dock">
                <div className="pcast-transport">
                  <button type="button" className="pcast-btn sm" onClick={() => setLanesOpen((v) => !v)}>
                    {lanesOpen ? t("收起音轨") : t("展开音轨")}
                  </button>

                  <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    <button
                      type="button"
                      className="pcast-play-circle"
                      aria-label={play.playing ? t("暂停") : t("播放")}
                      onClick={runSafe(() => togglePreviewPlay(activeDraft, selectedUnit?.startMs ?? 0))}
                    >
                      {play.playing ? "❚❚" : "▶"}
                    </button>
                    <button type="button" className="pcast-btn sm" onClick={() => cycleSpeed()}>
                      {`${play.speed.toFixed(1)}x`}
                    </button>
                    <span style={{ fontFamily: "var(--ui-font-mono, monospace)", fontVariantNumeric: "tabular-nums" }}>
                      {`${stampOf(play.positionMs)} / ${stampOf(totalDurationMs)}`}
                    </span>
                  </div>

                  <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                    <span style={{ fontFamily: "var(--ui-font-mono, monospace)", color: "var(--ui-ok)" }}>
                      {`${activeDraft.polish.targetLufs} LUFS`}
                    </span>
                    <button type="button" className="pcast-btn sm" onClick={() => setPolishOpen(true)}>
                      {t("人声美化")}
                    </button>
                  </div>
                </div>

                {lanesOpen && activeDraft.tracks.length > 0 ? (
                  <div className="pcast-lanes">
                    {activeDraft.tracks.map((tr, idx) => (
                      <div key={tr.id} className="pcast-lane">
                        <div className="pcast-lane-hd">
                          <span style={{ display: "flex", alignItems: "center", gap: "7px", minWidth: 0 }}>
                            <i className={`pcast-dot ${idx === 0 ? "host" : "guest"}`} />
                            <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{tr.speaker}</span>
                          </span>
                          <div style={{ display: "flex", gap: "3px" }}>
                            <button
                              type="button"
                              className={`pcast-ms-btn ${tr.muted ? "on" : ""}`}
                              aria-label={t("静音")}
                              onClick={() => {
                                const tracks = activeDraft.tracks.map((x) => (x.id === tr.id ? { ...x, muted: !x.muted } : x));
                                patchDraft({ tracks });
                              }}
                            >
                              M
                            </button>
                            <button
                              type="button"
                              className={`pcast-ms-btn ${tr.solo ? "on" : ""}`}
                              aria-label={t("独奏")}
                              onClick={() => {
                                const tracks = activeDraft.tracks.map((x) => (x.id === tr.id ? { ...x, solo: !x.solo } : x));
                                patchDraft({ tracks });
                              }}
                            >
                              S
                            </button>
                          </div>
                        </div>
                        <div className="pcast-wave-bars">
                          {(tr.peaks.length > 0 ? tr.peaks.slice(0, 64) : Array.from({ length: 48 }, (_, i) => 20 + ((i * 17) % 55))).map(
                            (pk, bIdx) => (
                              <span
                                key={`${tr.id}-${String(bIdx)}`}
                                className="pcast-wave-bar"
                                style={{
                                  height: `${Math.max(10, Math.round(pk * 0.36))}px`,
                                  opacity: tr.muted ? 0.22 : 0.82,
                                  background: idx === 0 ? "var(--ui-accent)" : "var(--ui-clay)",
                                }}
                              />
                            ),
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </section>
            </main>
          )
        ) : null}

        {/* =============================================================== */}
        {/* STAGE 3: PACKAGE (Metadata + AI Notes + Chapters + Quote Card)  */}
        {/* =============================================================== */}
        {stage === "pack" && activeDraft ? (
          <main className="pcast-split">
            <section className="pcast-pane">
              <div className="pcast-pane-inner">
                <div style={{ display: "flex", gap: "18px", alignItems: "flex-end" }}>
                  <button
                    type="button"
                    className="pcast-btn"
                    style={{ width: "80px", height: "80px", borderRadius: "14px", flexShrink: 0 }}
                    onClick={() => epCoverRef.current?.click()}
                  >
                    {activeDraft.cover ? t("已设图") : t("换封面")}
                  </button>
                  <label className="pcast-field" style={{ flex: 1 }}>
                    <span>{t("单集标题")}</span>
                    <input
                      type="text"
                      className="pcast-input"
                      value={activeDraft.title}
                      onChange={(e) => patchDraft({ title: e.target.value })}
                      aria-label={t("单集标题")}
                    />
                  </label>
                </div>

                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1.2fr", gap: "12px" }}>
                  <label className="pcast-field">
                    <span>{t("季")}</span>
                    <input
                      type="number"
                      className="pcast-input"
                      value={activeDraft.season}
                      onChange={(e) => patchDraft({ season: Number(e.target.value) || 1 })}
                      aria-label={t("季")}
                    />
                  </label>
                  <label className="pcast-field">
                    <span>{t("期号")}</span>
                    <input
                      type="number"
                      className="pcast-input"
                      value={activeDraft.episodeNumber}
                      onChange={(e) => patchDraft({ episodeNumber: Number(e.target.value) || 1 })}
                      aria-label={t("期号")}
                    />
                  </label>
                  <label className="pcast-field">
                    <span>{t("单集类型")}</span>
                    <select
                      className="pcast-select"
                      value={activeDraft.kind}
                      onChange={(e) => patchDraft({ kind: e.target.value as EpisodeKind })}
                      aria-label={t("单集类型")}
                    >
                      <option value="full">{t("正片")}</option>
                      <option value="trailer">{t("预告")}</option>
                      <option value="bonus">{t("番外")}</option>
                    </select>
                  </label>
                </div>

                <label className="pcast-field">
                  <span>{t("嘉宾（顿号分隔）")}</span>
                  <input
                    type="text"
                    className="pcast-input"
                    value={activeDraft.guests.join("、")}
                    onChange={(e) =>
                      patchDraft({
                        guests: e.target.value
                          .split(/[、,，]/)
                          .map((s) => s.trim())
                          .filter(Boolean),
                      })
                    }
                  />
                </label>

                <div className="pcast-field">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                    <span>{t("节目简介 (Shownotes)")}</span>
                    <button
                      type="button"
                      className="pcast-btn sm"
                      onClick={runSafe(async () => {
                        const res = await extractNotes(activeDraft.id);
                        patchDraft({ about: res.about, chapters: res.chapters });
                        toast(t("已提炼简介与时间轴"));
                      })}
                    >
                      {t("提炼大纲")}
                    </button>
                  </div>
                  <textarea
                    rows={10}
                    className="pcast-textarea"
                    value={activeDraft.about}
                    onChange={(e) => patchDraft({ about: e.target.value })}
                    aria-label={t("节目简介")}
                  />
                </div>
              </div>
            </section>

            <aside className="pcast-pane side">
              <div className="pcast-seg" style={{ alignSelf: "flex-start" }}>
                <button type="button" className={packRightTab === "chapters" ? "on" : ""} onClick={() => setPackRightTab("chapters")}>
                  {t("章节时间轴")}
                </button>
                <button type="button" className={packRightTab === "card" ? "on" : ""} onClick={() => setPackRightTab("card")}>
                  {t("金句海报卡")}
                </button>
              </div>

              {packRightTab === "chapters" ? (
                <div className="pcast-rows">
                  {activeDraft.chapters.map((ch) => (
                    <div key={ch.id} className="pcast-row">
                      <span style={{ fontFamily: "var(--ui-font-mono, monospace)", width: "54px", flexShrink: 0 }}>
                        {stampOf(ch.startMs)}
                      </span>
                      <input
                        type="text"
                        className="pcast-input"
                        value={ch.title}
                        aria-label={t("章节标题")}
                        onChange={(e) => {
                          const chapters = activeDraft.chapters.map((x) => (x.id === ch.id ? { ...x, title: e.target.value } : x));
                          patchDraft({ chapters });
                        }}
                      />
                    </div>
                  ))}
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
                  <div className="pcast-preview-card" style={{ flex: "none", minHeight: "160px" }}>
                    <div style={{ fontSize: "12px", color: "var(--ui-muted)", marginBottom: "10px" }}>{snap.show?.title || appTitle}</div>
                    <strong style={{ fontSize: "15.5px" }}>{`「${coldOpenUnit?.text || selectedUnit?.text || activeDraft.title}」`}</strong>
                  </div>
                  <div>
                    <button
                      type="button"
                      className="pcast-btn primary"
                      onClick={runSafe(() => exportQuoteCard(activeDraft, snap.show?.title || appTitle, true))}
                    >
                      {t("分享或保存金句卡")}
                    </button>
                  </div>
                </div>
              )}
            </aside>
          </main>
        ) : null}

        {/* =============================================================== */}
        {/* STAGE 4: PUBLISH (R2 RSS + Encrypted Vault + Multi-Platform)    */}
        {/* =============================================================== */}
        {stage === "publish" && activeDraft && compiled ? (
          <main className="pcast-split wide-side">
            <section className="pcast-pane">
              <div className="pcast-pane-inner">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
                  <strong style={{ fontSize: "15px" }}>{t("发布渠道")}</strong>
                  <span style={{ fontSize: "12.5px", fontFamily: "var(--ui-font-mono, monospace)", color: "var(--ui-ok)" }}>
                    {`${activeDraft.polish.targetLufs} LUFS · ID3 章节`}
                  </span>
                </div>

                {/* S3 / Cloudflare R2 Self-Hosting & Encrypted Stem Vault Slot */}
                {renderSlot("podcast.host", slotOwner, {
                  fallback: (
                    <div className="pcast-slot-banner">
                      <span>{t("可在工坊安装「播客 R2 托管」启用 S3/R2 加密备份")}</span>
                    </div>
                  ),
                })}

                <div className="pcast-rows">
                  <div className="pcast-row">
                    <span>{t("城内与个人园地")}</span>
                    <button
                      type="button"
                      className="pcast-btn sm primary"
                      onClick={runSafe(async () => {
                        await publishToCity(activeDraft);
                        toast(t("已发布至本城"));
                      })}
                    >
                      {t("发布")}
                    </button>
                  </div>
                  <div className="pcast-row">
                    <span>{t("本机成片音频 (电脑下载 / 手机隔空投送)")}</span>
                    <button type="button" className="pcast-btn sm" onClick={runSafe(() => exportEpisodeAudio(activeDraft, true))}>
                      {t("导出音频")}
                    </button>
                  </div>
                  <div className="pcast-row">
                    <span>{t("喜马拉雅 / 网易云净化简介")}</span>
                    <button
                      type="button"
                      className="pcast-btn sm"
                      onClick={runSafe(async () => {
                        await copy(compiled.cleanPlainNotes);
                        toast(t("已复制净化文案"));
                      })}
                    >
                      {t("复制文案")}
                    </button>
                  </div>
                </div>

                {snap.episodes.length > 0 ? (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                    <span style={{ fontSize: "12.5px", color: "var(--ui-muted)", fontWeight: 500 }}>{t("已发布单集")}</span>
                    <div className="pcast-rows">
                      {snap.episodes.map((ep) => (
                        <div key={ep.key} className="pcast-row">
                          <span>
                            {ep.title} <Unsent pending={ep.pending} />
                          </span>
                          <button
                            type="button"
                            className="pcast-btn sm"
                            onClick={runSafe(async () => {
                              await takeDownEpisode(ep.key);
                              toast(t("已撤下"));
                            })}
                          >
                            {t("撤下")}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
            </section>

            <aside className="pcast-pane side">
              <div className="pcast-seg" style={{ alignSelf: "flex-start", flexWrap: "wrap" }}>
                <button type="button" className={previewTab === "xyz" ? "on" : ""} onClick={() => setPreviewTab("xyz")}>
                  {t("小宇宙")}
                </button>
                <button type="button" className={previewTab === "xmly" ? "on" : ""} onClick={() => setPreviewTab("xmly")}>
                  {t("喜马纯文本")}
                </button>
                <button type="button" className={previewTab === "wechat" ? "on" : ""} onClick={() => setPreviewTab("wechat")}>
                  {t("公众号实录")}
                </button>
                <button type="button" className={previewTab === "xml" ? "on" : ""} onClick={() => setPreviewTab("xml")}>
                  RSS
                </button>
              </div>

              <div className="pcast-preview-card">
                {previewTab === "xyz"
                  ? compiled.xiaoyuzhouNotes
                  : previewTab === "xmly"
                    ? compiled.cleanPlainNotes
                    : previewTab === "wechat"
                      ? compiled.wechatArticle
                      : compiled.feedXml}
              </div>
            </aside>
          </main>
        ) : null}
      </div>

      {/* Sheet 1: Show Settings & Apple / Xiaoyuzhou Claiming */}
      <Sheet
        open={showSheetOpen}
        onOpenChange={setShowSheetOpen}
        title={t("节目设置与平台认领")}
        closeLabel={t("关闭")}
        actions={
          <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
            <button type="button" className="pcast-btn" onClick={() => setShowSheetOpen(false)}>
              {t("取消")}
            </button>
            <button type="button" className="pcast-btn primary" onClick={() => void handleSaveShow()}>
              {t("保存")}
            </button>
          </div>
        }
      >
        <form onSubmit={(e) => void handleSaveShow(e)} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          <div style={{ display: "flex", gap: "12px", alignItems: "center" }}>
            <button type="button" className="pcast-btn sm" onClick={() => showCoverRef.current?.click()}>
              {showCoverAsset ? t("已选总封面") : t("上传总封面")}
            </button>
            <span style={{ fontSize: "12px", color: "var(--ui-muted)" }}>1400–3000px RGB</span>
          </div>
          <label className="pcast-field">
            <span>{t("节目名称")}</span>
            <input type="text" className="pcast-input" value={showTitle} onChange={(e) => setShowTitle(e.target.value)} />
          </label>
          <label className="pcast-field">
            <span>{t("主播署名")}</span>
            <input type="text" className="pcast-input" value={showAuthor} onChange={(e) => setShowAuthor(e.target.value)} />
          </label>
          <label className="pcast-field">
            <span>{t("分类")}</span>
            <select className="pcast-select" value={showCategory} onChange={(e) => setShowCategory(e.target.value)}>
              {APPLE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>
          <label className="pcast-field">
            <span>{t("公开联系邮箱 (小宇宙 / Spotify 验证码认领)")}</span>
            <input type="email" className="pcast-input" value={showEmail} onChange={(e) => setShowEmail(e.target.value)} />
          </label>
          <label className="pcast-field">
            <span>{t("Apple Podcasts 认领码 (podcast:txt)")}</span>
            <input type="text" className="pcast-input" value={showVerify} onChange={(e) => setShowVerify(e.target.value)} />
          </label>
        </form>
      </Sheet>

      {/* Sheet 2: Audio Polish Settings */}
      <Sheet open={polishOpen} onOpenChange={setPolishOpen} title={t("人声美化与响度")} closeLabel={t("关闭")}>
        {activeDraft ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            <div className="pcast-switch-row">
              <span>{t("人声降噪与去混响")}</span>
              <button
                type="button"
                role="switch"
                aria-checked={activeDraft.polish.denoise}
                className="pcast-sw"
                onClick={() => patchDraft({ polish: { ...activeDraft.polish, denoise: !activeDraft.polish.denoise } })}
              >
                <i />
              </button>
            </div>
            <div className="pcast-switch-row">
              <span>{t("双麦串音门限")}</span>
              <button
                type="button"
                role="switch"
                aria-checked={activeDraft.polish.bleedGate}
                className="pcast-sw"
                onClick={() => patchDraft({ polish: { ...activeDraft.polish, bleedGate: !activeDraft.polish.bleedGate } })}
              >
                <i />
              </button>
            </div>
            <div className="pcast-switch-row">
              <span>{t("多人音量自动配平")}</span>
              <button
                type="button"
                role="switch"
                aria-checked={activeDraft.polish.autoLevel}
                className="pcast-sw"
                onClick={() => patchDraft({ polish: { ...activeDraft.polish, autoLevel: !activeDraft.polish.autoLevel } })}
              >
                <i />
              </button>
            </div>
          </div>
        ) : null}
      </Sheet>

      {/* Sheet 3: Rename Speaker */}
      <Sheet
        open={renameUnit !== null}
        onOpenChange={(open) => {
          if (!open) setRenameUnit(null);
        }}
        title={t("修改说话人")}
        closeLabel={t("关闭")}
        actions={
          <button
            type="button"
            className="pcast-btn primary"
            onClick={() => {
              if (activeDraft && renameUnit && speakerNameInput.trim()) {
                const name = speakerNameInput.trim();
                const units = activeDraft.units.map((u) => (u.trackId === renameUnit.trackId ? { ...u, speaker: name } : u));
                const tracks = activeDraft.tracks.map((tr) => (tr.id === renameUnit.trackId ? { ...tr, speaker: name } : tr));
                patchDraft({ units, tracks });
              }
              setRenameUnit(null);
            }}
          >
            {t("确定")}
          </button>
        }
      >
        <input
          type="text"
          className="pcast-input"
          value={speakerNameInput}
          onChange={(e) => setSpeakerNameInput(e.target.value)}
          aria-label={t("说话人姓名")}
        />
      </Sheet>
    </div>
  );
}

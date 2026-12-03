import type { MainProps } from "@pol/ui";
import { MaterialPicker, type PickerSourceTab } from "@pol/ui-kit/material-picker";
import { type ReactNode, useState } from "react";
import type { MaterialChannel, MaterialItem, MaterialPrefs, TapeQuote } from "../model.ts";
import type { PostFace, PostNames } from "./page.tsx";
import type { PostTranslate } from "./rail.tsx";
import "./tray.css";

/** Source tabs shown inside `@pol-market/post` Material Studio. */
export type TraySource = PickerSourceTab;

interface MaterialTrayProps {
  readonly initialSource?: TraySource;
  readonly targetSegIdx: number;
  readonly segmentIds: readonly string[];
  readonly onSelectTargetSeg: (idx: number) => void;
  readonly channels: readonly MaterialChannel[];
  readonly archiveMaterials: readonly MaterialItem[];
  readonly privateMaterials: readonly MaterialItem[];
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
  readonly onUpdatePrefs: (patch: Partial<MaterialPrefs>) => Promise<void>;
  readonly onCropItem?: (item: MaterialItem) => void;
  readonly onPickLocalFile: () => void;
  readonly go: (path: string) => void;
  readonly t: PostTranslate;
}

/** Material Studio for `@pol-market/post`: imports only visible City Archive items, own private Archive items, and local files. */
export function MaterialTray(props: MaterialTrayProps): ReactNode {
  const {
    initialSource = "archive",
    targetSegIdx,
    segmentIds,
    onSelectTargetSeg,
    channels,
    archiveMaterials,
    privateMaterials,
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
    onUpdatePrefs,
    onCropItem,
    onPickLocalFile,
    go,
    t,
  } = props;

  const [busyId, setBusyId] = useState("");
  const segNum = targetSegIdx + 1;

  const targetBar = (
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
  );

  const localUploadPane = (
    <>
      <button type="button" className="ps-local-drop" onClick={onPickLocalFile}>
        <b>▣ {t("从本机选择照片或短视频配入第 #{n} 段", { n: segNum })}</b>
        <span>{t("支持 PNG / JPEG / WebP 图片，或 ≤ 50 MB 的 MP4 / MOV 短视频，也可直接拖拽到左侧段落框")}</span>
      </button>

      <div className="ps-pref-list">
        <label className="ps-pref-row">
          <input type="checkbox" checked={prefs.autoCredit} onChange={(e) => void onUpdatePrefs({ autoCredit: e.target.checked })} />
          <span>{t("引用档案馆他人素材时自动附作者署名")}</span>
        </label>
      </div>
    </>
  );

  return (
    <div className="ps-tray">
      <MaterialPicker
        archiveItems={archiveMaterials}
        privateItems={privateMaterials}
        channels={channels}
        initialSource={initialSource}
        headerSlot={targetBar}
        localSlot={localUploadPane}
        emptyAction={
          <button type="button" className="ps-mat-btn primary" onClick={() => go("/archive")}>
            {t("打开档案馆 ↗")}
          </button>
        }
        selectable
        renderBatchBar={(selected, clear) => (
          <div className="ps-tray-batch">
            <b>{t("已选 {n} 件素材", { n: selected.length })}</b>
            <div className="ps-tray-batch-btns">
              <button
                type="button"
                className="ps-mat-btn primary"
                onClick={() => {
                  onBatchMerge(selected);
                  clear();
                }}
              >
                ＋ {t("并入第 #{n} 段", { n: segNum })}
              </button>
              <button
                type="button"
                className="ps-mat-btn"
                onClick={() => {
                  onBatchSplit(selected);
                  clear();
                }}
              >
                ✦ {t("按件拆成连帖")}
              </button>
              <button type="button" className="ps-mat-btn" onClick={clear}>
                {t("清空")}
              </button>
            </div>
          </div>
        )}
        tapeQuotes={tapeQuotes}
        onLoadTapeQuotes={onLoadTapeQuotes}
        authorOf={(item) => item.authorNameOverride ?? (item.authorDid ? names.of(item.authorDid) : "")}
        useFile={useFile}
        onRememberMediaUrl={onRememberMediaUrl}
        renderQuoteActions={(item, q) => (
          <>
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
          </>
        )}
        renderItemActions={(item, { expanded, toggleAudio }) => (
          <>
            {item.kind === "audio" ? (
              <>
                <button type="button" className="ps-mat-btn primary" onClick={toggleAudio}>
                  {expanded ? t("收起金句") : t("展开金句与时间轴")}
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
                {onCropItem && item.cid ? (
                  <button type="button" className="ps-mat-btn" onClick={() => onCropItem(item)}>
                    {t("裁切")}
                  </button>
                ) : null}
              </>
            ) : item.kind === "video" ? (
              <>
                <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                  ＋ {t("配入第 #{n} 段", { n: segNum })}
                </button>
                <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(item, "append")}>
                  ＋ {t("新段配视频")}
                </button>
              </>
            ) : (
              <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                ＋ {t("插入第 #{n} 段", { n: segNum })}
              </button>
            )}
            {item.kind !== "image" && item.kind !== "video" ? (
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
          </>
        )}
        labels={{
          sourcesAria: t("素材来源"),
          archiveTab: t("档案馆"),
          privateTab: t("不公开素材"),
          localTab: t("本机"),
          privateHint: t("仅显示你在档案馆设为「仅自己可见」的私人素材；点击发布前不会对外公开。"),
          channelFilterAria: t("筛选活动或议题"),
          allChannels: t("全部活动与议题"),
          dateButton: t("按活动日期"),
          clearDate: t("清除日期筛选"),
          dateHint: t("圆点代表当天有活动素材"),
          searchAria: t("搜索素材"),
          searchPlaceholder: t("搜索标题、引文或作者…"),
          allTags: t("全部标签"),
          allKinds: t("全部"),
          kindAudio: t("录音转写"),
          kindImage: t("图片"),
          kindVideo: t("视频"),
          kindFile: t("文件"),
          kindText: t("手记"),
          kindLink: t("链接"),
          privateBadge: t("不公开"),
          loadingQuotes: t("正在读取转写时间轴…"),
          emptyArchive: t("当前筛选下暂无城内档案素材"),
          emptyPrivate: t("暂无你在档案馆设为「仅自己可见」的私人素材"),
          audioFallbackTitle: t("现场录音"),
          audioDurationSubtitle: (duration) => t("时长 {duration} · 可展开读取逐句转写", { duration }),
          audioExpandSubtitle: t("可展开读取逐句转写与重点标记"),
          selectItemAria: (title) => t("选择素材 {title}", { title }),
        }}
      />
    </div>
  );
}

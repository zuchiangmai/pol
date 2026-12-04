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
        <span>{t("Add to: Post #{n}", { n: segNum })}</span>
      </span>
      {segmentIds.length > 1 ? (
        <nav className="ps-tray-seg-pills" aria-label={t("Target post")}>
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
        <b>▣ {t("Choose a photo or short video from your device for segment #{n}", { n: segNum })}</b>
        <span>
          {t("Supports PNG / JPEG / WebP images or MP4 / MOV short videos up to 50 MB, or drag and drop onto the segment on the left")}
        </span>
      </button>

      <div className="ps-pref-list">
        <label className="ps-pref-row">
          <input type="checkbox" checked={prefs.autoCredit} onChange={(e) => void onUpdatePrefs({ autoCredit: e.target.checked })} />
          <span>{t("Credit the author when quoting someone else’s Archive item")}</span>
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
            {t("Open Archive ↗")}
          </button>
        }
        selectable
        renderBatchBar={(selected, clear) => (
          <div className="ps-tray-batch">
            <b>{t("{n} items selected", { n: selected.length })}</b>
            <div className="ps-tray-batch-btns">
              <button
                type="button"
                className="ps-mat-btn primary"
                onClick={() => {
                  onBatchMerge(selected);
                  clear();
                }}
              >
                ＋ {t("Merge into Post #{n}", { n: segNum })}
              </button>
              <button
                type="button"
                className="ps-mat-btn"
                onClick={() => {
                  onBatchSplit(selected);
                  clear();
                }}
              >
                ✦ {t("Split by Item")}
              </button>
              <button type="button" className="ps-mat-btn" onClick={clear}>
                {t("Clear")}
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
              ❝ {t("Insert Quote")}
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
              ▣ {t("Make Waveform Card")}
            </button>
          </>
        )}
        renderItemActions={(item, { expanded, toggleAudio }) => (
          <>
            {item.kind === "audio" ? (
              <>
                <button type="button" className="ps-mat-btn primary" onClick={toggleAudio}>
                  {expanded ? t("Hide Quotes") : t("Show Quotes and Timeline")}
                </button>
                <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(item, "attach")}>
                  ＋ {t("Insert Summary")}
                </button>
              </>
            ) : item.kind === "image" ? (
              <>
                <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                  ＋ {t("Add to Post #{n}", { n: segNum })}
                </button>
                <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(item, "append")}>
                  ＋ {t("New Post with Image")}
                </button>
                {onCropItem && item.cid ? (
                  <button type="button" className="ps-mat-btn" onClick={() => onCropItem(item)}>
                    {t("Crop")}
                  </button>
                ) : null}
              </>
            ) : item.kind === "video" ? (
              <>
                <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                  ＋ {t("Add to Post #{n}", { n: segNum })}
                </button>
                <button type="button" className="ps-mat-btn" onClick={() => onInsertItem(item, "append")}>
                  ＋ {t("New segment with video")}
                </button>
              </>
            ) : (
              <button type="button" className="ps-mat-btn primary" onClick={() => onInsertItem(item, "attach")}>
                ＋ {t("Insert into Post #{n}", { n: segNum })}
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
                ✦ {t("Split into Thread")}
              </button>
            ) : null}
          </>
        )}
        labels={{
          sourcesAria: t("Item sources"),
          archiveTab: t("Archive"),
          privateTab: t("Private Items"),
          localTab: t("This Device"),
          privateHint: t("Shows only items you marked Private in Archive. They stay private until you choose Publish."),
          channelFilterAria: t("Filter by event or subject"),
          allChannels: t("All Events and Subjects"),
          dateButton: t("By event date"),
          clearDate: t("Clear date filter"),
          dateHint: t("Dots mark days with event items"),
          searchAria: t("Search items"),
          searchPlaceholder: t("Search titles, quotes or authors…"),
          allTags: t("All tags"),
          allKinds: t("All"),
          kindAudio: t("Recordings and Transcripts"),
          kindImage: t("Images"),
          kindVideo: t("Video"),
          kindFile: t("Files"),
          kindText: t("Notes"),
          kindLink: t("Links"),
          privateBadge: t("Private"),
          loadingQuotes: t("Loading transcript timeline…"),
          emptyArchive: t("No Archive items match this filter"),
          emptyPrivate: t("No items marked Private in Archive yet"),
          audioFallbackTitle: t("Live recording"),
          audioDurationSubtitle: (duration) => t("Duration {duration} · Expand to read transcript", { duration }),
          audioExpandSubtitle: t("Expand to read transcript & highlights"),
          selectItemAria: (title) => t("Select {title}", { title }),
        }}
      />
    </div>
  );
}

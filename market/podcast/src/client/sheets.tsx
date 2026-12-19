import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Calendar } from "@pol/ui-kit/calendar";
import { dayText } from "@pol/ui-kit/date-picker";
import { MaterialPicker, type MaterialPickerLabels } from "@pol/ui-kit/material-picker";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { Calendar as CalendarIcon, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { TZDate } from "react-day-picker";
import { episodeLength } from "../edit.ts";
import type { AddAs, Asset, EpisodeDraft, ExportSettings, PodcastSnapshot } from "../model.ts";
import { APPLE_CATEGORIES } from "../model.ts";
import { bitrateOf } from "./audio.ts";
import { isVideoFile } from "./media.ts";
import { RATE } from "./render.ts";
import { type PodcastProps, stamp, type T } from "./types.ts";

export type Ask =
  | { readonly kind: "pick" }
  | { readonly kind: "files"; readonly files: readonly File[] }
  | { readonly kind: "record" }
  | { readonly kind: "tape" }
  | { readonly kind: "rename"; readonly asset: Asset }
  | { readonly kind: "remove"; readonly asset: Asset };

type SheetProps = PodcastProps & {
  readonly draft: EpisodeDraft;
  readonly snap: PodcastSnapshot;
  readonly ask: Ask | null;
  readonly onAsk: (a: Ask | null) => void;
};

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function podcastPickerLabels(t: T): MaterialPickerLabels {
  return {
    sourcesAria: t("Item sources"),
    archiveTab: t("Archive"),
    privateTab: t("Private Items"),
    privateHint: t("Shows only items you marked Private in Archive. Nothing private is shared until you save or export."),
    channelFilterAria: t("Filter by event or collection"),
    allChannels: t("All Events and Collections"),
    dateButton: t("By event date"),
    clearDate: t("Clear date filter"),
    dateHint: t("Dots mark days with event items"),
    searchAria: t("Search items"),
    searchPlaceholder: t("Search titles, events or content…"),
    allTags: t("All tags"),
    allKinds: t("All"),
    kindAudio: t("Recordings and Transcripts"),
    kindImage: t("Images"),
    kindFile: t("Files"),
    kindText: t("Text"),
    kindLink: t("Links"),
    kindReplay: t("Replay"),
    kindRecap: t("Recap"),
    kindArticle: t("Article"),
    kindTranscript: t("Transcript"),
    privateBadge: t("Private"),
    loadingQuotes: t("Loading transcript timeline…"),
    emptyArchive: t("No Archive items match this filter"),
    emptyPrivate: t("No items marked Private in Archive yet"),
    audioFallbackTitle: t("Event Recordings"),
    audioDurationSubtitle: (duration) => t("Duration {duration} · Expand to read transcript", { duration }),
    audioExpandSubtitle: t("Expand to read transcript & highlights"),
  };
}

function dayKeyOf(ms: number, tz?: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: tz || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  } catch {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(ms);
  }
}

function noonOfKey(key: string, tz?: string): Date | undefined {
  const [y = Number.NaN, m = Number.NaN, d = Number.NaN] = key.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return undefined;
  return tz ? new TZDate(y, m - 1, d, 12, tz) : new Date(y, m - 1, d, 12);
}

export function Seg<V extends string | number>(props: {
  label: string;
  value: V;
  options: readonly (readonly [V, string])[];
  onChange: (v: V) => void;
}): ReactNode {
  return (
    <div className="pc-seg" role="radiogroup" aria-label={props.label}>
      {props.options.map(([v, label]) => (
        // biome-ignore lint/a11y/useSemanticElements: a segmented control, drawn as a row of buttons
        <button
          key={String(v)}
          type="button"
          role="radio"
          aria-checked={v === props.value}
          className={v === props.value ? "on" : ""}
          onClick={() => props.onChange(v)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function AddSheets(props: SheetProps): ReactNode {
  const { ask, onAsk, t, draft, snap, addFiles, importTapeTake, edit, toast } = props;
  const fileRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (ask?.kind === "pick") {
      fileRef.current?.click();
      onAsk(null);
    }
  }, [ask, onAsk]);
  const close = (open: boolean): void => {
    if (!open) onAsk(null);
  };
  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept="audio/*,video/mp4,video/quicktime,video/x-matroska,video/webm,.wav,.mp3,.m4a,.flac,.ogg,.opus,.webm,.mp4,.mov,.mkv"
        multiple
        hidden
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = "";
          if (files.length > 0) onAsk({ kind: "files", files });
        }}
      />
      {ask?.kind === "files" ? <FilesSheet {...props} files={ask.files} onDone={() => onAsk(null)} add={addFiles} /> : null}
      {ask?.kind === "record" ? <RecordSheet {...props} onDone={() => onAsk(null)} /> : null}
      <TapePickSheet
        open={ask?.kind === "tape"}
        onOpenChange={close}
        snap={snap}
        draft={draft}
        importTapeTake={importTapeTake}
        onPicked={() => onAsk(null)}
        toast={toast}
        t={t}
      />
      {ask?.kind === "rename" ? (
        <RenameSheet
          {...props}
          asset={ask.asset}
          onDone={(name) => {
            onAsk(null);
            if (name !== undefined)
              edit(draft.id, { op: "renameAsset", asset: ask.asset.id, speaker: name }).catch((err) => toast(said(err), true));
          }}
        />
      ) : null}
      <AlertDialog
        open={ask?.kind === "remove"}
        onOpenChange={close}
        title={t("Delete this sound?")}
        description={t("It’s on the timeline. If you delete it, its sound is removed from the episode too.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Delete")}
        danger
        onAction={() => {
          if (ask?.kind === "remove") edit(draft.id, { op: "removeAsset", asset: ask.asset.id }).catch((err) => toast(said(err), true));
          onAsk(null);
        }}
      />
    </>
  );
}

function TapePickSheet(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly snap: PodcastSnapshot;
  readonly draft: EpisodeDraft;
  readonly importTapeTake: PodcastProps["importTapeTake"];
  readonly onPicked: () => void;
  readonly toast: PodcastProps["toast"];
  readonly t: T;
}): ReactNode {
  const { open, onOpenChange, snap, draft, importTapeTake, onPicked, toast, t } = props;
  const [tagFilter, setTagFilter] = useState("");
  const [dayFilter, setDayFilter] = useState("");
  const [calOpen, setCalOpen] = useState(false);
  const [query, setQuery] = useState("");

  const availableTags = useMemo(() => {
    const counts = new Map<string, { label: string; count: number }>();
    for (const take of snap.tapeTakes) {
      for (const raw of take.tags ?? []) {
        const clean = raw.trim();
        if (!clean) continue;
        const k = clean.toLowerCase();
        const prev = counts.get(k);
        counts.set(k, { label: prev?.label ?? clean, count: (prev?.count ?? 0) + 1 });
      }
    }
    return [...counts.values()]
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, 12)
      .map((x) => x.label);
  }, [snap.tapeTakes]);

  const primaryTz = useMemo(() => snap.tapeTakes.find((x) => x.eventTz)?.eventTz, [snap.tapeTakes]);

  const takeDays = useMemo(() => {
    const out = new Set<string>();
    for (const take of snap.tapeTakes) {
      if (tagFilter && !(take.tags ?? []).some((x) => x.toLowerCase() === tagFilter.toLowerCase())) continue;
      out.add(dayKeyOf(take.eventStart ?? take.start, take.eventTz ?? primaryTz));
    }
    return out;
  }, [snap.tapeTakes, tagFilter, primaryTz]);

  const hasDayDates = useMemo(
    () => [...takeDays].map((k) => noonOfKey(k, primaryTz)).filter((d): d is Date => d !== undefined),
    [takeDays, primaryTz],
  );
  const selectedDate = dayFilter ? noonOfKey(dayFilter, primaryTz) : undefined;
  const needle = query.trim().toLowerCase();

  const filteredTakes = useMemo(() => {
    return snap.tapeTakes.filter((take) => {
      if (tagFilter && !(take.tags ?? []).some((x) => x.toLowerCase() === tagFilter.toLowerCase())) return false;
      if (dayFilter && dayKeyOf(take.eventStart ?? take.start, take.eventTz ?? primaryTz) !== dayFilter) return false;
      if (!needle) return true;
      return (
        take.title.toLowerCase().includes(needle) ||
        (take.eventTitle ?? "").toLowerCase().includes(needle) ||
        (take.tags ?? []).some((tg) => tg.toLowerCase().includes(needle))
      );
    });
  }, [snap.tapeTakes, tagFilter, dayFilter, needle, primaryTz]);

  const showFilterBar = snap.tapeTakes.length > 1 || availableTags.length > 0;

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t("Add from Event Recordings")} closeLabel={t("Close")}>
      {showFilterBar ? (
        <div className="pc-tape-filters">
          <div className="pc-tape-filter-row">
            <input
              type="search"
              className="pc-input pc-grow"
              aria-label={t("Search event recordings")}
              placeholder={t("Search recording titles or events…")}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <Popover open={calOpen} onOpenChange={setCalOpen}>
              <PopoverTrigger asChild>
                <button type="button" className={`pc-date-btn${dayFilter ? " on" : ""}`}>
                  <CalendarIcon size={14} aria-hidden="true" />
                  <span>{dayFilter ? dayText(dayFilter, "zh-Hans", primaryTz) : t("By event date")}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent className="pc-cal-pop" align="end">
                <Calendar
                  mode="single"
                  {...(primaryTz ? { timeZone: primaryTz } : {})}
                  {...((selectedDate ?? hasDayDates[0]) ? { defaultMonth: selectedDate ?? hasDayDates[0] } : {})}
                  selected={selectedDate}
                  modifiers={{ hasItems: hasDayDates }}
                  modifiersClassNames={{ hasItems: "ui-mp-has-day" }}
                  onSelect={(dt) => {
                    const nextKey = dt ? dayKeyOf(dt.getTime(), primaryTz) : "";
                    setDayFilter((prev) => (prev === nextKey ? "" : nextKey));
                    setCalOpen(false);
                  }}
                />
              </PopoverContent>
            </Popover>
            {dayFilter ? (
              <button type="button" className="pc-date-clear" aria-label={t("Clear date filter")} onClick={() => setDayFilter("")}>
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {availableTags.length > 0 ? (
            <div className="pc-tag-chips">
              <button
                type="button"
                className={`pc-tag-chip${tagFilter === "" ? " on" : ""}`}
                aria-pressed={tagFilter === ""}
                onClick={() => setTagFilter("")}
              >
                {t("All tags")}
              </button>
              {availableTags.map((tg) => {
                const active = tagFilter.toLowerCase() === tg.toLowerCase();
                return (
                  <button
                    key={tg}
                    type="button"
                    className={`pc-tag-chip${active ? " on" : ""}`}
                    aria-pressed={active}
                    onClick={() => setTagFilter(active ? "" : tg)}
                  >
                    #{tg}
                  </button>
                );
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {filteredTakes.length === 0 ? (
        <p className="pc-muted">{t("No event recordings match this filter")}</p>
      ) : (
        <ul className="pc-pick">
          {filteredTakes.map((take) => (
            <li key={take.key}>
              <span className="pc-grow">
                <strong>{take.title || t("Untitled recording")}</strong>
                <span className="pc-muted pc-small">
                  {[
                    take.eventTitle ? `◈ ${take.eventTitle}` : "",
                    fmt.dateTime(take.start),
                    stamp(take.durationMs),
                    ...(take.tags ?? []).slice(0, 2).map((tg) => `#${tg}`),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <Button
                onClick={() => {
                  onPicked();
                  importTapeTake(draft.id, take.key).catch((err) => toast(said(err), true));
                }}
              >
                {t("Add")}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}

function FilesSheet(
  props: SheetProps & {
    files: readonly File[];
    onDone: () => void;
    add: (draftId: string, files: readonly File[], as: AddAs) => Promise<void>;
  },
): ReactNode {
  const { files, onDone, add, t, draft, toast } = props;
  const many = files.length > 1;
  const hasVideo = files.some((f) => isVideoFile(f));
  const sizes = files.map((f) => f.size);
  const alike = many && Math.min(...sizes) / Math.max(1, Math.max(...sizes)) > 0.95;
  const [as, setAs] = useState<AddAs>(alike ? "session" : "pieces");
  const options: [AddAs, string, string][] = many
    ? [
        ["session", t("{n} tracks from one recording", { n: files.length }), t("Aligned automatically and edited together.")],
        ["pieces", t("{n} parts recorded one after another", { n: files.length }), t("Placed on the timeline one after another.")],
        ["music", t("Music"), t("Kept in Sounds. Place it on the timeline when you need it.")],
      ]
    : [
        ["pieces", t("Voice"), t("Placed at the end of the timeline.")],
        ["music", t("Music"), t("Kept in Sounds. Place it on the timeline when you need it.")],
      ];
  return (
    <Sheet
      open
      onOpenChange={(o) => (o ? null : onDone())}
      title={many ? t("How do these {n} files go together?", { n: files.length }) : t("Add This File")}
      closeLabel={t("Close")}
      actions={
        <div className="pc-actions">
          <Button onClick={onDone}>{t("Cancel")}</Button>
          <Button
            variant="primary"
            onClick={() => {
              onDone();
              add(draft.id, files, as).catch((err) => toast(said(err), true));
            }}
          >
            {t("Add")}
          </Button>
        </div>
      }
    >
      <ul className="pc-files">
        {files.map((f) => (
          <li key={`${f.name}-${f.size}`}>
            <span className="pc-ellipsis">{f.name}</span>
            <span className="pc-muted pc-small">
              {isVideoFile(f) ? `${t("Video · Extract audio")} · ` : ""}
              {`${Math.max(1, Math.round(f.size / 1024 / 1024))} MB`}
            </span>
          </li>
        ))}
      </ul>
      {hasVideo ? (
        <p className="pc-muted pc-small pc-video-note">
          {t("Audio will be extracted automatically as a lightweight track. The original video isn’t kept on this device.")}
        </p>
      ) : null}
      <div className="pc-choices" role="radiogroup" aria-label={t("How to Add")}>
        {options.map(([v, title, note]) => (
          // biome-ignore lint/a11y/useSemanticElements: a card that is a choice
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={as === v}
            className={`pc-choice${as === v ? " on" : ""}`}
            onClick={() => setAs(v)}
          >
            <i aria-hidden="true" />
            <span>
              <strong>{title}</strong>
              <span className="pc-muted pc-small">{note}</span>
            </span>
          </button>
        ))}
      </div>
    </Sheet>
  );
}

function RecordSheet(props: SheetProps & { onDone: () => void }): ReactNode {
  const { t, draft, onDone, useRecorder, useInputs, refreshInputs, startRecording, markRecording, stopRecording, toast } = props;
  const rec = useRecorder((r) => r);
  const inputs = useInputs((i) => i);
  const [device, setDevice] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void refreshInputs();
  }, [refreshInputs]);
  const meter = Math.max(2, Math.min(100, Math.round(((rec.levelDb + 60) / 60) * 100)));
  const stop = async (): Promise<void> => {
    setBusy(true);
    try {
      await stopRecording(draft.id);
      onDone();
    } catch (err) {
      toast(said(err), true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Sheet
      open
      onOpenChange={(o) => (o || rec.active ? null : onDone())}
      title={rec.active ? t("Recording…") : t("Record")}
      closeLabel={t("Close")}
      closable={!rec.active}
      dismissOutside={!rec.active}
      actions={
        <div className="pc-actions">
          {rec.active ? (
            <>
              <Button onClick={markRecording}>{t("Mark")}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void stop()}>
                {t("Stop")}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onDone}>{t("Cancel")}</Button>
              <Button variant="primary" onClick={() => startRecording(device || undefined).catch((err) => toast(said(err), true))}>
                {t("Start Recording")}
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className="pc-rec">
        <div className="pc-clock pc-mono">{stamp(rec.elapsedMs)}</div>
        <label className="pc-field">
          <span>{t("Input")}</span>
          <select className="pc-input" value={device} disabled={rec.active} onChange={(e) => setDevice(e.target.value)}>
            <option value="">{t("Default microphone")}</option>
            {inputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || t("Microphone")}
              </option>
            ))}
          </select>
        </label>
        <div className="pc-meter-row">
          <span className="pc-muted">{t("Level")}</span>
          <span className="pc-meter" role="img" aria-label={t("Current level {db} dB", { db: rec.levelDb })}>
            <span style={{ width: `${meter}%` }} />
          </span>
        </div>
        <p className="pc-muted pc-small">
          {rec.active
            ? t("{n} marks. Keep this page open while recording.", { n: rec.marks.length })
            : t("The recording is added as a new sound at the end of the timeline.")}
        </p>
      </div>
    </Sheet>
  );
}

function RenameSheet(props: PodcastProps & { asset: Asset; onDone: (name?: string) => void }): ReactNode {
  const { asset, onDone, t } = props;
  const [name, setName] = useState(asset.speaker);
  return (
    <Sheet
      open
      onOpenChange={(o) => (o ? null : onDone())}
      title={t("Who speaks on this track")}
      closeLabel={t("Close")}
      actions={
        <div className="pc-actions">
          <Button onClick={() => onDone()}>{t("Cancel")}</Button>
          <Button variant="primary" onClick={() => onDone(name)}>
            {t("Save")}
          </Button>
        </div>
      }
    >
      <label className="pc-field">
        <span>{t("Speaker")}</span>
        <input className="pc-input" value={name} onChange={(e) => setName(e.target.value)} placeholder={asset.name} />
      </label>
    </Sheet>
  );
}

export function ExportSheet(props: PodcastProps & { draft: EpisodeDraft; open: boolean; onOpenChange: (o: boolean) => void }): ReactNode {
  const { draft, open, onOpenChange, t, setFields, exportEpisode, saveExport, copyNotes, useWork, toast } = props;
  const work = useWork((w) => w);
  const busy = work.kind === "export";
  const set = (patch: Partial<ExportSettings>): void => {
    setFields(draft.id, { export: { ...draft.export, ...patch } }).catch((err) => toast(said(err), true));
  };
  const last = draft.lastExport;
  const stale = last ? last.from < draft.editedAt : false;
  const format = draft.export.format;
  const length = episodeLength(draft.clips);
  const channels = draft.export.stereo ? 2 : 1;
  const estimate = format === "wav" ? (length / 1000) * RATE * 2 * channels : ((length / 1000) * bitrateOf(draft.export.stereo)) / 8;
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (busy && !o ? null : onOpenChange(o))}
      title={t("Export")}
      closeLabel={t("Close")}
      className="pc-export"
    >
      <div className="pc-export-cols">
        <div>
          <div className="pc-set">
            <span>{t("Format")}</span>
            <Seg
              label={t("Format")}
              value={format}
              options={[
                ["mp3", "MP3"],
                ["m4a", "M4A"],
                ["wav", "WAV"],
              ]}
              onChange={(v) => set({ format: v })}
            />
          </div>
          <div className="pc-set">
            <span>{format === "wav" ? t("Channels") : t("Channels and bitrate")}</span>
            <Seg
              label={format === "wav" ? t("Channels") : t("Channels and bitrate")}
              value={draft.export.stereo ? 1 : 0}
              options={[
                [0, format === "wav" ? t("Mono") : t("Mono {k} kbps", { k: bitrateOf(false) / 1000 })],
                [1, format === "wav" ? t("Stereo") : t("Stereo {k} kbps", { k: bitrateOf(true) / 1000 })],
              ]}
              onChange={(v) => set({ stereo: v === 1 })}
            />
          </div>
          <div className="pc-set pc-set-col">
            <div className="pc-set">
              <span>{t("Loudness")}</span>
              <Seg
                label={t("Loudness")}
                value={draft.export.lufs}
                options={[
                  [-16, t("-16 Podcast")],
                  [-14, "-14"],
                  [-23, t("-23 Broadcast")],
                ]}
                onChange={(v) => set({ lufs: v })}
              />
            </div>
            <span className="pc-muted pc-small">
              {t(
                "Apple Podcasts and Xiaoyuzhou recommend -16 LUFS. Export brings the whole episode to this loudness, with peaks no higher than -1 dBTP.",
              )}
            </span>
          </div>
          <div className="pc-set pc-set-col">
            <div className="pc-set">
              <span>{t("Add chapters to the file")}</span>
              <Switch
                checked={draft.export.chapters && format !== "m4a"}
                disabled={format === "m4a"}
                onCheckedChange={(v) => set({ chapters: v })}
                aria-label={t("Add chapters to the file")}
              />
            </div>
            {format === "m4a" ? <span className="pc-muted pc-small">{t("Chapters aren’t written to M4A files yet.")}</span> : null}
          </div>
          <div className="pc-set">
            <span>{t("Add the title and cover to the file")}</span>
            <Switch
              checked={draft.export.tags}
              onCheckedChange={(v) => set({ tags: v })}
              aria-label={t("Add the title and cover to the file")}
            />
          </div>
          <div className="pc-actions pc-start">
            <Button variant="primary" disabled={busy} onClick={() => exportEpisode(draft).catch((err) => toast(said(err), true))}>
              {busy ? t("Exporting… {p}%", { p: Math.round(work.share * 100) }) : t("Start Export")}
            </Button>
            <span className="pc-muted pc-small">
              {t("Length {d}, about {mb} MB.", { d: stamp(length), mb: (estimate / 1024 / 1024).toFixed(1) })}
            </span>
          </div>
          <p className="pc-muted pc-small">{t("Export happens on this device. Nothing is sent over the network.")}</p>
        </div>
        <div>
          <h3 className="pc-group">{t("Last export")}</h3>
          {last ? (
            <div className="pc-result">
              <div className="pc-result-head">
                <i className="pc-ok-dot" aria-hidden="true" />
                <strong>{t("Export finished")}</strong>
                <span className="pc-muted pc-small">{fmt.dateTime(last.at)}</span>
              </div>
              <dl>
                <dt>{t("Length and size")}</dt>
                <dd>{`${stamp(last.durationMs)} · ${(last.size / 1024 / 1024).toFixed(1)} MB`}</dd>
                <dt>{t("Measured loudness")}</dt>
                <dd className="pc-mono">{`${(last.lufsTenths / 10).toFixed(1)} LUFS`}</dd>
                <dt>{t("Highest peak")}</dt>
                <dd className="pc-mono">{`${(last.peakTenths / 10).toFixed(1)} dBTP`}</dd>
                <dt>{t("Chapters")}</dt>
                <dd>{last.chapters > 0 ? t("{n}, added to the file", { n: last.chapters }) : t("None")}</dd>
              </dl>
              {stale ? <p className="pc-warn">{t("The edit changed after this export. Export again to get the latest version.")}</p> : null}
              <div className="pc-actions">
                <Button onClick={() => saveExport(draft).catch((err) => toast(said(err), true))}>{t("Save to This Device")}</Button>
                <Button
                  onClick={() =>
                    void copyNotes(draft, t("Untitled chapter")).then((ok) =>
                      toast(ok ? t("Description and chapters copied") : t("Couldn’t copy."), !ok),
                    )
                  }
                >
                  {t("Copy Description and Chapters")}
                </Button>
              </div>
            </div>
          ) : (
            <p className="pc-muted">{t("Not exported yet.")}</p>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export function ShowSheet(props: PodcastProps & { snap: PodcastSnapshot; open: boolean; onOpenChange: (o: boolean) => void }): ReactNode {
  const { snap, open, onOpenChange, t, saveShow, uploadImage, pickArchiveCover, setKit, toast, useCity, useFile, useStore, actions } =
    props;
  const closed = useCity((c) => c.closed !== undefined);
  const show = snap.show;
  const [form, setForm] = useState({ title: "", about: "", author: "", email: "", category: "Technology", appleVerify: "" });
  const [cover, setCover] = useState(show?.cover);
  const [coverPickerOpen, setCoverPickerOpen] = useState(false);
  const coverRef = useRef<HTMLInputElement | null>(null);
  const kitRef = useRef<HTMLInputElement | null>(null);
  const kitSlot = useStore((s) => s.kitSlot);
  useEffect(() => {
    if (!open) return;
    setForm({
      title: show?.title ?? "",
      about: show?.about && show.about !== show.title ? show.about : "",
      author: show?.author ?? "",
      email: show?.email ?? "",
      category: show?.category ?? "Technology",
      appleVerify: show?.appleVerify ?? "",
    });
    setCover(show?.cover);
  }, [open, show]);
  const field = (k: keyof typeof form, label: string, type = "text"): ReactNode => (
    <label className="pc-field">
      <span>{label}</span>
      <input className="pc-input" type={type} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
    </label>
  );
  const save = async (): Promise<void> => {
    try {
      await saveShow({
        ...form,
        lang: show?.lang ?? "zh-CN",
        explicit: show?.explicit ?? false,
        feedUrl: show?.feedUrl ?? "",
        ...(cover ? { cover } : {}),
      });
      onOpenChange(false);
      toast(t("Show details saved"));
    } catch (err) {
      toast(said(err), true);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("Show Details")}
      closeLabel={t("Close")}
      actions={
        closed ? undefined : (
          <div className="pc-actions">
            <Button onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
            <Button variant="primary" onClick={() => void save()}>
              {t("Save")}
            </Button>
          </div>
        )
      }
    >
      <div className="pc-form">
        {closed ? (
          <ShowFacts show={show} t={t} />
        ) : (
          <>
            <div className="pc-set">
              <span>{cover ? t("Show cover chosen") : t("Show cover")}</span>
              <span className="pc-actions">
                <Button onClick={() => coverRef.current?.click()}>{cover ? t("Change Image") : t("Choose Image")}</Button>
                {pickArchiveCover ? <Button onClick={() => setCoverPickerOpen(true)}>{t("Choose from Archive")}</Button> : null}
              </span>
              <input
                ref={coverRef}
                type="file"
                accept="image/jpeg,image/png"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) uploadImage(f).then(setCover, (err) => toast(said(err), true));
                }}
              />
            </div>
            {field("title", t("Show title"))}
            {field("author", t("Host"))}
            <label className="pc-field">
              <span>{t("Show description")}</span>
              <textarea
                className="pc-input pc-area"
                rows={3}
                value={form.about}
                onChange={(e) => setForm({ ...form, about: e.target.value })}
              />
            </label>
            <label className="pc-field">
              <span>{t("Category")}</span>
              <select className="pc-input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {APPLE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            {field("email", t("Contact email"), "email")}
            {field("appleVerify", t("Apple Podcasts verification code"))}
          </>
        )}
        <h3 className="pc-group">{t("Music for every episode")}</h3>
        {(["intro", "outro"] as const).map((slot) => {
          const item = snap.soundKit[slot];
          return (
            <div key={slot} className="pc-set">
              <span>
                {slot === "intro" ? t("Intro music") : t("Outro music")}
                {item ? <span className="pc-muted pc-small">{` · ${item.label} · ${stamp(item.durationMs)}`}</span> : null}
              </span>
              <span className="pc-actions">
                <Button
                  onClick={() => {
                    actions.setKitSlot(slot);
                    kitRef.current?.click();
                  }}
                >
                  {item ? t("Change Audio") : t("Choose Audio")}
                </Button>
                {item ? (
                  <button
                    type="button"
                    className="pc-text"
                    onClick={() => setKit(slot, null, snap.soundKit).catch((err) => toast(said(err), true))}
                  >
                    {t("Remove")}
                  </button>
                ) : null}
              </span>
            </div>
          );
        })}
        <input
          ref={kitRef}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) setKit(kitSlot, f, snap.soundKit).catch((err) => toast(said(err), true));
          }}
        />
      </div>
      {coverPickerOpen && pickArchiveCover ? (
        <Sheet open onOpenChange={setCoverPickerOpen} title={t("Choose Cover from Archive")} closeLabel={t("Close")}>
          <MaterialPicker
            archiveItems={snap.archiveMaterials ?? []}
            privateItems={snap.privateMaterials ?? []}
            channels={snap.channels ?? []}
            allowedKinds={["image"]}
            useFile={useFile}
            renderItemActions={(item) =>
              item.cid ? (
                <Button
                  variant="primary"
                  onClick={() => {
                    if (!item.cid) return;
                    pickArchiveCover(item.cid, item.mime ?? "image/jpeg").then(
                      (picked) => {
                        setCover(picked);
                        setCoverPickerOpen(false);
                      },
                      (err) => toast(said(err), true),
                    );
                  }}
                >
                  {t("Set as Cover")}
                </Button>
              ) : null
            }
            labels={podcastPickerLabels(t)}
          />
        </Sheet>
      ) : null}
    </Sheet>
  );
}

function ShowFacts({ show, t }: { readonly show: PodcastSnapshot["show"]; readonly t: PodcastProps["t"] }): ReactNode {
  const facts: readonly (readonly [string, string])[] = [
    [t("Show title"), show?.title ?? ""],
    [t("Host"), show?.author ?? ""],
    [t("Show description"), show?.about && show.about !== show.title ? show.about : ""],
    [t("Category"), show?.category ?? ""],
    [t("Contact email"), show?.email ?? ""],
    [t("Apple Podcasts verification code"), show?.appleVerify ?? ""],
  ];
  return (
    <>
      <p className="pc-muted">{t("This city has closed. You can no longer change the show details.")}</p>
      {facts.map(([label, value]) =>
        value ? (
          <div key={label} className="pc-field">
            <span>{label}</span>
            <span dir="auto">{value}</span>
          </div>
        ) : null,
      )}
    </>
  );
}

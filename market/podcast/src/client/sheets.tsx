/* The editor's and the home's sheets: adding sound (files, recording, 录音's recordings), naming a voice, removing
   a sound in use, exporting, and the show's details. Opened and closed by the page's state. */

import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { episodeLength } from "../edit.ts";
import type { AddAs, Asset, EpisodeDraft, ExportSettings, PodcastSnapshot } from "../model.ts";
import { APPLE_CATEGORIES } from "../model.ts";
import { bitrateOf } from "./audio.ts";
import { type PodcastProps, stamp } from "./face.ts";
import { RATE } from "./render.ts";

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
        accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg,.opus,.webm"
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
      <Sheet open={ask?.kind === "tape"} onOpenChange={close} title={t("从现场录音添加")} closeLabel={t("关闭")}>
        <ul className="pc-pick">
          {snap.tapeTakes.map((take) => (
            <li key={take.key}>
              <span className="pc-grow">
                <strong>{take.title || t("未命名录音")}</strong>
                <span className="pc-muted pc-small">{`${fmt.dateTime(take.start)} · ${stamp(take.durationMs)}`}</span>
              </span>
              <Button
                onClick={() => {
                  onAsk(null);
                  importTapeTake(draft.id, take.key).catch((err) => toast(said(err), true));
                }}
              >
                {t("添加")}
              </Button>
            </li>
          ))}
        </ul>
      </Sheet>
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
        title={t("删除这段素材？")}
        description={t("它用在时间线上，删除后，成片里它的声音也会去掉。")}
        cancelLabel={t("取消")}
        actionLabel={t("删除")}
        danger
        onAction={() => {
          if (ask?.kind === "remove") edit(draft.id, { op: "removeAsset", asset: ask.asset.id }).catch((err) => toast(said(err), true));
          onAsk(null);
        }}
      />
    </>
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
  const sizes = files.map((f) => f.size);
  const alike = many && Math.min(...sizes) / Math.max(1, Math.max(...sizes)) > 0.95;
  const [as, setAs] = useState<AddAs>(alike ? "session" : "pieces");
  const options: [AddAs, string, string][] = many
    ? [
        ["session", t("同一场录音的 {n} 条音轨", { n: files.length }), t("自动对齐，剪的时候一起剪。")],
        ["pieces", t("先后录的 {n} 段", { n: files.length }), t("一段接一段放在时间线上。")],
        ["music", t("配乐"), t("放进素材，需要时放到时间线上。")],
      ]
    : [
        ["pieces", t("人声"), t("放在时间线的最后。")],
        ["music", t("配乐"), t("放进素材，需要时放到时间线上。")],
      ];
  return (
    <Sheet
      open
      onOpenChange={(o) => (o ? null : onDone())}
      title={many ? t("这 {n} 个文件是什么关系", { n: files.length }) : t("添加这个文件")}
      closeLabel={t("关闭")}
      actions={
        <div className="pc-actions">
          <Button onClick={onDone}>{t("取消")}</Button>
          <Button
            variant="primary"
            onClick={() => {
              onDone();
              add(draft.id, files, as).catch((err) => toast(said(err), true));
            }}
          >
            {t("添加")}
          </Button>
        </div>
      }
    >
      <ul className="pc-files">
        {files.map((f) => (
          <li key={`${f.name}-${f.size}`}>
            <span className="pc-ellipsis">{f.name}</span>
            <span className="pc-muted pc-small">{`${Math.max(1, Math.round(f.size / 1024 / 1024))} MB`}</span>
          </li>
        ))}
      </ul>
      <div className="pc-choices" role="radiogroup" aria-label={t("怎么添加")}>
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
      title={rec.active ? t("正在录音") : t("录音")}
      closeLabel={t("关闭")}
      closable={!rec.active}
      dismissOutside={!rec.active}
      actions={
        <div className="pc-actions">
          {rec.active ? (
            <>
              <Button onClick={markRecording}>{t("标记")}</Button>
              <Button variant="danger" disabled={busy} onClick={() => void stop()}>
                {t("停止")}
              </Button>
            </>
          ) : (
            <>
              <Button onClick={onDone}>{t("取消")}</Button>
              <Button variant="primary" onClick={() => startRecording(device || undefined).catch((err) => toast(said(err), true))}>
                {t("开始录音")}
              </Button>
            </>
          )}
        </div>
      }
    >
      <div className="pc-rec">
        <div className="pc-clock pc-mono">{stamp(rec.elapsedMs)}</div>
        <label className="pc-field">
          <span>{t("输入")}</span>
          <select className="pc-input" value={device} disabled={rec.active} onChange={(e) => setDevice(e.target.value)}>
            <option value="">{t("默认麦克风")}</option>
            {inputs.map((d) => (
              <option key={d.deviceId} value={d.deviceId}>
                {d.label || t("麦克风")}
              </option>
            ))}
          </select>
        </label>
        <div className="pc-meter-row">
          <span className="pc-muted">{t("音量")}</span>
          <span className="pc-meter" role="img" aria-label={t("当前音量 {db} dB", { db: rec.levelDb })}>
            <span style={{ width: `${meter}%` }} />
          </span>
        </div>
        <p className="pc-muted pc-small">
          {rec.active
            ? t("已标记 {n} 处。录音时请保持这一页打开。", { n: rec.marks.length })
            : t("录音会作为一段新的声音放在时间线的最后。")}
        </p>
      </div>
    </Sheet>
  );
}

export function RenameSheet(props: PodcastProps & { asset: Asset; onDone: (name?: string) => void }): ReactNode {
  const { asset, onDone, t } = props;
  const [name, setName] = useState(asset.speaker);
  return (
    <Sheet
      open
      onOpenChange={(o) => (o ? null : onDone())}
      title={t("这条音轨是谁在说话")}
      closeLabel={t("关闭")}
      actions={
        <div className="pc-actions">
          <Button onClick={() => onDone()}>{t("取消")}</Button>
          <Button variant="primary" onClick={() => onDone(name)}>
            {t("保存")}
          </Button>
        </div>
      }
    >
      <label className="pc-field">
        <span>{t("说话人")}</span>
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
  // What the file will weigh: the bitrate over the length, or 16-bit samples at the rate the episode is mixed at.
  const estimate = format === "wav" ? (length / 1000) * RATE * 2 * channels : ((length / 1000) * bitrateOf(draft.export.stereo)) / 8;
  return (
    <Sheet
      open={open}
      onOpenChange={(o) => (busy && !o ? null : onOpenChange(o))}
      title={t("导出")}
      closeLabel={t("关闭")}
      className="pc-export"
    >
      <div className="pc-export-cols">
        <div>
          <div className="pc-set">
            <span>{t("格式")}</span>
            <Seg
              label={t("格式")}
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
            <span>{format === "wav" ? t("声道") : t("声道与码率")}</span>
            <Seg
              label={format === "wav" ? t("声道") : t("声道与码率")}
              value={draft.export.stereo ? 1 : 0}
              options={[
                [0, format === "wav" ? t("单声道") : t("单声道 {k} kbps", { k: bitrateOf(false) / 1000 })],
                [1, format === "wav" ? t("立体声") : t("立体声 {k} kbps", { k: bitrateOf(true) / 1000 })],
              ]}
              onChange={(v) => set({ stereo: v === 1 })}
            />
          </div>
          <div className="pc-set pc-set-col">
            <div className="pc-set">
              <span>{t("响度")}</span>
              <Seg
                label={t("响度")}
                value={draft.export.lufs}
                options={[
                  [-16, t("-16 播客")],
                  [-14, "-14"],
                  [-23, t("-23 广播")],
                ]}
                onChange={(v) => set({ lufs: v })}
              />
            </div>
            <span className="pc-muted pc-small">
              {t("Apple 播客和小宇宙建议 -16 LUFS。导出时整期统一到这个响度，峰值不超过 -1 dBTP。")}
            </span>
          </div>
          <div className="pc-set pc-set-col">
            <div className="pc-set">
              <span>{t("章节写进文件")}</span>
              <Switch
                checked={draft.export.chapters && format !== "m4a"}
                disabled={format === "m4a"}
                onCheckedChange={(v) => set({ chapters: v })}
                aria-label={t("章节写进文件")}
              />
            </div>
            {format === "m4a" ? <span className="pc-muted pc-small">{t("M4A 文件里暂不写章节。")}</span> : null}
          </div>
          <div className="pc-set">
            <span>{t("标题和封面写进文件")}</span>
            <Switch checked={draft.export.tags} onCheckedChange={(v) => set({ tags: v })} aria-label={t("标题和封面写进文件")} />
          </div>
          <div className="pc-actions pc-start">
            <Button variant="primary" disabled={busy} onClick={() => exportEpisode(draft).catch((err) => toast(said(err), true))}>
              {busy ? t("正在导出… {p}%", { p: Math.round(work.share * 100) }) : t("开始导出")}
            </Button>
            <span className="pc-muted pc-small">
              {t("时长 {d}，预计 {mb} MB。", { d: stamp(length), mb: (estimate / 1024 / 1024).toFixed(1) })}
            </span>
          </div>
          <p className="pc-muted pc-small">{t("导出在这台设备上完成，不经过网络。")}</p>
        </div>
        <div>
          <h3 className="pc-group">{t("最近一次导出")}</h3>
          {last ? (
            <div className="pc-result">
              <div className="pc-result-head">
                <i className="pc-ok-dot" aria-hidden="true" />
                <strong>{t("导出完成")}</strong>
                <span className="pc-muted pc-small">{fmt.dateTime(last.at)}</span>
              </div>
              <dl>
                <dt>{t("时长和大小")}</dt>
                <dd>{`${stamp(last.durationMs)} · ${(last.size / 1024 / 1024).toFixed(1)} MB`}</dd>
                <dt>{t("实测响度")}</dt>
                <dd className="pc-mono">{`${(last.lufsTenths / 10).toFixed(1)} LUFS`}</dd>
                <dt>{t("最高峰值")}</dt>
                <dd className="pc-mono">{`${(last.peakTenths / 10).toFixed(1)} dBTP`}</dd>
                <dt>{t("章节")}</dt>
                <dd>{last.chapters > 0 ? t("{n} 个，已写进文件", { n: last.chapters }) : t("没有")}</dd>
              </dl>
              {stale ? <p className="pc-warn">{t("导出之后又改过剪辑。重新导出，文件才是最新的。")}</p> : null}
              <div className="pc-actions">
                <Button onClick={() => saveExport(draft).catch((err) => toast(said(err), true))}>{t("保存到这台设备")}</Button>
                <Button
                  onClick={() =>
                    void copyNotes(draft, t("未命名章节")).then((ok) => toast(ok ? t("已复制简介和章节") : t("复制失败"), !ok))
                  }
                >
                  {t("复制简介和章节")}
                </Button>
              </div>
            </div>
          ) : (
            <p className="pc-muted">{t("还没有导出过。")}</p>
          )}
        </div>
      </div>
    </Sheet>
  );
}

export function ShowSheet(props: PodcastProps & { snap: PodcastSnapshot; open: boolean; onOpenChange: (o: boolean) => void }): ReactNode {
  const { snap, open, onOpenChange, t, saveShow, uploadImage, setKit, toast, useCity, useStore, actions } = props;
  // A closed city (zumind 0184) can be viewed and not changed: the show's details are a record to the city, so they are
  // shown, not edited. The music for every episode is kept on this device and stays.
  const closed = useCity((c) => c.closed !== undefined);
  const show = snap.show;
  const [form, setForm] = useState({ title: "", about: "", author: "", email: "", category: "Technology", appleVerify: "" });
  const [cover, setCover] = useState(show?.cover);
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
      toast(t("已保存节目资料"));
    } catch (err) {
      toast(said(err), true);
    }
  };
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("节目资料")}
      closeLabel={t("关闭")}
      actions={
        closed ? undefined : (
          <div className="pc-actions">
            <Button onClick={() => onOpenChange(false)}>{t("取消")}</Button>
            <Button variant="primary" onClick={() => void save()}>
              {t("保存")}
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
              <span>{cover ? t("节目封面已选好") : t("节目封面")}</span>
              <Button onClick={() => coverRef.current?.click()}>{cover ? t("换一张") : t("选择图片")}</Button>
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
            {field("title", t("节目名称"))}
            {field("author", t("主播"))}
            <label className="pc-field">
              <span>{t("节目简介")}</span>
              <textarea
                className="pc-input pc-area"
                rows={3}
                value={form.about}
                onChange={(e) => setForm({ ...form, about: e.target.value })}
              />
            </label>
            <label className="pc-field">
              <span>{t("分类")}</span>
              <select className="pc-input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {APPLE_CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </label>
            {field("email", t("联系邮箱"), "email")}
            {field("appleVerify", t("Apple 播客认领码"))}
          </>
        )}
        <h3 className="pc-group">{t("每一期都能用的音乐")}</h3>
        {(["intro", "outro"] as const).map((slot) => {
          const item = snap.soundKit[slot];
          return (
            <div key={slot} className="pc-set">
              <span>
                {slot === "intro" ? t("片头音乐") : t("片尾音乐")}
                {item ? <span className="pc-muted pc-small">{` · ${item.label} · ${stamp(item.durationMs)}`}</span> : null}
              </span>
              <span className="pc-actions">
                <Button
                  onClick={() => {
                    actions.setKitSlot(slot);
                    kitRef.current?.click();
                  }}
                >
                  {item ? t("换一段") : t("选择音频")}
                </Button>
                {item ? (
                  <button
                    type="button"
                    className="pc-text"
                    onClick={() => setKit(slot, null, snap.soundKit).catch((err) => toast(said(err), true))}
                  >
                    {t("移除")}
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
    </Sheet>
  );
}

/** The show's details as they stand, for a city that has closed. */
function ShowFacts({ show, t }: { readonly show: PodcastSnapshot["show"]; readonly t: PodcastProps["t"] }): ReactNode {
  const facts: readonly (readonly [string, string])[] = [
    [t("节目名称"), show?.title ?? ""],
    [t("主播"), show?.author ?? ""],
    [t("节目简介"), show?.about && show.about !== show.title ? show.about : ""],
    [t("分类"), show?.category ?? ""],
    [t("联系邮箱"), show?.email ?? ""],
    [t("Apple 播客认领码"), show?.appleVerify ?? ""],
  ];
  return (
    <>
      <p className="pc-muted">{t("这座城已关闭，不能再修改节目资料。")}</p>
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

import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { FileText, Film, ImageIcon, Link as LinkIcon, Paperclip, Type, X } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { ArcDest } from "../model.ts";
import type { DeckBuildInput, T } from "./face.ts";
import {
  addable,
  addFiles,
  addPaste,
  type Card,
  type GroupKey,
  groups,
  type IntakeItem,
  refit,
  remove,
  retitle,
  siteOf,
  tally,
  type Verdict,
  verdict,
  withCard,
} from "./lib/intake.ts";
import { clock } from "./lib/tape.ts";
import { type Person, type Sharer, SharerPick } from "./sharer.tsx";

type Dest = ArcDest;
interface DeckTakeOption {
  readonly id: string;
  readonly title: string;
  readonly dur: number;
  readonly event?: string;
}
export type AddApi = {
  readonly dests: (keep: string) => readonly Dest[];
  readonly have: (chanId: string) => readonly string[];
  readonly card: (url: string) => Promise<Card | null>;
  readonly addItem: (chanId: string, item: IntakeItem, priv: boolean, sharer: Sharer | null) => Promise<unknown>;
  readonly addDeck?: (chanId: string, input: DeckBuildInput, priv: boolean, sharer: Sharer | null) => Promise<string>;
  readonly takes?: (chanId: string) => readonly DeckTakeOption[];
  readonly me: string;
  readonly people: (chanId: string) => readonly Person[];
  readonly sharerName: (s: Sharer | null) => string;
  readonly preview: (f: File) => string;
  readonly unpreview: (url: string) => void;
};
export type Tray = {
  readonly items: IntakeItem[];
  readonly priv: boolean;
  readonly dest: string;
  readonly update: (fn: (items: IntakeItem[]) => IntakeItem[]) => void;
};
type AddSheetProps = {
  readonly api: AddApi;
  readonly dest?: string;
  readonly locked?: boolean;
  readonly onClose: () => void;
  readonly onAdded?: (added: number) => void;
  readonly onSee: (dest: string) => void;
  readonly initial?: IntakeItem[];
  readonly footer?: (tray: Tray) => ReactNode;
  readonly t: T;
};
type Fail = { item: IntakeItem; err: string };
type Run = { done: number; total: number; added: number; failed: Fail[]; busy: boolean };

const CARDS_AT_ONCE = 3;
const ACCEPT =
  "image/*,video/mp4,video/webm,video/quicktime,.mp4,.m4v,.mov,.webm,.pdf,.pptx,.ppt,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation";
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const whyNot = (v: Verdict, d: Dest | null, t: T): string =>
  v === "dest"
    ? d?.kind === "event"
      ? t("此活动不可添加文件")
      : t("此专题不可添加文件")
    : v === "ppt"
      ? t("请先另存为 PPTX 或 PDF")
      : v === "format"
        ? t("仅支持图片、视频、PDF 和 PPTX")
        : v === "size"
          ? t("文件过大，上限为 50 MB")
          : "";
const groupName = (k: GroupKey, t: T): string =>
  ({
    ask: t("需要处理", { $ctx: "Add items: group title in the tray" }),
    image: t("图片", { $ctx: "Add items: group title in the tray" }),
    video: t("视频", { $ctx: "Add items: group title in the tray" }),
    file: t("文件", { $ctx: "Add items: group title in the tray" }),
    link: t("链接", { $ctx: "Add items: group title in the tray" }),
    text: t("文字", { $ctx: "Add items: group title in the tray" }),
    dup: t("档案馆已有", { $ctx: "Add items: group title in the tray" }),
  })[k];
const dayOf = (at: number, tz?: string): string => {
  try {
    return fmt.dateTime(at, { month: "short", day: "numeric", ...(tz ? { timeZone: tz } : {}) });
  } catch {
    return fmt.dateTime(at, { month: "short", day: "numeric" });
  }
};
const fileLine = (f?: File): string => {
  if (!f) return "";
  const ext = (f.name.match(/\.([^.]+)$/)?.[1] || "").toUpperCase();
  const size =
    f.size < 1048576
      ? `${fmt.number(Math.max(1, Math.round(f.size / 1024)))} KB`
      : `${fmt.number(f.size / 1048576, { maximumFractionDigits: 1 })} MB`;
  return [ext, size].filter(Boolean).join(" · ");
};

export function AddSheet({
  api,
  dest: preset = "",
  locked = false,
  onClose,
  onAdded,
  onSee,
  initial,
  footer,
  t,
}: AddSheetProps): ReactNode {
  const [dest, setDest] = useState(preset);
  const [warn, setWarn] = useState(false);
  const [raw, setRaw] = useState<IntakeItem[]>(() => initial ?? []);
  const [draft, setDraft] = useState("");
  const [priv, setPriv] = useState(false);
  const [sharer, setSharer] = useState<Sharer | null>(null);
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [quit, setQuit] = useState(false);
  const [mode, setMode] = useState<"items" | "deck">("items");
  const [deckDoc, setDeckDoc] = useState<File | null>(null);
  const [deckTake, setDeckTake] = useState("");
  const [deckAudio, setDeckAudio] = useState<File | null>(null);
  const [deckTitle, setDeckTitle] = useState("");
  const [deckBusy, setDeckBusy] = useState(false);
  const [deckErr, setDeckErr] = useState("");
  const [deckDone, setDeckDone] = useState(false);
  const deckDocPicker = useRef<HTMLInputElement>(null);
  const deckAudioPicker = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const newId = useCallback(() => `t${seq.current++}`, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const destBox = useRef<HTMLButtonElement>(null);

  const options = useMemo(() => api.dests(preset), [api, preset]);
  const people = useMemo(() => api.people(dest), [api, dest]);
  const takeOptions = useMemo(() => api.takes?.(dest) ?? [], [api, dest]);
  const target = options.find((o) => o.id === dest) || null;
  const ctx = { files: target ? target.files : null, have: dest ? api.have(dest) : [] };
  const ctxRef = useRef(ctx);
  ctxRef.current = ctx;
  const items = refit(raw, ctx);
  const update = useCallback((fn: (xs: IntakeItem[]) => IntakeItem[]) => setRaw((xs) => fn(refit(xs, ctxRef.current))), []);

  const asked = useRef(new Set<string>());
  const active = useRef(0);
  const alive = useRef(true);
  useEffect(() => {
    for (const i of raw) {
      if (active.current >= CARDS_AT_ONCE) break;
      if (i.kind !== "link" || !i.loading || !i.url || asked.current.has(i.id)) continue;
      asked.current.add(i.id);
      active.current++;
      const id = i.id;
      api
        .card(i.url)
        .catch(() => null)
        .then((card) => {
          active.current--;
          if (alive.current) update((xs) => withCard(xs, id, card));
        });
    }
  }, [raw, api, update]);
  const previews = useRef<string[]>([]);
  const unpreviewRef = useRef(api.unpreview);
  unpreviewRef.current = api.unpreview;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      for (const u of previews.current) unpreviewRef.current(u);
    };
  }, []);
  const preview = (f: File): string => {
    const u = api.preview(f);
    if (u) previews.current.push(u);
    return u;
  };

  const take = (text: string): void => {
    if (text.trim()) setRaw((xs) => addPaste(xs, text, newId));
  };
  const takeFiles = (files: FileList | File[] | null | undefined): void => {
    const list = Array.from(files || []);
    if (list.length) setRaw((xs) => addFiles(xs, list, newId, preview));
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    take(e.currentTarget.value);
    setDraft("");
  };
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>): void => {
    const files = e.clipboardData?.files;
    if (files?.length) {
      e.preventDefault();
      takeFiles(files);
      return;
    }
    const text = e.clipboardData?.getData("text") || "";
    if (!/https?:\/\//i.test(text)) return;
    e.preventDefault();
    take(text);
  };
  const drop = {
    onDragOver: (e: DragEvent) => {
      if (run) return;
      e.preventDefault();
      setOver(true);
    },
    onDragLeave: (e: DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
    },
    onDrop: (e: DragEvent) => {
      if (run) return;
      e.preventDefault();
      setOver(false);
      if (e.dataTransfer.files.length) takeFiles(e.dataTransfer.files);
      else take(e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text/plain"));
    },
  };

  const drop1 = (id: string): void => {
    const it = raw.find((x) => x.id === id);
    if (it?.src?.startsWith("blob:")) api.unpreview(it.src);
    setRaw((xs) => remove(xs, id));
  };
  const commit =
    (id: string) =>
    (title: string): void =>
      setRaw((xs) => retitle(xs, id, title));

  const start = async (list?: IntakeItem[]): Promise<void> => {
    let tray = items;
    if (!list && draft.trim()) {
      const next = addPaste(raw, draft, newId);
      setRaw(next);
      setDraft("");
      tray = refit(next, ctx);
    }
    if (!dest) {
      setWarn(true);
      destBox.current?.focus();
      destBox.current?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    const todo = list ?? addable(tray);
    if (!todo.length) return;
    const before = run?.added ?? 0;
    const failed: Fail[] = [];
    let added = 0;
    setRun({ done: 0, total: todo.length, added: before, failed, busy: true });
    for (let k = 0; k < todo.length; k++) {
      const item = todo[k] as IntakeItem;
      try {
        await api.addItem(dest, item, priv, sharer);
        added++;
      } catch (e) {
        failed.push({ item, err: errText(e) });
      }
      if (!alive.current) return;
      setRun({ done: k + 1, total: todo.length, added: before + added, failed: [...failed], busy: k + 1 < todo.length });
    }
    if (locked && !failed.length && added > 0) {
      onAdded?.(before + added);
    }
  };
  const again = (): void => {
    for (const u of previews.current) api.unpreview(u);
    previews.current = [];
    asked.current.clear();
    setRaw([]);
    setRun(null);
    setDeckDoc(null);
    setDeckAudio(null);
    setDeckTitle("");
    setDeckErr("");
    setDeckDone(false);
  };

  const buildDeck = async (): Promise<void> => {
    if (!api.addDeck || deckBusy) return;
    if (!dest) {
      setWarn(true);
      destBox.current?.focus();
      return;
    }
    if (!deckDoc) {
      setDeckErr(t("请先选择 PDF 或 PPTX 讲稿"));
      return;
    }
    if (!deckTake && !deckAudio) {
      setDeckErr(t("请选择已有录音或上传本地音频"));
      return;
    }
    setDeckErr("");
    setDeckBusy(true);
    try {
      await api.addDeck(
        dest,
        {
          title: deckTitle.trim() || deckDoc.name.replace(/\.[^.]+$/, ""),
          doc: deckDoc,
          ...(deckTake ? { take: deckTake } : {}),
          ...(!deckTake && deckAudio ? { audio: deckAudio } : {}),
        },
        priv,
        sharer,
      );
      if (!alive.current) return;
      setDeckDone(true);
      if (locked) onAdded?.(1);
    } catch (e) {
      if (alive.current) setDeckErr(errText(e));
    } finally {
      if (alive.current) setDeckBusy(false);
    }
  };

  const c = tally(items);
  const busy = items.some((i) => i.busy);
  const kinds = [
    c.image ? t("{n} 张图片", { n: c.image }) : "",
    c.video ? t("{n} 段视频", { n: c.video }) : "",
    c.file ? t("{n} 份文件", { n: c.file }) : "",
    c.link ? t("{n} 个链接", { n: c.link }) : "",
    c.text ? t("{n} 条文字", { n: c.text }) : "",
  ].filter(Boolean);
  const notes = [
    c.dup ? t("{n} 条档案馆已有", { n: c.dup }) : "",
    busy ? t("整理中") : "",
    !busy && c.ask ? t("{n} 条需要填写标题", { n: c.ask }) : "",
  ].filter(Boolean);
  const empty = !raw.length;
  const typed = draft.trim()
    ? refit(
        addPaste(raw, draft, () => ""),
        ctx,
      )
    : null;
  const count = typed ? addable(typed).length : c.add;
  const done = (!!run && !run.busy) || deckDone;

  const thumbOf = (it: IntakeItem, Fallback: typeof FileText): ReactNode =>
    it.src ? (
      it.kind === "video" ? (
        <video src={it.src} muted playsInline preload="metadata" tabIndex={-1} />
      ) : (
        <img src={it.src} alt="" />
      )
    ) : (
      <Fallback aria-hidden />
    );

  const row = (it: IntakeItem, still = false): ReactNode => {
    const Icon =
      it.kind === "link" ? LinkIcon : it.kind === "video" ? Film : it.kind === "file" ? FileText : it.kind === "text" ? Type : ImageIcon;
    const why = whyNot(verdict(it, ctx.files), target, t);
    const base =
      it.kind === "link"
        ? it.site || siteOf(it.url || "")
        : it.kind === "file" || it.kind === "video"
          ? fileLine(it.file)
          : it.kind === "text"
            ? t("{n} 字", { n: (it.body || "").length })
            : "";
    const status = why || it.note || (it.loading ? t("读取中") : it.busy ? t("整理中") : "");
    const ask = !!it.ask && !it.edited && !it.dup;
    return (
      <div key={it.id} className={`aa-row${it.skip ? " skip" : ""}`} data-kind={it.kind}>
        <span className="aa-th">{thumbOf(it, Icon)}</span>
        <div className="aa-main">
          {still ? (
            <div className="aa-ti still">{it.title}</div>
          ) : (
            <TitleBox value={it.title} ask={ask} max={it.kind === "link" ? 120 : 60} onCommit={commit(it.id)} t={t} />
          )}
          {it.tr ? <div className="aa-sub tr">{it.tr}</div> : null}
          <div className={`aa-sub${why || it.note ? " note" : ""}`}>{[base, status].filter(Boolean).join(" · ")}</div>
        </div>
        <Button variant="ghost" className="aa-x" aria-label={t("移除")} disabled={!!run} onClick={() => drop1(it.id)}>
          <X aria-hidden />
        </Button>
      </div>
    );
  };

  const tray = groups(items).map((g) => (
    <section key={g.key} className={`aa-grp g-${g.key}`} aria-label={groupName(g.key, t)}>
      <h3 className="aa-grp-h">
        {groupName(g.key, t)}
        <small>{g.key === "dup" ? t("{n} 件，不再添加", { n: g.items.length }) : fmt.number(g.items.length)}</small>
      </h3>
      {g.key === "image" ? (
        <div className="aa-pics">
          {g.items.map((it) => (
            <span key={it.id} className="aa-pic">
              {it.src ? <img src={it.src} alt={it.title} /> : <ImageIcon aria-hidden />}
              <Button variant="ghost" className="aa-x" aria-label={t("移除")} disabled={!!run} onClick={() => drop1(it.id)}>
                <X aria-hidden />
              </Button>
            </span>
          ))}
        </div>
      ) : g.key === "dup" ? (
        g.items.map((it) => row(it, true))
      ) : (
        g.items.map((it) => row(it))
      )}
    </section>
  ));

  const left = done ? 0 : count;
  const close = (): void => (left ? setQuit(true) : onClose());
  const foot = done ? null : quit ? (
    <div className="aa-foot aa-quit" role="alertdialog" aria-labelledby="aa-quit-t" aria-describedby="aa-quit-d">
      <div className="aa-quit-m">
        <b id="aa-quit-t">{t("放弃这 {n} 件素材？", { n: left })}</b>
        <span id="aa-quit-d">{t("尚未添加，关闭后不保留")}</span>
      </div>
      <span className="aa-grow" />
      <Button autoFocus onClick={() => setQuit(false)}>
        {t("取消")}
      </Button>
      <Button variant="danger" onClick={onClose}>
        {t("放弃")}
      </Button>
    </div>
  ) : run ? (
    <div className="aa-foot">
      <span className="aa-prog" role="status">
        {t("正在添加 {done} / {total}", { done: run.done, total: run.total })}
      </span>
    </div>
  ) : (
    <div className="aa-foot">
      <span className="aa-opt" title={t("仅本人和协调者可见")}>
        <Switch id="aa-priv" checked={priv} onCheckedChange={setPriv} />
        <label htmlFor="aa-priv">{t("不公开")}</label>
      </span>
      {footer?.({ items, priv, dest, update })}
      <span className="aa-grow" />
      {mode === "deck" ? (
        <Button
          variant="primary"
          className="aa-go"
          disabled={deckBusy || !deckDoc || (!deckTake && !deckAudio)}
          onClick={() => void buildDeck()}
        >
          {deckBusy ? t("合成中…") : t("生成图文稿")}
        </Button>
      ) : empty && !count ? null : (
        <Button variant="primary" className="aa-go" disabled={!count} onClick={() => start()}>
          {t("添加 {n} 件", { n: count })}
        </Button>
      )}
    </div>
  );

  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? null : close())}
      title={t("添加素材")}
      closeLabel={t("关闭")}
      className="aa-sheet"
      actions={foot}
      dismissOutside={!raw.length && !draft.trim()}
    >
      <div className={`aa-body${over ? " over" : ""}`} {...drop}>
        {locked && dest ? (
          <div className="aa-dest aa-locked" hidden={done}>
            <span className="aa-dest-l">{t("添加至")}</span>
            <strong className="aa-dest-name">{target?.title || t("未命名")}</strong>
          </div>
        ) : (
          <div className={`aa-dest${warn && !dest ? " need" : ""}`} hidden={done}>
            <span className="aa-dest-l" id="aa-dest-l">
              {t("添加至")}
            </span>
            <Select
              value={dest}
              onValueChange={(v) => {
                setDest(v);
                setWarn(false);
              }}
              disabled={!!run}
            >
              <SelectTrigger ref={destBox} className="aa-sel" aria-labelledby="aa-dest-l" aria-invalid={warn && !dest ? true : undefined}>
                <SelectValue placeholder={t("选择活动或专题")} />
              </SelectTrigger>
              <SelectContent>
                {options.map((o, i) => (
                  <Fragment key={o.id}>
                    {i && o.kind === "topic" && options[i - 1]?.kind === "event" ? <SelectSeparator /> : null}
                    <SelectItem
                      value={o.id}
                      hint={o.kind === "event" && o.start ? dayOf(o.start, o.tz) : t("专题", { $ctx: "Kind: this one is a collection" })}
                    >
                      {o.title || t("未命名")}
                    </SelectItem>
                  </Fragment>
                ))}
              </SelectContent>
            </Select>
            {warn && !dest ? (
              <span className="aa-warn" role="alert">
                {t("请先选择活动或专题")}
              </span>
            ) : null}
          </div>
        )}
        <div className="aa-dest aa-who" hidden={done}>
          <span className="aa-dest-l">{t("创作者")}</span>
          <SharerPick
            value={sharer}
            name={api.sharerName(sharer)}
            people={people}
            onPick={setSharer}
            disabled={!!run}
            className="ui-select aa-sel"
            t={t}
          />
        </div>

        {done && deckDone ? (
          <div className="aa-done">
            <div className="aa-done-n" role="status">
              {t("已生成图文稿")}
            </div>
            {target ? <p className="aa-done-to">{target.title}</p> : null}
            <div className="aa-done-a">
              <Button variant="primary" onClick={() => onSee(dest)}>
                {t("查看", { $ctx: "Button: go to the event or collection just added to" })}
              </Button>
              <Button onClick={again}>{t("继续添加")}</Button>
            </div>
          </div>
        ) : done && run ? (
          <div className="aa-done">
            {run.added ? (
              <div className="aa-done-n" role="status">
                {t("已添加 {n} 件", { n: run.added })}
              </div>
            ) : null}
            {target ? <p className="aa-done-to">{target.title}</p> : null}
            {run.failed.length ? (
              <section className="aa-grp g-fail" aria-label={t("添加失败")}>
                <h3 className="aa-grp-h">
                  {t("添加失败")}
                  <small>{fmt.number(run.failed.length)}</small>
                </h3>
                {run.failed.map((f) => (
                  <div key={f.item.id} className="aa-row" data-kind={f.item.kind}>
                    <span className="aa-th">{thumbOf(f.item, f.item.kind === "video" ? Film : FileText)}</span>
                    <div className="aa-main">
                      <div className="aa-ti still">{f.item.title || f.item.url}</div>
                      <div className="aa-sub note">{f.err}</div>
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
            <div className="aa-done-a">
              {run.failed.length ? (
                <Button variant="primary" onClick={() => start(run.failed.map((f) => f.item))}>
                  {t("重试")}
                </Button>
              ) : null}
              {run.added ? (
                <Button variant={run.failed.length ? "secondary" : "primary"} onClick={() => onSee(dest)}>
                  {t("查看", { $ctx: "Button: go to the event or collection just added to" })}
                </Button>
              ) : null}
              <Button onClick={again}>{t("继续添加")}</Button>
            </div>
          </div>
        ) : (
          <div className="aa-edit" inert={run || deckBusy ? true : undefined}>
            {api.addDeck ? (
              <div className="ar-seg aa-mode" role="tablist" aria-label={t("添加方式")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "items"}
                  className={mode === "items" ? "on" : ""}
                  onClick={() => setMode("items")}
                >
                  {t("文件、链接与文字")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "deck"}
                  className={mode === "deck" ? "on" : ""}
                  onClick={() => setMode("deck")}
                >
                  {t("合成图文稿（录音 + PPT）")}
                </button>
              </div>
            ) : null}
            {mode === "deck" && api.addDeck ? (
              <div className="aa-deck">
                <div className="aa-deck-f">
                  <label className="aa-dest-l" htmlFor="aa-deck-take">
                    {t("1. 选择录音（已有 ZuTalk 录音或本地音频）")}
                  </label>
                  <select
                    id="aa-deck-take"
                    className="ar-sheet-in"
                    value={deckTake}
                    onChange={(e) => {
                      setDeckTake(e.target.value);
                      if (e.target.value) setDeckAudio(null);
                    }}
                  >
                    <option value="">{t("上传本地音频文件…")}</option>
                    {takeOptions.map((tk) => (
                      <option key={tk.id} value={tk.id}>
                        {`${tk.title}${tk.dur ? ` (${clock(tk.dur)})` : ""}${tk.event ? ` · ${tk.event}` : ""}`}
                      </option>
                    ))}
                  </select>
                  {!deckTake ? (
                    <div className="aa-deck-pick">
                      <Button onClick={() => deckAudioPicker.current?.click()}>
                        <Paperclip aria-hidden />
                        {deckAudio ? deckAudio.name : t("选择音频文件（MP3 / M4A / WAV）")}
                      </Button>
                      <input
                        ref={deckAudioPicker}
                        type="file"
                        hidden
                        accept="audio/*,.mp3,.m4a,.wav,.ogg,.webm,.aac"
                        onChange={(e) => {
                          const f = e.currentTarget.files?.[0] ?? null;
                          setDeckAudio(f);
                          e.currentTarget.value = "";
                        }}
                      />
                    </div>
                  ) : null}
                </div>
                <div className="aa-deck-f">
                  <span className="aa-dest-l">{t("2. 选择演示讲稿（PDF / PPTX）")}</span>
                  <div className="aa-deck-pick">
                    <Button onClick={() => deckDocPicker.current?.click()}>
                      <FileText aria-hidden />
                      {deckDoc ? `${deckDoc.name} (${fileLine(deckDoc)})` : t("选择 PDF 或 PPTX 文件")}
                    </Button>
                    <input
                      ref={deckDocPicker}
                      type="file"
                      hidden
                      accept=".pdf,.pptx,application/pdf,application/vnd.openxmlformats-officedocument.presentationml.presentation"
                      onChange={(e) => {
                        const f = e.currentTarget.files?.[0] ?? null;
                        setDeckDoc(f);
                        if (f && !deckTitle.trim()) setDeckTitle(f.name.replace(/\.[^.]+$/, ""));
                        e.currentTarget.value = "";
                      }}
                    />
                  </div>
                </div>
                <div className="aa-deck-f">
                  <label className="aa-dest-l" htmlFor="aa-deck-title">
                    {t("3. 图文稿标题")}
                  </label>
                  <input
                    id="aa-deck-title"
                    type="text"
                    className="ar-sheet-in"
                    maxLength={120}
                    value={deckTitle}
                    placeholder={t("留空则沿用讲稿文件名")}
                    onChange={(e) => setDeckTitle(e.target.value)}
                  />
                </div>
                {deckErr ? (
                  <p className="aa-warn" role="alert">
                    {deckErr}
                  </p>
                ) : null}
              </div>
            ) : (
              <>
                <div className={`aa-zone${empty ? " big" : ""}`}>
                  {empty ? <div className="aa-zone-t">{t("拖入文件，或粘贴网址和文字")}</div> : null}
                  <textarea
                    ref={input}
                    className="aa-in"
                    rows={empty ? 3 : 1}
                    placeholder={empty ? t("可一次粘贴多个网址") : t("继续粘贴网址或文字")}
                    aria-label={t("粘贴网址或文字")}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={onKey}
                    onPaste={onPaste}
                  />
                  <div className="aa-zone-a">
                    <Button onClick={() => picker.current?.click()}>
                      <Paperclip aria-hidden />
                      {t("选择文件")}
                    </Button>
                  </div>
                  <input
                    ref={picker}
                    type="file"
                    multiple
                    hidden
                    accept={ACCEPT}
                    onChange={(e) => {
                      takeFiles(e.currentTarget.files);
                      e.currentTarget.value = "";
                    }}
                  />
                </div>
                {empty ? null : (
                  <div className="aa-dg">
                    <b>{kinds.join(" · ")}</b>
                    {notes.length ? <span>{notes.join(" · ")}</span> : null}
                  </div>
                )}
                {tray}
              </>
            )}
          </div>
        )}
      </div>
    </Sheet>
  );
}

function TitleBox({
  value,
  ask,
  max,
  onCommit,
  t,
}: {
  readonly value: string;
  readonly ask: boolean;
  readonly max: number;
  readonly onCommit: (v: string) => void;
  readonly t: T;
}): ReactNode {
  const [v, setV] = useState(value);
  const editing = useRef(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editing.current) setV(value);
  }, [value]);
  useLayoutEffect(() => {
    void v;
    const n = ref.current;
    if (!n?.scrollHeight) return;
    n.style.height = "auto";
    n.style.height = `${n.scrollHeight}px`;
  }, [v]);
  return (
    <textarea
      ref={ref}
      className={`aa-ti${ask ? " ask" : ""}`}
      rows={1}
      value={v}
      maxLength={max}
      aria-label={t("标题")}
      onFocus={() => {
        editing.current = true;
      }}
      onChange={(e) => setV(e.target.value.replace(/\s*\n\s*/g, " "))}
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
          e.preventDefault();
          e.currentTarget.blur();
        }
      }}
      onBlur={() => {
        editing.current = false;
        if (v !== value) onCommit(v);
      }}
    />
  );
}

import {
  ARCHIVE_TEXT_LIMIT,
  type ArchiveTextKind,
  CAMERA_IMAGE_ACCEPT,
  type CreatorCredits,
  isArchiveText,
  isCameraPhotoFileLike,
  PRESENTATION_ACCEPT,
  SLIDE_FILE_ACCEPT,
} from "@pol/app-kit";
import { fmt, prepareCameraImageBlob } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { CreatorEditor, type CreatorEditorProps } from "@pol/ui-kit/creator-editor";
import { Sheet } from "@pol/ui-kit/sheet";
import { Switch } from "@pol/ui-kit/switch";
import { FileText, Film, ImageIcon, Link as LinkIcon, Mic, Paperclip, Type, X } from "lucide-react";
import {
  type ClipboardEvent,
  type DragEvent,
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
import { extractSlideTerms } from "../query.ts";
import { DestPick } from "./dest-pick.tsx";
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
import type { DeckBuildInput, Shown, T } from "./store.ts";
import { type DeckTakeOption, TakePick } from "./take-pick.tsx";
import { TidyFooter, type TidyOptions } from "./tidy.tsx";

type Dest = ArcDest;
export interface ExistingSlideOption {
  readonly id: string;
  readonly cid: string;
  readonly name: string;
  readonly type: string;
  readonly size: number;
  readonly pages: number;
  readonly title: string;
}
export type AddApi = {
  readonly dests: (keep: string) => readonly Dest[];
  readonly have: (chanId: string) => readonly string[];
  readonly card: (url: string) => Promise<Card | null>;
  readonly addItem: (chanId: string, item: IntakeItem, priv: boolean, credits: CreatorCredits | null) => Promise<unknown>;
  readonly addDeck?: (chanId: string, input: DeckBuildInput, priv: boolean, credits: CreatorCredits | null) => Promise<string>;
  readonly takes?: (chanId: string) => readonly DeckTakeOption[];
  readonly slides?: (chanId: string) => readonly ExistingSlideOption[];
  readonly readSlide?: (slide: ExistingSlideOption) => Promise<File | null>;
  readonly firstPage?: (file: File) => Promise<string>;
  readonly loadTapes?: () => Promise<void>;
  readonly transcribeTake?: (takeId: string) => Promise<void>;
  readonly fileUrl?: (cid: string, type: string) => Promise<Shown | undefined>;
  readonly me: string;
  readonly people: (chanId: string) => CreatorEditorProps["people"];
  readonly preview: (f: File) => string;
  readonly unpreview: (url: string) => void;
};
type AddSheetProps = {
  readonly api: AddApi;
  readonly dest?: string;
  readonly locked?: boolean;
  readonly onClose: () => void;
  readonly onAdded?: (added: number) => void;
  readonly onSee: (dest: string) => void;
  readonly initial?: IntakeItem[];
  readonly tidy?: TidyOptions;
  readonly t: T;
};
type Fail = { item: IntakeItem; err: string };
type Run = {
  done: number;
  total: number;
  added: number;
  failed: Fail[];
  busy: boolean;
};

const CARDS_AT_ONCE = 3;
const ACCEPT = `${CAMERA_IMAGE_ACCEPT},video/mp4,video/webm,video/quicktime,.mp4,.m4v,.mov,.webm,audio/*,.mp3,.m4a,.wav,.ogg,.aac,.flac,${PRESENTATION_ACCEPT}`;
const errText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const whyNot = (v: Verdict, d: Dest | null, t: T): string =>
  v === "dest"
    ? d?.kind === "event"
      ? t("Files can’t be added to this event.")
      : t("Files can’t be added to this collection.")
    : v === "format"
      ? t("Choose an image, video, recording, or presentation.")
      : v === "size"
        ? t("This file is over the 50 MB limit.")
        : "";
const groupName = (k: GroupKey, t: T): string =>
  ({
    image: t("Images", { $ctx: "Add items: group title in the tray" }),
    video: t("Videos", { $ctx: "Add items: group title in the tray" }),
    audio: t("Recordings", { $ctx: "Add items: group title in the tray" }),
    file: t("Files", { $ctx: "Add items: group title in the tray" }),
    link: t("Links", { $ctx: "Add items: group title in the tray" }),
    transcript: t("Transcripts"),
    questions: t("Sign-Up Questions"),
    text: t("Text", { $ctx: "Add items: group title in the tray" }),
    dup: t("Already in the Archive", {
      $ctx: "Add items: group title in the tray",
    }),
  })[k];
const fileLine = (f?: File): string => {
  if (!f) return "";
  const ext = (f.name.match(/\.([^.]+)$/)?.[1] || "").toUpperCase();
  const size =
    f.size < 1048576
      ? `${fmt.number(Math.max(1, Math.round(f.size / 1024)))} KB`
      : `${fmt.number(f.size / 1048576, { maximumFractionDigits: 1 })} MB`;
  return [ext, size].filter(Boolean).join(" · ");
};

export function AddSheet({ api, dest: preset = "", locked = false, onClose, onAdded, onSee, initial, tidy, t }: AddSheetProps): ReactNode {
  const [dest, setDest] = useState(preset);
  const [scopedDest, setScopedDest] = useState(preset);
  const [warn, setWarn] = useState(false);
  const [raw, setRaw] = useState<IntakeItem[]>(() => initial ?? []);
  const [draft, setDraft] = useState("");
  const [priv, setPriv] = useState(false);
  const [override, setOverride] = useState<boolean>();
  const tidyOn = override ?? tidy?.on ?? false;
  const canTidy = (item: IntakeItem) => item.kind === "link" || item.kind === "file";
  const [credits, setCredits] = useState<CreatorCredits | null>(null);
  const [over, setOver] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [quit, setQuit] = useState(false);
  const [mode, setMode] = useState<"items" | "deck">("items");
  const [pasteKind, setPasteKind] = useState<ArchiveTextKind>();
  const [deckDoc, setDeckDoc] = useState<File | null>(null);
  const [pickedSlideId, setPickedSlideId] = useState("");
  const [slideTerms, setSlideTerms] = useState<readonly string[]>([]);
  const [deckTake, setDeckTake] = useState("");
  const [deckAudio, setDeckAudio] = useState<File | null>(null);
  const [deckTitle, setDeckTitle] = useState("");
  const [deckBusy, setDeckBusy] = useState(false);
  const [deckErr, setDeckErr] = useState("");
  const [deckDone, setDeckDone] = useState(false);
  const deckDocPicker = useRef<HTMLInputElement>(null);
  const seq = useRef(0);
  const newId = useCallback(() => `t${seq.current++}`, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const destBox = useRef<HTMLButtonElement>(null);

  const options = useMemo(() => api.dests(preset), [api, preset]);
  const people = useMemo(() => api.people(dest), [api, dest]);
  const takeOptions = useMemo(() => api.takes?.(dest) ?? [], [api, dest]);
  const slideOptions = useMemo(() => api.slides?.(dest) ?? [], [api, dest]);
  const target = options.find((o) => o.id === dest) || null;
  const defaultTake = useMemo(() => {
    if (!dest) return "";
    const direct = takeOptions.find((tk) => !tk.short && (tk.eventId === dest || tk.inDest === true));
    if (direct) return direct.id;
    const targetTitle = target?.title;
    if (targetTitle) {
      const byTitle = takeOptions.find((tk) => !tk.short && tk.event === targetTitle);
      if (byTitle) return byTitle.id;
    }
    return "";
  }, [dest, target, takeOptions]);

  useEffect(() => {
    if (mode !== "deck" || deckTake || deckAudio) return;
    if (defaultTake) setDeckTake(defaultTake);
  }, [mode, defaultTake, deckTake, deckAudio]);

  useEffect(() => {
    if (!deckDoc) {
      setSlideTerms([]);
      return;
    }
    let cancelled = false;
    const stem = deckDoc.name.replace(/\.[^.]+$/, "");
    const read = api.firstPage ? api.firstPage(deckDoc).catch(() => "") : Promise.resolve("");
    void read.then((firstText) => {
      if (!cancelled) setSlideTerms(extractSlideTerms(`${stem} ${firstText}`));
    });
    return () => {
      cancelled = true;
    };
  }, [deckDoc, api]);
  const ctx = {
    files: target ? target.files : null,
    have: dest ? api.have(dest) : [],
  };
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
  const previewAsked = useRef(new Set<string>());
  const previewActive = useRef(0);
  const [previewTick, setPreviewTick] = useState(0);
  useEffect(() => {
    void previewTick;
    for (const i of raw) {
      if (previewActive.current >= CARDS_AT_ONCE) break;
      if (i.kind !== "image" || i.src || !i.file || !isCameraPhotoFileLike(i.file) || previewAsked.current.has(i.id)) continue;
      previewAsked.current.add(i.id);
      previewActive.current++;
      const id = i.id;
      const file = i.file;
      prepareCameraImageBlob(file, file.name)
        .then(({ blob }) => {
          previewActive.current--;
          if (!alive.current) return;
          const url = api.preview(
            new File([blob], "preview.jpg", {
              type: blob.type || "image/jpeg",
            }),
          );
          if (!url) {
            setPreviewTick((n) => n + 1);
            return;
          }
          setRaw((xs) => {
            if (!xs.some((x) => x.id === id)) {
              unpreviewRef.current(url);
              return xs;
            }
            previews.current.push(url);
            return xs.map((x) => (x.id === id ? { ...x, src: url } : x));
          });
        })
        .catch(() => {
          previewActive.current--;
          if (alive.current) setPreviewTick((n) => n + 1);
        });
    }
  }, [raw, api, previewTick]);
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
    if (text.trim()) setRaw((xs) => addPaste(xs, text, newId, pasteKind));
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
    if (pasteKind || !/https?:\/\//i.test(text)) return;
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
      const next = addPaste(raw, draft, newId, pasteKind);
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
        if (isArchiveText(item.kind) && (item.body?.length ?? 0) > ARCHIVE_TEXT_LIMIT)
          throw new Error(t("This text is too long. Shorten it and try again."));
        const organize = tidyOn && !priv && tidy?.able(dest) && canTidy(item);
        await api.addItem(dest, organize ? { ...item, tidy: true } : item, priv, credits);
        added++;
      } catch (e) {
        failed.push({ item, err: errText(e) });
      }
      if (!alive.current) return;
      setRun({
        done: k + 1,
        total: todo.length,
        added: before + added,
        failed: [...failed],
        busy: k + 1 < todo.length,
      });
    }
    if (locked && !failed.length && added > 0) {
      onAdded?.(before + added);
    }
  };
  const again = (): void => {
    for (const u of previews.current) api.unpreview(u);
    previews.current = [];
    asked.current.clear();
    previewAsked.current.clear();
    setRaw([]);
    setRun(null);
    setDeckDoc(null);
    setPickedSlideId("");
    setSlideTerms([]);
    setDeckAudio(null);
    setDeckTake(defaultTake);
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
      setDeckErr(t("Choose a presentation first."));
      return;
    }
    if (!deckTake && !deckAudio) {
      setDeckErr(t("Choose an existing recording or upload a local audio file."));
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
        credits,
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

  const kinds = [
    c.image ? t("{n, plural, one {# image} other {# images}}", { n: c.image }) : "",
    c.video ? t("{n, plural, one {# video} other {# videos}}", { n: c.video }) : "",
    c.audio ? t("{n, plural, one {# recording} other {# recordings}}", { n: c.audio }) : "",
    c.file ? t("{n, plural, one {# file} other {# files}}", { n: c.file }) : "",
    c.link ? t("{n, plural, one {# link} other {# links}}", { n: c.link }) : "",
    c.text
      ? t("{n, plural, one {# piece of text} other {# pieces of text}}", {
          n: c.text,
        })
      : "",
  ].filter(Boolean);
  const empty = !raw.length;
  const typed = draft.trim()
    ? refit(
        addPaste(raw, draft, () => "", pasteKind),
        ctx,
      )
    : null;
  const count = typed ? addable(typed).length : c.add;
  const offerTidy = mode === "items" && tidy?.able(dest) && (typed ?? items).some(canTidy);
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
      it.kind === "link"
        ? LinkIcon
        : it.kind === "video"
          ? Film
          : it.kind === "audio"
            ? Mic
            : it.kind === "file"
              ? FileText
              : isArchiveText(it.kind)
                ? Type
                : ImageIcon;
    const why = whyNot(verdict(it, ctx.files), target, t);
    const base =
      it.kind === "link"
        ? it.site || siteOf(it.url || "")
        : it.kind === "file" || it.kind === "video" || it.kind === "audio"
          ? fileLine(it.file)
          : isArchiveText(it.kind)
            ? t("{n, plural, one {# character} other {# characters}}", {
                n: (it.body || "").length,
              })
            : "";
    const status = why || (it.loading ? t("Loading…", { $ctx: "add item status" }) : "");
    return (
      <div key={it.id} className={`aa-row${it.skip ? " skip" : ""}`} data-kind={it.kind}>
        <span className="aa-th">{thumbOf(it, Icon)}</span>
        <div className="aa-main">
          {still ? (
            <div className="aa-ti still">{it.title}</div>
          ) : (
            <TitleBox value={it.title} max={it.kind === "link" ? 120 : 60} onCommit={commit(it.id)} t={t} />
          )}
          <div className={`aa-sub${why ? " note" : ""}`}>{[base, status].filter(Boolean).join(" · ")}</div>
        </div>
        <Button variant="ghost" className="aa-x" aria-label={t("Remove")} disabled={!!run} onClick={() => drop1(it.id)}>
          <X aria-hidden />
        </Button>
      </div>
    );
  };

  const tray = groups(items).map((g) => (
    <section key={g.key} className={`aa-grp g-${g.key}`} aria-label={groupName(g.key, t)}>
      <h3 className="aa-grp-h">
        {groupName(g.key, t)}
        <small>
          {g.key === "dup"
            ? t("{n, plural, one {# item, won’t be added again} other {# items, won’t be added again}}", { n: g.items.length })
            : fmt.number(g.items.length)}
        </small>
      </h3>
      {g.key === "image" ? (
        <div className="aa-pics">
          {g.items.map((it) => (
            <span key={it.id} className="aa-pic">
              {it.src ? <img src={it.src} alt={it.title} /> : <ImageIcon aria-hidden />}
              <Button variant="ghost" className="aa-x" aria-label={t("Remove")} disabled={!!run} onClick={() => drop1(it.id)}>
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
        <b id="aa-quit-t">
          {t("{n, plural, one {Discard # item?} other {Discard # items?}}", {
            n: left,
          })}
        </b>
        <span id="aa-quit-d">{t("They haven’t been added yet and won’t be kept after you close.")}</span>
      </div>
      <span className="aa-grow" />
      <Button autoFocus onClick={() => setQuit(false)}>
        {t("Cancel")}
      </Button>
      <Button variant="danger" onClick={onClose}>
        {t("Discard")}
      </Button>
    </div>
  ) : run ? (
    <div className="aa-foot">
      <span className="aa-prog" role="status">
        {t("Adding {done} of {total}…", { done: run.done, total: run.total })}
      </span>
    </div>
  ) : (
    <div className="aa-foot">
      <span className="aa-opt" title={t("Only you and coordinators can see this.")}>
        <Switch id="aa-priv" checked={priv} onCheckedChange={setPriv} />
        <label htmlFor="aa-priv">{t("Private")}</label>
      </span>
      {offerTidy && tidy ? (
        <TidyFooter
          on={tidyOn}
          priv={priv}
          setOn={(on) => {
            setOverride(on);
            tidy.setOn(on);
          }}
          t={t}
        />
      ) : null}
      <span className="aa-grow" />
      {mode === "deck" ? (
        <Button
          variant="primary"
          className="aa-go"
          disabled={deckBusy || !deckDoc || (!deckTake && !deckAudio)}
          onClick={() => void buildDeck()}
        >
          {deckBusy ? t("Creating…") : t("Create slide transcript")}
        </Button>
      ) : empty && !count ? null : (
        <Button variant="primary" className="aa-go" disabled={!count} onClick={() => start()}>
          {t("{n, plural, one {Add # Item} other {Add # Items}}", { n: count })}
        </Button>
      )}
    </div>
  );

  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? null : close())}
      title={t("Add Items")}
      closeLabel={t("Close")}
      className="aa-sheet"
      actions={foot}
      dismissOutside={!raw.length && !draft.trim()}
    >
      <div className={`aa-body${over ? " over" : ""}`} {...drop}>
        {locked && dest ? (
          <div className="aa-dest aa-locked" hidden={done}>
            <span className="aa-dest-l">{t("Add to")}</span>
            <strong className="aa-dest-name">{target?.title || t("No name")}</strong>
          </div>
        ) : (
          <div className={`aa-dest${warn && !dest ? " need" : ""}`} hidden={done}>
            <span className="aa-dest-l" id="aa-dest-l">
              {t("Add to")}
            </span>
            <DestPick
              ref={destBox}
              options={options}
              value={dest}
              onPick={(v) => {
                setDest(v);
                setScopedDest(v);
                setWarn(false);
                if (!deckAudio) {
                  const nextTakes = api.takes?.(v) ?? [];
                  const evTake = nextTakes.find((tk) => !tk.short && (tk.eventId === v || tk.inDest === true));
                  if (evTake) setDeckTake(evTake.id);
                }
              }}
              disabled={!!run}
              invalid={warn && !dest}
              labelledBy="aa-dest-l"
              t={t}
            />
            {warn && !dest ? (
              <span className="aa-warn" role="alert">
                {t("Choose an event or collection first.")}
              </span>
            ) : null}
          </div>
        )}
        <div className="aa-who" hidden={done}>
          <CreatorEditor value={credits ?? {}} onChange={setCredits} people={people} disabled={!!run || deckBusy} />
        </div>

        {done && deckDone ? (
          <div className="aa-done">
            <div className="aa-done-n" role="status">
              {t("Slide transcript created")}
            </div>
            {target ? <p className="aa-done-to">{target.title}</p> : null}
            <div className="aa-done-a">
              <Button variant="primary" onClick={() => onSee(dest)}>
                {t("View", {
                  $ctx: "Button: go to the event or collection just added to",
                })}
              </Button>
              <Button onClick={again}>{t("Add More")}</Button>
            </div>
          </div>
        ) : done && run ? (
          <div className="aa-done">
            {run.added ? (
              <div className="aa-done-n" role="status">
                {t("{n, plural, one {Added # item} other {Added # items}}", {
                  n: run.added,
                })}
              </div>
            ) : null}
            {target ? <p className="aa-done-to">{target.title}</p> : null}
            {run.failed.length ? (
              <section className="aa-grp g-fail" aria-label={t("Couldn’t add.")}>
                <h3 className="aa-grp-h">
                  {t("Couldn’t add.")}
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
                  {t("Try Again")}
                </Button>
              ) : null}
              {run.added ? (
                <Button variant={run.failed.length ? "secondary" : "primary"} onClick={() => onSee(dest)}>
                  {t("View", {
                    $ctx: "Button: go to the event or collection just added to",
                  })}
                </Button>
              ) : null}
              <Button onClick={again}>{t("Add More")}</Button>
            </div>
          </div>
        ) : (
          <div className="aa-edit" inert={run || deckBusy ? true : undefined}>
            {api.addDeck ? (
              <div className="ar-seg aa-mode" role="tablist" aria-label={t("Add mode")}>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "items"}
                  className={mode === "items" ? "on" : ""}
                  onClick={() => setMode("items")}
                >
                  {t("Files, links & text")}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={mode === "deck"}
                  className={mode === "deck" ? "on" : ""}
                  onClick={() => setMode("deck")}
                >
                  {t("Slide transcript (recording + slides)")}
                </button>
              </div>
            ) : null}
            {mode === "deck" && api.addDeck ? (
              <div className="aa-deck">
                <div className="aa-deck-f">
                  <span className="aa-dest-l">{t("Recording")}</span>
                  <TakePick
                    takes={takeOptions}
                    dest={dest}
                    scopedDest={scopedDest}
                    value={deckTake}
                    audioFile={deckAudio}
                    slideTerms={slideTerms}
                    onPickTake={(tk) => {
                      setDeckTake(tk.id);
                      setDeckAudio(null);
                      if (!dest && !locked && tk.eventId && options.some((o) => o.id === tk.eventId)) {
                        setDest(tk.eventId);
                        setWarn(false);
                      }
                    }}
                    onPickAudio={(f) => {
                      setDeckAudio(f);
                      if (f) setDeckTake("");
                    }}
                    {...(api.loadTapes ? { loadTapes: api.loadTapes } : {})}
                    {...(api.transcribeTake ? { transcribeTake: api.transcribeTake } : {})}
                    {...(api.fileUrl ? { fileUrl: api.fileUrl } : {})}
                    t={t}
                  />
                </div>
                <div className="aa-deck-f">
                  <span className="aa-dest-l">{t("Slides (PDF, PPT, PPTX, or Keynote)")}</span>
                  <div className="aa-deck-pick aa-slide-chips">
                    {slideOptions.map((sl) => {
                      const activeSlide = pickedSlideId === sl.id;
                      return (
                        <button
                          key={sl.id}
                          type="button"
                          className={`aa-slide-chip${activeSlide ? " on" : ""}`}
                          aria-pressed={activeSlide}
                          onClick={async () => {
                            if (!api.readSlide) return;
                            const loaded = await api.readSlide(sl);
                            if (!loaded || !alive.current) return;
                            setPickedSlideId(sl.id);
                            setDeckDoc(loaded);
                            if (!deckTitle.trim()) setDeckTitle(sl.title || sl.name.replace(/\.[^.]+$/, ""));
                          }}
                        >
                          <FileText size={15} aria-hidden="true" />
                          <span>
                            {sl.pages ? `${sl.name} · ${t("{n, plural, one {# page} other {# pages}}", { n: sl.pages })}` : sl.name}
                          </span>
                        </button>
                      );
                    })}
                    <Button onClick={() => deckDocPicker.current?.click()}>
                      <FileText aria-hidden />
                      {deckDoc && !pickedSlideId ? `${deckDoc.name} (${fileLine(deckDoc)})` : t("Choose Presentation")}
                    </Button>
                    <input
                      ref={deckDocPicker}
                      type="file"
                      hidden
                      accept={SLIDE_FILE_ACCEPT}
                      onChange={(e) => {
                        const f = e.currentTarget.files?.[0] ?? null;
                        setPickedSlideId("");
                        setDeckDoc(f);
                        if (f && !deckTitle.trim()) setDeckTitle(f.name.replace(/\.[^.]+$/, ""));
                        e.currentTarget.value = "";
                      }}
                    />
                  </div>
                </div>
                <div className="aa-deck-f">
                  <label className="aa-dest-l" htmlFor="aa-deck-title">
                    {t("Slide transcript title")}
                  </label>
                  <input
                    id="aa-deck-title"
                    type="text"
                    className="ar-sheet-in"
                    maxLength={120}
                    value={deckTitle}
                    placeholder={t("Leave blank to use the slides file name")}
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
                  {empty ? <div className="aa-zone-t">{t("Drop files here, or paste links and text")}</div> : null}
                  <textarea
                    ref={input}
                    className="aa-in"
                    rows={empty ? 3 : 1}
                    placeholder={
                      pasteKind ? t("Write something") : empty ? t("You can paste several links at once.") : t("Paste more links or text")
                    }
                    aria-label={t("Paste links or text")}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={onKey}
                    onPaste={onPaste}
                  />
                  <div className="aa-zone-a">
                    <select
                      aria-label={t("Paste as")}
                      value={pasteKind ?? ""}
                      onChange={(e) => {
                        const kind = e.currentTarget.value;
                        setPasteKind(isArchiveText(kind) ? kind : undefined);
                      }}
                    >
                      <option value="">{t("Links and Text")}</option>
                      <option value="text">{t("Text")}</option>
                      <option value="transcript">{t("Transcript")}</option>
                      <option value="questions">{t("Sign-Up Questions")}</option>
                    </select>
                    <Button onClick={() => picker.current?.click()}>
                      <Paperclip aria-hidden />
                      {t("Choose Files")}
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
                    {c.dup ? <span>{t("{n} already in the Archive", { n: c.dup })}</span> : null}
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
  max,
  onCommit,
  t,
}: {
  readonly value: string;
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
      className="aa-ti"
      rows={1}
      value={v}
      maxLength={max}
      aria-label={t("Title")}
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

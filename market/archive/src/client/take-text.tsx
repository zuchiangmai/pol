import { transcriptGaps } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Menu, type MenuItem } from "@pol/ui-kit/menu";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ChangeEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { Archive, ArcTape, TranscriptComparison, TranscriptMode } from "../model.ts";
import { clock } from "./lib/tape.ts";
import type { ArchiveFace, ArchiveProps, T } from "./store.ts";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
const CAPTIONS = ".srt,.vtt,text/vtt,application/x-subrip";

export function TakeText({
  w,
  tp,
  face,
  toast,
  t,
}: {
  readonly w: Archive;
  readonly tp: ArcTape;
  readonly face: Partial<Pick<ArchiveFace, "transcribeTake" | "importTranscript" | "compareTranscript">>;
  readonly toast: ArchiveProps["toast"];
  readonly t: T;
}): ReactNode {
  const pick = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const [ask, setAsk] = useState<string>();
  const [notice, setNotice] = useState<{ id: string; message: string }>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), 2400);
    return () => clearTimeout(timer);
  }, [notice]);
  const [review, setReview] = useState<{ version: string; cursors: string[]; page: TranscriptComparison }>();
  const request = useRef(0);
  const { transcribeTake, importTranscript, compareTranscript } = face;
  if (w.closed || w.me === "" || tp.by !== w.me || tp.archived === true || tp.reel !== undefined) return null;
  const version = tp.id + (tp.revision ?? "");
  const show = review?.version === version && w.undoTranscript?.has(tp.id) ? review : undefined;
  const compare = (cursors: string[]) => {
    const run = ++request.current;
    compareTranscript?.(tp.id, cursors.at(-1) ?? "0").then(
      (page) => {
        if (request.current === run) setReview({ version, cursors, page });
      },
      (err: unknown) => toast(said(err), true),
    );
  };
  const closeReview = () => {
    request.current++;
    setReview(undefined);
  };
  const stt = w.stt?.get(tp.id);
  const running = stt === "";
  const canTranscribe = !!transcribeTake && w.transcribe === true && tp.parts.length > 0;

  const transcribe = (mode?: TranscriptMode): void => {
    if (!transcribeTake || running || importing) return;
    setNotice(undefined);
    transcribeTake(tp.id, mode).then(
      () =>
        setNotice({
          id: tp.id,
          message:
            mode === "restore"
              ? t("Transcript restored.")
              : mode === "fill" || mode === "retry"
                ? t("Checked for missing speech.")
                : t("Transcript ready."),
        }),
      (err: unknown) => toast(said(err), true),
    );
  };
  const menu: MenuItem[] = [];
  if (tp.text && !running) {
    if (canTranscribe) {
      if (transcriptGaps(tp.segs, tp.dur).length) {
        const checked = w.checkedTranscript?.has(tp.id);
        menu.push({ label: checked ? t("Recheck Gaps") : t("Fill Gaps"), onSelect: () => transcribe(checked ? "retry" : "fill") });
      }
      menu.push({ label: t("Transcribe Again"), onSelect: () => setAsk(version) });
    }
    if (importTranscript) menu.push({ label: t("Import transcript"), onSelect: () => pick.current?.click() });
    if (transcribeTake && compareTranscript && w.undoTranscript?.has(tp.id))
      menu.push({ label: t("Compare Versions"), onSelect: () => compare([]) });
  }
  const chosen = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file || !importTranscript) return;
    setNotice(undefined);
    setImporting(true);
    importTranscript(tp.id, file)
      .then(
        () => setNotice({ id: tp.id, message: t("Transcript imported.") }),
        (err: unknown) => toast(said(err), true),
      )
      .finally(() => setImporting(false));
  };

  return (
    <>
      {menu.length ? (
        <Menu
          trigger={
            <button type="button" className="btn" disabled={importing}>
              {t("Transcript Options")}
            </button>
          }
          items={menu}
        />
      ) : canTranscribe || running ? (
        <button type="button" className="btn" disabled={running || importing} onClick={() => transcribe()}>
          {running ? t("Transcribing…") : t("Transcribe")}
        </button>
      ) : null}
      {importTranscript && !tp.text ? (
        <button type="button" className="btn" disabled={importing || running} onClick={() => pick.current?.click()}>
          {t("Import transcript")}
        </button>
      ) : null}
      {importTranscript ? <input ref={pick} type="file" accept={CAPTIONS} hidden onChange={chosen} /> : null}
      <AlertDialog
        open={ask === version}
        onOpenChange={() => setAsk(undefined)}
        title={t("Transcribe this recording again?")}
        description={t("The new transcript will replace this one. You can restore this version on this device.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Transcribe Again")}
        onAction={() => {
          setAsk(undefined);
          transcribe("replace");
        }}
      />
      {show ? (
        <Sheet
          open
          onOpenChange={closeReview}
          title={t("Compare Versions")}
          closeLabel={t("Close")}
          actions={
            <>
              {show.cursors.length ? (
                <Button variant="ghost" onClick={() => compare(show.cursors.slice(0, -1))}>
                  {t("Previous Page")}
                </Button>
              ) : null}
              {show.page.nextCursor ? (
                <Button variant="ghost" onClick={() => show.page.nextCursor && compare([...show.cursors, show.page.nextCursor])}>
                  {t("Next Page")}
                </Button>
              ) : null}
              <Button
                disabled={running || importing}
                onClick={() => {
                  closeReview();
                  transcribe("restore");
                }}
              >
                {t("Restore Previous")}
              </Button>
            </>
          }
        >
          <p>{t("{previous} → {current} lines", { previous: fmt.number(show.page.previous), current: fmt.number(show.page.current) })}</p>
          {!show.page.changed ? <p>{t("No wording changes.")}</p> : null}
          {show.page.items.map((item) => (
            <section key={item.t} className="ar-caption-change">
              <strong>{clock(item.t)}</strong>
              <dl>
                <dt>{t("Previous Version")}</dt>
                <dd>{item.before || "—"}</dd>
                <dt>{t("Current Version")}</dt>
                <dd>{item.after || "—"}</dd>
              </dl>
            </section>
          ))}
        </Sheet>
      ) : null}
      {stt ? <span className="ar-none-s">{t(stt)}</span> : null}
      {!importing && stt === undefined && notice?.id === tp.id ? (
        <span role="status" className="ar-none-s">
          {notice.message}
        </span>
      ) : null}
    </>
  );
}

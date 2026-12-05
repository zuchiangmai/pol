import { type ChangeEvent, type ReactNode, useRef, useState } from "react";
import type { Archive, ArcTape } from "../model.ts";
import type { ArchiveFace, ArchiveProps, T } from "./face.ts";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));
const CAPTIONS = ".srt,.vtt,text/vtt,application/x-subrip";

/**
 * A recording's transcript actions for its recorder: Transcribe while it has none and the city transcribes, and
 * Import transcript from an SRT or WebVTT file; nothing for anyone else.
 */
export function TakeText({
  w,
  tp,
  face,
  toast,
  t,
}: {
  readonly w: Archive;
  readonly tp: ArcTape;
  readonly face: Partial<Pick<ArchiveFace, "transcribeTake" | "importTranscript">>;
  readonly toast: ArchiveProps["toast"];
  readonly t: T;
}): ReactNode {
  const pick = useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = useState(false);
  const { transcribeTake, importTranscript } = face;
  if (w.me === "" || tp.by !== w.me || tp.archived === true) return null;
  const stt = w.stt?.get(tp.id);
  const running = stt === "";
  const canTranscribe = !!transcribeTake && w.transcribe === true && tp.text !== true;

  const transcribe = (): void => {
    if (!transcribeTake || running) return;
    transcribeTake(tp.id).then(
      () => toast(t("Transcript ready.")),
      (err: unknown) => toast(said(err), true),
    );
  };
  const chosen = (e: ChangeEvent<HTMLInputElement>): void => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file || !importTranscript) return;
    setImporting(true);
    importTranscript(tp.id, file)
      .then(
        () => toast(t("Transcript imported.")),
        (err: unknown) => toast(said(err), true),
      )
      .finally(() => setImporting(false));
  };

  return (
    <>
      {canTranscribe || running ? (
        <button type="button" className="btn" disabled={running} onClick={transcribe}>
          {running ? t("Transcribing…") : t("Transcribe")}
        </button>
      ) : null}
      {importTranscript ? (
        <>
          <button type="button" className="btn" disabled={importing || running} onClick={() => pick.current?.click()}>
            {t("Import transcript")}
          </button>
          <input ref={pick} type="file" accept={CAPTIONS} hidden onChange={chosen} />
        </>
      ) : null}
      {stt ? <span className="ar-none-s">{t(stt)}</span> : null}
    </>
  );
}

import { SLIDE_FILE_ACCEPT } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { FileText } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { Archive, Block } from "../model.ts";
import { cleanRecordingOwnName } from "../query.ts";
import { blockHrefOf } from "./lib/routes.ts";
import type { ArchiveFace, ArchiveProps, T } from "./store.ts";
import { deckSlidesOf, readSlideFile } from "./take-pick.tsx";

const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

const fileLine = (f: File): string => {
  const ext = (f.name.match(/\.([^.]+)$/)?.[1] || "").toUpperCase();
  const size =
    f.size < 1048576
      ? `${fmt.number(Math.max(1, Math.round(f.size / 1024)))} KB`
      : `${fmt.number(f.size / 1048576, { maximumFractionDigits: 1 })} MB`;
  return [ext, size].filter(Boolean).join(" · ");
};

type AttachSlidesFace = Partial<Pick<ArchiveFace, "addDeck" | "createReplay" | "composeArticle" | "readBytes">> & Pick<ArchiveProps, "go">;

export function AttachSlidesSheet({
  w,
  b,
  inChan,
  face,
  onClose,
  t,
}: {
  readonly w: Archive;
  readonly b: Block;
  readonly inChan?: string;
  readonly face: AttachSlidesFace;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const chanId = useMemo(
    () => b.event || inChan || b.in.find((x) => w.chans.get(x.chan)?.kind === "event")?.chan || b.in[0]?.chan || "",
    [b, inChan, w.chans],
  );
  const chan = chanId ? w.chans.get(chanId) : undefined;
  const slideOptions = useMemo(() => deckSlidesOf(w, chanId), [w, chanId]);
  const [picked, setPicked] = useState<File | string | null>(() => (slideOptions.length === 1 ? (slideOptions[0]?.id ?? null) : null));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const pickerRef = useRef<HTMLInputElement>(null);

  const pickedSlide = typeof picked === "string" ? slideOptions.find((sl) => sl.id === picked) : undefined;
  const localDoc = typeof picked === "string" ? null : picked;
  const replayTitle = cleanRecordingOwnName(b.title) || b.title || pickedSlide?.title || (localDoc?.name.replace(/\.[^.]+$/, "") ?? "");

  const submit = async (): Promise<void> => {
    if (busy || (!pickedSlide && !localDoc)) return;
    if (!chanId) {
      setErr(t("Choose an event or collection first."));
      return;
    }
    setErr("");
    setBusy(true);
    try {
      const pairReplay = face.createReplay ?? face.composeArticle;
      if (pickedSlide && pairReplay && chan?.kind === "event" && !b.private) {
        const res = await pairReplay({
          channel: chanId,
          slides: pickedSlide.id,
          recording: b.take || b.id,
          ...(replayTitle ? { title: replayTitle } : {}),
        });
        onClose();
        if (res.href) face.go(res.href);
        return;
      }
      if (!face.addDeck) throw new Error(t("Files can’t be added to this event."));
      const doc = localDoc ?? (pickedSlide ? await readSlideFile(pickedSlide, face.readBytes) : null);
      if (!doc) throw new Error(t("Can’t read this file."));
      const credits =
        b.creator || b.creditText
          ? {
              ...(b.creator ? { creator: b.creator } : {}),
              ...(b.creditText ? { creditText: b.creditText } : {}),
            }
          : null;
      const newId = await face.addDeck(
        chanId,
        { title: replayTitle || doc.name.replace(/\.[^.]+$/, ""), doc, ...(b.take ? { take: b.take } : {}) },
        b.private,
        credits,
      );
      onClose();
      if (newId) face.go(blockHrefOf(w, newId, inChan || undefined));
    } catch (e) {
      setErr(said(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? null : onClose())}
      title={t("Attach Slides")}
      closeLabel={t("Close")}
      actions={
        <>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button variant="primary" disabled={busy || (!pickedSlide && !localDoc)} onClick={() => void submit()}>
            {busy ? t("Saving…") : t("Attach Slides")}
          </Button>
        </>
      }
    >
      <div className="aa-deck">
        <div className="aa-deck-f">
          <span className="aa-dest-l">{t("Slides (PDF, PPT, PPTX, or Keynote)")}</span>
          <div className="aa-deck-pick aa-slide-chips">
            {slideOptions.map((sl) => {
              const active = picked === sl.id;
              return (
                <button
                  key={sl.id}
                  type="button"
                  className={`aa-slide-chip${active ? " on" : ""}`}
                  aria-pressed={active}
                  onClick={() => {
                    setErr("");
                    setPicked(active ? null : sl.id);
                  }}
                >
                  <FileText size={15} aria-hidden="true" />
                  <span>{sl.pages ? `${sl.name} · ${t("{n, plural, one {# page} other {# pages}}", { n: sl.pages })}` : sl.name}</span>
                </button>
              );
            })}
            <Button onClick={() => pickerRef.current?.click()}>
              <FileText aria-hidden />
              {localDoc ? `${localDoc.name} (${fileLine(localDoc)})` : t("Choose Presentation")}
            </Button>
            <input
              ref={pickerRef}
              type="file"
              hidden
              accept={SLIDE_FILE_ACCEPT}
              onChange={(e) => {
                const f = e.currentTarget.files?.[0] ?? null;
                if (f) {
                  setErr("");
                  setPicked(f);
                }
                e.currentTarget.value = "";
              }}
            />
          </div>
        </div>
        {err ? (
          <p className="aa-warn" role="alert">
            {err}
          </p>
        ) : null}
      </div>
    </Sheet>
  );
}

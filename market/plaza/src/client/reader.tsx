import type { Creator } from "@pol/app-kit";
import { fmt, lang } from "@pol/locale/words";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { CalendarDays, ChevronRight, Maximize2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { PlazaWork, ShowcaseEvent } from "../model.ts";
import { wall } from "../when.ts";
import { editionOf } from "../works.ts";
import { wallFmt } from "./format.ts";
import type { PlazaProps } from "./page.tsx";
import "./reader.css";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    "plaza.article": {
      kind: "keyed";
      scope: "root";
      owner: {
        readonly blockId: string;
        readonly language: string;
        readonly lang: string;
        readonly heading?: string;
        readonly preview?: boolean;
      };
    };
  }
}

type Page = Pick<PlazaProps, "t" | "useFile" | "useName" | "renderSlot">;
interface ReaderProps {
  readonly work: PlazaWork;
  readonly event: ShowcaseEvent | undefined;
  readonly page: Page;
  readonly onEvent: () => void;
}

function creditRole(role: string | undefined, t: Page["t"]): string {
  switch (role?.toLowerCase()) {
    case "speaker":
    case "原讲者":
      return t("Speaker");
    case "photographer":
    case "摄影记录":
      return t("Photographer");
    case "writer":
    case "撰文":
      return t("Writer");
    case "photo editor":
    case "选片":
      return t("Photo editor");
    default:
      return role || t("Creator");
  }
}

function Credit({ person, page: { useName, t } }: { person: Creator; page: Page }): ReactNode {
  const name = useName(person.did ?? "");
  return (
    <div className="pz-credit">
      <b dir="auto">{person.name || name}</b>
      <small dir="auto">{creditRole(person.roleName, t)}</small>
    </div>
  );
}

function Photo({ url, title, onError, t }: { url: string; title: string; onError: () => void; t: Page["t"] }): ReactNode {
  const box = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <button
        className="pz-enlarge"
        type="button"
        aria-label={t("Expand")}
        onClick={() => {
          setExpanded(true);
          box.current?.showModal();
        }}
      >
        <img src={url} alt={title} onError={onError} />
        <Maximize2 aria-hidden="true" size={18} />
      </button>
      <dialog
        className="pz-zoom"
        aria-label={title}
        ref={box}
        onClose={() => setExpanded(false)}
        onKeyDown={(e) => {
          if (e.key === "Escape") e.stopPropagation();
        }}
      >
        {expanded ? <img src={url} alt={title} /> : null}
        <button type="button" onClick={() => box.current?.close()} aria-label={t("Close")}>
          <X aria-hidden="true" size={20} />
        </button>
      </dialog>
    </>
  );
}

const WAIT_MS = 10000;

function Media({ work, page: { useFile, t }, retry }: Pick<ReaderProps, "work" | "page"> & { retry: () => void }): ReactNode {
  const cover = useFile(work.cover?.cid ?? "", work.cover?.mime ?? "image/jpeg");
  const movie = useFile(work.video?.cid ?? "", work.video?.mime ?? "video/mp4");
  const url = work.kind === "video" ? movie : cover;
  const [failed, setFailed] = useState(false);
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    if (url) return;
    const timer = setTimeout(() => setDelayed(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [url]);
  if (failed || (!url && delayed)) {
    return (
      <div className="pz-missing" role="status">
        {t("Couldn’t open this file.")}
        <button type="button" onClick={retry}>
          {t("Retry")}
        </button>
      </div>
    );
  }
  if (!url)
    return cover ? (
      <img src={cover} className="pz-poster" alt={work.title} />
    ) : (
      <SectionSkeleton variant="cards" rows={1} label={t("Loading…")} />
    );
  if (work.kind === "video") {
    return (
      <video
        muted
        autoPlay
        controls
        playsInline
        poster={cover}
        src={url}
        aria-label={work.title || t("Video")}
        onError={() => setFailed(true)}
      />
    );
  }
  return <Photo url={url} title={work.title || t("Photo")} t={t} onError={() => setFailed(true)} />;
}

export function WorkReader({ work, event, page, onEvent }: ReaderProps): ReactNode {
  const { t, renderSlot } = page;
  const [picked, setPicked] = useState<{ id: string; key: string }>();
  const [attempt, setAttempt] = useState(0);
  const edition = (picked?.id === work.id ? work.editions?.find((v) => v.key === picked.key) : undefined) ?? editionOf(work, lang());
  const credits = edition ?? work;
  const kind = work.kind === "article" ? t("Article") : work.kind === "video" ? t("Video") : t("Photo");
  const title = edition?.title || work.title || kind;
  const source = { blockId: work.blockId, language: edition?.key ?? "", lang: edition?.lang ?? "" };
  const article = work.kind === "article";
  const byline = (
    <>
      {credits.creator?.map((person) => (
        <Credit key={JSON.stringify(person)} person={person} page={page} />
      ))}
      {credits.creditText ? <small dir="auto">{credits.creditText}</small> : null}
      {!article && !credits.creator?.length && !credits.creditText ? <small>{t("Not credited")}</small> : null}
    </>
  );
  const related = event ? (
    <button type="button" className="pz-related" onClick={onEvent}>
      <CalendarDays aria-hidden="true" size={20} />
      <span>
        <small>{t("Related event")}</small>
        <b dir="auto">{event.title}</b>
      </span>
      <time>{wallFmt(wall(event.start, event.tz), { month: "short", day: "numeric" })}</time>
      <ChevronRight aria-hidden="true" size={16} />
    </button>
  ) : null;
  return (
    <div className="pz-reader" data-kind={work.kind}>
      <div className="pz-reader-meta">
        {article ? null : byline}
        <h1 dir="auto" lang={edition?.lang || undefined}>
          {article ? renderSlot("plaza.article", { ...source, heading: title }, { entryKey: "archive", fallback: title }) : title}
        </h1>
        <div className="pz-dateline">
          {article ? byline : null}
          <time>{fmt.dateTime(work.at, { year: "numeric", month: "short", day: "numeric" })}</time>
          {article || title === kind ? null : <span>{kind}</span>}
        </div>
        {article ? null : related}
      </div>
      {article ? (
        <div className="pz-paper">
          {work.editions && work.editions.length > 1 ? (
            <div className="pz-versions">
              {work.editions.map((v) => (
                <button
                  type="button"
                  key={v.key}
                  lang={v.lang || undefined}
                  aria-pressed={edition?.key === v.key}
                  onClick={() => setPicked({ id: work.id, key: v.key })}
                >
                  {v.lang ? fmt.language(v.lang) : t("Original")}
                </button>
              ))}
            </div>
          ) : null}
          {renderSlot("plaza.article", source, {
            entryKey: "archive",
            fallback: <p role="status">{t("Couldn’t open this file.")}</p>,
          })}
        </div>
      ) : (
        <div className="pz-reader-media">
          <Media
            key={JSON.stringify([work.id, work.cover?.cid, work.video?.cid, attempt])}
            work={work}
            page={page}
            retry={() => setAttempt((n) => n + 1)}
          />
        </div>
      )}
      {article ? related : null}
    </div>
  );
}

import { type OpenedDeckSlides, openDeckSlides } from "@pol/ui-kit/deck-slides";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { archiveDeckCid, type DemosArchivePreview, type DemosDeliverable } from "../model.ts";
import { Markdown } from "./markdown.tsx";
import type { DemosFace, DemosTranslator } from "./shared.ts";

type Deck = OpenedDeckSlides | "loading" | "unavailable";

function Slide({
  deck,
  page,
  caption,
  t,
  request,
}: {
  request: (v: boolean) => void;
  deck: Deck;
  page: number;
  caption: string;
  t: DemosTranslator;
}): ReactNode {
  useEffect(() => {
    if (deck === "loading") request(true);
  }, [deck, request]);
  const ref = useRef<HTMLCanvasElement>(null);
  const [failed, setFailed] = useState(false);
  const invalid = failed || !Number.isSafeInteger(page) || page < 1 || deck === "unavailable" || (deck !== "loading" && page > deck.count);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || invalid || typeof deck === "string") return;
    let active = true;
    const draw = () => {
      void deck.drawToCanvas(page, canvas, Math.max(800, canvas.clientWidth)).catch(() => {
        if (active) setFailed(true);
      });
    };
    if (typeof IntersectionObserver === "undefined") {
      draw();
      return () => {
        active = false;
      };
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (!active || !entries.some((entry) => entry.isIntersecting)) return;
        observer.disconnect();
        draw();
      },
      { rootMargin: "600px" },
    );
    observer.observe(canvas);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [deck, page, invalid]);
  if (invalid)
    return (
      <span className="dm-caption">
        {t("Slide {number}", { number: page })} · {t("Couldn’t open preview.")}
      </span>
    );
  const ratio = deck === "loading" ? 9 / 16 : deck.ratio;
  return (
    <canvas
      ref={ref}
      width={800}
      height={Math.round(800 * ratio)}
      className="dm-archive-slide"
      role="img"
      aria-label={caption || t("Slide {number}", { number: page })}
    />
  );
}

export function ArchivePaper({
  job,
  deliverable,
  preview,
  readDeck,
  t,
}: {
  job: string;
  deliverable: DemosDeliverable;
  preview: DemosArchivePreview;
  readDeck?: DemosFace["readDeck"];
  t: DemosTranslator;
}): ReactNode {
  const cid = archiveDeckCid(deliverable);
  const [requested, request] = useState(false);
  const [deck, setDeck] = useState<Deck>(cid && readDeck ? "loading" : "unavailable");
  const id = deliverable.id;
  useEffect(() => {
    if (!requested || !cid || !readDeck) return;
    let active = true;
    let opened: OpenedDeckSlides | undefined;
    const load = async () => {
      const bytes = await readDeck(job, id, cid);
      if (!active) return;
      opened = bytes && (await openDeckSlides(bytes, "application/pdf"));
      if (!active) opened?.close();
      else setDeck(opened ?? "unavailable");
    };
    void load().catch(() => {
      if (active) setDeck("unavailable");
    });
    return () => {
      active = false;
      opened?.close();
    };
  }, [requested, job, id, cid, readDeck]);
  return (
    <div className="dm-article">
      <h2 className="dm-article-title" dir="auto">
        {deliverable.title}
      </h2>
      {requested && deck === "unavailable" && readDeck && cid ? (
        <button
          type="button"
          className="dm-pill-btn"
          onClick={() => {
            request(false);
            setDeck("loading");
          }}
        >
          {t("Retry")}
        </button>
      ) : null}
      <ul className="dm-batch">
        {preview.items.map((item) => (
          <li key={item.id} className="dm-batch-item">
            {!preview.manuscript ? <strong dir="auto">{item.title}</strong> : null}
            {item.url ? (
              <a className="dm-md-link" href={item.url} target="_blank" rel="noreferrer">
                {item.url}
              </a>
            ) : null}
            {item.text ? (
              <Markdown
                text={item.text}
                t={t}
                manuscript={
                  item.itemKind === "text"
                    ? {
                        title: item.title,
                        figure: (page, caption) => <Slide key={page} page={page} caption={caption} deck={deck} t={t} request={request} />,
                      }
                    : undefined
                }
              />
            ) : null}
            {item.tags.length > 0 ? (
              <div className="dm-acts">
                {item.tags.map((tag) => (
                  <span key={tag} className="dm-badge">
                    #{tag}
                  </span>
                ))}
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

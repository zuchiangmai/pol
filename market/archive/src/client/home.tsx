import { defaultVenueReelTitle, isArchiveText, isManuscript } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import { readingEditions } from "../article-languages.ts";
import { catalogEntry } from "../catalog.ts";
import type { Archive, ArcTape, Block, Chan } from "../model.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf } from "./lib/routes.ts";
import { type Doc, type Hit, type LineHit, niceTitle, poolOf, type Row, searchItems, searchLines, whoOf } from "./lib/shelf.ts";
import { bars, clock as lengthOf } from "./lib/tape.ts";
import { Pic } from "./parts.tsx";
import type { ArchiveFace, ArchiveProps, T } from "./store.ts";

type UseFile = ArchiveProps["useFile"];
type Tapes = Archive["tapes"];

export const kindName = (k: string, t: T): string =>
  ({
    deck: t("Replay"),
    recap: t("Recap"),
    article: t("Article"),
    audio: t("Audio"),
    report: t("Text"),
    video: t("Video"),
    image: t("Photo"),
    file: t("Files"),
    post: t("Post"),
    link: t("Link"),
    transcript: t("Transcript"),
    questions: t("Sign-Up Questions"),
    text: t("Text"),
  })[k] || t("Text");
export const kindsName = (k: string, t: T): string =>
  ({
    deck: t("Replays"),
    recap: t("Recaps"),
    article: t("Articles"),
    audio: t("Audio"),
    video: t("Videos", { $ctx: "View: filter by kind, all items of this kind" }),
    image: t("Photos"),
    file: t("Files", { $ctx: "View: filter by kind, all items of this kind" }),
    post: t("Posts", { $ctx: "View: filter by kind, all items of this kind" }),
    link: t("Links", { $ctx: "View: filter by kind, all items of this kind" }),
    transcript: t("Transcripts"),
    questions: t("Sign-Up Questions"),
    text: t("Text", { $ctx: "View: filter by kind, all items of this kind" }),
  })[k] || t("Text", { $ctx: "View: filter by kind, all items of this kind" });
const PATHS: Readonly<Record<string, string>> = {
  deck: "M3 4h18v11H3zM7 19h10M12 15v4",
  recap: "M4 5h16M4 10h16M4 15h11M4 19h8",
  article: "M4 4h16v16H4zM8 8h8M8 12h8M8 16h5",
  audio: "M9 2h6v12H9zM5 11a7 7 0 0 0 14 0M12 18v4",
  report: "M4 6h16M4 12h12M4 18h8",
  video: "M3 5h13a1 1 0 0 1 1 1v12a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1zm14 5l5-3v10l-5-3",
  image: "M3 3h18v18H3zM21 15l-4.5-4.5L6 21",
  file: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8zM14 2v6h6",
  post: "M21 3L3 10.5l7.2 2.8L13 20.5 21 3zM10.2 13.3L21 3",
  link: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1",
  text: "M4 6h16M4 12h16M4 18h10",
  transcript: "M3 5h3M10 5h11M3 12h3M10 12h11M3 19h3M10 19h7",
  questions: "M8 8a4 4 0 1 1 6 3.46C12 12.6 12 13 12 15M12 19h.01",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM21 21l-4.3-4.3",
  plus: "M12 5v14M5 12h14",
};
export function KindIcon({ k, className = "ar-ic" }: { readonly k: string; readonly className?: string }): ReactNode {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden="true">
      <path d={PATHS[k] ?? PATHS.text} />
    </svg>
  );
}
export const PlayIcon = (): ReactNode => (
  <svg className="ar-ic fill" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M8 5v14l11-7z" />
  </svg>
);

function excerptTitle(raw: string, max = 64): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  const chars = Array.from(clean);
  if (chars.length <= max) return clean;
  const head = chars.slice(0, max).join("");
  const cut = head.lastIndexOf(" ");
  const trimmed = (cut >= Math.floor(max * 0.6) ? head.slice(0, cut) : head).trimEnd();
  return `${trimmed || head}…`;
}

export function articlePreview(b: Block, city?: string, selected?: string) {
  if (b.kind !== "recap" && b.kind !== "article") return;
  const key = selected ?? readingEditions(b, city).values().next().value;
  if (key === undefined) return;
  const cached = b.articles?.get(key);
  const art = cached && isManuscript(cached) ? cached : undefined;
  const meta = b.articleCredits?.get(key);
  return {
    key,
    file: art ? undefined : meta?.file,
    title: b.titleEdited ? b.title : art?.title?.trim() || meta?.title?.trim(),
    lead: b.bodyEdited ? b.body : art?.lead?.trim() || meta?.about?.trim(),
  };
}

export function useArticlePreview(b: Block, city: string | undefined, load: ArchiveFace["loadArticles"], withLead: boolean) {
  const preview = articlePreview(b, city);
  const file = preview && (!preview.title || (withLead && !preview.lead && !b.bodyEdited)) ? preview.file : undefined;
  const key = preview?.key;
  useEffect(() => {
    if (file) void load?.([b.id], key);
  }, [file, key, load, b.id]);
  return preview;
}

export function nameOf(b: Block, c: Chan | null | undefined, t: T, preview = articlePreview(b, c?.city)): string {
  if (b.reel) {
    const def = defaultVenueReelTitle(b.reel.spaceName);
    if (!b.title || b.title === def) {
      return b.reel.spaceName ? t("{space} · Venue Recording", { space: b.reel.spaceName }) : t("Venue Recording");
    }
  }
  const title = preview?.title || (b.catalog?.title === b.title ? (catalogEntry(b.catalog, lang())?.title ?? b.title) : b.title);
  const n = niceTitle(title, b.kind, c?.title || "");
  if (n.whole) return t("Full recording");
  if (n.text) return b.kind === "link" ? linkParts({ ...b, title: n.text }).main : n.text;
  if (b.kind === "link") return linkParts(b).main;
  if (isArchiveText(b.kind)) return excerptTitle(b.body || "") || t("No name");
  return b.kind === "image" ? t("Photo") : kindName(b.kind, t);
}
const pagesOf = (n: number | undefined, t: T): string => t("{n, plural, one {# page} other {# pages}}", { n: n || 0 });

export function Wave({ tapes, b, n }: { readonly tapes: Tapes; readonly b: Block; readonly n: number }): ReactNode {
  const tp = b.take ? tapes.get(b.take) : undefined;
  const v = tp ? bars(tp, n).map((x, pos) => ({ pos, x })) : [];
  return (
    <span className="ar-wv">
      {v.length ? v.map((bar) => <i key={bar.pos} style={{ height: `${Math.round(14 + bar.x * 86)}%` }} />) : <em />}
    </span>
  );
}

interface Shared {
  readonly tapes: Tapes;
  readonly useFile: UseFile;
  readonly t: T;
}

function Marked({ text, hits }: { readonly text: string; readonly hits: readonly Hit[] }): ReactNode {
  if (!hits.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  for (const [a, z] of hits) {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={a}>{text.slice(a, z)}</mark>);
    at = z;
  }
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

export function Square({ b, useFile }: { readonly b: Block; readonly useFile: UseFile }): ReactNode {
  return b.pic ? (
    <span className="ar-tl ar-sq">
      <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} />
    </span>
  ) : (
    <span className={`ar-tl ar-sq kd k-${b.kind}`}>
      <KindIcon k={b.kind} />
    </span>
  );
}
const whenOf = (c: Chan, t: T): string =>
  c.ev ? mdLabel(wall(c.ev.start, c.ev.tz)) : t("Collection", { $ctx: "Kind: this one is a collection" });
const LIMIT = 100;

export function Results({
  w,
  rows,
  blocks = [],
  scope,
  event,
  loading,
  loadTapes,
  loadReports,
  q,
  tapes,
  useFile,
  t,
}: Shared & {
  readonly w: Archive;
  readonly rows: readonly Row[];
  readonly blocks?: readonly Block[];
  readonly q: string;
  readonly scope: ReadonlySet<string> | undefined;
  readonly event: string | undefined;
  readonly loading: boolean;
  readonly loadTapes: ArchiveFace["loadTapes"];
  readonly loadReports: ArchiveFace["loadReports"];
}): ReactNode {
  const [index, setIndex] = useState<"pending" | "ready" | "failed">("pending");
  const pending = index === "pending";
  useEffect(() => {
    if (!pending) return;
    let active = true;
    void Promise.allSettled([loadTapes?.(), loadReports?.()]).then((parts) => {
      if (active) setIndex(parts.some((p) => p.status === "rejected") ? "failed" : "ready");
    });
    return () => {
      active = false;
    };
  }, [loadTapes, loadReports, pending]);
  const busy = loading || pending || !!w.loadingTranscripts;
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const pool: Doc[] = useMemo(() => {
    const base = poolOf(event ? rows.filter((r) => r.chan.id === event) : rows, (b, c) => nameOf(b, c, t)).filter(
      (d) => !scope || scope.has(d.block.id),
    );
    if (!blocks.length) return base;
    const seen = new Set(base.map((d) => d.block.id));
    const out = [...base];
    for (const b of blocks) {
      if (!b.may.see || seen.has(b.id) || (scope && !scope.has(b.id))) continue;
      seen.add(b.id);
      const linked = event ? w.chans.get(event) : b.in.map((x) => w.chans.get(x.chan)).find((c) => c !== undefined);
      if (linked) {
        out.push({ block: b, chan: linked, name: nameOf(b, linked, t) });
        continue;
      }
      const synthChan: Chan = {
        id: "",
        ref: "",
        kind: "channel",
        by: b.by,
        at: b.at,
        updated: b.at,
        title: b.reel ? b.reel.spaceName || t("Venue Recording") : t("Archive"),
        about: "",
        status: "open",
        city: w.here?.id ?? "",
        list: [],
        in: [],
        pending: false,
        may: { add: false, file: false },
      };
      out.push({ block: b, chan: synthChan, name: nameOf(b, undefined, t) });
    }
    return out;
  }, [rows, blocks, w.chans, w.here?.id, t, scope, event]);
  const segs = useMemo(
    () =>
      (b: Block): ArcTape["segs"] | null =>
        b.take ? (tapes.get(b.take)?.segs ?? null) : null,
    [tapes],
  );
  const lines: LineHit[] = useMemo(() => searchLines(pool, segs, q), [pool, segs, q]);
  const items = useMemo(() => searchItems(pool, q), [pool, q]);
  const [all, setAll] = useState({ q: "", lines: false, items: false });
  const more = all.q === q ? all : { q, lines: false, items: false };
  const empty = !lines.length && !items.length;
  const status = busy
    ? t("Searching…")
    : index === "failed"
      ? t("Some results may be missing.")
      : empty
        ? t("No results on this device")
        : "";
  const meta = (b: Block): string =>
    b.kind === "audio"
      ? lengthOf(b.dur || 0)
      : b.kind === "deck"
        ? [pagesOf(b.pages, t), b.dur ? lengthOf(b.dur) : ""].filter(Boolean).join(" · ")
        : b.kind === "video"
          ? b.dur
            ? lengthOf(b.dur)
            : ""
          : b.kind === "file"
            ? pagesOf(b.pages, t)
            : b.kind === "post"
              ? b.site
              : b.kind === "link"
                ? b.site || linkParts(b).host
                : "";
  return (
    <div className="ar-results" aria-busy={busy}>
      <div aria-live="polite">
        {status ? <p className={empty && !busy ? "ar-none" : "ar-progress"}>{status}</p> : null}
        {index === "failed" && !busy ? <Button onClick={() => setIndex("pending")}>{t("Try Again")}</Button> : null}
      </div>
      {lines.length ? (
        <section aria-label={t("Transcript")}>
          <h3 className="ar-g">
            {t("Transcript")}
            <span className="n">{fmt.number(lines.length)}</span>
          </h3>
          {(more.lines ? lines : lines.slice(0, LIMIT)).map((l) => (
            <a
              key={`${l.block.id}:${l.t}`}
              className="ar-hit tr"
              href={`${blockHrefOf(w, l.block.id, l.chan.id || undefined, chanCodes, blockCodes)}?t=${l.t / 1000}`}
            >
              <span className="ar-tm">{lengthOf(l.t)}</span>
              <span className="ar-hit-m">
                <b>
                  <Marked text={l.text} hits={l.hits} />
                </b>
                <span className="ar-src">
                  {nameOf(l.block, l.chan, t)} · <span className="ar-src-c">{l.chan.title || t("No name")}</span>
                </span>
              </span>
            </a>
          ))}
          {lines.length > LIMIT ? (
            <Button className="ar-more" aria-expanded={more.lines} onClick={() => setAll({ ...more, lines: !more.lines })}>
              {more.items ? t("Show Less") : t("Show All")}
            </Button>
          ) : null}
        </section>
      ) : null}
      {items.length ? (
        <section aria-label={t("Items")}>
          <h3 className="ar-g">
            {t("Items")}
            <span className="n">{fmt.number(items.length)}</span>
          </h3>
          {(more.items ? items : items.slice(0, LIMIT)).map((x) => (
            <a key={x.block.id} className="ar-hit" href={blockHrefOf(w, x.block.id, x.chan.id || undefined, chanCodes, blockCodes)}>
              <Square b={x.block} useFile={useFile} />
              <span className="ar-hit-m">
                <b>
                  <Marked text={x.name} hits={x.hits} />
                </b>
                {x.snip ? (
                  <span className="ar-sn">
                    <Marked text={x.snip.text} hits={x.snip.hits} />
                  </span>
                ) : null}
                <span className="ar-src">
                  {whoOf(x.block, w) || kindName(x.block.kind, t)} · <span className="ar-src-c">{x.chan.title || t("No name")}</span>
                </span>
              </span>
              <span className="ar-mt">
                {meta(x.block) ? <span>{meta(x.block)}</span> : null}
                <span>{whenOf(x.chan, t)}</span>
              </span>
            </a>
          ))}
          {items.length > LIMIT ? (
            <Button className="ar-more" aria-expanded={more.items} onClick={() => setAll({ ...more, items: !more.items })}>
              {more.lines ? t("Show Less") : t("Show All")}
            </Button>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

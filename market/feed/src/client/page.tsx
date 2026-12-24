import { type FeedMaterial, type FeedRow, type FeedSpeaker, feedTimelineRows, findFeedPost } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import type { MainProps, Source } from "@pol/ui";
import { PersonAvatar } from "@pol/ui-kit/figures";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Fragment, type ReactNode, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { FeedView } from "../model.ts";
import "./feed.css";
import type { FeedStoreProps } from "./store.ts";
import { clockOf, dateIsoDayOf, dayKeyOf, dayLabelOf, minutesOf } from "./time.ts";

export interface FeedFace {
  readonly hooks: { readonly feed: Source<FeedView> };
}

export type FeedProps = MainProps<FeedFace, "feed"> & FeedStoreProps;
const PICTURE = { app: { icon: "p-pheme", color: "clay" } } as const;

export function FeedPage(props: FeedProps): ReactNode {
  const { useFeed, useApps, useStore, actions, renderFactorySlot, go, sub, t } = props;
  const title = useApps((apps) => apps.find((a) => a.name === "feed")?.title ?? t("Feed"));
  const view = useFeed((v) => v);
  const frame = useRef<HTMLDivElement>(null);
  const saved = useStore((s) => s.scroll);
  const reading = sub !== "" && sub !== "/";
  const target = reading ? decodeURIComponent(sub.replace(/^\/+/, "")) : "";
  const activeLang = lang();
  const timelineItems = useMemo(() => feedTimelineRows(view.items, activeLang), [view.items, activeLang]);
  const post = useMemo(() => (reading ? findFeedPost(view.items, target) : undefined), [reading, target, view.items]);
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    el.scrollTop = reading ? 0 : saved;
  }, [reading, saved]);
  const plain = reading ? (
    <PageBar title={title} picture={null} named={false} back={{ label: t("Back"), go: () => go("/feed") }} />
  ) : (
    <PageBar title={title} picture={null} back={{ label: t("Home"), go: () => go("/") }} />
  );
  const bar = renderFactorySlot(
    "city.bar",
    reading ? { title, picture: PICTURE, named: false, goBack: "/feed", backLabel: title } : { title, picture: PICTURE },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});
  const remember = () => {
    if (!reading && frame.current) actions.keepScroll(frame.current.scrollTop);
  };
  return (
    <div className="frame fd-frame" ref={frame}>
      {bar}
      {line}
      <main className="fd-main" data-reading={reading ? "true" : "false"}>
        {!view.loaded ? (
          <SectionSkeleton variant={reading ? "reader" : "rows"} rows={4} label={title} />
        ) : reading ? (
          post ? (
            <Detail page={props} post={post} timelineItems={timelineItems} />
          ) : (
            <p className="fd-empty">{t("Couldn’t find this post.")}</p>
          )
        ) : timelineItems.length === 0 ? (
          <p className="fd-empty">{t("No posts yet.")}</p>
        ) : (
          <Timeline page={props} items={timelineItems} activeLang={activeLang} onOpen={remember} />
        )}
      </main>
    </div>
  );
}

type Page = Pick<FeedProps, "t" | "useFile" | "useAvatar" | "toast">;

function speakerHref(p: FeedSpeaker, post: FeedRow): string | undefined {
  if (p.garden && p.handle) return `/@${p.handle}`;
  return post.event?.archiveHref;
}

function Thumb({ cover, useFile, className }: { cover: NonNullable<FeedRow["cover"]>; useFile: Page["useFile"]; className: string }) {
  const src = useFile(cover.cid, cover.type);
  return src ? <img className={className} src={src} alt="" loading="lazy" /> : null;
}

function Speaker({ p, post, page }: { p: FeedSpeaker; post: FeedRow; page: Page }): ReactNode {
  const avatar = page.useAvatar(p.did ?? "");
  const href = speakerHref(p, post);
  const face = p.did ? <PersonAvatar did={p.did} avatar={avatar} useFile={page.useFile} size={20} className="fd-face" /> : null;
  const inner = (
    <>
      {face}
      <span dir="auto">{p.name}</span>
    </>
  );
  return href ? (
    <a className="fd-speaker" href={href}>
      {inner}
    </a>
  ) : (
    <span className="fd-speaker">{inner}</span>
  );
}

function Speakers({ post, page }: { post: FeedRow; page: Page }): ReactNode {
  if (post.speakers.length === 0) return null;
  return (
    <span className="fd-speakers">
      {post.speakers.map((p) => (
        <Speaker key={p.did ?? p.name} p={p} post={post} page={page} />
      ))}
    </span>
  );
}

function Timeline({
  page,
  items,
  activeLang,
  onOpen,
}: {
  page: FeedProps;
  items: readonly FeedRow[];
  activeLang: string;
  onOpen: () => void;
}): ReactNode {
  const groups = useMemo(() => {
    const out: { key: string; rows: FeedRow[] }[] = [];
    for (const row of items) {
      const key = dayKeyOf(row.when, row.tz);
      const last = out.at(-1);
      if (last?.key === key) last.rows.push(row);
      else out.push({ key, rows: [row] });
    }
    return out;
  }, [items]);
  const referenceTs = items[0]?.when ?? 0;
  return (
    <div className="fd-timeline">
      {groups.map((g) => (
        <section key={g.key} className="fd-day">
          <h2 className="fd-day-head">{dayLabelOf(g.rows[0]?.when ?? 0, g.rows[0]?.tz, activeLang, referenceTs)}</h2>
          <ol className="fd-wire">
            {g.rows.map((r) => (
              <TimelineRow key={r.id} row={r} page={page} onOpen={onOpen} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

function TimelineRow({ row, page, onOpen }: { row: FeedRow; page: FeedProps; onOpen: () => void }): ReactNode {
  const coverSrc = page.useFile(row.cover?.cid ?? "", row.cover?.type ?? "image/jpeg");
  const hasCover = Boolean(row.cover && coverSrc);
  return (
    <li className="fd-item">
      <time className="fd-time" dateTime={new Date(row.when).toISOString()}>
        {clockOf(row.when, row.tz)}
      </time>
      <span className="fd-axis" aria-hidden="true">
        <span className="fd-node" />
      </span>
      <div className="fd-body">
        <div className={hasCover ? "fd-row" : "fd-row fd-row-bare"}>
          <div className="fd-text">
            <a className="fd-entry" href={`/feed/${row.slug}`} onClick={onOpen}>
              <h3 className="fd-title" dir="auto">
                {row.title}
              </h3>
              <p className="fd-lead" dir="auto">
                {row.lead}
              </p>
            </a>
            <div className="fd-foot">
              <Speakers post={row} page={page} />
              {row.speakers.length > 0 && row.event ? (
                <span className="fd-sep" aria-hidden="true">
                  ·
                </span>
              ) : null}
              {row.event ? (
                <span className="fd-event" dir="auto">
                  {row.event.title}
                </span>
              ) : null}
            </div>
          </div>
          {hasCover ? (
            <a className="fd-thumb" href={`/feed/${row.slug}`} onClick={onOpen} aria-label={row.title}>
              <img className="fd-thumb-img" src={coverSrc} alt="" loading="lazy" />
            </a>
          ) : null}
        </div>
      </div>
    </li>
  );
}

function CopyLink({ slug, page }: { slug: string; page: Page }): ReactNode {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    const url = `${window.location.origin}/feed/${slug}`;
    navigator.clipboard
      .writeText(url)
      .then(() => setCopied(true))
      .catch(() => page.toast(page.t("Couldn’t copy."), true));
  };
  return (
    <button type="button" className="fd-act" onClick={copy}>
      {copied ? page.t("Copied") : page.t("Copy Link")}
    </button>
  );
}

const KIND_TONE: Readonly<Record<FeedMaterial["kind"], "accent" | "clay" | "muted">> = {
  recap: "accent",
  article: "accent",
  replay: "clay",
  audio: "clay",
  video: "clay",
  slides: "muted",
  file: "muted",
  post: "muted",
  link: "muted",
  transcript: "muted",
  questions: "muted",
  text: "muted",
  photo: "muted",
};

function KindIcon({ kind }: { kind: FeedMaterial["kind"] }): ReactNode {
  if (kind === "replay" || kind === "video") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M8 5v14l11-7z" />
      </svg>
    );
  }
  if (kind === "audio") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <path d="M12 2a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3z" />
        <path d="M19 10v1a7 7 0 0 1-14 0v-1" />
        <path d="M12 18v4" />
      </svg>
    );
  }
  if (kind === "photo") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <path d="M21 15l-4.5-4.5L6 21" />
      </svg>
    );
  }
  if (kind === "link") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <path d="M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1" />
        <path d="M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1" />
      </svg>
    );
  }
  if (kind === "slides" || kind === "file") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <path d="M14 2v6h6" />
      </svg>
    );
  }
  if (kind === "transcript" || kind === "questions" || kind === "text" || kind === "post") {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <path d="M4 6h16" />
        <path d="M4 12h16" />
        <path d="M4 18h10" />
      </svg>
    );
  }
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
      <path d="M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z" />
      <path d="M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z" />
    </svg>
  );
}

function ReplayWaveBackdrop(): ReactNode {
  return (
    <svg className="fd-card-wave" viewBox="0 0 480 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="480" height="300" fill="#1b2632" />
      <g transform="translate(36,210)" fill="#5fa3db">
        <rect x="0" y="22" width="6" height="22" rx="3" />
        <rect x="16" y="8" width="6" height="44" rx="3" />
        <rect x="32" y="16" width="6" height="30" rx="3" />
        <rect x="48" y="2" width="6" height="52" rx="3" />
        <rect x="64" y="14" width="6" height="34" rx="3" />
        <rect x="80" y="20" width="6" height="24" rx="3" />
        <rect x="96" y="6" width="6" height="46" rx="3" />
        <rect x="112" y="18" width="6" height="28" rx="3" />
        <rect x="128" y="10" width="6" height="38" rx="3" />
      </g>
      <g transform="translate(184,210)" fill="#93a1ae" opacity="0.48">
        <rect x="0" y="18" width="6" height="26" rx="3" />
        <rect x="16" y="10" width="6" height="38" rx="3" />
        <rect x="32" y="20" width="6" height="22" rx="3" />
        <rect x="48" y="8" width="6" height="42" rx="3" />
        <rect x="64" y="15" width="6" height="30" rx="3" />
        <rect x="80" y="22" width="6" height="18" rx="3" />
        <rect x="96" y="12" width="6" height="34" rx="3" />
      </g>
    </svg>
  );
}

function VideoFrameBackdrop(): ReactNode {
  return (
    <svg className="fd-card-wave" viewBox="0 0 480 300" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="480" height="300" fill="#1b2632" />
      <circle cx="240" cy="150" r="34" fill="#ffffff" fillOpacity="0.14" />
      <path d="M230 132v36l28-18z" fill="#e6edf3" />
    </svg>
  );
}

function kindTextOf(kind: FeedMaterial["kind"], t: Page["t"]): string {
  switch (kind) {
    case "recap":
      return t("Recap");
    case "replay":
      return t("Replay");
    case "article":
      return t("Article");
    case "audio":
      return t("Audio");
    case "video":
      return t("Video");
    case "slides":
      return t("Slides");
    case "post":
      return t("Post");
    case "link":
      return t("Link");
    case "transcript":
      return t("Transcript");
    case "questions":
      return t("Sign-Up Questions");
    case "text":
      return t("Text");
    case "photo":
      return t("Photo");
    default:
      return t("File");
  }
}

function MaterialCard({ m, fallbackCreator, page }: { m: FeedMaterial; fallbackCreator: string; page: Page }): ReactNode {
  const coverSrc = page.useFile(m.cover?.cid ?? "", m.cover?.mime ?? "image/jpeg");
  const hasImage = Boolean(m.cover && coverSrc);
  const isAudioVisual = m.kind === "replay" || m.kind === "audio" || m.kind === "video";
  const showMedia = hasImage || isAudioVisual;
  const creatorName = m.creator || fallbackCreator;
  const inner = (
    <>
      {showMedia ? (
        <span className="fd-card-media">
          {hasImage ? <img src={coverSrc} alt="" loading="lazy" /> : m.kind === "video" ? <VideoFrameBackdrop /> : <ReplayWaveBackdrop />}
          {isAudioVisual && m.durationMs ? <span className="fd-play">▶ {minutesOf(m.durationMs)}</span> : null}
        </span>
      ) : null}
      <span className="fd-card-body">
        <span className="fd-card-kind" data-tone={KIND_TONE[m.kind]}>
          <KindIcon kind={m.kind} />
          <span>{kindTextOf(m.kind, page.t)}</span>
        </span>
        <strong className="fd-card-title" dir="auto">
          {m.title}
        </strong>
        {!showMedia && m.excerpt ? (
          <span className="fd-card-excerpt" dir="auto">
            {m.excerpt}
          </span>
        ) : null}
        <span className="fd-card-foot">
          <span className="fd-card-creator" dir="auto">
            {creatorName}
          </span>
          <span className="fd-arrow" aria-hidden="true">
            →
          </span>
        </span>
      </span>
    </>
  );
  return m.href ? (
    <a className="fd-card" href={m.href}>
      {inner}
    </a>
  ) : (
    <div className="fd-card">{inner}</div>
  );
}

function OriginCard({ post, page }: { post: FeedRow; page: Page }): ReactNode {
  const { t } = page;
  const garden = post.speakers.find((p) => p.garden && p.handle);
  const avatar = page.useAvatar(garden?.did ?? "");
  if (garden?.handle) {
    return (
      <a className="fd-origin" href={`/@${garden.handle}`}>
        <span className="fd-origin-left">
          {garden.did ? (
            <PersonAvatar did={garden.did} avatar={avatar} useFile={page.useFile} size={38} className="fd-origin-avatar" />
          ) : (
            <span className="fd-origin-icon" aria-hidden="true" />
          )}
          <span className="fd-origin-text">
            <span className="fd-origin-name" dir="auto">
              {garden.name}
            </span>
            {garden.bio ? (
              <span className="fd-origin-sub" dir="auto">
                {garden.bio}
              </span>
            ) : null}
          </span>
        </span>
        <span className="fd-origin-act">{t("Personal Site")} ↗</span>
      </a>
    );
  }
  const ev = post.event;
  if (!ev?.archiveHref) return null;
  const sub = [dateIsoDayOf(ev.start, ev.tz), ev.place].filter(Boolean).join(" · ");
  return (
    <a className="fd-origin" href={ev.archiveHref}>
      <span className="fd-origin-left">
        <span className="fd-origin-icon" aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <path d="M21 8v13H3V8" />
            <path d="M1 3h22v5H1z" />
            <path d="M10 12h4" />
          </svg>
        </span>
        <span className="fd-origin-text">
          <span className="fd-origin-name" dir="auto">
            {ev.title}
          </span>
          {sub ? (
            <span className="fd-origin-sub" dir="auto">
              {sub}
            </span>
          ) : null}
        </span>
      </span>
      <span className="fd-origin-act">{t("Event Archive")} ↗</span>
    </a>
  );
}

function Detail({ page, post, timelineItems }: { page: FeedProps; post: FeedRow; timelineItems: readonly FeedRow[] }): ReactNode {
  const { t } = page;
  const idx = timelineItems.findIndex((item) => item.id === post.id || (post.event && item.event?.ref === post.event.ref));
  const newer = idx > 0 ? timelineItems[idx - 1] : undefined;
  const older = idx >= 0 && idx + 1 < timelineItems.length ? timelineItems[idx + 1] : undefined;
  const dateClock = `${dateIsoDayOf(post.when, post.tz)} ${clockOf(post.when, post.tz)}`;
  const metaExtra = [post.event?.title, post.event?.place].filter((x): x is string => Boolean(x));
  const coverSrc = page.useFile(post.cover?.cid ?? "", post.cover?.type ?? "image/jpeg");
  const rawParagraphs = post.body.length > 0 ? post.body : [post.lead];
  const seenParaCounts = new Map<string, number>();
  const paragraphs = rawParagraphs.map((para) => {
    const count = (seenParaCounts.get(para) ?? 0) + 1;
    seenParaCounts.set(para, count);
    return { id: `${count}:${para}`, text: para };
  });
  const fallbackCreator = post.speakers[0]?.name ?? "";
  return (
    <article className="fd-detail" lang={post.lang}>
      <p className="fd-meta">
        <time className="fd-meta-time" dateTime={new Date(post.when).toISOString()}>
          {dateClock}
        </time>
        {metaExtra.map((part) => (
          <Fragment key={part}>
            <span className="fd-sep" aria-hidden="true">
              ·
            </span>
            <span className="fd-meta-part" dir="auto">
              {part}
            </span>
          </Fragment>
        ))}
      </p>
      <h1 className="fd-h1" dir="auto">
        {post.title}
      </h1>
      <div className="fd-byline">
        <Speakers post={post} page={page} />
        <CopyLink slug={post.slug} page={page} />
      </div>
      {post.cover && coverSrc ? (
        <figure className="fd-figure">
          <img className="fd-figure-img" src={coverSrc} alt="" loading="lazy" />
        </figure>
      ) : null}
      <div className="fd-prose">
        {paragraphs.map((entry) => (
          <p key={entry.id} dir="auto">
            {entry.text}
          </p>
        ))}
      </div>
      {post.materials.length > 0 ? (
        <section className="fd-mats-wrap">
          <h2 className="fd-label">{t("Materials")}</h2>
          <div className="fd-cards">
            {post.materials.map((m) => (
              <MaterialCard key={m.ref} m={m} fallbackCreator={fallbackCreator} page={page} />
            ))}
          </div>
        </section>
      ) : null}
      <OriginCard post={post} page={page} />
      {newer || older ? (
        <nav className="fd-neighbors" aria-label={t("Feed")}>
          {newer ? (
            <a className="fd-neighbor" href={`/feed/${newer.slug}`}>
              <span className="fd-neighbor-dir">← {t("Newer")}</span>
              <span className="fd-neighbor-title" dir="auto">
                {newer.title}
              </span>
            </a>
          ) : (
            <span />
          )}
          {older ? (
            <a className="fd-neighbor fd-neighbor-older" href={`/feed/${older.slug}`}>
              <span className="fd-neighbor-dir">{t("Older")} →</span>
              <span className="fd-neighbor-title" dir="auto">
                {older.title}
              </span>
            </a>
          ) : null}
        </nav>
      ) : null}
    </article>
  );
}

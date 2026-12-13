import { resolvedCreators } from "@pol/app-kit";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { Archive, ArcLinkPicture, ArcPostMedia, Block } from "../model.ts";
import { type ResolvedEmbed, resolveEmbed } from "./lib/embed.ts";
import { linkParts } from "./lib/link.ts";
import { ArrowIcon, LinkIcon, PersonMark, Pic } from "./parts.tsx";
import type { ArchiveProps, T } from "./store.ts";

type UseFile = ArchiveProps["useFile"];

function isDarkTheme(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.getAttribute("data-theme") === "dark";
}

function isLinkOnlySocialHost(rawUrl: string): boolean {
  try {
    const host = new URL(rawUrl).hostname
      .toLowerCase()
      .replace(/^www\./, "")
      .replace(/^m\./, "");
    return host === "instagram.com" || host === "facebook.com" || host === "fb.watch";
  } catch {
    return false;
  }
}

interface ParsedBlockNode {
  readonly kind: "h1" | "h2" | "h3" | "quote" | "code" | "list" | "p";
  readonly text: string;
  readonly items?: readonly string[];
}

function parseCachedMarkdown(raw: string): readonly ParsedBlockNode[] {
  const chunks = raw
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((c) => c.trim())
    .filter(Boolean);
  const out: ParsedBlockNode[] = [];
  for (const chunk of chunks) {
    if (chunk.startsWith("```") && chunk.endsWith("```")) {
      const inner = chunk.replace(/^```[^\n]*\n?/, "").replace(/\n?```$/, "");
      out.push({ kind: "code", text: inner });
      continue;
    }
    if (chunk.startsWith("# ")) {
      out.push({ kind: "h1", text: chunk.slice(2).trim() });
      continue;
    }
    if (chunk.startsWith("## ")) {
      out.push({ kind: "h2", text: chunk.slice(3).trim() });
      continue;
    }
    if (chunk.startsWith("### ") || chunk.startsWith("#### ")) {
      out.push({ kind: "h3", text: chunk.replace(/^#{3,6}\s+/, "").trim() });
      continue;
    }
    const lines = chunk.split("\n");
    if (lines.every((l) => l.trim().startsWith(">"))) {
      out.push({
        kind: "quote",
        text: lines.map((l) => l.trim().replace(/^>\s?/, "")).join("\n"),
      });
      continue;
    }
    if (lines.every((l) => l.trim().startsWith("- "))) {
      out.push({
        kind: "list",
        text: "",
        items: lines.map((l) => l.trim().slice(2).trim()).filter(Boolean),
      });
      continue;
    }
    out.push({ kind: "p", text: chunk });
  }
  return out;
}

function SandboxedEmbedFrame({
  embed,
  title,
  onReady,
}: {
  readonly embed: ResolvedEmbed;
  readonly title: string;
  readonly onReady?: () => void;
}): ReactNode {
  const [loaded, setLoaded] = useState(false);

  return (
    <div
      className={`ar-embed-shell cat-${embed.category}${loaded ? " ready" : ""}`}
      style={embed.aspect ? { aspectRatio: embed.aspect } : { minHeight: `${embed.defaultHeight}px` }}
    >
      <iframe
        className="ar-embed-frame"
        src={embed.embedUrl}
        title={title || embed.provider}
        loading="lazy"
        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        referrerPolicy="no-referrer-when-downgrade"
        allow="encrypted-media; fullscreen; picture-in-picture"
        style={embed.aspect ? undefined : { height: `${embed.defaultHeight}px` }}
        onLoad={() => {
          setLoaded(true);
          onReady?.();
        }}
      />
    </div>
  );
}

function CachedLinkReader({
  b,
  title,
  host,
  cachedText,
  author,
  pics,
  useFile,
}: {
  readonly b: Block;
  readonly title: string;
  readonly host: string;
  readonly cachedText: string;
  readonly author: string;
  readonly pics: readonly ArcLinkPicture[];
  readonly useFile: UseFile;
}): ReactNode {
  const nodes = useMemo(() => parseCachedMarkdown(cachedText), [cachedText]);
  const gallery: readonly { readonly pic: string; readonly picType: string }[] =
    pics.length > 0 ? pics.map((p) => ({ pic: p.cid, picType: p.type })) : b.pic ? [{ pic: b.pic, picType: b.picType }] : [];

  return (
    <article className="ar-cached-reader">
      <header className="ar-cached-head">
        <span className="ar-link-h">
          <LinkIcon />
          {[b.site, author, host].filter(Boolean).join(" · ")}
        </span>
        <h3 className="ar-cached-title" dir="auto">
          {title}
        </h3>
      </header>

      {gallery.length > 0 ? (
        <div className={`ar-post-media${gallery.length > 1 ? " grid" : ""}`}>
          {gallery.map((g) => (
            <Pic key={g.pic} useFile={useFile} b={g} className="ar-post-img" alt="" />
          ))}
        </div>
      ) : null}

      {nodes.length > 0 ? (
        <div className="ar-cached-body" dir="auto">
          {nodes.map((node, idx) => {
            const key = `${b.id}:n:${String(idx)}`;
            if (node.kind === "h1" || node.kind === "h2") return <h4 key={key}>{node.text}</h4>;
            if (node.kind === "h3") return <h5 key={key}>{node.text}</h5>;
            if (node.kind === "quote") return <blockquote key={key}>{node.text}</blockquote>;
            if (node.kind === "code") {
              return (
                <pre key={key}>
                  <code>{node.text}</code>
                </pre>
              );
            }
            if (node.kind === "list") {
              return (
                <ul key={key}>
                  {(node.items ?? []).map((item, li) => (
                    <li key={`${key}:${String(li)}`}>{item}</li>
                  ))}
                </ul>
              );
            }
            return <p key={key}>{node.text}</p>;
          })}
        </div>
      ) : null}
    </article>
  );
}

function PlainLinkCard({
  b,
  lp,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly lp: { readonly main: string; readonly host: string };
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  return (
    <div className={`ar-link big${b.pic ? " pic" : ""}`}>
      {b.pic ? <Pic useFile={useFile} b={b} className="ar-link-i" alt="" /> : null}
      <span className="ar-link-h">
        <LinkIcon />
        {b.site ? `${b.site} · ${lp.host}` : lp.host}
      </span>
      <span className="ar-link-t">{lp.main}</span>
      {b.desc ? <span className="ar-link-d">{b.desc}</span> : null}
      <span className="ar-link-u">{b.url}</span>
      <a className="btn primary" href={b.url} target="_blank" rel="noopener noreferrer">
        {t("Open {host}", { host: lp.host })} <ArrowIcon />
      </a>
    </div>
  );
}

export function RichLinkView({
  b,
  online,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly online: boolean;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const lp = linkParts(b);
  const dark = isDarkTheme();
  const linkOnly = isLinkOnlySocialHost(b.url);
  const embed = useMemo(() => (linkOnly ? null : resolveEmbed(b.url, dark)), [b.url, dark, linkOnly]);
  const cachedText = (b.cachedText ?? (b.linkCache ? b.body : "")).trim();
  const cachedAuthor = b.linkCache?.author ?? "";
  const cachedPics = b.linkPics ?? [];
  const hasCached = !linkOnly && (cachedText !== "" || cachedPics.length > 1 || Boolean(b.linkCache));

  const pickInitial = (): "snapshot" | "embed" | "card" => {
    if (embed && embed.category !== "social" && online) return "embed";
    if (hasCached) return "snapshot";
    if (embed && online) return "embed";
    return "card";
  };

  const [mode, setMode] = useState<"snapshot" | "embed" | "card">(pickInitial);

  useEffect(() => {
    if (embed && embed.category !== "social" && online) setMode("embed");
    else if (hasCached) setMode("snapshot");
    else if (embed && online) setMode("embed");
    else setMode("card");
  }, [embed, hasCached, online]);

  const canEmbed = embed !== null && online;
  const showToolbar = hasCached || canEmbed;
  if (!showToolbar) {
    return <PlainLinkCard b={b} lp={lp} useFile={useFile} t={t} />;
  }

  const activeMode =
    mode === "embed" && canEmbed
      ? "embed"
      : mode === "snapshot" && hasCached
        ? "snapshot"
        : hasCached && mode !== "card"
          ? "snapshot"
          : "card";

  return (
    <div className="ar-rich-link">
      <div className="ar-preview-bar">
        <div className="ar-seg">
          {hasCached ? (
            <button type="button" className={activeMode === "snapshot" ? "on" : ""} onClick={() => setMode("snapshot")}>
              {t("Snapshot")}
            </button>
          ) : null}
          {canEmbed ? (
            <button type="button" className={activeMode === "embed" ? "on" : ""} onClick={() => setMode("embed")}>
              {t("Embed")}
            </button>
          ) : null}
          <button type="button" className={activeMode === "card" ? "on" : ""} onClick={() => setMode("card")}>
            {t("Card")}
          </button>
        </div>
        <a className="btn" href={b.url} target="_blank" rel="noopener noreferrer">
          {t("Open {host}", { host: embed?.provider || lp.host })} <ArrowIcon />
        </a>
      </div>

      {activeMode === "embed" && embed ? (
        <SandboxedEmbedFrame key={embed.embedUrl} embed={embed} title={lp.main} />
      ) : activeMode === "snapshot" ? (
        <CachedLinkReader
          b={b}
          title={lp.main}
          host={lp.host}
          cachedText={cachedText}
          author={cachedAuthor}
          pics={cachedPics}
          useFile={useFile}
        />
      ) : (
        <PlainLinkCard b={b} lp={lp} useFile={useFile} t={t} />
      )}
    </div>
  );
}

function PostMediaItem({ media, useFile }: { readonly media: ArcPostMedia; readonly useFile: UseFile }): ReactNode {
  const isVideo = media.mime.toLowerCase().startsWith("video/");
  const videoSrc = useFile(isVideo ? media.cid : "", media.mime || "video/mp4");
  const posterSrc = useFile(isVideo && media.posterCid ? media.posterCid : "", media.posterMime || "image/jpeg");
  if (isVideo) {
    if (!videoSrc) return null;
    return (
      <video className="ar-post-video" controls playsInline preload="metadata" src={videoSrc} poster={posterSrc || undefined}>
        <track kind="captions" />
      </video>
    );
  }
  return <Pic useFile={useFile} b={{ pic: media.cid, picType: media.mime }} className="ar-post-img" alt={media.alt} />;
}

export function PostNoteView({
  b,
  online,
  w,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly online: boolean;
  readonly w: Archive;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const post = b.post;
  const receipts = post?.receipts ?? [];
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [viewMode, setViewMode] = useState<"post" | "live">("post");
  const [liveReady, setLiveReady] = useState(false);

  useEffect(() => {
    setSelectedIdx(0);
    setLiveReady(false);
    const firstUrl = receipts[0]?.url ?? b.url;
    const linkOnly = isLinkOnlySocialHost(firstUrl);
    const firstEmbed = linkOnly ? null : resolveEmbed(firstUrl, isDarkTheme());
    const single = (post?.segments.length ?? 0) <= 1;
    setViewMode(firstEmbed && single && online ? "live" : "post");
  }, [b.url, online, post?.segments.length, receipts]);

  const activeReceipt = receipts[selectedIdx] ?? receipts[0];
  const targetUrl = activeReceipt?.url ?? b.url;
  const dark = isDarkTheme();
  const linkOnly = isLinkOnlySocialHost(targetUrl);
  const embed = useMemo(() => (targetUrl && !linkOnly ? resolveEmbed(targetUrl, dark) : null), [targetUrl, dark, linkOnly]);
  const canLive = embed !== null && online;
  const activeMode = canLive && viewMode === "live" ? "live" : "post";
  const creators = resolvedCreators(b.creator, w);
  const authorName = creators.map((p) => p.name ?? p.did).join(", ");
  const segments = post && post.segments.length > 0 ? post.segments : b.body ? [b.body] : [b.title];
  const media = post?.media ?? [];
  const targetHost = activeReceipt?.label || linkParts({ url: targetUrl }).host;

  return (
    <div className="ar-post-stage">
      <div className="ar-post-toolbar">
        {receipts.length > 0 ? (
          <div className="ar-post-channels" role="tablist">
            {receipts.map((rc, idx) => (
              <button
                key={`${rc.platform}:${rc.url}`}
                type="button"
                role="tab"
                aria-selected={idx === selectedIdx}
                className={`ar-post-pill${idx === selectedIdx ? " on" : ""}`}
                onClick={() => {
                  setSelectedIdx(idx);
                  setLiveReady(false);
                }}
              >
                <span>{rc.label}</span>
                {rc.handle ? <small>@{rc.handle.replace(/^@/, "")}</small> : null}
              </button>
            ))}
          </div>
        ) : null}

        <div className="ar-post-actions">
          {canLive ? (
            <div className="ar-seg">
              <button type="button" className={activeMode === "post" ? "on" : ""} onClick={() => setViewMode("post")}>
                {t("Snapshot")}
              </button>
              <button type="button" className={activeMode === "live" ? "on" : ""} onClick={() => setViewMode("live")}>
                {t("Embed")}
              </button>
            </div>
          ) : null}
          {targetUrl ? (
            <a className="btn" href={targetUrl} target="_blank" rel="noopener noreferrer">
              {t("Open {host}", { host: targetHost })} <ArrowIcon />
            </a>
          ) : null}
        </div>
      </div>

      {activeMode === "live" && embed ? (
        <div className="ar-post-live-wrap">
          <SandboxedEmbedFrame key={embed.embedUrl} embed={embed} title={b.title} onReady={() => setLiveReady(true)} />
          {!liveReady ? (
            <article className="ar-post-card fallback">
              <header className="ar-post-head">
                {creators[0]?.did ? <PersonMark did={creators[0].did} size={36} /> : null}
                <div className="ar-post-who">
                  {authorName ? <b>{authorName}</b> : null}
                  {activeReceipt ? (
                    <span>
                      {activeReceipt.handle ? `${activeReceipt.label} · @${activeReceipt.handle.replace(/^@/, "")}` : activeReceipt.label}
                    </span>
                  ) : null}
                </div>
              </header>
              <div className="ar-post-segs">
                {segments.map((seg, i) => (
                  <p key={`${b.id}:fb:${String(i)}`} className="ar-post-p" dir="auto">
                    {seg}
                  </p>
                ))}
              </div>
            </article>
          ) : null}
        </div>
      ) : (
        <article className="ar-post-card">
          <header className="ar-post-head">
            {creators[0]?.did ? <PersonMark did={creators[0].did} size={36} /> : null}
            <div className="ar-post-who">
              {authorName ? <b>{authorName}</b> : null}
              <span>
                {activeReceipt
                  ? activeReceipt.handle
                    ? `${activeReceipt.label} · @${activeReceipt.handle.replace(/^@/, "")}`
                    : activeReceipt.label
                  : b.site}
              </span>
            </div>
          </header>

          <div className="ar-post-segs">
            {segments.map((seg, i) => (
              <div key={`${b.id}:seg:${String(i)}`} className={`ar-post-seg${segments.length > 1 ? " thread" : ""}`}>
                {segments.length > 1 ? <span className="ar-post-step">{`${i + 1} / ${segments.length}`}</span> : null}
                <p className="ar-post-p" dir="auto">
                  {seg}
                </p>
              </div>
            ))}
          </div>

          {media.length > 0 ? (
            <div className={`ar-post-media${media.length > 1 ? " grid" : ""}`}>
              {media.map((m) => (
                <PostMediaItem key={m.cid} media={m} useFile={useFile} />
              ))}
            </div>
          ) : null}
        </article>
      )}
    </div>
  );
}

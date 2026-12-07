import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { ArrowUpRight, Plus, Search, Sparkles, Star, X } from "lucide-react";
import { type CSSProperties, type MouseEvent, type ReactNode, useMemo, useRef, useState } from "react";
import type { Exhibit } from "../model.ts";
import { useNear, useResize } from "./lib/dom.ts";
import { Sigil, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import type { Env } from "./store.ts";
import "./hall.css";

const STAGE_WIDTH = 1040;
const GARDEN_PICTURE = { app: { icon: "p-garden", color: "green" } } as const;

function ExhibitAvatar({ ex, useFile }: { readonly ex: Exhibit; readonly useFile: Env["useFile"] }): ReactNode {
  const file = ex.avatar && "file" in ex.avatar ? ex.avatar.file : null;
  const src = useFile(file?.hash ?? "", file?.mime ?? "image/png");
  if (file) {
    return src ? (
      <img className="gh-av" src={src} alt="" width={20} height={20} />
    ) : (
      <span className="gh-av gh-av-loading" aria-hidden="true" />
    );
  }
  return <Sigil id={ex.owner} size={20} />;
}

function DraftAvatar({ env }: { readonly env: Env }): ReactNode {
  const { g, draft, studio, useFile } = env;
  const studioMediaUrl = studio.profile.avatarPath ? g.studioMediaUrls[studio.profile.avatarPath] : undefined;
  const file = draft.card.avatar && "file" in draft.card.avatar ? draft.card.avatar.file : null;
  const cid = studio.profile.avatarCid || file?.hash || "";
  const mime = studio.profile.avatarMime || file?.mime || "image/png";
  const src = useFile(cid, mime);
  const finalSrc = studioMediaUrl || src;
  if (studioMediaUrl || cid) {
    return finalSrc ? (
      <img className="gh-av" src={finalSrc} alt="" width={20} height={20} />
    ) : (
      <span className="gh-av gh-av-loading" aria-hidden="true" />
    );
  }
  return <Sigil id={g.me || "draft"} size={20} />;
}

function StaticVitrineSnap({ ex, useFile }: { readonly ex: Exhibit; readonly useFile: Env["useFile"] }): ReactNode {
  const snap = ex.coverSnap;
  const focal = ex.coverFocal ?? { x: 50, y: 38 };
  const avatarFile = ex.avatar && "file" in ex.avatar ? ex.avatar.file : null;
  const picCid = snap?.coverCid || avatarFile?.hash || "";
  const picMime = snap?.coverCid ? "image/jpeg" : (avatarFile?.mime ?? "image/png");
  const picSrc = useFile(picCid, picMime);
  const style = snap ? ({ "--gh-snap-bg": snap.bg, "--gh-snap-ink": snap.ink } as CSSProperties) : undefined;

  return (
    <div className="gh-static-snap" style={style}>
      {picSrc ? <img className="gh-static-portrait" src={picSrc} alt="" style={{ objectPosition: `${focal.x}% ${focal.y}%` }} /> : null}
      <div className="gh-static-copy">
        <span className="gh-static-kicker">{snap?.kicker || `@${ex.handle}`}</span>
        <strong className="gh-static-head" dir="auto">
          {snap?.headline || ex.name}
        </strong>
        {snap?.subline || ex.bio ? (
          <span className="gh-static-sub" dir="auto">
            {snap?.subline || ex.bio}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function VitrineStage({ ex, env }: { readonly ex: Exhibit; readonly env: Env }): ReactNode {
  const { g, t, useFile } = env;
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.32);
  const [near, setNear] = useState(false);

  useResize(frameRef, () => {
    const w = frameRef.current?.clientWidth ?? 0;
    if (w > 0) setScale(w / STAGE_WIDTH);
  }, []);
  useNear(frameRef, "900px 0px", setNear);

  const liteCtx: SiteCtx | null = useMemo(() => {
    if (ex.kind !== "garden" || !ex.site) return null;
    const base = `/@${ex.handle}`;
    return {
      site: ex.site,
      href: (p: string) => base + (p === ex.site?.root ? "" : `/${p}`),
      useImg: useFile,
      mimeOf: (cid) => ex.site?.files[`/media/${cid}`]?.mime ?? g.types.get(cid) ?? "application/octet-stream",
      lite: true,
      t,
    };
  }, [ex, useFile, g.types, t]);

  return (
    <div className="gh-vitrine-inner" ref={frameRef}>
      {ex.kind === "static" ? <StaticVitrineSnap ex={ex} useFile={useFile} /> : null}
      <div className="gh-stage-wrap" style={{ transform: `scale(${scale})` }} aria-hidden="true">
        {ex.kind === "garden" && ex.site && liteCtx ? (
          <div className="gh-stage-paper dr-read-frame" {...styleProps(ex.site.style)}>
            <div className="gh-stage-read dr-read">
              <div className="dr-article">
                <SitePage pageId={ex.site.root} ctx={liteCtx} />
              </div>
            </div>
          </div>
        ) : ex.kind === "static" && ex.uploadSrc && near ? (
          <iframe
            className="gh-stage-iframe"
            src={ex.uploadSrc}
            title={`/@${ex.handle}`}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            tabIndex={-1}
            loading="lazy"
          />
        ) : null}
      </div>
    </div>
  );
}

function MyGardenCard({ ex, env }: { readonly ex: Exhibit | undefined; readonly env: Env }): ReactNode {
  const { face, g, draft, studio, t, go, useFile } = env;
  const myRoute = "/garden/studio";
  const hasStudioDraft = studio.rev > 0;
  const hasDraft = !ex && (hasStudioDraft || draft.rev > 0 || (g.uploads.length > 0 && g.shown.off));

  if (env.closed) return ex ? <ExhibitCard ex={ex} env={env} /> : null;

  const openStudio = (e: MouseEvent<HTMLAnchorElement>): void => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (!e.defaultPrevented) {
      e.preventDefault();
      go(myRoute);
    }
  };

  if (ex) {
    const publicHref = `/@${ex.handle}`;
    const enter = (): void => {
      face.enterExhibit();
    };
    const openVisitor = (e: MouseEvent<HTMLAnchorElement>): void => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      face.enterExhibit();
      if (!e.defaultPrevented) {
        e.preventDefault();
        go(publicHref);
      }
    };

    return (
      <article className="gh-card gh-card-mine">
        <div className="gh-vitrine">
          <VitrineStage ex={ex} env={env} />
          <a className="gh-hit" href={myRoute} onClick={openStudio}>
            <span className="gh-sr">{t("Manage My Garden")}</span>
          </a>
        </div>
        <div className="gh-plaque-row">
          <a className="gh-plaque" href={myRoute} onClick={openStudio}>
            <ExhibitAvatar ex={ex} useFile={useFile} />
            <span className="gh-name">{t("My Garden")}</span>
            <span className="gh-handle">@{ex.handle}</span>
          </a>
          <a
            className="gh-visit-btn"
            href={publicHref}
            aria-label={t("Open Public Page")}
            title={t("Open Public Page")}
            onPointerDown={enter}
            onClick={openVisitor}
          >
            <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </div>
      </article>
    );
  }

  if (hasDraft) {
    const draftRoute = "/garden/studio";
    const openDraft = (e: MouseEvent<HTMLAnchorElement>): void => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (!e.defaultPrevented) {
        e.preventDefault();
        go(draftRoute);
      }
    };
    const title = (hasStudioDraft ? studio.profile.name : draft.profile.name).trim() || t("My Garden");
    const bio = (hasStudioDraft ? studio.profile.tagline : draft.profile.bio).trim() || t("Continue editing and publish");
    return (
      <article className="gh-card gh-card-mine">
        <div className="gh-vitrine gh-vitrine-draft">
          <span className="gh-draft-pill">{t("Unpublished draft")}</span>
          <div className="gh-draft-copy">
            <span className="gh-draft-title" dir="auto">
              {title}
            </span>
            <span className="gh-draft-bio" dir="auto">
              {bio}
            </span>
          </div>
          <a className="gh-hit" href={draftRoute} onClick={openDraft}>
            <span className="gh-sr">{t("Continue Editing My Garden")}</span>
          </a>
        </div>
        <a className="gh-plaque" href={draftRoute} onClick={openDraft}>
          <DraftAvatar env={env} />
          <span className="gh-name">{t("My Garden")}</span>
          <span className="gh-handle">{t("Continue Editing")}</span>
        </a>
      </article>
    );
  }

  return (
    <article className="gh-card gh-card-mine">
      <div className="gh-vitrine gh-vitrine-add">
        <span className="gh-add-circle" aria-hidden="true">
          <Plus size={20} strokeWidth={1.8} />
        </span>
        <span className="gh-add-label">{t("Create My Garden")}</span>
        <a className="gh-hit" href="/garden/studio" onClick={openStudio}>
          <span className="gh-sr">{t("Create My Garden")}</span>
        </a>
      </div>
      <a className="gh-plaque" href="/garden/studio" onClick={openStudio}>
        <span className="gh-name">{t("My Garden")}</span>
        <span className="gh-handle">{t("Add")}</span>
      </a>
    </article>
  );
}

function ExhibitCard({ ex, env }: { readonly ex: Exhibit; readonly env: Env }): ReactNode {
  const { face, go, t, uiActions, useFile, closed } = env;
  const href = `/@${ex.handle}`;

  const enter = (): void => {
    face.enterExhibit();
  };
  const open = (e: MouseEvent<HTMLAnchorElement>): void => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    face.enterExhibit();
    if (!e.defaultPrevented) {
      e.preventDefault();
      go(href);
    }
  };
  const inspire = (): void => {
    uiActions.setInspiration(
      ex.handle,
      ex.styleDna || "Expressive bespoke static personal site with custom layout rhythm and clean typography.",
    );
    uiActions.setStudioTab("style");
    go("/garden/studio");
  };

  return (
    <article className="gh-card">
      <div className="gh-vitrine">
        <VitrineStage ex={ex} env={env} />
        {ex.featured ? <span className="gh-feat-badge">{t("Featured")}</span> : null}
        <a className="gh-hit" href={href} onPointerDown={enter} onClick={open}>
          <span className="gh-sr">
            {ex.name} (@{ex.handle})
          </span>
        </a>
      </div>

      <div className="gh-plaque-row">
        <a className="gh-plaque" href={href} onPointerDown={enter} onClick={open}>
          <ExhibitAvatar ex={ex} useFile={useFile} />
          <span className="gh-name" dir="auto">
            {ex.name}
          </span>
          <span className="gh-handle">@{ex.handle}</span>
          <ArrowUpRight className="gh-arrow" size={14} aria-hidden="true" />
        </a>
        {!closed && ex.kind === "static" ? (
          <button type="button" className="gh-inspire-btn" onClick={inspire}>
            <Sparkles size={11} aria-hidden="true" />
            <span>{t("Borrow Style")}</span>
          </button>
        ) : null}
      </div>
    </article>
  );
}

export function Hall({ env }: { readonly env: Env }): ReactNode {
  const { g, t, go, ask, appTitle: gardenTitle, ui, uiActions, closed } = env;
  const query = ui.hallQuery;
  const setQuery = uiActions.setHallQuery;
  const needle = query.trim().toLowerCase();
  const exhibits = g.exhibits ?? [];

  const myExhibit = useMemo(() => (g.me ? exhibits.find((ex) => ex.owner === g.me) : undefined), [exhibits, g.me]);

  const items = useMemo(() => {
    if (needle) {
      return exhibits.filter(
        (ex) => ex.name.toLowerCase().includes(needle) || ex.handle.toLowerCase().includes(needle) || ex.bio.toLowerCase().includes(needle),
      );
    }
    return myExhibit ? exhibits.filter((ex) => ex.owner !== myExhibit.owner) : exhibits;
  }, [exhibits, myExhibit, needle]);

  const barActions = (
    <>
      {g.read ? <span className="gh-count">{exhibits.length}</span> : null}
      {g.canFeature && !closed ? (
        <button type="button" className="gh-curate-btn" onClick={() => void ask({ kind: "featured" })}>
          <Star size={13} aria-hidden="true" />
          <span>{t("Featured Order")}</span>
        </button>
      ) : null}
      <label className="gh-search">
        <Search size={14} className="gh-search-ico" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t("Search…")}
          aria-label={t("Search gardens")}
        />
        {query ? (
          <button type="button" className="gh-search-clear" aria-label={t("Clear Search")} onClick={() => setQuery("")}>
            <X size={13} aria-hidden="true" />
          </button>
        ) : null}
      </label>
    </>
  );
  const plain = <PageBar title={gardenTitle} picture={null} back={{ label: t("Back to Home"), go: () => go("/") }} actions={barActions} />;
  const bar =
    (env.renderFactorySlot
      ? env.renderFactorySlot("city.bar", { title: gardenTitle, picture: GARDEN_PICTURE, actions: barActions }, { fallback: plain })
      : null) ?? plain;
  const line = env.renderFactorySlot ? env.renderFactorySlot("city.line", {}) : null;

  return (
    <div className="frame gh-shell">
      {bar}
      {line}

      <main className="gh-body">
        {!g.read ? (
          <SectionSkeleton variant="gallery" rows={3} label={gardenTitle} />
        ) : needle && items.length === 0 ? (
          <div className="gh-empty">
            <p>{t("No matching gardens")}</p>
            <button type="button" className="gh-empty-btn" onClick={() => setQuery("")}>
              {t("Show All")}
            </button>
          </div>
        ) : (
          <section className="gh-grid" aria-label={gardenTitle}>
            {!needle ? <MyGardenCard ex={myExhibit} env={env} /> : null}
            {items.map((ex) => (
              <ExhibitCard key={ex.owner} ex={ex} env={env} />
            ))}
          </section>
        )}
      </main>
    </div>
  );
}

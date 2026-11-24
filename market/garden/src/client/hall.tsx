/* 花园展厅（/garden）：所有人已发布的真实个人网页，三列预加载画廊（1 列手机 / 2 列平板 / 3 列桌面）。
   只挂已发布的网页（含本城居民、已取 @名字的非居民访客、V0.2 保留花园，以及独立上传的 HTML 网页）。
   悬停克制、零位移：仅 1px 边框轻微加深与下方铭牌点亮；点击任一展框直接进入 /@名字 并开启轻逛展条。 */

import { PageSkeleton } from "@pol/ui-kit/page-state";
import { ArrowUpRight, Search, X } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import type { Exhibit } from "../model.ts";
import type { Env } from "./face.ts";
import { Back } from "./icons.tsx";
import { useNear, useResize } from "./lib/dom.ts";
import { Sigil, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import "./hall.css";

const STAGE_WIDTH = 1040;

function ExhibitAvatar({ ex, useFile }: { readonly ex: Exhibit; readonly useFile: Env["useFile"] }): ReactNode {
  const file = ex.avatar && "file" in ex.avatar ? ex.avatar.file : null;
  const src = useFile(file?.hash ?? "", file?.mime ?? "image/png");
  if (file && src) {
    return <img className="gh-av" src={src} alt="" width={20} height={20} />;
  }
  return <Sigil id={ex.owner} size={20} />;
}

function ExhibitCard({ ex, env }: { readonly ex: Exhibit; readonly env: Env }): ReactNode {
  const { face, g, t, go, useFile } = env;
  const frameRef = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.32);
  const [near, setNear] = useState(false);

  useResize(frameRef, () => {
    const w = frameRef.current?.clientWidth ?? 0;
    if (w > 0) setScale(w / STAGE_WIDTH);
  }, []);
  useNear(frameRef, "900px 0px", setNear);

  const open = (e: React.MouseEvent<HTMLAnchorElement>): void => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    face.enterExhibit();
    if (!e.defaultPrevented) {
      e.preventDefault();
      go(`/@${ex.handle}`);
    }
  };
  const enter = (): void => {
    face.enterExhibit();
  };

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

  const href = `/@${ex.handle}`;

  return (
    <article className="gh-card">
      <div className="gh-vitrine" ref={frameRef}>
        <div className="gh-stage-wrap" style={{ transform: `scale(${scale})` }} aria-hidden="true">
          {ex.kind === "garden" && ex.site && liteCtx ? (
            <div className="gh-stage-paper dr-read-frame" {...styleProps(ex.site.style)}>
              <div className="gh-stage-read dr-read">
                <div className="dr-article">
                  <SitePage pageId={ex.site.root} ctx={liteCtx} />
                </div>
              </div>
            </div>
          ) : ex.kind === "static" && ex.uploadSrc ? (
            near ? (
              <iframe
                className="gh-stage-iframe"
                src={ex.uploadSrc}
                title={`/@${ex.handle}`}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                tabIndex={-1}
                loading="lazy"
              />
            ) : (
              <div className="gh-stage-blank" />
            )
          ) : (
            <div className="gh-stage-blank" />
          )}
        </div>
        <a className="gh-hit" href={href} onPointerDown={enter} onClick={open}>
          <span className="gh-sr">
            {ex.name} (@{ex.handle})
          </span>
        </a>
      </div>

      <a className="gh-plaque" href={href} onPointerDown={enter} onClick={open}>
        <ExhibitAvatar ex={ex} useFile={useFile} />
        <span className="gh-name" dir="auto">
          {ex.name}
        </span>
        <span className="gh-handle">@{ex.handle}</span>
        {ex.kind === "static" ? <span className="gh-kind">HTML</span> : null}
        <ArrowUpRight className="gh-arrow" size={14} aria-hidden="true" />
      </a>
    </article>
  );
}

export function Hall({ env }: { readonly env: Env }): ReactNode {
  const { g, t, go } = env;
  const [query, setQuery] = useState("");
  const needle = query.trim().toLowerCase();
  const exhibits = g.exhibits ?? [];

  const items = useMemo(() => {
    if (!needle) return exhibits;
    return exhibits.filter(
      (ex) => ex.name.toLowerCase().includes(needle) || ex.handle.toLowerCase().includes(needle) || ex.bio.toLowerCase().includes(needle),
    );
  }, [exhibits, needle]);

  const myRoute = g.shown.kind === "static" && !g.shown.off ? "/garden/upload" : "/garden/edit";
  const gardenTitle = t("花园", { $ctx: "应用名：花园，一个人的网站" });

  return (
    <div className="frame gh-shell">
      <header className="gh-top">
        <div className="gh-top-left">
          <button type="button" className="gh-back" data-home="" aria-label={t("返回桌面")}>
            <Back />
          </button>
          <h1 className="gh-title">{gardenTitle}</h1>
          {g.read ? <span className="gh-count">{exhibits.length}</span> : null}
        </div>
        <div className="gh-top-right">
          <label className="gh-search">
            <Search size={14} className="gh-search-ico" aria-hidden="true" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("搜索…")}
              aria-label={t("搜索花园")}
            />
            {query ? (
              <button type="button" className="gh-search-clear" aria-label={t("清空搜索")} onClick={() => setQuery("")}>
                <X size={13} aria-hidden="true" />
              </button>
            ) : null}
          </label>
          <button type="button" className="gh-mine-btn" onClick={() => go(myRoute)}>
            {t("我的花园")}
          </button>
        </div>
      </header>

      <main className="gh-body">
        {!g.read ? (
          <PageSkeleton variant="gallery" label={gardenTitle} />
        ) : items.length === 0 ? (
          <div className="gh-empty">
            {needle ? (
              <>
                <p>{t("没有找到匹配的花园")}</p>
                <button type="button" className="gh-empty-btn" onClick={() => setQuery("")}>
                  {t("查看全部")}
                </button>
              </>
            ) : (
              <>
                <p>{t("展厅里还没有公开发布的花园")}</p>
                <button type="button" className="gh-mine-btn" onClick={() => go("/garden/edit")}>
                  {t("布置我的花园")}
                </button>
              </>
            )}
          </div>
        ) : (
          <section className="gh-grid" aria-label={gardenTitle}>
            {items.map((ex) => (
              <ExhibitCard key={ex.owner} ex={ex} env={env} />
            ))}
          </section>
        )}
      </main>
    </div>
  );
}

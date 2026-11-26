/* 花园展厅（/garden）：所有人已发布的真实个人网页，三列预加载画廊（1 列手机 / 2 列平板 / 3 列桌面）。
   - 第一格始终是「我的花园」：未创建时显示极简虚线 ＋ 框，有未发布草稿时显示草稿摘要卡，已发布时置顶自己的实时网页预览（并在列表其余位置去重）。
   - 顶栏精简为 左 ‹ 花园 计数 ｜ 右 搜索…，去掉重复的「我的花园」按钮。
   - 悬停克制、零位移：仅 1px 边框轻微加深；点击展框进入 /@名字 并开启轻逛展条。 */

import { PageSkeleton } from "@pol/ui-kit/page-state";
import { ArrowUpRight, Plus, Search, X } from "lucide-react";
import { type MouseEvent, type ReactNode, useMemo, useRef, useState } from "react";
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

function DraftAvatar({ env }: { readonly env: Env }): ReactNode {
  const { g, draft, useFile } = env;
  const file = draft.card.avatar && "file" in draft.card.avatar ? draft.card.avatar.file : null;
  const src = useFile(file?.hash ?? "", file?.mime ?? "image/png");
  if (file && src) {
    return <img className="gh-av" src={src} alt="" width={20} height={20} />;
  }
  return <Sigil id={g.me || "draft"} size={20} />;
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
    </div>
  );
}

function MyGardenCard({ ex, env }: { readonly ex: Exhibit | undefined; readonly env: Env }): ReactNode {
  const { face, g, draft, t, go, useFile } = env;
  const myRoute = g.shown.kind === "static" && !g.shown.off ? "/garden/upload" : "/garden/edit";
  const hasDraft = !ex && (draft.rev > 0 || (g.uploads.length > 0 && g.shown.off));

  // In a closed city (zumind 0184) nothing is published: the person's own site is one in the hall, and nothing leads to making one.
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
            <span className="gh-sr">{t("管理我的花园")}</span>
          </a>
        </div>
        <div className="gh-plaque-row">
          <a className="gh-plaque" href={myRoute} onClick={openStudio}>
            <ExhibitAvatar ex={ex} useFile={useFile} />
            <span className="gh-name">{t("我的花园")}</span>
            <span className="gh-handle">@{ex.handle}</span>
            {ex.kind === "static" ? <span className="gh-kind">HTML</span> : null}
          </a>
          <a
            className="gh-visit-btn"
            href={publicHref}
            aria-label={t("打开公开页")}
            title={t("打开公开页")}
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
    const title = draft.profile.name.trim() || t("我的花园");
    const bio = draft.profile.bio.trim() || t("点击继续编辑并发布");
    return (
      <article className="gh-card gh-card-mine">
        <div className="gh-vitrine gh-vitrine-draft">
          <span className="gh-draft-pill">{t("未发布草稿")}</span>
          <div className="gh-draft-copy">
            <span className="gh-draft-title" dir="auto">
              {title}
            </span>
            <span className="gh-draft-bio" dir="auto">
              {bio}
            </span>
          </div>
          <a className="gh-hit" href={myRoute} onClick={openStudio}>
            <span className="gh-sr">{t("继续编辑我的花园")}</span>
          </a>
        </div>
        <a className="gh-plaque" href={myRoute} onClick={openStudio}>
          <DraftAvatar env={env} />
          <span className="gh-name">{t("我的花园")}</span>
          <span className="gh-handle">{t("继续编辑")}</span>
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
        <span className="gh-add-label">{t("创建我的花园")}</span>
        <a className="gh-hit" href={myRoute} onClick={openStudio}>
          <span className="gh-sr">{t("创建我的花园")}</span>
        </a>
      </div>
      <a className="gh-plaque" href={myRoute} onClick={openStudio}>
        <span className="gh-name">{t("我的花园")}</span>
        <span className="gh-handle">{t("添加")}</span>
      </a>
    </article>
  );
}

function ExhibitCard({ ex, env }: { readonly ex: Exhibit; readonly env: Env }): ReactNode {
  const { face, go, useFile } = env;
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

  return (
    <article className="gh-card">
      <div className="gh-vitrine">
        <VitrineStage ex={ex} env={env} />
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
  const { g, t } = env;
  const [query, setQuery] = useState("");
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

  const gardenTitle = t("花园", { $ctx: "应用名：花园，一个人的网站" });
  const fallbackHead = (
    <>
      <button type="button" className="gh-back" data-home="" aria-label={t("返回桌面")}>
        <Back />
      </button>
      <h1 className="gh-title">{gardenTitle}</h1>
    </>
  );

  return (
    <div className="frame gh-shell">
      <header className="gh-top">
        <div className="gh-top-left">
          {(env.renderFactorySlot
            ? env.renderFactorySlot(
                "city.switcher",
                { title: gardenTitle, picture: { app: { icon: "p-garden", color: "green" } } },
                { fallback: fallbackHead },
              )
            : null) ?? fallbackHead}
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
        </div>
      </header>

      <main className="gh-body">
        {!g.read ? (
          <PageSkeleton variant="gallery" label={gardenTitle} />
        ) : needle && items.length === 0 ? (
          <div className="gh-empty">
            <p>{t("没有找到匹配的花园")}</p>
            <button type="button" className="gh-empty-btn" onClick={() => setQuery("")}>
              {t("查看全部")}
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

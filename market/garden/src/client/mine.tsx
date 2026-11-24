/* 打开花园时（/garden）：发布过的看对外展示的那一版，和访客看到的一样（仅自己可见了的看撤下前的那一版，标明仅自己可见）；
   上传的网页套在框里看；都没有的先挑用编辑器还是上传网页。/garden/write 去编辑器。 */
import { type ReactNode, useEffect, useLayoutEffect, useRef } from "react";
import type { GardenView, Published } from "../model.ts";
import type { Env } from "./face.ts";
import { Back } from "./icons.tsx";
import { pageOf } from "./lib/blocks.ts";
import { Crumbs, Sign, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import { PLOT_SANDBOX, StaticPreview } from "./upload.tsx";

/** Someone's garden as the page has it; a person not read yet has nothing. */
export const viewOf = (env: Env, owner: string): GardenView =>
  env.g.people.get(owner) ?? { status: env.g.read ? "ok" : "loading", owner, site: null, card: null, profile: {}, plots: new Map() };

/* 个人网站返回应用首页 */
function Home({ env }: { readonly env: Env }): ReactNode {
  return (
    <a className="dr-rhome" href="/" aria-label={env.t("返回桌面")}>
      <Back />
    </a>
  );
}

/* 我名下：上传的网页套框看（仅自己可见了的按指纹取回来看），不然是我的花园，和访客看到的一样 */
export function Person({ env }: { readonly env: Env }): ReactNode {
  const { g } = env;
  const owner = g.me;
  const name = g.handle || g.short;
  const { plots, hidden } = viewOf(env, owner);
  if (hidden?.body.kind === "static") return <PlotFrame env={env} owner={owner} files={hidden.body.files ?? {}} title={`/@${name}`} mine />;
  /* pol 的主机把上传网页放在 /.well-known/pol-garden/site/<名字>/ 下（packages/garden host.ts），每个回应都带 sandbox */
  if (plots.get("") === "static")
    return (
      <PlotFrame
        env={env}
        owner={owner}
        src={`/.well-known/pol-garden/site/${encodeURIComponent(name)}/`}
        title={`/@${name}`}
        mine={owner.slice(0, 16) === g.short}
      />
    );
  return <Reader env={env} gardenKey={owner} pageId="" base={`/@${name}`} />;
}

/* 代码网站：套在框里看。服务器给的每个回应都带 sandbox，框也再关一层：碰不到这个页面、存储和钥匙。
   files：我自己仅自己可见了的那一版，按指纹取回来看，顶上标明仅自己可见 */
function PlotFrame({
  env,
  owner,
  src = "",
  title,
  mine = false,
  files = null,
}: {
  readonly env: Env;
  readonly owner: string;
  readonly src?: string;
  readonly title: string;
  readonly mine?: boolean;
  readonly files?: unknown;
}): ReactNode {
  const { t, go, ask } = env;
  const { profile } = viewOf(env, owner);
  const label = profile?.name || t("花园", { $ctx: "应用名：花园，一个人的网站" });
  return (
    <div className="frame dr-read-frame dr-plot">
      <header className="dr-rhead">
        {mine ? (
          <button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")}>
            <Back />
          </button>
        ) : (
          <Home env={env} />
        )}
        <span className="dr-site" dir="auto">
          {label}
        </span>
        {mine ? (
          <>
            <a className="dr-mine" href="/garden/write">
              {t("编辑", { $ctx: "链接：改自己的花园" })}
            </a>
            <button type="button" className="dr-mine" onClick={() => go("/garden/upload")}>
              {t("更新", { $ctx: "按钮：给这个地块再上传一个文件夹" })}
            </button>
            <button type="button" className="dr-btn" onClick={() => void ask({ kind: "more", pageId: "", form: "static" })}>
              {t("更多")}
            </button>
          </>
        ) : null}
      </header>
      {files ? (
        <>
          <p className="dr-card-hint dr-hidden" role="note">
            {t("仅自己可见")}
          </p>
          <StaticPreview env={env} files={files} title={title} />
        </>
      ) : (
        <iframe className="dr-plot-frame" src={src} title={title} sandbox={PLOT_SANDBOX} referrerPolicy="no-referrer" />
      )}
    </div>
  );
}

/* 一片花园，和访客页、阅读副本同一套画法（site.tsx）。base：这片花园在地址栏里的样子，/@<名字>；花园里的链接照它走 */
function Reader({
  env,
  gardenKey,
  pageId,
  base,
}: {
  readonly env: Env;
  readonly gardenKey: string;
  readonly pageId: string;
  readonly base: string;
}): ReactNode {
  const { t, g } = env;
  const { status, site, owner, hidden } = viewOf(env, gardenKey);
  const top = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    void pageId;
    void gardenKey;
    if (top.current) top.current.scrollTop = 0;
  }, [pageId, gardenKey]);
  const prefix = gardenKey.slice(0, 16);
  const mine = prefix === g.short;
  const home = base || `/@${prefix}`;
  /* 这片花园画在里面那一层（主题落在它上面） */
  const shell = (body: ReactNode, s: Published | null): ReactNode => (
    <div className="frame dr-reader" ref={top}>
      <div className="dr-read-frame" {...(s ? styleProps(s.style) : {})}>
        <div className="dr-read">
          <header className="dr-rhead">
            <Home env={env} />
            {s ? (
              <a className="dr-site" href={home}>
                {s.pages[s.root]?.title || s.name || t("未命名")}
              </a>
            ) : (
              <span className="dr-site" />
            )}
            {mine ? (
              <a className="dr-mine" href="/garden/write">
                {t("编辑", { $ctx: "链接：改自己的花园" })}
              </a>
            ) : null}
          </header>
          {hidden ? (
            <p className="dr-card-hint dr-hidden" role="note">
              {t("仅自己可见")}
            </p>
          ) : null}
          {body}
        </div>
      </div>
    </div>
  );
  if (!site) return shell(<p className="dr-none">{status === "loading" ? t("打开中…") : t("暂无内容")}</p>, null);
  if (site.off) return shell(<p className="dr-none">{t("已下架")}</p>, null);
  return shell(<Version env={env} site={site} pageId={pageId} home={home} owner={owner} />, site);
}

function Version({
  env,
  site,
  pageId,
  home,
  owner,
}: {
  readonly env: Env;
  readonly site: Published;
  readonly pageId: string;
  readonly home: string;
  readonly owner: string;
}): ReactNode {
  const { t } = env;
  const href = (p: string): string => home + (p === site.root ? "" : `/${p}`);
  const ctx: SiteCtx = {
    site,
    href,
    useImg: env.useFile,
    mimeOf: (cid) => env.g.types.get(cid) ?? "application/octet-stream",
    t,
  };
  const id = pageOf(site, pageId) ? pageId : site.root;
  return (
    <>
      <div>
        <Crumbs site={site} pageId={id} href={href} t={t} />
      </div>
      <article className="dr-article">
        <SitePage pageId={id} ctx={ctx} />
      </article>
      <div>
        <Sign site={site} sigil={owner || site.by} t={t} />
      </div>
    </>
  );
}

/* 第一次打开花园：用编辑器排块，还是上传网页。只是挑去哪一份，不签名；顶上和别的应用一样有回桌面的「‹」 */
export function Choose({ env }: { readonly env: Env }): ReactNode {
  const { t, go } = env;
  return (
    <div className="frame dr-read-frame">
      <div className="dr-read">
        <header className="dr-rhead">
          <button type="button" className="dr-rhome" data-home="" aria-label={t("返回桌面")}>
            <Back />
          </button>
          <span className="dr-site" />
        </header>
        <div className="dr-choose">
          <div className="dr-choose-actions" data-garden-guide="choice">
            <div className="dr-choose-opt">
              <button type="button" className="btn primary" onClick={() => go("/garden/edit")}>
                {t("自己排版", { $ctx: "按钮：第一次打开花园，选用编辑器一块块排自己的页面" })}
              </button>
              <p className="meta">{t("像写文档一样，点字就改", { $ctx: "说明：自己排版那一项下面的小字" })}</p>
            </div>
            <div className="dr-choose-opt">
              <button type="button" className="btn" onClick={() => go("/garden/upload")}>
                {t("上传网页", { $ctx: "按钮：第一次打开花园，选上传自己做好的网页（一个文件夹）" })}
              </button>
              <p className="meta">{t("把做好的网页传上来", { $ctx: "说明：上传网页那一项下面的小字" })}</p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

/* /garden/write：去编辑器（pol 没有跨设备草稿和准备稿要先对，直接去） */
export function StartEditing({ env }: { readonly env: Env }): ReactNode {
  const { t, go } = env;
  useEffect(() => {
    go("/garden/edit");
  }, [go]);
  return (
    <div className="empty" role="status">
      <a href="/garden">{t("返回")}</a>
      <p>{t("打开中…")}</p>
    </div>
  );
}

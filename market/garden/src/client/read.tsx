/* 访客页 /@名字[/页面]：一个人发布的花园，网站的名字、面包屑、一页、谁签的和哪天（V0.2 src/garden/read.js 的画法，read.css、themes.css 的样子）。
   填在花园那一页（`packages/garden` 的界面插件）留的位置 garden.reader 里，sub 是 /@ 后面的那一截：名字，然后是页面。主人是谁先问城的主机（open），网站读这台设备上的记录；
   图片、视频按 CID 经 useFile 取。主题落在这一页自己的框上，不落在整页的 body 上。 */
import { type ReactNode, useEffect, useState } from "react";
import type { GardenModel, Opened, Published } from "../model.ts";
import type { T } from "./face.ts";
import { pageOf } from "./lib/blocks.ts";
import { Crumbs, Sign, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import { PLOT_SANDBOX } from "./upload.tsx";
import "./read.css";
import "./themes.css";

/** What the visitor's page is handed: who holds a name, and what they published. */
export interface ReadFace {
  readonly open: GardenModel["open"];
}

export interface ReadProps {
  readonly sub: string;
  readonly open: GardenModel["open"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly t: T;
}

const GARDEN = (t: T): string => t("花园", { $ctx: "应用名：花园，一个人的网站" });
const CITY = (t: T): string => t("城", { $ctx: "访客页右上角的链接：回到这个应用（城）的首页" });

export function ReadPage({ sub, open, useFile, t }: ReadProps): ReactNode {
  const [name = "", page = ""] = String(sub || "")
    .replace(/^@/, "")
    .split("/");
  const [got, setGot] = useState<(Opened & { readonly error?: string }) | null>(null);
  useEffect(() => {
    let alive = true;
    setGot(null);
    open(name).then(
      (x) => {
        if (alive) setGot(x);
      },
      (err: unknown) => {
        if (alive) setGot({ owner: undefined, site: null, error: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      alive = false;
    };
  }, [open, name]);

  const none = (text: string): ReactNode => (
    <div className="dr-read-page dr-read-frame">
      <div className="dr-read">
        <p className="dr-none">{text}</p>
      </div>
    </div>
  );
  if (!got) return none(t("打开中…"));
  if (got.error !== undefined) return none(t("无法连接"));
  if (!got.owner) return none(t("未找到花园"));
  if (got.upload) {
    // An uploaded site, in a frame: the host sandboxes every answer, the frame once more.
    const rest = String(sub || "")
      .replace(/^@/, "")
      .split("/")
      .slice(1)
      .map(encodeURIComponent)
      .join("/");
    return (
      <div className="dr-read-page dr-plot">
        <header className="dr-rhead">
          <span className="dr-site" dir="auto">
            {got.upload.name || GARDEN(t)}
          </span>
          <a className="dr-city" href="/">
            {CITY(t)}
          </a>
        </header>
        <iframe
          className="dr-plot-frame"
          src={got.upload.src + rest}
          title={`/@${name}`}
          sandbox={PLOT_SANDBOX}
          referrerPolicy="no-referrer"
        />
      </div>
    );
  }
  const site = got.site;
  if (!site) return none(t("此花园暂无内容"));
  if (site.off)
    return (
      <div className="dr-read-page dr-read-frame">
        <div className="dr-read">
          <header className="dr-rhead">
            <a className="dr-trail-back" href="/">
              {CITY(t)}
            </a>
          </header>
          <p className="dr-none">{t("已取消发布")}</p>
        </div>
      </div>
    );
  return <Site site={site} name={name} page={page} useFile={useFile} t={t} />;
}

function Site({
  site,
  name,
  page,
  useFile,
  t,
}: {
  readonly site: Published;
  readonly name: string;
  readonly page: string;
  readonly useFile: ReadProps["useFile"];
  readonly t: T;
}): ReactNode {
  const base = `/@${name}`;
  const id = pageOf(site, page) ? page : site.root;
  const href = (p: string): string => base + (p === site.root ? "" : `/${p}`);
  const ctx: SiteCtx = {
    site,
    href,
    useImg: (cid) => useFile(cid, site.files[`/media/${cid}`]?.mime ?? "application/octet-stream") ?? "",
    t,
  };
  const title = site.pages[site.root]?.title || site.name || GARDEN(t);
  return (
    <div className="dr-read-page dr-read-frame" {...styleProps(site.style)}>
      <div className="dr-read">
        <header className="dr-rhead">
          <a className="dr-site" href={href(site.root)}>
            {title}
          </a>
          <a className="dr-city" href="/">
            {CITY(t)}
          </a>
        </header>
        <Crumbs site={site} pageId={id} href={href} t={t} />
        <article className="dr-article">
          <SitePage pageId={id} ctx={ctx} />
        </article>
        <Sign site={site} sigil={site.by} t={t} />
      </div>
    </div>
  );
}

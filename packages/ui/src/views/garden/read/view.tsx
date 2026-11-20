// A visitor's page at /@name[/page]: V0.2's src/garden/read.js, drawn the way
// that page drew a published garden (the site's name, the crumbs, the page,
// who signed it and when), in its styles (read.css, themes.css). V0.2 fetched
// and checked the records itself; here 园地 hands it a GardenReader
// (@pol/app-kit/views/garden), which reads them, and `sub` is what follows
// /@: the name, then the page. A picture or a video is shown by its CID
// through os.file (V0.2 fetched it from its server by its hash). The theme
// sits on this page's own frame, not on the document's body.

import type { GardenReader, Published, Unpublished } from "@pol/app-kit/views/garden";
import { type ReactNode, useEffect, useState } from "react";
import type { ViewOs } from "../../../os.ts";
import { domain } from "../../../v02/lib/i18n.js";
import { sigil } from "../../../v02/lib/sigil.js";
import { escHtml, pageOf } from "../lib/garden.js";
import { crumbsHtml, pageHtml, signHtml, styleProps } from "../lib/garden-html.js";
import "./read.css";
import "./themes.css";

const t = domain("os");
const GARDEN = (): string => t("园地", { $ctx: "应用名：园地，一个人的网站" });

type Opened = Awaited<ReturnType<GardenReader["open"]>>;
/** What a frame around an uploaded site lets it do (view.jsx PlotFrame): scripts and forms, never this page's origin. */
const PLOT_SANDBOX = "allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-modals allow-downloads";

/** The theme's attributes, as React props: data-theme, data-font, data-accent, and the chosen colours as a style. */
function themed(style: Published["style"]): Record<string, unknown> {
  const { style: css, ...rest } = styleProps(style || {}) as Record<string, string>;
  return {
    ...rest,
    ...(css ? { style: Object.fromEntries(css.split(";").map((x) => [x.slice(0, x.indexOf(":")), x.slice(x.indexOf(":") + 1)])) } : {}),
  };
}

/** The files a version's pages and cover show, by CID, with their media types. */
function mediaOf(site: Published): Map<string, string | undefined> {
  const out = new Map<string, string | undefined>();
  const add = (m: unknown): void => {
    if (typeof m === "string" && m !== "") out.set(m, site.files[`/media/${m}`]?.mime);
  };
  for (const page of Object.values(site.pages)) {
    for (const b of page.blocks) {
      add(b.props?.media);
      add(b.props?.orig);
    }
  }
  add(site.style?.cover?.media);
  return out;
}

/** Addresses for a site's files, from this device or the city's host (os.file); let go when the page goes. */
function useMedia(os: Pick<ViewOs, "file">, site: Published | Unpublished | null | undefined): ReadonlyMap<string, string> {
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    setUrls(new Map());
    if (!site || site.off) return undefined;
    let gone = false;
    const releases: (() => void)[] = [];
    for (const [cid, type] of mediaOf(site)) {
      os.file(cid, type).then(
        (shown) => {
          if (!shown) return;
          if (gone) return shown.release();
          releases.push(shown.release);
          setUrls((was) => new Map(was).set(cid, shown.url));
        },
        () => undefined,
      );
    }
    return () => {
      gone = true;
      for (const release of releases) release();
    };
  }, [os, site]);
  return urls;
}

export function ReadView({ os, api, sub }: { readonly os: Pick<ViewOs, "file">; readonly api: GardenReader; readonly sub: string }): ReactNode {
  const [name = "", page = ""] = String(sub || "")
    .replace(/^@/, "")
    .split("/");
  const [got, setGot] = useState<Opened | null>(null);
  useEffect(() => {
    let alive = true;
    setGot(null);
    api.open(name).then(
      (x) => alive && setGot(x),
      (err: unknown) => alive && setGot({ owner: undefined, site: null, error: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      alive = false;
    };
  }, [api, name]);
  const urls = useMedia(os, got?.site);

  const none = (text: string): ReactNode => (
    <div className="dr-read-page">
      <p className="dr-none">{text}</p>
    </div>
  );
  if (!got) return none(t("打开中…"));
  if (got.error !== undefined) return none(t("无法连接"));
  if (!got.owner) return none(t("未找到园地"));
  if (got.upload) {
    // An uploaded site, in a frame as V0.2's PlotFrame showed one: the host sandboxes every answer, the frame once more.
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
            {got.upload.name || GARDEN()}
          </span>
          <a className="dr-city" href="/">
            {t("城", { $ctx: "访客页右上角的链接：回到这个应用（城）的首页" })}
          </a>
        </header>
        <iframe className="dr-plot-frame" src={got.upload.src + rest} title={`/@${name}`} sandbox={PLOT_SANDBOX} referrerPolicy="no-referrer" />
      </div>
    );
  }
  const site = got.site;
  if (!site) return none(t("此园地暂无内容"));
  if (site.off)
    return (
      <div className="dr-read-page">
        <header className="dr-rhead">
          <a className="dr-trail-back" href="/">
            {t("城", { $ctx: "访客页右上角的链接：回到这个应用（城）的首页" })}
          </a>
        </header>
        <p className="dr-none">{t("已取消发布")}</p>
      </div>
    );
  const base = `/@${name}`;
  const id = pageOf(site, page) ? page : site.root;
  const href = (p: string): string => base + (p === site.root ? "" : `/${p}`);
  const img = (m: string): string => (m ? site.media.get(m) || urls.get(m) || "" : "");
  const title = site.pages[site.root]?.title || site.name || GARDEN();
  const html =
    `<header class="dr-rhead"><a class="dr-site" href="${escHtml(href(site.root))}"></a><a class="dr-city" href="/"></a></header>` +
    crumbsHtml(site, id, href) +
    `<article class="dr-article">${pageHtml(site, id, { href, img })}</article>` +
    signHtml(site, { sigil: sigil(site.by, 22) });
  return (
    <div className="dr-read-page" {...themed(site.style)}>
      <div
        ref={(el) => {
          if (!el) return;
          // The site's name and the way back are text, set as text.
          const at = el.querySelector(".dr-site");
          if (at) at.textContent = title;
          const city = el.querySelector(".dr-city");
          if (city) city.textContent = t("城", { $ctx: "访客页右上角的链接：回到这个应用（城）的首页" });
        }}
        // biome-ignore lint/security/noDangerouslySetInnerHtml: V0.2's garden-html.js escapes every text it puts into the page
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </div>
  );
}

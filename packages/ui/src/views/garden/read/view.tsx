// A visitor's page at /@name[/page]: V0.2's src/garden/read.js, drawn the way
// that page drew a published garden (the site's name, the crumbs, the page,
// who signed it and when), in its styles (read.css, themes.css). V0.2 fetched
// and checked the records itself; here whoever draws the page hands it a
// GardenReader (@pol/app-kit/views/garden), which reads them, and `sub` is
// what follows /@: the name, then the page. The theme sits on this page's
// own frame, not on the document's body.

import type { GardenReader, Published } from "@pol/app-kit/views/garden";
import { type ReactNode, useEffect, useState } from "react";
import { domain } from "../../../v02/lib/i18n.js";
import { sigil } from "../../../v02/lib/sigil.js";
import { escHtml, pageOf } from "../lib/garden.js";
import { crumbsHtml, pageHtml, signHtml, styleProps } from "../lib/garden-html.js";
import "./read.css";
import "./themes.css";

const t = domain("os");
const GARDEN = (): string => t("园地", { $ctx: "应用名：园地，一个人的网站" });

type Opened = Awaited<ReturnType<GardenReader["open"]>>;

/** The theme's attributes, as React props: data-theme, data-font, data-accent, and the chosen colours as a style. */
function themed(style: Published["style"]): Record<string, unknown> {
  const { style: css, ...rest } = styleProps(style || {}) as Record<string, string>;
  return {
    ...rest,
    ...(css ? { style: Object.fromEntries(css.split(";").map((x) => [x.slice(0, x.indexOf(":")), x.slice(x.indexOf(":") + 1)])) } : {}),
  };
}

export function ReadView({ api, sub }: { readonly api: GardenReader; readonly sub: string }): ReactNode {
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

  const none = (text: string): ReactNode => (
    <div className="dr-read-page">
      <p className="dr-none">{text}</p>
    </div>
  );
  if (!got) return none(t("打开中…"));
  if (got.error !== undefined) return none(t("无法连接"));
  if (!got.owner) return none(t("未找到园地"));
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
  const img = (m: string): string => (m ? site.media.get(m) || api.media(site.by, m) : "");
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

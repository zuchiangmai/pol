import { recordCodeMap, recordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { sha256, toHex } from "@pol/zu";
import { Fragment, type ReactNode } from "react";
import type { Block, Page, Proofs, Run, SiteStyle } from "../model.ts";
import type { T } from "./face.ts";
import { type Nested, nest, PROOF, pageOf, pathTo, propsOf, type Tree, videoEmbed } from "./lib/blocks.ts";
import { brandOf, type Found, P } from "./lib/brands.ts";

/** A site as it is drawn: its pages, and what its home page and its proof blocks need. */
export interface Drawn extends Tree {
  readonly name?: string;
  readonly profile?: { readonly name?: string };
  readonly style?: SiteStyle;
  readonly proofs?: Proofs;
}

/** How a site is drawn here: where each page is, and how a file of it is shown. */
export interface SiteCtx {
  readonly site: Drawn;
  /** The address of one of the site's pages. */
  readonly href: (pageId: string) => string;
  /** An address for a file of the site, by its CID; "" while it cannot be had. Called as a hook, once in each picture. */
  readonly useImg: (cid: string, mime: string) => string | undefined;
  readonly mimeOf?: (cid: string) => string;
  /** Small, as a theme's card draws the home page: no player, no original picture. */
  readonly lite?: boolean;
  readonly eventHref?: (id: string, title?: string) => string;
  readonly channelHref?: (id: string, title?: string) => string;
  readonly t: T;
}

const untitled = (t: T): string => t("Untitled", { $ctx: "When no title is set" });
const nameOf = (site: Drawn, id: string, t: T): string =>
  site.pages[id]?.title || (id === site.root ? site.name || site.profile?.name : "") || untitled(t);

const still = (): void => {};
const outside = (href: string): boolean => !href.startsWith("/");
const linkAttrs = (href: string): { href: string; target?: string; rel?: string } =>
  outside(href) ? { href, target: "_blank", rel: "noopener noreferrer nofollow" } : { href };

const mimeOf = (ctx: SiteCtx, cid: string): string => ctx.mimeOf?.(cid) ?? "application/octet-stream";

function Runs({ runs }: { readonly runs: readonly Run[] | undefined }): ReactNode {
  let offset = 0;
  return (runs || []).map((r) => {
    const start = offset;
    offset += r.text.length + 1;
    let lineOffset = 0;
    let h: ReactNode = r.text.split("\n").map((part) => {
      const at = lineOffset;
      lineOffset += part.length + 1;
      return (
        <Fragment key={at}>
          {at ? <br /> : null}
          {part}
        </Fragment>
      );
    });
    if (r.strike) h = <s>{h}</s>;
    if (r.italic) h = <em>{h}</em>;
    if (r.bold) h = <strong>{h}</strong>;
    if (r.code) h = <code>{h}</code>;
    if (r.href) h = <a {...linkAttrs(r.href)}>{h}</a>;
    return <Fragment key={start}>{h}</Fragment>;
  });
}

/** A page of the site, as an icon. */
export function PageIcon(): ReactNode {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" aria-hidden="true">
      <path d="M5 2.75h6.5L15.25 6.5v10.75H5z" />
      <path d="M11.25 2.75V6.75h4" />
      <path d="M7.5 10h5M7.5 13h5" strokeLinecap="round" />
    </svg>
  );
}

export function BrandIcon({ b, size = 36 }: { readonly b: Found; readonly size?: number }): ReactNode {
  const path = P[b.key];
  return (
    <svg className="dr-brand-ico" viewBox="0 0 24 24" width={size} height={size} aria-hidden="true">
      <rect width="24" height="24" rx="6" fill={b.color} />
      {path ? (
        <path fill="#FFFFFF" d={path} transform="translate(6 6) scale(.5)" />
      ) : (
        <text x="12" y="16.2" textAnchor="middle" fontFamily="Helvetica, Arial, sans-serif" fontWeight="700" fontSize="11" fill="#FFFFFF">
          {b.mark || b.name.slice(0, 1)}
        </text>
      )}
    </svg>
  );
}

export function Sigil({ id, size = 36 }: { readonly id: string; readonly size?: number }): ReactNode {
  const hex = toHex(sha256(new TextEncoder().encode(String(id))));
  const b = (i: number): number => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16) || 0;
  const hue = Math.round((b(0) / 256) * 360);
  const cells: ReactNode[] = [];
  for (let y = 0; y < 5; y++) {
    for (let x = 0; x < 3; x++) {
      if (b(1 + y * 3 + x) & 1) {
        cells.push(<rect key={`${x}.${y}`} x={x} y={y} width="1" height="1" />);
        if (x < 2) cells.push(<rect key={`${4 - x}.${y}`} x={4 - x} y={y} width="1" height="1" />);
      }
    }
  }
  return (
    <svg className="sigil" viewBox="-1 -1 7 7" width={size} height={size} aria-hidden="true">
      <rect x="-1" y="-1" width="7" height="7" rx="1.2" fill={`hsl(${hue} 40% 88%)`} />
      <g fill={`hsl(${hue} 50% 30%)`} shapeRendering="crispEdges">
        {cells}
      </g>
    </svg>
  );
}

function Video({ url, t }: { readonly url: string; readonly t: T }): ReactNode {
  const v = videoEmbed(url);
  if (!v)
    return (
      <p>
        <a className="dr-vlink" {...linkAttrs(url)}>
          {url}
        </a>
      </p>
    );
  // biome-ignore lint/a11y/useMediaCaption: a video a person put in their site has no captions to give; kept as the page drew it before the rewrite (test/screens/)
  if (v.kind === "file") return <video className="dr-video" src={v.src} controls preload="none" playsInline />;
  return (
    <div className="dr-video">
      <iframe
        src={v.src}
        title={t("Videos")}
        loading="lazy"
        allow="fullscreen; picture-in-picture; encrypted-media"
        allowFullScreen
        referrerPolicy="strict-origin-when-cross-origin"
        sandbox="allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox"
      />
    </div>
  );
}

const hostOf = (url: string): string => {
  try {
    const u = new URL(url);
    return u.hostname.replace(/^www\./, "") + (u.pathname.length > 1 ? u.pathname : "");
  } catch {
    return url;
  }
};
const dayOf = (ts: number, tz = "UTC"): string => {
  try {
    return fmt.dateTime(ts, { dateStyle: "long", timeZone: tz });
  } catch {
    return "";
  }
};

function Bookmark({ p, src, t }: { readonly p: Readonly<Record<string, unknown>>; readonly src: string; readonly t: T }): ReactNode {
  const url = String(p.url ?? "");
  const host = hostOf(url);
  const br = brandOf(url, t);
  const pTitle = typeof p.title === "string" ? p.title : "";
  const title = pTitle || (br ? br.handle || br.name : host);
  const site = typeof p.site === "string" ? p.site : "";
  const foot = br
    ? [br.name, br.handle && br.handle !== title ? br.handle : ""].filter(Boolean).join(" · ")
    : site && pTitle !== site
      ? `${site} · ${host}`
      : host;
  const size = p.w && p.h ? { width: Number(p.w), height: Number(p.h) } : {};
  return (
    <a className={`dr-bookmark${br ? " dr-brand" : ""}`} {...linkAttrs(url)}>
      {br ? <BrandIcon b={br} /> : null}
      <span className="dr-bm-text">
        <b>{title}</b>
        {p.desc ? <span className="dr-bm-desc">{String(p.desc)}</span> : null}
        <span className="dr-bm-host">{foot}</span>
      </span>
      {src ? (
        <span className="dr-bm-pic">
          <img src={src} {...size} alt="" loading="lazy" decoding="async" />
        </span>
      ) : null}
    </a>
  );
}
function MediaBookmark({
  p,
  media,
  ctx,
}: {
  readonly p: Readonly<Record<string, unknown>>;
  readonly media: string;
  readonly ctx: SiteCtx;
}): ReactNode {
  return <Bookmark p={p} src={ctx.useImg(media, mimeOf(ctx, media)) ?? ""} t={ctx.t} />;
}

const spanOf = (from: number, to: number): string =>
  from && to ? fmt.dateRange(from, to) : from ? fmt.date(from) : to ? fmt.date(to) : "";

export function Proof({
  type,
  proofs: given,
  t,
  eventHref,
  channelHref,
}: {
  readonly type: string;
  readonly proofs: Proofs | undefined;
  readonly t: T;
  readonly eventHref?: (id: string, title?: string) => string;
  readonly channelHref?: (id: string, title?: string) => string;
}): ReactNode {
  const proofs: Proofs = { stamps: [], cities: [], channels: [], programs: [], ...given };
  if (type === "stamps") {
    if (!proofs.stamps.length) return null;
    const stampCodes = recordCodeMap(proofs.stamps.map((s) => s.id));
    const toEvent = eventHref ?? ((id: string, title = "") => `/events/${recordSlug(id, title, stampCodes)}`);
    return (
      <ul className="dr-proof">
        {proofs.stamps.map((s) => (
          <li key={s.id}>
            <a {...linkAttrs(toEvent(s.id, s.title))}>{s.title}</a>
            <span>
              {dayOf(s.start, s.tz)}
              {s.hostName ? ` · ${t("Hosted by {name}", { name: s.hostName })}` : ""}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  if (type === "cities") {
    if (!proofs.cities.length) return null;
    return (
      <ul className="dr-proof">
        {proofs.cities.map((c) => (
          <li key={c.id}>
            <b>{c.name}</b>
            <span>{t("Resident", { $ctx: "Proof: I live in this city" })}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (type === "programs") {
    if (!proofs.programs.length) return null;
    return (
      <ul className="dr-proof">
        {proofs.programs.map((p) => (
          <li key={p.id}>
            <b>{p.title}</b>
            <span>{[p.city, spanOf(p.from, p.to)].filter(Boolean).join(" · ")}</span>
          </li>
        ))}
      </ul>
    );
  }
  if (!proofs.channels.length) return null;
  const chanCodes = recordCodeMap(proofs.channels.map((c) => c.id));
  const toChannel = channelHref ?? ((id: string, title = "") => `/archive/c/${recordSlug(id, title, chanCodes)}`);
  return (
    <ul className="dr-proof">
      {proofs.channels.map((c) => (
        <li key={c.id}>
          <a {...linkAttrs(toChannel(c.id, c.title))}>{c.title}</a>
        </li>
      ))}
    </ul>
  );
}
const proofShown = (type: string, proofs: Proofs | undefined): boolean => {
  const list = proofs?.[type as keyof Proofs];
  return Array.isArray(list) && list.length > 0;
};

function drawn(node: Nested, ctx: SiteCtx): boolean {
  const { b } = node;
  const p = propsOf(b);
  const own =
    b.type === "pageLink"
      ? !!pageOf(ctx.site, p.pageId)
      : b.type === "image"
        ? !!(p.src || p.media)
        : b.type === "video"
          ? !!(p.url || p.media)
          : PROOF.includes(b.type)
            ? proofShown(b.type, ctx.site.proofs)
            : ["paragraph", "heading", "quote", "codeBlock", "toggle", "divider", "bookmark", "table", ...LISTS].includes(b.type);
  return own || node.kids.some((k) => drawn(k, ctx));
}
const LISTS = ["bulletListItem", "numberedListItem", "checkListItem"];

function Under({ node, ctx }: { readonly node: Nested; readonly ctx: SiteCtx }): ReactNode {
  return node.kids.length && node.kids.some((k) => drawn(k, ctx)) ? (
    <div className="dr-indent">
      <Kids nodes={node.kids} ctx={ctx} />
    </div>
  ) : null;
}
function Only({ node, ctx }: { readonly node: Nested; readonly ctx: SiteCtx }): ReactNode {
  return node.kids.length ? <Kids nodes={node.kids} ctx={ctx} /> : null;
}

function Picture({
  node,
  src,
  pending,
  ctx,
}: {
  readonly node: Nested;
  readonly src: string;
  readonly pending?: boolean;
  readonly ctx: SiteCtx;
}): ReactNode {
  const p = propsOf(node.b);
  if (!src) {
    if (!pending) return <Only node={node} ctx={ctx} />;
    const ratio = p.w && p.h ? `${Number(p.w)} / ${Number(p.h)}` : undefined;
    return (
      <>
        <figure className="dr-img">
          <div className="dr-img-loading" style={ratio ? { aspectRatio: ratio } : undefined} aria-hidden="true" />
          {p.caption ? <figcaption>{String(p.caption)}</figcaption> : null}
        </figure>
        <Under node={node} ctx={ctx} />
      </>
    );
  }
  const size = p.w && p.h ? { width: Number(p.w), height: Number(p.h) } : {};
  const pic = <img src={src} {...size} alt={String(p.caption ?? "")} loading="lazy" decoding="async" />;
  return (
    <>
      <figure className="dr-img">
        {p.orig && !ctx.lite ? <Original cid={String(p.orig)} pic={pic} ctx={ctx} /> : pic}
        {p.caption ? <figcaption>{String(p.caption)}</figcaption> : null}
      </figure>
      <Under node={node} ctx={ctx} />
    </>
  );
}
function Original({ cid, pic, ctx }: { readonly cid: string; readonly pic: ReactNode; readonly ctx: SiteCtx }): ReactNode {
  const orig = ctx.useImg(cid, mimeOf(ctx, cid)) ?? "";
  return (
    <a className="dr-orig" href={orig || undefined} target="_blank" rel="noopener">
      {pic}
    </a>
  );
}
function MediaPicture({ node, media, ctx }: { readonly node: Nested; readonly media: string; readonly ctx: SiteCtx }): ReactNode {
  return <Picture node={node} src={ctx.useImg(media, mimeOf(ctx, media)) ?? ""} pending ctx={ctx} />;
}
function OwnVideo({ node, media, ctx }: { readonly node: Nested; readonly media: string; readonly ctx: SiteCtx }): ReactNode {
  const src = ctx.useImg(media, mimeOf(ctx, media)) ?? "";
  if (!src) return <Only node={node} ctx={ctx} />;
  return (
    <>
      {/* biome-ignore lint/a11y: kept as the page drew it before the rewrite (test/screens/) */}
      <video className="dr-video" src={src} controls preload="metadata" playsInline />
      <Under node={node} ctx={ctx} />
    </>
  );
}

function One({ node, ctx }: { readonly node: Nested; readonly ctx: SiteCtx }): ReactNode {
  const { b } = node;
  const p = propsOf(b);
  const wrap = (el: ReactNode): ReactNode => (
    <>
      {el}
      <Under node={node} ctx={ctx} />
    </>
  );
  switch (b.type) {
    case "paragraph":
      return wrap(
        b.content?.length ? (
          <p>
            <Runs runs={b.content} />
          </p>
        ) : (
          <p className="dr-gap" />
        ),
      );
    case "heading": {
      const H = `h${Math.min(4, Number(p.level) + 1)}` as "h2" | "h3" | "h4";
      return wrap(
        <H>
          <Runs runs={b.content} />
        </H>,
      );
    }
    case "quote":
      return wrap(
        <blockquote>
          <Runs runs={b.content} />
        </blockquote>,
      );
    case "codeBlock":
      return wrap(
        <pre className="dr-code">
          <code>{(b.content || []).map((r) => r.text).join("")}</code>
        </pre>,
      );
    case "toggle":
      return (
        <details className="dr-toggle">
          <summary>{b.content?.length ? <Runs runs={b.content} /> : "\u00a0"}</summary>
          {node.kids.length ? <Kids nodes={node.kids} ctx={ctx} /> : null}
        </details>
      );
    case "divider":
      return wrap(<hr />);
    case "video":
      if (ctx.lite) return wrap(<div className="dr-video" />);
      if (p.media) return <OwnVideo node={node} media={String(p.media)} ctx={ctx} />;
      return wrap(<Video url={String(p.url ?? "")} t={ctx.t} />);
    case "bookmark":
      return wrap(
        p.src || !p.media ? (
          <Bookmark p={p} src={String(p.src ?? "")} t={ctx.t} />
        ) : (
          <MediaBookmark p={p} media={String(p.media)} ctx={ctx} />
        ),
      );
    case "table": {
      const tableRows = (p.rows as string[][]).map((r, rowNum) => ({
        key: `r${rowNum}`,
        head: Boolean(p.head && rowNum === 0),
        cells: r.map((c, colNum) => ({ key: `c${colNum}`, value: c })),
      }));
      return wrap(
        <div className="dr-table">
          <table>
            <tbody>
              {tableRows.map((row) => (
                <tr key={row.key}>
                  {row.cells.map((cell) => (row.head ? <th key={cell.key}>{cell.value}</th> : <td key={cell.key}>{cell.value}</td>))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
    }
    case "pageLink": {
      const page = pageOf(ctx.site, p.pageId);
      if (!page) return <Only node={node} ctx={ctx} />;
      return wrap(
        <a className="dr-plink" href={ctx.href(String(p.pageId))}>
          <PageIcon />
          <span>{nameOf(ctx.site, String(p.pageId), ctx.t)}</span>
        </a>,
      );
    }
    case "image":
      if (p.src) return <Picture node={node} src={String(p.src)} ctx={ctx} />;
      return p.media ? <MediaPicture node={node} media={String(p.media)} ctx={ctx} /> : <Only node={node} ctx={ctx} />;
    case "stamps":
    case "cities":
    case "channels":
    case "programs":
      return wrap(
        <Proof
          type={b.type}
          proofs={ctx.site.proofs}
          t={ctx.t}
          {...(ctx.eventHref ? { eventHref: ctx.eventHref } : {})}
          {...(ctx.channelHref ? { channelHref: ctx.channelHref } : {})}
        />,
      );
    default:
      return <Only node={node} ctx={ctx} />;
  }
}

function Kids({ nodes, ctx }: { readonly nodes: readonly Nested[]; readonly ctx: SiteCtx }): ReactNode {
  const out: ReactNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i] as Nested;
    const ty = node.b.type;
    if (ty === "image" && !node.kids.length && nodes[i + 1]?.b.type === "image" && !nodes[i + 1]?.kids.length) {
      const group: ReactNode[] = [];
      while (i < nodes.length && nodes[i]?.b.type === "image" && !nodes[i]?.kids.length) {
        const one = nodes[i++] as Nested;
        group.push(<One key={one.b.id} node={one} ctx={ctx} />);
      }
      i--;
      out.push(
        <div key={`g${node.b.id}`} className="dr-images">
          {group}
        </div>,
      );
      continue;
    }
    if (!LISTS.includes(ty)) {
      out.push(<One key={node.b.id} node={node} ctx={ctx} />);
      continue;
    }
    const items: Nested[] = [];
    while (i < nodes.length && nodes[i]?.b.type === ty) items.push(nodes[i++] as Nested);
    i--;
    const li = (n: Nested): ReactNode => {
      const inner = (
        <>
          <Runs runs={n.b.content} />
          {n.kids.length ? <Kids nodes={n.kids} ctx={ctx} /> : null}
        </>
      );
      const checked = propsOf(n.b).checked === true;
      return ty === "checkListItem" ? (
        <li key={n.b.id} className={checked ? "done" : ""}>
          <input
            type="checkbox"
            disabled
            checked={checked}
            onChange={still}
            aria-label={
              checked ? ctx.t("Done", { $ctx: "Checkbox on a to-do item" }) : ctx.t("Not done", { $ctx: "Checkbox on a to-do item" })
            }
          />
          <div>{inner}</div>
        </li>
      ) : (
        <li key={n.b.id}>{inner}</li>
      );
    };
    const list = items.map(li);
    out.push(
      ty === "numberedListItem" ? (
        <ol key={`l${node.b.id}`}>{list}</ol>
      ) : (
        <ul key={`l${node.b.id}`} {...(ty === "checkListItem" ? { className: "dr-todo" } : {})}>
          {list}
        </ul>
      ),
    );
  }
  return out;
}

/** The theme's attributes, as React props: data-theme, data-font, data-accent, and the chosen colours as a style. */
export function styleProps(style: SiteStyle | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const c = style?.colors || {};
  if (style?.theme || style?.colors) out["data-theme"] = style.theme || "paper";
  if (style?.font) out["data-font"] = style.font;
  if (style?.accent) out["data-accent"] = style.accent;
  const vars = (["bg", "ink", "accent"] as const).filter((k) => /^#[0-9a-f]{6}$/i.test(c[k] || ""));
  if (vars.length) out.style = Object.fromEntries(vars.map((k) => [`--c-${k}`, c[k]]));
  return out;
}

function Cover({
  src,
  title,
  pending,
  w,
  h,
}: {
  readonly src: string;
  readonly title: ReactNode;
  readonly pending?: boolean;
  readonly w?: number | undefined;
  readonly h?: number | undefined;
}): ReactNode {
  const hasCover = Boolean(src || pending);
  if (!hasCover && !title) return null;
  const ratio = !src && w && h ? `${w} / ${h}` : undefined;
  return (
    <header className={`dr-hero${hasCover ? " has-cover" : ""}`}>
      {src ? (
        <div className="dr-cover">
          <img src={src} alt="" />
        </div>
      ) : pending ? (
        <div className="dr-cover dr-cover-loading" style={ratio ? { aspectRatio: ratio } : undefined} aria-hidden="true" />
      ) : null}
      {title}
    </header>
  );
}
function MediaCover({
  media,
  w,
  h,
  title,
  ctx,
}: {
  readonly media: string;
  readonly w?: number | undefined;
  readonly h?: number | undefined;
  readonly title: ReactNode;
  readonly ctx: SiteCtx;
}): ReactNode {
  return <Cover src={ctx.useImg(media, mimeOf(ctx, media)) ?? ""} pending w={w} h={h} title={title} />;
}

export function SitePage({ pageId, ctx }: { readonly pageId: string; readonly ctx: SiteCtx }): ReactNode {
  const { site } = ctx;
  const id = pageOf(site, pageId) ? pageId : site.root;
  const page = site.pages[id] as Page;
  const cover = id === site.root ? site.style?.cover : undefined;
  const secs: Nested[][] = [];
  for (const n of nest(page.blocks)) {
    const last = secs[secs.length - 1];
    if (!last || (n.b.type === "heading" && propsOf(n.b).level <= 2 && last.length)) secs.push([n]);
    else last.push(n);
  }
  const title = page.title || id !== site.root ? <h1>{page.title || untitled(ctx.t)}</h1> : null;
  return (
    <>
      {cover?.src || !cover?.media ? (
        <Cover src={cover?.src ?? ""} title={title} />
      ) : (
        <MediaCover media={cover.media} w={cover.w} h={cover.h} title={title} ctx={ctx} />
      )}
      {secs.map((sec) => (
        <section key={(sec[0] as Nested).b.id} className="dr-sec">
          <Kids nodes={sec} ctx={ctx} />
        </section>
      ))}
    </>
  );
}

export function Crumbs({
  site,
  pageId,
  href,
  t,
}: {
  readonly site: Drawn;
  readonly pageId: string;
  readonly href: (id: string) => string;
  readonly t: T;
}): ReactNode {
  const path = pathTo(site, pageOf(site, pageId) ? pageId : site.root);
  if (path.length < 2) return null;
  return (
    <nav className="dr-rcrumbs">
      {path.slice(0, -1).map((p) => (
        <Fragment key={p}>
          <a href={href(p)}>{nameOf(site, p, t)}</a>
          <span>/</span>
        </Fragment>
      ))}
    </nav>
  );
}

interface Signed {
  readonly id: string;
  readonly at: number;
  readonly by: string;
  readonly name?: string;
  readonly prev?: string;
  readonly cites?: readonly string[];
  readonly forks?: number;
  readonly proofs?: Proofs;
}

export function Sign({
  site,
  sigil,
  t,
  verified = true,
}: {
  readonly site: Signed;
  readonly sigil: string;
  readonly t: T;
  readonly verified?: boolean;
}): ReactNode {
  const day = dayOf(site.at, Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC");
  const rows = [
    [
      t("Signature", { $ctx: "Verification: the signature row" }),
      verified
        ? t("Verified", { $ctx: "Verification: the signature checked out" })
        : t("Not verified", { $ctx: "Verification: the signature was not checked" }),
    ],
    [t("Owner", { $ctx: "Verification: the owner of the website" }), site.by],
    [t("Current version"), site.id],
    site.prev ? [t("Previous version"), site.prev] : null,
    site.proofs && site.cites?.length
      ? [
          t("Proofs", { $ctx: "Verification: the proofs the website cites" }),
          t("{n, plural, one {# record, verified} other {# records, each verified}}", { n: site.cites.length }),
        ]
      : null,
    (site.forks ?? 1) > 1
      ? [
          t("Parallel versions", { $ctx: "Verification: several versions exist at the same time" }),
          t("{n, plural, one {# version; showing the latest} other {# versions side by side; showing the latest}}", { n: site.forks }),
        ]
      : null,
  ].filter((r): r is [string, string] => r !== null);
  return (
    <footer className="dr-sign">
      <div className="dr-signed">
        <Sigil id={sigil} size={22} />
        <span>{site.name || ""}</span>
        <span>·</span>
        <time dateTime={new Date(site.at).toISOString()}>{day}</time>
        <details className="dr-check">
          <summary className={`dr-verified${verified ? " ok" : ""}`} title={t("Verify")}>
            {verified ? `✓ ${t("Signature verified")}` : t("Signature not verified")}
          </summary>
          <dl>
            {rows.map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </details>
      </div>
    </footer>
  );
}

/** Blocks as the clipboard holds them: what other apps read (paragraphs, headings, lists), with the blocks as they are around it. */
export function Clip({ blocks, ctx }: { readonly blocks: readonly Block[]; readonly ctx: SiteCtx }): ReactNode {
  const shown = blocks.filter((b) => !PROOF.includes(b.type));
  return (
    <div data-sibian-blocks={JSON.stringify(blocks)}>
      <Kids nodes={nest(shown)} ctx={ctx} />
    </div>
  );
}

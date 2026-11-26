/* 访客页 /@名字[/页面]：一个人发布的花园或独立上传的静态网页。
   - 直接经外部链接打开时：整页只有这个人的网站，零城邦顶栏与导航（负责人 2026-11-22：「最小化网站的主体性」）。
   - 从花园展厅（/garden）点入时：底部居中浮现极轻逛展条（‹ @上一个 · 花园 i/N · @下一个 ›），支持左右方向键切换，离开即隐去。
   - 支持 ?v=<cid> 查看历史版本；/@nobody、离线、空花园或已撤下时给出清晰返回入口（返回花园 / 返回桌面）。
   - /@<DID>（档案馆里「你的花园」「花园」去的地址）：这个人发布了花园，就换成他名下的 /@名字；是这台设备上的本人、还没有花园，
     换成花园的首页 /garden，看很多人的花园（负责人 2026-11-26）。换的是这一条历史，返回不会再回到这里。 */

import type { Source } from "@pol/app-kit";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useState } from "react";
import type { Garden, GardenModel, Opened, Published } from "../model.ts";
import type { T } from "./face.ts";
import { pageOf } from "./lib/blocks.ts";
import { useDocument } from "./lib/dom.ts";
import { Crumbs, Sign, type SiteCtx, SitePage, styleProps } from "./site.tsx";
import { PLOT_SANDBOX } from "./upload.tsx";
import "./read.css";
import "./themes.css";

/** What the visitor's page is handed: who holds a name, what they published, and optional exhibition stroll state. */
export interface ReadFace {
  readonly hooks?: {
    readonly garden: Source<Garden>;
    readonly stroll: Source<boolean>;
  };
  readonly open: GardenModel["open"];
  readonly leaveStroll?: () => void;
  readonly versionParam?: () => string;
  /** Shows another address in place of this one, the same entry in history: where a person's page by their DID leads. */
  readonly replace?: (address: string) => void;
}

/** What the reader reads of the garden: the gardens published here, who is on this device, whether they have been read. */
export type ReadGarden = Pick<Garden, "exhibits" | "me" | "read">;

/**
 * Where /@<DID> leads: the garden under that person's name when they have published one; for the person on this
 * device who has none yet, the garden's home (/garden) and its many gardens. Undefined while the city's gardens are
 * not read here yet; null when it leads nowhere (someone else with no garden).
 */
export function leadOf(did: string, g: ReadGarden): string | null | undefined {
  if (!g.read) return undefined;
  const shown = g.exhibits.find((e) => e.owner === did);
  if (shown) return `/@${shown.handle}`;
  return did === g.me ? "/garden" : null;
}

export interface ReadProps {
  readonly sub: string;
  readonly open: GardenModel["open"];
  readonly useFile: (cid: string, type: string) => string | undefined;
  readonly useGarden?: <R>(selector: (g: ReadGarden) => R) => R;
  readonly useStroll?: <R>(selector: (on: boolean) => R) => R;
  readonly leaveStroll?: () => void;
  readonly versionParam?: () => string;
  readonly replace?: (address: string) => void;
  readonly go?: (path: string) => void;
  readonly t: T;
}

const useNoGarden = <R,>(selector: (g: ReadGarden) => R): R => selector({ exhibits: [], me: "", read: true });
const useNoStroll = <R,>(selector: (on: boolean) => R): R => selector(false);

export function ReadPage({
  sub,
  open,
  useFile,
  useGarden = useNoGarden,
  useStroll = useNoStroll,
  leaveStroll,
  versionParam,
  replace,
  go,
  t,
}: ReadProps): ReactNode {
  const [name = "", page = ""] = String(sub || "")
    .replace(/^@/, "")
    .split("/");
  const versionId = versionParam ? versionParam() : "";
  const strolling = useStroll((on) => on);
  const exhibits = useGarden((g) => g.exhibits ?? []);
  /* /@<DID>: where it leads, once the gardens are read; the move takes this address's place in history */
  const byDid = name.startsWith("did:") ? name : "";
  const lead = useGarden((g) => (byDid ? leadOf(byDid, g) : null));
  useLayoutEffect(() => {
    if (lead) (replace ?? go)?.(lead);
  }, [lead, replace, go]);

  const [got, setGot] = useState<(Opened & { readonly error?: string }) | null>(null);
  useEffect(() => {
    let alive = true;
    setGot(null);
    open(name, versionId || undefined).then(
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
  }, [open, name, versionId]);

  const idx = useMemo(() => {
    const lower = name.toLowerCase();
    return exhibits.findIndex((e) => e.handle.toLowerCase() === lower);
  }, [exhibits, name]);

  const prevEx = idx > 0 ? exhibits[idx - 1] : exhibits.length > 1 ? exhibits[exhibits.length - 1] : undefined;
  const nextEx = idx >= 0 && exhibits.length > 1 ? exhibits[(idx + 1) % exhibits.length] : undefined;

  // Prewarm adjacent exhibits in the background while strolling.
  useEffect(() => {
    if (!strolling) return;
    if (prevEx) void open(prevEx.handle).catch(() => undefined);
    if (nextEx) void open(nextEx.handle).catch(() => undefined);
  }, [strolling, prevEx, nextEx, open]);

  const jump = (handle: string): void => {
    const to = `/@${handle}`;
    if (go) go(to);
  };

  useDocument(
    "keydown",
    (e) => {
      if (!strolling || exhibits.length < 2) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement | null)?.isContentEditable) return;
      if (e.key === "ArrowLeft" && prevEx) {
        e.preventDefault();
        jump(prevEx.handle);
      } else if (e.key === "ArrowRight" && nextEx) {
        e.preventDefault();
        jump(nextEx.handle);
      }
    },
    [strolling, exhibits.length, prevEx?.handle, nextEx?.handle],
  );

  const strollPill =
    strolling && idx >= 0 && exhibits.length > 0 ? (
      <nav className="dr-stroll" aria-label={t("逛展导航")}>
        {prevEx ? (
          <a
            className="dr-stroll-btn"
            href={`/@${prevEx.handle}`}
            onClick={(e) => {
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              jump(prevEx.handle);
            }}
          >
            <ChevronLeft size={14} aria-hidden="true" />
            <span>@{prevEx.handle}</span>
          </a>
        ) : null}
        <a
          className="dr-stroll-home"
          href="/garden"
          onClick={(e) => {
            leaveStroll?.();
            if (!go || e.metaKey || e.ctrlKey) return;
            e.preventDefault();
            go("/garden");
          }}
        >
          <span>{t("花园", { $ctx: "应用名：花园，一个人的网站" })}</span>
          <span className="dr-stroll-pos">
            {idx + 1}/{exhibits.length}
          </span>
        </a>
        {nextEx ? (
          <a
            className="dr-stroll-btn"
            href={`/@${nextEx.handle}`}
            onClick={(e) => {
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              jump(nextEx.handle);
            }}
          >
            <span>@{nextEx.handle}</span>
            <ChevronRight size={14} aria-hidden="true" />
          </a>
        ) : null}
      </nav>
    ) : null;

  const fallback = (text: string): ReactNode => (
    <div className="dr-read-page dr-read-frame">
      <div className="dr-read dr-read-empty">
        <p className="dr-none">{text}</p>
        <div className="dr-none-links">
          <a
            className="dr-none-link"
            href="/garden"
            onClick={(e) => {
              leaveStroll?.();
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/garden");
            }}
          >
            {t("返回花园")}
          </a>
          <a
            className="dr-none-link"
            href="/"
            onClick={(e) => {
              leaveStroll?.();
              if (!go || e.metaKey || e.ctrlKey) return;
              e.preventDefault();
              go("/");
            }}
          >
            {t("返回桌面")}
          </a>
        </div>
      </div>
      {strollPill}
    </div>
  );

  if (!got || (byDid && lead !== null))
    return (
      <div className="dr-read-page dr-read-frame">
        <div className="dr-read">
          <PageSkeleton variant="reader" label={`@${name}`} />
        </div>
        {strollPill}
      </div>
    );
  if (got.error !== undefined) return fallback(t("无法连接"));
  if (!got.owner) return fallback(t("未找到花园"));
  if (got.upload) {
    const rest = String(sub || "")
      .replace(/^@/, "")
      .split("/")
      .slice(1)
      .map(encodeURIComponent)
      .join("/");
    return (
      <div className="dr-read-page dr-plot">
        <iframe
          className="dr-plot-frame"
          src={got.upload.src + rest}
          title={`/@${name}`}
          sandbox={PLOT_SANDBOX}
          referrerPolicy="no-referrer"
        />
        {strollPill}
      </div>
    );
  }
  const site = got.site;
  if (!site) return fallback(t("此花园暂无内容"));
  if (site.off) return fallback(t("已取消发布"));
  return (
    <>
      <Site site={site} name={name} page={page} useFile={useFile} t={t} />
      {strollPill}
    </>
  );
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
    useImg: useFile,
    mimeOf: (cid) => site.files[`/media/${cid}`]?.mime ?? "application/octet-stream",
    t,
  };
  return (
    <div className="dr-read-page dr-read-frame" {...styleProps(site.style)}>
      <div className="dr-read">
        <Crumbs site={site} pageId={id} href={href} t={t} />
        <article className="dr-article">
          <SitePage pageId={id} ctx={ctx} />
        </article>
        <Sign site={site} sigil={site.by} t={t} />
      </div>
    </div>
  );
}

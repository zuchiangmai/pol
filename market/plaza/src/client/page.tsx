// 广场's page, V0.2's wall (sibian-os src/apps/plaza/view.tsx) drawn the same:
// a bar floats at the top left (home, 广场, the city, how many residents);
// below it 接下来, the events coming up, in a row; below that the wall, one
// band per event, a date spine on the left (large and sticky when wide, one
// line when narrow) and the event's material on the right, laid out in rows
// of one height that fill the width (wall.ts). What a band cannot hold is
// told on its last tile as 还有 N 件. A tap on a piece opens it in the
// archive; the plaza enlarges nothing itself. A curator or coordinator also
// has 选择活动 and how many are presented; it opens a sheet (address
// /plaza/pick) listing every event with material, one key each. Laid out by
// the app's width (@container app >= 860px for the spine).
//
// pol's: a picture is a file, shown by its CID (useFile); V0.2's addresses in
// links are the layout's to follow; 居民 leads to the embassy's list of
// residents, which only coordinators have.
//
// Every component here is given props and nothing else: the plaza and the
// minute as hooks (usePlaza, useNow), the standard kit (useCity, useApps,
// useFile, go), the one action (show), Esc on the page (onEscape), and `t`
// for 广场's words. Where an event stands and what comes next are worked out
// here from the minute (when.ts); the snapshot changes only when records do.

import type { MainProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Band, Material, Plaza, PlazaModel } from "../model.ts";
import "./plaza.css";
import { layoutOf, type Placed, wallOf } from "./wall.ts";
import { lengthOf, soonOf, under, wall, wallFmt, whenOf } from "./when.ts";

/** What 广场's registration hands its page (index.ts): the plaza, the minute, the one action, and Esc on the page. */
export interface PlazaFace {
  readonly hooks: { readonly plaza: Source<Plaza>; readonly now: Source<number> };
  readonly show: PlazaModel["show"];
  /** Calls `fn` when Esc is pressed on the page, until what it returns is called. */
  readonly onEscape: (fn: () => void) => () => void;
}

export type PlazaProps = MainProps<PlazaFace, "plaza">;
type T = PlazaProps["t"];
type UseFile = PlazaProps["useFile"];

// The app is this wide before it has a date spine (the same number as plaza.css's @container).
const WIDE = 860;

/** A box that takes no room, around an icon (V0.2's Raw held these as SVG text). */
function Raw({ children }: { readonly children: ReactNode }): ReactNode {
  return <span style={{ display: "contents" }}>{children}</span>;
}

// The home icon: four squares.
const GRID = (
  <svg
    viewBox="0 0 24 24"
    width="20"
    height="20"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="4" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" />
    <rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" />
    <rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" />
  </svg>
);
// The arrow on the keys that lead on.
const NEXT = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.4"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m10 6 6 6-6 6" />
  </svg>
);
const PLAY = (
  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M6 3.5v17l14-8.5z" />
  </svg>
);
const CHECK = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="m5 12.5 4.5 4.5L19 7.5" />
  </svg>
);
const CLOSE = (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <path d="M6 6l12 12M18 6 6 18" />
  </svg>
);

// Words are taken inside functions: `t` comes with the props.
const kindName = (k: Material["kind"], t: T): string => (k === "file" ? t("文件") : k === "audio" ? t("录音") : t("文字"));
// The date spine: 11/11 and the weekday, in the event's own zone (as the event page writes it).
const mdOf = (b: Band): string => wallFmt(wall(b.start, b.tz), { month: "numeric", day: "numeric" });
const weekOf = (b: Band): string => wallFmt(wall(b.start, b.tz), { weekday: "short" });

// How wide the wall is: measures the material column of a band (.pz-gauge has the same columns as every band), and
// whether the page (`frame`) is wide enough for the date spine.
function useWall(frame: RefObject<HTMLDivElement | null>) {
  const ref = useRef<HTMLElement>(null);
  const [box, setBox] = useState({ w: 0, wide: false });
  useLayoutEffect(() => {
    const el = ref.current;
    const page = frame.current;
    if (!el || !page) return;
    const measure = (): void => {
      const w = el.clientWidth;
      const wide = page.clientWidth >= WIDE;
      // No width (hidden): keep the last one, so it comes back as it was.
      if (!w) return;
      setBox((old) => (old.w === w && old.wide === wide ? old : { w, wide }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    watch.observe(page);
    return () => watch.disconnect();
  }, [frame]);
  return [ref, box] as const;
}

export function PlazaPage({ usePlaza, useNow, useCity, useApps, useFile, go, sub, show, onEscape, t }: PlazaProps): ReactNode {
  const city = usePlaza((p) => p.city);
  const coming = usePlaza((p) => p.coming);
  const bands = usePlaza((p) => p.bands);
  const mine = usePlaza((p) => p.mine);
  const now = useNow((n) => n);
  const ready = useCity((c) => c.loaded);
  // pol: the city's residents are listed in the embassy, for its coordinators only; others get no link.
  const coordinator = useCity((c) => c.roles.includes("coordinator"));
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "plaza")?.title ?? "plaza");
  const frame = useRef<HTMLDivElement>(null);
  const [gauge, box] = useWall(frame);
  const picking = mine && sub === "pick";
  const walls = useMemo(() => wallOf(bands), [bands]);
  const soon = soonOf(coming, now);

  // When narrow the sheet covers the whole app: the wall below does not scroll with it.
  useLayoutEffect(() => {
    const el = frame.current;
    if (el && picking && el.clientWidth < WIDE) el.scrollTop = 0;
  }, [picking]);

  return (
    <div className="frame pz-frame" ref={frame}>
      <div className="pz">
        <header className="pz-bar">
          <button type="button" className="pz-home" data-home aria-label={t("返回桌面")}>
            <Raw>{GRID}</Raw>
          </button>
          <h1>{title}</h1>
          {city ? (
            <span className="pz-city" dir="auto">
              {city.name}
            </span>
          ) : null}
          {city ? (
            <span className="pz-count">
              <i className="pz-mark" />
              {t("{n} 位居民", { n: city.count })}
            </span>
          ) : null}
        </header>

        {soon.length ? (
          <section className="pz-soon">
            <h2>{t("接下来")}</h2>
            <div className="pz-soon-row">
              {soon.map((s) => (
                <a key={s.id} className="pz-soon-card" href={s.href}>
                  <time>
                    {whenOf(s, now, t("今天"), t("明天"))}
                    {under(s, now) ? <span className="pz-chip">{t("进行中")}</span> : null}
                  </time>
                  <b dir="auto">{s.title || t("未命名活动")}</b>
                  {s.place ? <small dir="auto">{s.place}</small> : null}
                </a>
              ))}
              <a className="pz-btn" href="/events">
                {t("全部活动")}
                <Raw>{NEXT}</Raw>
              </a>
            </div>
          </section>
        ) : null}

        {mine ? (
          <div className="pz-curate">
            <Button variant="primary" onClick={() => go("/plaza/pick")}>
              {t("选择活动")}
            </Button>
            <span>{t("已呈现 {n} 场", { n: walls.length })}</span>
          </div>
        ) : null}

        {/* The strip that measures the wall: the same columns as every band, taking no room. There even with no band, so a wall that appears later is measured. */}
        <div className="pz-band pz-gauge" aria-hidden="true">
          <i />
          <i ref={gauge} />
        </div>
        {walls.length ? (
          <div className="pz-wall">
            {walls.map((b, i) => (
              <BandView key={b.id} b={b} first={i === 0} w={box.w} wide={box.wide} now={now} useFile={useFile} t={t} />
            ))}
          </div>
        ) : (
          <p className="pz-empty">{city ? t("暂无呈现的活动") : ready ? t("暂无所在的城") : ""}</p>
        )}

        <nav className="pz-also">
          <a className="pz-btn" href="/archive">
            {t("档案馆")}
            <Raw>{NEXT}</Raw>
          </a>
          {/* V0.2's residents' page (/square) is not in pol: the embassy's list of residents, which coordinators see. */}
          {city && coordinator ? (
            <a className="pz-btn" href={`/embassy/${city.id}/people`}>
              {t("居民")}
              <Raw>{NEXT}</Raw>
            </a>
          ) : null}
        </nav>
      </div>
      {picking ? <Pick bands={bands} show={show} close={() => go("/plaza")} onEscape={onEscape} useFile={useFile} t={t} /> : null}
    </div>
  );
}

/** A picture by its CID, drawn once its bytes are at hand. */
function Pic({ cid, type, useFile }: { readonly cid: string; readonly type: string; readonly useFile: UseFile }): ReactNode {
  const url = useFile(cid, type);
  return url ? <img alt="" loading="lazy" draggable={false} src={url} /> : null;
}

// A link with no card picture: drawn as a line, its title and host, not as a tile with nothing in it.
const bareLink = (m: Material): boolean => m.kind === "link" && !m.pic;
// A link's host without www (as 档案馆 writes it); the address itself when it has none.
const hostOf = (url: string): string => /^https?:\/\/([^/?#:]+)/i.exec(url)?.[1]?.replace(/^www\./i, "") || url;
/** Where a link is from, and how many identical links it stands for. */
const siteOf = (m: Material, t: T): string =>
  [m.site || hostOf(m.url), m.n > 1 ? t("{n} 个链接", { n: m.n }) : ""].filter(Boolean).join(" · ");

interface BandProps {
  readonly b: Band;
  readonly first: boolean;
  readonly w: number;
  readonly wide: boolean;
  readonly now: number;
  readonly useFile: UseFile;
  readonly t: T;
}

// One band per event: the date on the left, its material in rows of one height on the right, its links with no
// picture in lines below them. What does not fit is told on the last tile.
function BandView({ b, first, w, wide, now, useFile, t }: BandProps): ReactNode {
  const [tiled, bare] = useMemo(() => {
    const lines = b.mats.filter(bareLink);
    return [lines.length ? { mats: b.mats.filter((m) => !bareLink(m)), count: b.count - lines.length } : b, lines] as const;
  }, [b]);
  const { rows, hidden } = useMemo(() => layoutOf(tiled, w, wide, first), [tiled, first, w, wide]);
  const sub = [b.place, t("{n} 件素材", { n: b.count })].filter(Boolean).join(" · ");
  const live = under(b, now);
  return (
    <section className="pz-band">
      <div className="pz-when">
        <b>{mdOf(b)}</b>
        <span>{weekOf(b)}</span>
        {live ? <span className="pz-chip">{t("进行中")}</span> : null}
      </div>
      <div className="pz-body">
        <header className="pz-head">
          <div>
            <h3 dir="auto">
              {b.title || t("未命名活动")}
              {live ? <span className="pz-chip">{t("进行中")}</span> : null}
            </h3>
            <p className="pz-sub" dir="auto">
              {sub}
            </p>
          </div>
          <a className="pz-btn" href={b.href} aria-label={t("打开活动")}>
            <span>{t("打开活动")}</span>
            <Raw>{NEXT}</Raw>
          </a>
        </header>
        <div className="pz-rows">
          {rows.map((r, i) => (
            <div className="pz-row" key={r.items[0]?.m.id}>
              {r.items.map((x, k) => (
                <Tile
                  key={x.m.id}
                  x={x}
                  ev={b.id}
                  more={hidden && i === rows.length - 1 && k === r.items.length - 1 ? hidden : 0}
                  useFile={useFile}
                  t={t}
                />
              ))}
            </div>
          ))}
        </div>
        {bare.length ? (
          <div className="pz-links">
            {bare.map((m) => (
              <a key={m.id} className="pz-lk" href={`/archive/c/${b.id}/b/${m.id}`}>
                <b dir="auto">{m.title}</b>
                <span>{siteOf(m, t)}</span>
              </a>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}

// What a piece shows inside, by its kind. The 还有 N 件 on the last tile is Tile's, so it is never missed.
function faceOf(m: Material, useFile: UseFile, t: T): { readonly cls: string; readonly inner: ReactNode } {
  const pic = m.pic ? <Pic cid={m.pic} type={m.picType} useFile={useFile} /> : null;
  if (m.kind === "image") return { cls: "pz-tile", inner: pic };
  if (m.kind === "file")
    return {
      cls: "pz-tile pz-stack",
      inner: (
        <>
          {pic}
          <span className="pz-tag">{[kindName(m.kind, t), m.pages ? t("{n} 页", { n: m.pages }) : ""].filter(Boolean).join(" · ")}</span>
        </>
      ),
    };
  if (m.kind === "audio")
    return {
      cls: "pz-tile pz-audio",
      inner: (
        <>
          <span className="pz-lab">{kindName("audio", t)}</span>
          <span className="pz-foot">
            <span className="pz-play">
              <Raw>{PLAY}</Raw>
            </span>
            <span className="pz-dur">{lengthOf(m.dur)}</span>
          </span>
        </>
      ),
    };
  // A link on a tile has its card picture; one without is a line under the tiles (BandView).
  if (m.kind === "link") {
    const site = siteOf(m, t);
    return {
      cls: m.n > 1 ? "pz-tile pz-link pz-stack" : "pz-tile pz-link",
      inner: (
        <>
          <span className="pz-pic">{pic}</span>
          <span className="pz-cap">
            <b dir="auto">{m.title}</b>
            {site ? <i>{site}</i> : null}
          </span>
        </>
      ),
    };
  }
  return {
    cls: "pz-tile pz-note",
    inner: (
      <>
        {/* The title and the text flow together, wrapped whole; what the tile cannot hold fades (plaza.css .pz-txt) */}
        <span className="pz-txt">
          {m.title ? <b dir="auto">{m.title}</b> : null}
          <span className="pz-q pz-dim" dir="auto">
            {m.body}
          </span>
        </span>
        <span className="pz-foot">
          <i>{kindName(m.kind, t)}</i>
        </span>
      </>
    ),
  };
}

interface TileProps {
  readonly x: Placed;
  readonly ev: string;
  readonly more: number;
  readonly useFile: UseFile;
  readonly t: T;
}

// One piece, drawn as it is; a tap opens it in the archive. The last one drawn says how many more there are.
function Tile({ x, ev, more, useFile, t }: TileProps): ReactNode {
  const { m } = x;
  const { cls, inner } = faceOf(m, useFile, t);
  return (
    <a className={cls} href={`/archive/c/${ev}/b/${m.id}`} style={{ width: x.w, height: x.h }} aria-label={m.title || kindName(m.kind, t)}>
      {inner}
      {more ? <span className="pz-more">{t("还有 {n} 件", { n: more })}</span> : null}
    </a>
  );
}

interface PickProps {
  readonly bands: readonly Band[];
  readonly show: PlazaFace["show"];
  readonly close: () => void;
  readonly onEscape: PlazaFace["onEscape"];
  readonly useFile: UseFile;
  readonly t: T;
}

// Choosing the events presented: every event with material, one key each. A press signs, and the wall follows.
function Pick({ bands, show, close, onEscape, useFile, t }: PickProps): ReactNode {
  const [busy, setBusy] = useState("");
  const shut = useRef(close);
  shut.current = close;
  const leave = useCallback(() => shut.current(), []);
  useEffect(() => onEscape(leave), [onEscape, leave]);
  const toggle = async (b: Band): Promise<void> => {
    setBusy(b.id);
    try {
      await show(b.id, !b.shown);
    } finally {
      setBusy("");
    }
  };
  return (
    <aside className="pz-pick" aria-label={t("选择呈现的活动")}>
      <header>
        <h2>{t("选择呈现的活动")}</h2>
        <button type="button" className="pz-x" onClick={close} aria-label={t("关闭")}>
          <Raw>{CLOSE}</Raw>
        </button>
      </header>
      {bands.length ? (
        <ul className="pz-cands">
          {bands.map((b) => {
            const pic = b.mats.find((m) => m.pic);
            return (
              <li key={b.id}>
                <span className="pz-th">{pic ? <Pic cid={pic.pic} type={pic.picType} useFile={useFile} /> : null}</span>
                <span className="pz-ct">
                  <b dir="auto">{b.title || t("未命名活动")}</b>
                  <small>{`${mdOf(b)} · ${t("{n} 件素材", { n: b.count })}`}</small>
                </span>
                <Button
                  variant={b.shown ? "primary" : "secondary"}
                  aria-pressed={b.shown}
                  disabled={busy === b.id}
                  onClick={() => toggle(b)}
                >
                  {b.shown ? <Raw>{CHECK}</Raw> : null}
                  <span>{b.shown ? t("已呈现") : t("呈现")}</span>
                </Button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="pz-empty">{t("本城的活动暂无素材")}</p>
      )}
    </aside>
  );
}

// 广场's view, V0.2's (sibian-os src/apps/plaza/view.tsx), kept as it was:
// a wall. A bar floats at the top left (home, 广场, the city, how many
// residents); below it 接下来, the events coming up, in a row; below that the
// wall, one band per event, a date spine on the left (large and sticky when
// wide, one line when narrow) and the event's material on the right, laid
// out in rows of one height that fill the width (lib/plaza-core.ts). What a
// band cannot hold is told on its last tile as 还有 N 件. A tap on a piece
// opens it in the archive; the plaza enlarges nothing itself. A curator or
// coordinator also has 选择活动 and how many are presented; it opens a sheet
// (address plaza/pick) listing every event with material, one key each.
// Laid out by the app's width (@container app >= 860px for the spine).
// The app (market/plaza) keeps the records and the actions; this only
// draws. One thing is pol's: a tap on a link moves with os.go, since the
// shell does not follow V0.2's addresses by itself.

import type { PlazaApi, PlazaState } from "@pol/app-kit/views/plaza";
import type { MouseEvent } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ViewOs as OsHandle } from "../../os.ts";
import { domain } from "../../v02/lib/i18n.js";
import { Raw, useFacts } from "../../v02/lib/live.jsx";
import { Button } from "../../v02/ui/button.tsx";
import { dayLabel, clock as timeOf, wall, wallFmt } from "./lib/ev.ts";
import { type Band, layoutOf, type Material, type Placed, type Soon, shown, wallOf } from "./lib/plaza-core.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import "./plaza.css";

const t = domain("plaza");
// lib/live.jsx has no types: the one use here, written out.
const useSelect = useFacts as <T>(os: OsHandle, select: () => T, opts: { reads: string[]; also: ((fn: () => void) => () => void)[]; every: number }) => T;
const READS = ["ev/*", "arc/*", "id/*", "name/*", "polis/*"];
// The app is this wide before it has a date spine (the same number as plaza.css's @container).
const WIDE = 860;
const DAY = 864e5;
// The home icon: four squares.
const GRID =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5"/></svg>';
// The arrow on the keys that lead on; lib/frame.js's CHEVRON points back, to the left.
const NEXT =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m10 6 6 6-6 6"/></svg>';
const PLAY = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 3.5v17l14-8.5z"/></svg>';
const CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';
const CLOSE =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>';

type Props = { os: OsHandle; api: PlazaApi; sub?: string };

// Words are taken inside functions: the language pack has not come when the module loads.
const kindName = (k: Material["kind"]) =>
  k === "deck" ? t("图文稿") : k === "file" ? t("文件") : k === "audio" ? t("录音") : k === "qa" ? t("问答") : t("文字");
// The date spine: 11/11 and the weekday, in the event's own zone (as the event page writes it).
const mdOf = (b: Band) => wallFmt(wall(b.start, b.tz), { month: "numeric", day: "numeric" });
const weekOf = (b: Band) => wallFmt(wall(b.start, b.tz), { weekday: "short" });
const live = (ph: string) => ph === "live" || ph === "due";
// When, in the 接下来 row: today, tomorrow, or the day.
const whenOf = (s: Soon, now: number) => {
  const w = wall(s.start, s.tz);
  const today = wall(now, s.tz);
  const gap = Date.UTC(w.y, w.mo - 1, w.d) - Date.UTC(today.y, today.mo - 1, today.d);
  const day = gap === 0 ? t("今天") : gap === DAY ? t("明天") : dayLabel(w);
  return `${day} ${timeOf(w)}`;
};

// How wide the wall is: measures the material column of a band (.pz-gauge has the same columns as every band).
function useWall() {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, wide: false });
  useLayoutEffect(() => {
    const el = ref.current;
    const frame = el?.closest(".frame");
    if (!el || !frame) return;
    const measure = () => {
      const w = el.clientWidth;
      const wide = frame.clientWidth >= WIDE;
      // No width (hidden): keep the last one, so it comes back as it was.
      if (!w) return;
      setBox((old) => (old.w === w && old.wide === wide ? old : { w, wide }));
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    watch.observe(frame);
    return () => watch.disconnect();
  }, []);
  return [ref, box] as const;
}

export function PlazaView({ os, api, sub }: Props) {
  const state = useSelect<PlazaState>(os, () => api.view(), { reads: READS, also: [api.watch], every: 60e3 });
  // Open: the app reads.
  useEffect(() => api.open(), [api]);
  const [gauge, box] = useWall();
  const { city, soon, bands, marks, mine } = state;
  const picking = mine && sub === "pick";
  const walls = useMemo(() => wallOf(bands, marks), [bands, marks]);
  const now = Date.now();

  // When narrow the sheet covers the whole app: the wall below does not scroll with it.
  const frame = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = frame.current;
    if (el && picking && el.clientWidth < WIDE) el.scrollTop = 0;
  }, [picking]);

  // pol's: a link to a V0.2 address moves with os.go; one with a target (the residents' page) loads the page.
  const follow = (e: MouseEvent<HTMLDivElement>) => {
    const link = (e.target as Element).closest?.("a[href]");
    const href = link?.getAttribute("href") ?? "";
    if (!link || link.hasAttribute("target") || !href.startsWith("/") || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    os.go(href.slice(1));
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: catches clicks on the links inside, which keep their own keys
    <div className="frame pz-frame" ref={frame} onClick={follow}>
      <div className="pz">
        <header className="pz-bar">
          <button type="button" className="pz-home" data-home aria-label={t("返回桌面")}>
            <Raw html={GRID} />
          </button>
          <h1>{os.title()}</h1>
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
                    {whenOf(s, now)}
                    {live(s.phase) ? <span className="pz-chip">{t("进行中")}</span> : null}
                  </time>
                  <b dir="auto">{s.title || t("未命名活动")}</b>
                  {s.place ? <small dir="auto">{s.place}</small> : null}
                </a>
              ))}
              <a className="pz-btn" href="/events">
                {t("全部活动")}
                <Raw html={NEXT} />
              </a>
            </div>
          </section>
        ) : null}

        {mine ? (
          <div className="pz-curate">
            <Button variant="primary" onClick={() => os.go("plaza/pick")}>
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
              <BandView key={b.id} b={b} first={i === 0} w={box.w} wide={box.wide} />
            ))}
          </div>
        ) : (
          <p className="pz-empty">{city ? t("暂无呈现的活动") : os.city.ready() ? t("暂无所在的城") : ""}</p>
        )}

        <nav className="pz-also">
          <a className="pz-btn" href="/archive">
            {t("档案馆")}
            <Raw html={NEXT} />
          </a>
          {/* The residents' page is not in the city (/square is a page the server gives): target, so the router lets the whole page go there. */}
          {city ? (
            <a className="pz-btn" href={`/square?city=${city.id.slice(0, 16)}`} target="_self">
              {t("居民")}
              <Raw html={NEXT} />
            </a>
          ) : null}
        </nav>
      </div>
      {picking ? <Pick os={os} api={api} bands={bands} marks={marks} /> : null}
    </div>
  );
}

// One band per event: the date on the left, its material in rows of one height on the right. What does not fit is told on the last tile.
function BandView({ b, first, w, wide }: { b: Band; first: boolean; w: number; wide: boolean }) {
  const { rows, hidden } = useMemo(() => layoutOf(b, w, wide, first), [b, first, w, wide]);
  const sub = [b.place, t("{n} 件素材", { n: b.count })].filter(Boolean).join(" · ");
  return (
    <section className="pz-band">
      <div className="pz-when">
        <b>{mdOf(b)}</b>
        <span>{weekOf(b)}</span>
        {live(b.phase) ? <span className="pz-chip">{t("进行中")}</span> : null}
      </div>
      <div className="pz-body">
        <header className="pz-head">
          <div>
            <h3 dir="auto">
              {b.title || t("未命名活动")}
              {live(b.phase) ? <span className="pz-chip">{t("进行中")}</span> : null}
            </h3>
            <p className="pz-sub" dir="auto">
              {sub}
            </p>
          </div>
          <a className="pz-btn" href={b.href} aria-label={t("打开活动")}>
            <span>{t("打开活动")}</span>
            <Raw html={NEXT} />
          </a>
        </header>
        <div className="pz-rows">
          {rows.map((r, i) => (
            <div className="pz-row" key={r.items[0].m.id}>
              {r.items.map((x, k) => (
                <Tile key={x.m.id} x={x} ev={b.id} more={hidden && i === rows.length - 1 && k === r.items.length - 1 ? hidden : 0} />
              ))}
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

// What a piece shows inside, by its kind. The 还有 N 件 on the last tile is Tile's, so it is never missed.
function faceOf(m: Material) {
  const pic = m.pic ? <img src={m.pic} alt="" loading="lazy" draggable={false} /> : null;
  if (m.kind === "image") return { cls: "pz-tile", inner: pic };
  if (m.kind === "deck" || m.kind === "file")
    return {
      cls: "pz-tile pz-stack",
      inner: (
        <>
          {pic}
          <span className="pz-tag">{[kindName(m.kind), m.pages ? t("{n} 页", { n: m.pages }) : ""].filter(Boolean).join(" · ")}</span>
        </>
      ),
    };
  if (m.kind === "audio")
    return {
      cls: "pz-tile pz-audio",
      inner: (
        <>
          <span className="pz-lab">{kindName("audio")}</span>
          <span className="pz-foot">
            <span className="pz-play">
              <Raw html={PLAY} />
            </span>
            <span className="pz-dur">{lengthOf(m.dur)}</span>
          </span>
        </>
      ),
    };
  if (m.kind === "link") {
    const site = [m.site, m.n > 1 ? t("{n} 个链接", { n: m.n }) : ""].filter(Boolean).join(" · ");
    if (m.pic)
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
    return {
      cls: "pz-tile pz-note",
      inner: (
        <>
          <span className="pz-q" dir="auto">
            {m.title}
          </span>
          {site ? (
            <span className="pz-foot">
              <i>{site}</i>
            </span>
          ) : null}
        </>
      ),
    };
  }
  return {
    cls: "pz-tile pz-note",
    inner: (
      <>
        {m.kind === "text" && m.title ? <b dir="auto">{m.title}</b> : null}
        <span className={m.kind === "text" ? "pz-q pz-dim" : "pz-q"} dir="auto">
          {m.body}
        </span>
        <span className="pz-foot">
          <i>{kindName(m.kind)}</i>
          {m.kind === "qa" && m.done ? <i>{t("已回答")}</i> : null}
        </span>
      </>
    ),
  };
}

// One piece, drawn as it is; a tap opens it in the archive. The last one drawn says how many more there are.
function Tile({ x, ev, more }: { x: Placed; ev: string; more: number }) {
  const { m } = x;
  const { cls, inner } = faceOf(m);
  return (
    <a className={cls} href={`/archive/c/${ev}/b/${m.id}`} style={{ width: x.w, height: x.h }} aria-label={m.title || kindName(m.kind)}>
      {inner}
      {more ? <span className="pz-more">{t("还有 {n} 件", { n: more })}</span> : null}
    </a>
  );
}

// Choosing the events presented: every event with material, one key each. A press signs, and the wall follows.
function Pick({ os, api, bands, marks }: { os: OsHandle; api: PlazaApi; bands: Band[]; marks: Map<string, boolean> }) {
  const [busy, setBusy] = useState("");
  const close = useCallback(() => os.go("plaza"), [os]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [close]);
  const toggle = async (b: Band) => {
    setBusy(b.id);
    try {
      await api.show(b.id, !shown(b, marks));
    } finally {
      setBusy("");
    }
  };
  return (
    <aside className="pz-pick" aria-label={t("选择呈现的活动")}>
      <header>
        <h2>{t("选择呈现的活动")}</h2>
        <button type="button" className="pz-x" onClick={close} aria-label={t("关闭")}>
          <Raw html={CLOSE} />
        </button>
      </header>
      {bands.length ? (
        <ul className="pz-cands">
          {bands.map((b) => {
            const on = shown(b, marks);
            const pic = b.mats.find((m) => m.pic)?.pic || "";
            return (
              <li key={b.id}>
                <span className="pz-th">{pic ? <img src={pic} alt="" loading="lazy" draggable={false} /> : null}</span>
                <span className="pz-ct">
                  <b dir="auto">{b.title || t("未命名活动")}</b>
                  <small>{`${mdOf(b)} · ${t("{n} 件素材", { n: b.count })}`}</small>
                </span>
                <Button variant={on ? "primary" : "secondary"} aria-pressed={on} disabled={busy === b.id} onClick={() => toggle(b)}>
                  {on ? <Raw html={CHECK} /> : null}
                  <span>{on ? t("已呈现") : t("呈现")}</span>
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

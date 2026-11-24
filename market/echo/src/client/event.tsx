// One event's echo: the big theatre and the post picked on it, one sentence,
// a few numbers, the loudest posts, where and who, its peers, what to keep,
// how it was heard; and the sheets over it (sheets.tsx). All of it is drawn
// from the event's theatre and detail as the model hands them; what needs the
// city's echo service (a listening, the review) the model refuses.

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { type CSSProperties, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EchoCover, EchoDetail, EchoEvent, EchoJob, EchoPoint, EchoRun, EchoSummary, EchoTheatre } from "../model.ts";
import type { EchoProps, T } from "./face.ts";
import { hueOf, keysHref, mdLabel, wall } from "./lib/ev.ts";
import { GEO, geometry, median, rankOf } from "./lib/theatre.ts";
import { ageOf, dayName, Mini, metricsOf, pct, platformNames, rowNames, Tag, wedgeNames, whoNames } from "./parts.tsx";
import { Check, ListenSheet, ShareSheet } from "./sheets.tsx";
import { CallLog } from "./table.tsx";

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function Event(props: EchoProps & { readonly id: string; readonly panel: string }): ReactNode {
  const { useEcho, id, t } = props;
  const e = useEcho((s) => s.events.find((x) => x.id === id));
  const m = useEcho((s) => s.theatres.get(id));
  const city = useEcho((s) => s.city?.id);
  if (!e || !m) return <p className="ec-none">{t("正在载入…")}</p>;
  if (e.polis !== city) return <p className="ec-none">{t("本场活动不属于本城")}</p>;
  return <EventPage {...props} e={e} m={m} />;
}

function EventPage(props: EchoProps & { readonly e: EchoEvent; readonly m: EchoTheatre; readonly panel: string }): ReactNode {
  const { useEcho, useName, setCat, toast, t, e, m, panel } = props;
  const events = useEcho((s) => s.events);
  const theatres = useEcho((s) => s.theatres);
  const ed = useEcho((s) => s.details.get(e.id));
  const job = useEcho((s) => s.jobs.get(e.id));
  const keys = useEcho((s) => s.service?.keys);
  const cover = useEcho((s) => s.covers.get(e.id));
  const host = useName(e.host);
  const [sel, setSel] = useState<string | null>(null);
  const peers = events.flatMap((x) => {
    const p = x.id === e.id ? m : theatres.get(x.id);
    return p && p.cat === m.cat && (p.heard || p.e.id === e.id) ? [p] : [];
  });
  const loud = m.pts.filter((p) => p.who === "person" || p.who === "org").sort((a, b) => (b.eng || 0) - (a.eng || 0));
  const picked = m.pts.find((p) => p.id === sel) || loud[0] || m.pts.find((p) => p.who === "unsure") || null;
  const age = ageOf(m);
  // Where the last listening really listened (skipped ones not), and how many were judged: when nothing was heard
  // outside, it says whether it was not listened for, or listened for and not heard.
  const last = ed?.runs.slice(-1)[0];
  const heardAt = Object.entries(last?.src || {})
    .filter(([, x]) => x.st === "done")
    .map(([k]) => k);
  const judged = (ed?.items || []).filter((x) => x.ai || x.human).length;
  // The median engagement by day 7 of the other events of the category that were counted: compared from two.
  const others = peers.filter((x) => x !== m && x.heard).map((x) => x.s7);
  const med7 = others.length >= 2 && median(others.map((x) => x.eng)) > 0 ? median(others.map((x) => x.eng)) : null;
  const cats = [...new Set(events.map((x) => theatres.get(x.id)?.cat).filter((x): x is string => !!x))];
  const href = `/echo/e/${e.id}`;
  return (
    <>
      <nav className="ec-up">
        <a href="/echo">
          <Chevron />
          {t("所有活动")}
        </a>
        <span className="grow" />
        <a className="ec-link" href={`${href}/share`}>
          {t("分享卡")}
        </a>
      </nav>
      <section className="ec-head">
        {/* pol: the cover is a file shown by its CID */}
        {cover ? (
          <a className="ec-poster img" href={`/events/${e.id}`} aria-label={t("活动页面")}>
            <Cover cover={cover} useFile={props.useFile} />
          </a>
        ) : (
          <a className="ec-poster" href={`/events/${e.id}`} style={{ "--h": hueOf(e) } as CSSProperties} aria-label={t("活动页面")}>
            <span>{e.title}</span>
          </a>
        )}
        <div className="ec-head-m">
          <span className="ec-meta">{[mdLabel(wall(e.start, e.tz)), e.place, host].filter(Boolean).join(" · ")}</span>
          <h2 className="ec-serif ec-title">{e.title}</h2>
          <div className="ec-tags">
            <CatButton e={e} cat={m.cat} cats={cats} setCat={setCat} toast={toast} t={t} />
            {age >= 0 ? <Tag tone={age >= 7 ? "ok" : ""}>{age >= 30 ? t("已定稿") : dayName(t, age)}</Tag> : null}
            {m.sum.unsure ? <Tag tone="warn">{t("待确认 {n}", { n: m.sum.unsure })}</Tag> : null}
            {ed?.runs.length ? <Tag tone="line">{t("已统计 {n} 次", { n: ed.runs.length })}</Tag> : null}
            {e.scope === "link" ? <Tag tone="line">{t("仅限持链接者")}</Tag> : null}
          </div>
        </div>
        {e.scope !== "link" && !job ? (
          <a className="ec-btn primary" href={`${href}/listen`}>
            {m.heard ? t("重新统计") : t("开始统计")}
          </a>
        ) : null}
      </section>
      <p className="ec-serif ec-line">{sentence(t, m, heardAt, med7, m.s7)}</p>
      {m.heard && !m.sum.authors && !job ? (
        <div className="ec-unsure">
          {heardAt.length === 1 && heardAt[0] === "web" ? <Tag tone="line">{t("仅统计网页")}</Tag> : null}
          {judged ? <span className="ec-meta">{t("已判定 {n} 条，均与本场无关", { n: judged })}</span> : null}
          <span className="grow" />
          {!keys?.justoneapi ? <a href={keysHref(e.polis)}>{t("配置社交平台密钥 ›")}</a> : null}
          {e.scope !== "link" ? <a href={`${href}/listen`}>{t("更换关键词 ›")}</a> : null}
        </div>
      ) : null}
      {job ? <Listening e={e} job={job} stop={props.stop} t={t} /> : null}
      {ed?.err ? <p className="ec-say bad">{ed.err}</p> : null}
      <div className="ec-main">
        <div className="ec-stage-col">
          <Theater m={m} picked={picked} setSel={setSel} pending={age < 30 ? 4 : -1} t={t} />
          <Legend t={t} />
        </div>
        <Pan e={e} p={picked} useName={useName} verdict={props.verdict} toast={toast} t={t} />
      </div>
      <Numbers m={m} peers={peers} t={t} />
      {m.sum.unsure ? (
        <div className="ec-unsure">
          <b>{t("待确认 {n}", { n: m.sum.unsure })}</b>
          {m.pts
            .filter((p) => p.who === "unsure")
            .slice(0, 6)
            .map((p) => (
              <button key={p.id} type="button" className={`ec-chip dashed${picked?.id === p.id ? " on" : ""}`} onClick={() => setSel(p.id)}>
                {[platformNames(t)[p.pf], dayName(t, p.day)].filter(Boolean).join(" · ")}
              </button>
            ))}
          <span className="grow" />
          <a href={`${href}/check`}>{t("审核 ›")}</a>
        </div>
      ) : m.heard ? (
        <div className="ec-unsure">
          <span className="grow" />
          <a href={`${href}/check`}>{t("已排除与抽查 ›")}</a>
        </div>
      ) : null}
      {m.heard ? <Timeline m={m} setSel={setSel} t={t} /> : null}
      {e.scope !== "link" ? <AddLink e={e} busy={!!job} addLink={props.addLink} toast={toast} t={t} /> : null}
      {loud.length ? (
        <>
          <h3 className="ec-h">{t("互动最多的内容")}</h3>
          <div className="ec-loud">
            {loud.slice(0, 3).map((p) => (
              <Card key={p.id} p={p} onPick={() => setSel(p.id)} t={t} />
            ))}
          </div>
        </>
      ) : null}
      {m.heard ? (
        <div className="ec-two">
          <Where m={m} ed={ed} t={t} />
          <Themes m={m} ed={ed} setSel={setSel} t={t} />
        </div>
      ) : null}
      {m.heard && loud.length ? <Voices loud={loud} t={t} /> : null}
      {peers.length > 1 ? <Peers m={m} peers={peers} t={t} /> : null}
      {m.heard ? <Keep {...props} ed={ed} /> : null}
      {ed?.runs.length ? <How ed={ed} useName={useName} t={t} /> : null}
      {panel === "listen" ? <ListenSheet {...props} ed={ed} /> : null}
      {panel === "check" ? <Check {...props} ed={ed} /> : null}
      {panel === "share" ? <ShareSheet {...props} /> : null}
    </>
  );
}

/** The cover, by its CID; nothing until this device has an address for it. */
function Cover({ cover, useFile }: { readonly cover: EchoCover; readonly useFile: EchoProps["useFile"] }): ReactNode {
  const url = useFile(cover.cid, cover.type);
  return url ? <img alt="" src={url} /> : null;
}

/** The sentence: all numbers, the words a pattern, nothing a model wrote. */
function sentence(t: T, m: EchoTheatre, heardAt: readonly string[], med: number | null, m7: EchoSummary): string {
  const a = m.seats;
  const n = (v: number): string => fmt.number(v);
  const head = !a.all
    ? ""
    : a.rate === null
      ? t("签到人数 {n}。", { n: n(a.came) })
      : t("签到人数 {n}，签到率 {rate}。", { n: n(a.came), rate: pct(a.rate) });
  if (!m.heard) return head + t("网上未统计。");
  if (!m.sum.items) return head + (heardAt.length === 1 && heardAt[0] === "web" ? t("网页上 0 条提及。") : t("网上 0 条提及。"));
  const v = { items: n(m.sum.items), authors: n(m.sum.authors), platforms: m.sum.platforms, eng: n(m.sum.eng), views: n(m.sum.views) };
  const out = m.sum.viewsN
    ? t("网上 {items} 条提及，来自 {authors} 位作者、{platforms} 个平台，互动 {eng} 次，浏览至少 {views} 次。", v)
    : t("网上 {items} 条提及，来自 {authors} 位作者、{platforms} 个平台，互动 {eng} 次。", v);
  const cmp = med ? t("第 7 天的互动是同类中位的 {x} 倍。", { x: fmt.number(m7.eng / med, { maximumFractionDigits: 1 }) }) : "";
  return head + out + cmp;
}

/** The category: events are compared only within one. Pressed, it is written. */
function CatButton({
  e,
  cat,
  cats,
  setCat,
  toast,
  t,
}: Pick<EchoProps, "setCat" | "toast" | "t"> & {
  readonly e: EchoEvent;
  readonly cat: string;
  readonly cats: readonly string[];
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [v, setV] = useState(cat);
  if (!open)
    return (
      <button
        type="button"
        className="ec-tag btn"
        onClick={() => {
          setV(cat);
          setOpen(true);
        }}
      >
        {cat || t("未分类")} ▾
      </button>
    );
  const save = async (x: string): Promise<void> => {
    setOpen(false);
    if (x !== cat) await setCat(e.id, x.trim()).catch((err: unknown) => toast(said(err), true));
  };
  return (
    <span className="ec-cat">
      <input
        className="field"
        value={v}
        maxLength={20}
        list="ec-cats"
        // biome-ignore lint/a11y/noAutofocus: the field opens where the category was pressed, to be written in at once
        autoFocus
        aria-label={t("类别")}
        placeholder={t("例如：讲座")}
        onChange={(x) => setV(x.target.value)}
        onKeyDown={(x) => {
          if (x.key === "Enter") void save(v);
          if (x.key === "Escape") setOpen(false);
        }}
      />
      <datalist id="ec-cats">
        {cats.map((x) => (
          <option key={x} value={x} />
        ))}
      </datalist>
      <button type="button" className="ec-btn" onClick={() => void save(v)}>
        {t("保存", { $ctx: "按钮：保存类别" })}
      </button>
    </span>
  );
}

/**
 * The big theatre: drawn at the wide size when its box is wide, at the phone's when narrow, then scaled to the box.
 * Every dot is a button; the arrows walk them, left to right and near to far, Home and End to the ends.
 */
function Theater({
  m,
  picked,
  setSel,
  pending,
  t,
}: {
  readonly m: EchoTheatre;
  readonly picked: EchoPoint | null;
  readonly setSel: (id: string) => void;
  readonly pending: number;
  readonly t: T;
}): ReactNode {
  const box = useRef<HTMLDivElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const [wd, setWd] = useState(820);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = (): void => setWd(el.clientWidth || 820);
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const g = wd >= 600 ? GEO.big : GEO.phone;
  const geo = useMemo(() => geometry(m.pts, m.seats, g, { unheard: !m.heard, pending }), [m, g, pending]);
  const k = Math.min(1.25, wd / g.w);
  const names = wedgeNames(t);
  const rows = rowNames(t);
  const who = whoNames(t);
  const pf = platformNames(t);
  const order = useMemo(
    () =>
      geo.dots
        .slice()
        .sort((a, b) => a.x - b.x || b.y - a.y)
        .map((d) => d.p.id),
    [geo],
  );
  const tab = picked && order.includes(picked.id) ? picked.id : order[0];
  const walk = (x: KeyboardEvent<HTMLDivElement>): void => {
    const i = order.indexOf((x.target as HTMLElement).dataset.id ?? "");
    if (i < 0) return;
    const j =
      x.key === "ArrowRight" || x.key === "ArrowDown"
        ? i + 1
        : x.key === "ArrowLeft" || x.key === "ArrowUp"
          ? i - 1
          : x.key === "Home"
            ? 0
            : x.key === "End"
              ? order.length - 1
              : -2;
    if (j === -2) return;
    x.preventDefault();
    const id = order[Math.max(0, Math.min(order.length - 1, j))] ?? "";
    setSel(id);
    buttons.current.get(id)?.focus();
  };
  return (
    <div className="ec-stage" ref={box} style={{ height: g.h * k }}>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of dots, each a button, walked with the arrows (V0.2's) */}
      <div
        className={`ec-th ${g === GEO.big ? "big" : "small"}`}
        style={{ width: g.w, height: g.h, transform: `scale(${k})` }}
        role="group"
        aria-label={t("本场提及分布：由内向外按时间排列，扇区表示平台")}
        onKeyDown={walk}
      >
        <span className="ec-rings" style={{ height: g.cy }}>
          <i className="ec-floor" style={{ left: g.cx - g.stage, top: g.cy - g.stage, width: 2 * g.stage, height: 2 * g.stage }} />
          {geo.rows.map((r, i) => (
            <i
              key={r}
              className={`ec-ring${i === pending ? " pending" : ""}`}
              style={{ left: g.cx - r, top: g.cy - r, width: 2 * r, height: 2 * r }}
            />
          ))}
        </span>
        {geo.seps.map((deg) => (
          <i
            key={deg}
            className="ec-sep"
            style={{ left: g.cx, top: g.cy, width: g.sepOut, "--in": `${g.sepIn}px`, transform: `rotate(${-deg}deg)` } as CSSProperties}
          />
        ))}
        <i className="ec-base" style={{ top: g.cy }} />
        {geo.seats.map((s) => (
          <i
            key={`${s.x},${s.y}`}
            className={`ec-seat${s.on ? " on" : ""}`}
            style={{ left: s.x - g.seatD / 2, top: s.y - g.seatD / 2, width: g.seatD, height: g.seatD }}
          />
        ))}
        {geo.dots.map((d) => (
          <button
            key={d.p.id}
            ref={(el) => {
              if (el) buttons.current.set(d.p.id, el);
              else buttons.current.delete(d.p.id);
            }}
            type="button"
            className={`ec-dot ${d.p.who}${picked?.id === d.p.id ? " on" : ""}`}
            data-id={d.p.id}
            tabIndex={d.p.id === tab ? 0 : -1}
            style={{ left: d.x - d.d / 2, top: d.y - d.d / 2, width: d.d, height: d.d }}
            onClick={() => setSel(d.p.id)}
            aria-label={[pf[d.p.pf] || names[d.p.w], dayName(t, d.p.day), who[d.p.who]].filter(Boolean).join(" · ")}
          />
        ))}
        {geo.labels.map((l) => (
          <span key={l.k} className="ec-wl" style={{ left: l.x, top: l.y }}>
            {names[l.k]}
          </span>
        ))}
        {g.labelR
          ? geo.rows.map((r, i) => (
              <span key={`r${r}`} className="ec-rl" style={{ left: g.cx - r, top: g.cy + 5 }}>
                {g === GEO.big ? rows[i] : [t("前"), t("当天"), "1–3", "4–7", t("后")][i]}
              </span>
            ))
          : null}
        <span className="ec-stage-n" style={{ left: g.cx, top: g.cy + 8 }}>
          {m.seats.all ? t("签到人数 {n} · 缺席 {m}", { n: m.seats.came, m: m.seats.absent }) : t("暂无报名")}
        </span>
      </div>
    </div>
  );
}

function Legend({ t }: { readonly t: T }): ReactNode {
  const who = whoNames(t);
  return (
    <div className="ec-legend">
      <span>
        <i className="ec-seat on" />
        {t("已签到")}
      </span>
      {["city", "own", "person", "org", "unsure"].map((k) => (
        <span key={k}>
          <i className={`ec-dot ${k}`} />
          {who[k]}
        </span>
      ))}
      <span className="grow" />
      <span>
        {t("互动")}
        <i className="ec-sz s" />
        {t("<100")}
        <i className="ec-sz m" />
        {t("100–999")}
        <i className="ec-sz l" />
        {t("≥1000")}
      </span>
    </div>
  );
}

/** The post picked: its text with what the verdict rests on marked; one not sure is judged here; a verdict is undone here. */
function Pan({
  e,
  p,
  useName,
  verdict,
  toast,
  t,
}: Pick<EchoProps, "useName" | "verdict" | "toast" | "t"> & { readonly e: EchoEvent; readonly p: EchoPoint | null }): ReactNode {
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLElement>(null);
  // On a narrow screen the text is under the theatre: a dot picked scrolls it in.
  const pickedId = p?.id;
  useEffect(() => {
    if (pickedId && box.current && box.current.getBoundingClientRect().top > window.innerHeight - 80)
      box.current.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [pickedId]);
  if (!p)
    return (
      <aside className="ec-pan">
        <p className="ec-none-s">{t("选择一个点查看原文")}</p>
      </aside>
    );
  if (p.city) return <CityPan p={p} useName={useName} t={t} />;
  const pf = platformNames(t);
  const who = whoNames(t);
  const go = (v: "y" | "n" | "") => async (): Promise<void> => {
    setBusy(true);
    try {
      await verdict(e.id, [p.id], v);
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  const text = p.text || p.title || "";
  const i = p.span ? text.indexOf(p.span) : -1;
  const src = p.human ? t("人工确认") : p.ai === "u" ? "" : t("AI 判定");
  const metrics = metricsOf(t, p);
  return (
    <aside className="ec-pan" ref={box}>
      <div className="ec-pan-h">
        <b>{pf[p.pf] || p.pf}</b>
        <span>{[dayName(t, p.day), p.own ? t("主办发布") : p.org ? p.author || who.org : t("个人")].filter(Boolean).join(" · ")}</span>
      </div>
      {text ? (
        <p className="ec-pan-t">
          {i >= 0 && p.span ? (
            <>
              {text.slice(0, i)}
              <mark>{p.span}</mark>
              {text.slice(i + p.span.length)}
            </>
          ) : (
            text
          )}
        </p>
      ) : null}
      {metrics ? <span className="ec-pan-m">{metrics}</span> : null}
      {p.via ? (
        <span className="ec-meta">
          {p.via === "hand"
            ? t("手动添加")
            : p.q
              ? t("{src} · 检索词「{q}」", { src: pf[p.via] || pf[p.pf] || p.via, q: p.q })
              : pf[p.via] || p.via}
        </span>
      ) : null}
      {p.who === "unsure" ? (
        <div className="ec-pan-q">
          <Tag tone="warn">{p.on ? t("待确认 · 依据：{on}", { on: p.on }) : t("待确认")}</Tag>
          <div className="ec-two-b">
            <button type="button" className="ec-btn" disabled={busy} onClick={go("n")}>
              {t("不相关")}
            </button>
            <button type="button" className="ec-btn primary" disabled={busy} onClick={go("y")}>
              {t("相关")}
            </button>
          </div>
        </div>
      ) : (
        <div className="ec-tags">
          {src ? <Tag tone={p.human ? "ok" : "ai"}>{src}</Tag> : null}
          {p.on ? <Tag tone="line">{t("依据：{on}", { on: p.on })}</Tag> : null}
          {!p.human && typeof p.sc === "number" ? <Tag tone="line">{t("把握度 {p}", { p: pct(p.sc) })}</Tag> : null}
        </div>
      )}
      <span className="grow" />
      <div className="ec-pan-f">
        {p.url ? (
          <a href={p.url} target="_blank" rel="noopener noreferrer">
            {t("原帖 ↗")}
          </a>
        ) : null}
        {p.who !== "unsure" ? (
          <button type="button" className="ec-link" disabled={busy} onClick={go(p.human ? "" : "n")}>
            {p.human ? t("撤回确认") : t("与本场无关")}
          </button>
        ) : null}
      </div>
    </aside>
  );
}

/** An echo in the city, picked: who took the event's material further. */
function CityPan({ p, useName, t }: Pick<EchoProps, "useName" | "t"> & { readonly p: EchoPoint }): ReactNode {
  const name = useName(p.by ?? "");
  const what =
    p.kind === "connect"
      ? t("{name} 将本场的一件素材添加到自己的专题", { name })
      : p.kind === "comment"
        ? t("{name} 评论了本场的一件素材", { name })
        : t("本场已收入专题");
  return (
    <aside className="ec-pan">
      <div className="ec-pan-h">
        <b>{t("城内")}</b>
        <span>{dayName(t, p.day)}</span>
      </div>
      <p>{what}</p>
      <span className="grow" />
      <div className="ec-pan-f">
        <a href={p.href}>{t("前往档案馆 ›")}</a>
      </div>
    </aside>
  );
}

/** The numbers: check-ins, mentions, engagement, views, media, the city; a category's median by day 7, of others counted. */
function Numbers({ m, peers, t }: { readonly m: EchoTheatre; readonly peers: readonly EchoTheatre[]; readonly t: T }): ReactNode {
  const a = m.seats;
  const s = m.sum;
  const n = (v: number): string => fmt.number(v);
  const others = peers.filter((x) => x !== m && x.heard).map((x) => x.s7);
  const med = (k: "items" | "eng"): string => (others.length >= 2 ? t("同类中位数 {n}", { n: n(median(others.map((x) => x[k]))) }) : "");
  const cells: [string, string, string[]][] = [
    // 报名 is those signed up at the start: the rate's denominator.
    [
      t("签到人数"),
      n(a.came),
      [
        t("报名 {n}", { n: n(a.registered) }),
        a.rate === null ? "" : t("签到率 {p}", { p: pct(a.rate) }),
        a.walk ? t("临时到场 {n}", { n: n(a.walk) }) : "",
      ],
    ],
    [
      t("网上提及"),
      m.heard ? n(s.items) : "—",
      m.heard ? [t("{n} 位作者", { n: n(s.authors) }), t("{n} 个平台", { n: s.platforms }), med("items")] : [],
    ],
    [
      t("互动"),
      m.heard ? n(s.eng) : "—",
      m.heard ? [t("点赞、评论、转发、收藏"), med("eng"), s.share ? t("最高单条占 {p}", { p: pct(s.share) }) : ""] : [],
    ],
    [
      t("浏览"),
      s.viewsN ? `≥ ${n(s.views)}` : "—",
      m.heard ? [s.viewsN ? t("{n} 条有公开浏览数", { n: n(s.viewsN) }) : t("平台未提供浏览数")] : [],
    ],
    [t("媒体与机构"), m.heard ? n(s.orgs.length) : "—", [s.orgs.slice(0, 3).join(t("、", { $ctx: "并列的几个名字之间的分隔号" }))]],
    [t("城内"), n(s.city), [t("添加到专题 {a} · 评论 {b} · 收入专题 {c}", { a: n(s.connects), b: n(s.comments), c: n(s.sets) })]],
  ];
  return (
    <>
      <div className="ec-nums">
        {cells.map(([label, v, sub]) => (
          <div key={label}>
            <span className="k">{label}</span>
            <b>{v}</b>
            <span>{sub.filter(Boolean).join(" · ")}</span>
          </div>
        ))}
      </div>
      {m.heard && s.items ? (
        <p className="ec-meta ec-when">
          {[
            s.peakDay === null ? "" : s.peakDay === 0 ? t("当天提及最多") : t("第 {d} 天提及最多", { d: s.peakDay }),
            t("开始后 7 天内占 {p}", { p: pct(s.week) }),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
    </>
  );
}

/** The mentions a day, from 7 days before to 30 after, by who (not those waiting); the highest day marked; a day picks its loudest. */
function Timeline({ m, setSel, t }: { readonly m: EchoTheatre; readonly setSel: (id: string) => void; readonly t: T }): ReactNode {
  const days: { d: number; ps: EchoPoint[] }[] = [];
  for (let d = -7; d <= 30; d++) days.push({ d, ps: [] });
  // A post whose day is not known stands on the day itself, as V0.2 counted it.
  for (const p of m.pts) if (p.who !== "unsure") days[Math.max(-7, Math.min(30, p.day ?? 0)) + 7]?.ps.push(p);
  const top = Math.max(1, ...days.map((x) => x.ps.length));
  if (top === 1 && !days.some((x) => x.ps.length)) return null;
  const peak = days.reduce((a, b) => (b.ps.length > a.ps.length ? b : a));
  const who = whoNames(t);
  const order = ["own", "person", "org", "city"];
  return (
    <section className="ec-tl" aria-label={t("每日提及")}>
      <div className="ec-h-row">
        <h3 className="ec-h">{t("每日提及")}</h3>
        <span className="ec-meta">{t("{day}最多 · {n} 条", { day: dayName(t, peak.d), n: peak.ps.length })}</span>
      </div>
      <div className="ec-tl-b">
        {days.map((x) => (
          <button
            key={x.d}
            type="button"
            className={`ec-tl-d${x.d === 0 ? " zero" : ""}${x === peak ? " peak" : ""}`}
            disabled={!x.ps.length}
            aria-label={`${dayName(t, x.d)} · ${t("{n} 条", { n: x.ps.length })}`}
            onClick={() => setSel(x.ps.slice().sort((a, b) => (b.eng || 0) - (a.eng || 0))[0]?.id ?? "")}
          >
            {order.map((k) => {
              const n = x.ps.filter((p) => p.who === k).length;
              return n ? <i key={k} className={k} style={{ height: `${(n / top) * 100}%` }} title={`${who[k]} ${n}`} /> : null;
            })}
          </button>
        ))}
      </div>
      <div className="ec-tl-x">
        <span>{dayName(t, -7)}</span>
        <span>{t("当天")}</span>
        <span>{dayName(t, 30)}</span>
      </div>
    </section>
  );
}

/** A link a coordinator saw, pasted: it counts as about this event. */
function AddLink({
  e,
  busy,
  addLink,
  toast,
  t,
}: Pick<EchoProps, "addLink" | "toast" | "t"> & { readonly e: EchoEvent; readonly busy: boolean }): ReactNode {
  const [url, setUrl] = useState("");
  const [going, setGoing] = useState(false);
  const go = async (): Promise<void> => {
    if (!/^https?:\/\/\S+$/.test(url.trim())) return toast(t("请粘贴以 http 开头的链接"), true);
    setGoing(true);
    try {
      await addLink(e.id, url.trim());
      setUrl("");
    } catch (x) {
      toast(said(x), true);
    }
    setGoing(false);
  };
  return (
    <div className="ec-add-link">
      <input
        className="field"
        value={url}
        placeholder={t("粘贴链接，添加为相关内容")}
        aria-label={t("添加链接")}
        maxLength={600}
        onChange={(x) => setUrl(x.target.value)}
        onKeyDown={(x) => {
          if (x.key === "Enter") void go();
        }}
      />
      <button type="button" className="ec-btn" disabled={going || busy || !url.trim()} onClick={() => void go()}>
        {going ? t("正在添加…") : t("添加", { $ctx: "按钮：把贴的链接加进这一场的回声" })}
      </button>
    </div>
  );
}

const cut160 = (s: string): string => (s.length > 160 ? `${s.slice(0, 160)}…` : s);

function Card({ p, onPick, t }: { readonly p: EchoPoint; readonly onPick: () => void; readonly t: T }): ReactNode {
  const text = p.text || p.title || "";
  const i = p.span ? text.indexOf(p.span) : -1;
  return (
    <article className="ec-card2">
      <button type="button" className="ec-card2-h" onClick={onPick}>
        <i className={`ec-dot ${p.who}`} />
        <b>{platformNames(t)[p.pf] || p.pf}</b>
        <span>{dayName(t, p.day)}</span>
        <span className="grow" />
        <span>{p.org ? p.author : t("个人")}</span>
      </button>
      <p>
        {i >= 0 && p.span ? (
          <>
            {cut160(text.slice(Math.max(0, i - 40), i))}
            <mark>{p.span}</mark>
            {cut160(text.slice(i + p.span.length))}
          </>
        ) : (
          cut160(text)
        )}
      </p>
      <div className="ec-card2-f">
        <span>{metricsOf(t, p)}</span>
        <span className="grow" />
        {p.url ? (
          <a href={p.url} target="_blank" rel="noopener noreferrer">
            {t("原帖 ↗")}
          </a>
        ) : null}
      </div>
    </article>
  );
}

/** Each platform: how many, engagement, views where the platform gives them; the platforms the last listening skipped, and why. */
function Where({ m, ed, t }: { readonly m: EchoTheatre; readonly ed: EchoDetail | undefined; readonly t: T }): ReactNode {
  const pf = platformNames(t);
  const last = ed?.runs.slice(-1)[0];
  const by = new Map<string, EchoPoint[]>();
  for (const p of m.pts) {
    if (p.who === "unsure") continue;
    const k = p.city ? "city" : p.pf;
    by.set(k, [...(by.get(k) || []), p]);
  }
  const why = Object.entries(last?.src || {}).filter(([, s]) => s.st === "skip" && s.why);
  return (
    <section>
      <h3 className="ec-h">{t("各平台")}</h3>
      {[...by]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([k, ps]) => (
          <div key={k} className="ec-row">
            <b>{pf[k] || k}</b>
            <span>{t("{n} 条", { n: ps.length })}</span>
            <span className="m">
              {[
                k === "city" || !ps.some((p) => p.eng) ? "" : t("互动 {n}", { n: fmt.number(ps.reduce((s, p) => s + (p.eng || 0), 0)) }),
                ps.some((p) => (p.views ?? 0) > 0) ? t("浏览 {n}", { n: fmt.number(ps.reduce((s, p) => s + (p.views || 0), 0)) }) : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        ))}
      {why.map(([k, s]) => (
        <div key={`x${k}`} className="ec-row">
          <b>{pf[k] || k}</b>
          <span>—</span>
          <span className="m">
            <Tag tone="line">{s.why}</Tag>
          </span>
        </div>
      ))}
    </section>
  );
}

/** The topics the model grouped what is about the event into, those that complain marked 负面; a row picks its loudest. */
function Themes({
  m,
  ed,
  setSel,
  t,
}: {
  readonly m: EchoTheatre;
  readonly ed: EchoDetail | undefined;
  readonly setSel: (id: string) => void;
  readonly t: T;
}): ReactNode {
  const by = new Map(m.pts.filter((p) => !p.city && p.who !== "unsure").map((p) => [p.id, p]));
  const rows = (ed?.themes || [])
    .map((th) => ({ ...th, ps: th.ids.flatMap((i) => by.get(i) ?? []) }))
    .filter((x) => x.ps.length)
    .sort((a, b) => b.ps.length - a.ps.length);
  return (
    <section>
      <div className="ec-h-row">
        <h3 className="ec-h">{t("话题")}</h3>
        {rows.length ? <Tag tone="ai">{t("AI 归类")}</Tag> : null}
      </div>
      {rows.length ? (
        rows.map((r) => (
          <button
            key={r.name}
            type="button"
            className="ec-row btn"
            onClick={() => setSel(r.ps.slice().sort((a, b) => (b.eng || 0) - (a.eng || 0))[0]?.id ?? "")}
          >
            <b>{r.name}</b>
            <span>{t("{n} 条", { n: r.ps.length })}</span>
            <span className="m">{r.c ? <Tag tone="warn">{t("负面")}</Tag> : null}</span>
          </button>
        ))
      ) : (
        <p className="ec-none-s">{t("相关内容少于三条")}</p>
      )}
    </section>
  );
}

/** The three authors most engaged with; a person's name shows when asked. */
function Voices({ loud, t }: { readonly loud: readonly EchoPoint[]; readonly t: T }): ReactNode {
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const seen = new Set<string>();
  const top: EchoPoint[] = [];
  for (const p of loud) {
    const k = `${p.pf}:${p.author || p.id}`;
    if (!seen.has(k)) {
      seen.add(k);
      top.push(p);
    }
    if (top.length === 3) break;
  }
  if (!top.length) return <section />;
  return (
    <section>
      <h3 className="ec-h">{t("互动最多的作者")}</h3>
      {top.map((p, i) => (
        <div key={p.id} className="ec-row">
          <b className="n">{i + 1}</b>
          <Tag tone={p.org ? "line" : ""}>{p.org ? t("媒体与机构") : t("个人")}</Tag>
          <span className="who">
            {p.org || shown.has(p.id) ? (
              p.author || "—"
            ) : (
              <button type="button" className="ec-link" onClick={() => setShown(new Set([...shown, p.id]))}>
                {t("显示作者")}
              </button>
            )}
            <span className="m"> · {platformNames(t)[p.pf]}</span>
          </span>
          <span className="m">{metricsOf(t, p)}</span>
        </div>
      ))}
    </section>
  );
}

/** The category's events, a small theatre each, mentions and engagement by day 7; this one outlined. */
function Peers({ m, peers, t }: { readonly m: EchoTheatre; readonly peers: readonly EchoTheatre[]; readonly t: T }): ReactNode {
  const heard = peers.filter((x) => x.heard);
  const s7 = (x: EchoTheatre): number => x.s7.items;
  const e7 = (x: EchoTheatre): number => x.s7.eng;
  return (
    <section>
      <div className="ec-h-row">
        <h3 className="ec-h">{t("同类对比")}</h3>
        <span className="ec-meta">{t("{cat} · {n} 场 · 按第 7 天", { cat: m.cat || t("未分类"), n: peers.length })}</span>
      </div>
      <div className="ec-peers">
        {peers.slice(0, 12).map((x) => (
          <a key={x.e.id} className={`ec-peer${x === m ? " me" : ""}`} href={`/echo/e/${x.e.id}`}>
            <Mini m={x} g={GEO.mini} label={x.e.title} />
            <span className="ec-meta">{mdLabel(wall(x.e.start, x.e.tz))}</span>
            <b>{x.e.title}</b>
            <span className="ec-meta">
              {x.heard ? t("提及 {n} · 互动 {e}", { n: fmt.number(s7(x)), e: fmt.number(e7(x)) }) : t("未统计")} ·{" "}
              {t("签到人数 {n}", { n: x.seats.came })}
            </span>
          </a>
        ))}
      </div>
      {m.heard && heard.length > 1 ? (
        <div className="ec-tags">
          <Tag>{t("提及 第 {k}", { k: rankOf(s7(m), heard.map(s7)) })}</Tag>
          <Tag>
            {t("签到人数：第 {k} 名", {
              k: rankOf(
                m.seats.came,
                peers.map((x) => x.seats.came),
              ),
            })}
          </Tag>
          <Tag>{t("互动 第 {k}", { k: rankOf(e7(m), heard.map(e7)) })}</Tag>
        </div>
      ) : null}
    </section>
  );
}

/** What to keep: a few links heard outside put into the event's channel (public, or hidden first); a note only coordinators see. */
function Keep({
  useEcho,
  keep,
  note: saveNote,
  toast,
  t,
  e,
  m,
  ed,
}: EchoProps & { readonly e: EchoEvent; readonly m: EchoTheatre; readonly ed: EchoDetail | undefined }): ReactNode {
  const archive = useEcho((s) => s.archive);
  const have = new Set(
    (archive.chans.get(e.id)?.list || []).flatMap((x) => {
      const url = archive.blocks.get(x.block)?.url;
      return url ? [url] : [];
    }),
  );
  const cands = m.pts
    .filter((p) => (p.who === "person" || p.who === "org" || p.who === "own") && p.url && !have.has(p.url))
    .sort((a, b) => (b.eng || 0) - (a.eng || 0))
    .slice(0, 8);
  const [on, setOn] = useState<ReadonlySet<string>>(() => new Set(cands.slice(0, 3).map((p) => p.id)));
  const [hide, setHide] = useState(true);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState(ed?.note || "");
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (!dirty) setNote(ed?.note || "");
  }, [ed?.note, dirty]);
  const put = async (): Promise<void> => {
    setBusy(true);
    try {
      await keep(
        e.id,
        cands.filter((p) => on.has(p.id)),
        hide,
      );
      setOn(new Set());
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  const n = cands.filter((p) => on.has(p.id)).length;
  const pf = platformNames(t);
  return (
    <>
      <h3 className="ec-h" id="keep">
        {t("存档")}
      </h3>
      <div className="ec-keep">
        <section className="ec-box">
          <b className="ec-box-h">{t("添加至本场活动")}</b>
          {cands.length ? (
            cands.map((p) => (
              <label key={p.id} className="ec-check">
                <input
                  type="checkbox"
                  checked={on.has(p.id)}
                  onChange={() => {
                    const s = new Set(on);
                    if (s.has(p.id)) s.delete(p.id);
                    else s.add(p.id);
                    setOn(s);
                  }}
                />
                <span className="m">{pf[p.pf]}</span>
                <span className="t">{p.title || p.text}</span>
              </label>
            ))
          ) : (
            <p className="ec-none-s">{t("暂无可添加的链接")}</p>
          )}
          {cands.length ? (
            <>
              <div className="ec-keep-go">
                {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as on the rest of the page; a fieldset would bring its own frame */}
                <div className="ec-seg" role="group" aria-label={t("添加后")}>
                  <button type="button" className={!hide ? "on" : ""} aria-pressed={!hide} onClick={() => setHide(false)}>
                    {t("公开")}
                  </button>
                  <button type="button" className={hide ? "on" : ""} aria-pressed={hide} onClick={() => setHide(true)}>
                    {t("隐藏")}
                  </button>
                </div>
                <button type="button" className="ec-btn primary" disabled={!n || busy} onClick={() => void put()}>
                  {t("添加 {n} 件", { n })}
                </button>
              </div>
              <span className="ec-meta">
                {hide
                  ? t("添加至「{title}」· 隐藏", { title: e.title, $key: true })
                  : t("添加至「{title}」· 所有人可见", { title: e.title, $key: true })}
              </span>
            </>
          ) : null}
        </section>
        <section className="ec-box">
          <label className="ec-box-h" htmlFor="ec-note">
            {t("备注")}
          </label>
          <textarea
            id="ec-note"
            className="field"
            rows={5}
            value={note}
            placeholder={t("下次改进……")}
            maxLength={4000}
            onChange={(x) => {
              setNote(x.target.value);
              setDirty(true);
            }}
          />
          <div className="ec-keep-go">
            <span className="ec-meta">{t("仅协调者可见")}</span>
            <span className="grow" />
            {dirty ? (
              <button
                type="button"
                className="ec-btn"
                onClick={async () => {
                  try {
                    await saveNote(e.id, note);
                    setDirty(false);
                  } catch (x) {
                    toast(said(x), true);
                  }
                }}
              >
                {t("保存", { $ctx: "按钮：保存手记" })}
              </button>
            ) : null}
          </div>
        </section>
      </div>
    </>
  );
}

const when = (at: number): string => fmt.dateTime(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/** How it was heard: the last listening, each place, the calls (a fold, as V0.2's). */
function How({ ed, useName, t }: Pick<EchoProps, "useName" | "t"> & { readonly ed: EchoDetail }): ReactNode {
  const runs = ed.runs;
  const last = runs[runs.length - 1];
  const plan = ed.plan;
  const pf = platformNames(t);
  const calls = runs.reduce((s, r) => s + (r.calls || 0), 0);
  // What could not be had: the places this listening skipped and why; 公众号's search gives no reads.
  const gaps = [
    ...Object.entries(last?.src || {})
      .filter(([, x]) => x.st === "skip" && x.why)
      .map(([k, x]) => `${pf[k] || k}：${x.why}`),
    ...(ed.items.some((x) => x.pf === "wx") ? [t("公众号：无阅读数")] : []),
  ];
  return (
    <details className="ec-how">
      <summary>
        <b>{t("数据来源")}</b>
        <span>
          {t("统计 {n} 次 · 调用 {c} 次 · 相关 {y} · 待确认 {u}", { n: runs.length, c: calls, y: last?.yes || 0, u: last?.unsure || 0 })}
        </span>
      </summary>
      <div className="ec-how-b">
        <div>
          <b>{t("关键词")}</b>
          <span className="ec-chips">
            {(plan?.terms || []).map((x) => (
              <span key={x} className="ec-chip">
                {x}
              </span>
            ))}
            {(plan?.accounts || []).map((x) => (
              <span key={`@${x}`} className="ec-chip">
                {`@${x}`}
              </span>
            ))}
          </span>
          {plan?.from ? <span className="ec-meta">{fmt.dateRange(plan.from, plan.to ?? plan.from)}</span> : null}
        </div>
        <div>
          <b>{t("各平台")}</b>
          {Object.entries(last?.src || {}).map(([k, s]) => (
            <span key={k} className="ec-meta">
              {pf[k] || k}
              {"："}
              {s.st === "done" ? t("{n} 条", { n: s.n }) : s.why || s.st}
            </span>
          ))}
        </div>
        {last?.queries?.length ? (
          <div>
            <b>{t("网页检索词")}</b>
            <span className="ec-chips">
              {last.queries.map((x) => (
                <span key={x} className="ec-chip">
                  {x}
                </span>
              ))}
            </span>
          </div>
        ) : null}
        {last?.snow?.length ? (
          <div>
            <b>{t("追加检索")}</b>
            <span className="ec-chips">
              {last.snow.map((x) => (
                <span key={x} className="ec-chip">
                  {`#${x}`}
                </span>
              ))}
            </span>
          </div>
        ) : null}
        <div>
          <b>{t("时间")}</b>
          {runs
            .slice(-5)
            .reverse()
            .map((r) => (
              <RunLine key={r.at} r={r} useName={useName} t={t} />
            ))}
          <span className="ec-meta">{t("判定：每条附原文依据和把握度，有把握的自动收录或排除")}</span>
        </div>
        {gaps.length ? (
          <div>
            <b>{t("缺失数据")}</b>
            {gaps.map((x) => (
              <span key={x} className="ec-meta">
                {x}
              </span>
            ))}
          </div>
        ) : null}
        {ed.calls.length ? (
          <details className="ec-calls">
            <summary>{t("调用记录 ›")}</summary>
            <CallLog calls={ed.calls} when={when} t={t} />
          </details>
        ) : null}
      </div>
    </details>
  );
}

/** One listening: when, by whom (or by itself), how many calls, how many new. */
function RunLine({ r, useName, t }: Pick<EchoProps, "useName" | "t"> & { readonly r: EchoRun }): ReactNode {
  const name = useName(r.by === "auto" ? "" : r.by);
  return (
    <span className="ec-meta">
      {when(r.at)}
      {" · "}
      {r.by === "auto" ? t("自动") : name}
      {" · "}
      {t("{n} 次", { n: r.calls || 0 })}
      {typeof r.new === "number" ? ` · ${t("新增 {n} 条", { n: r.new })}` : ""}
    </span>
  );
}

/** A listening going on: the totals on one line, each place on another. */
function Listening({ e, job, stop, t }: Pick<EchoProps, "stop" | "t"> & { readonly e: EchoEvent; readonly job: EchoJob }): ReactNode {
  const pf = platformNames(t);
  const [asked, setAsked] = useState(false);
  return (
    <section className="ec-listen">
      <div className="ec-listen-h">
        <Tag tone="run">{job.state === "judging" ? t("判定中") : t("统计中")}</Tag>
        <span>{t("调用 {n} 次", { n: job.calls })}</span>
        <span>{t("检索到 {n}", { n: job.found })}</span>
        {job.todo ? <span>{t("判定 {n} / {m}", { n: job.judged, m: job.todo })}</span> : null}
        <span className="grow" />
        <Tag tone="line">{t("可关闭页面")}</Tag>
        <button
          type="button"
          className="ec-btn sm"
          disabled={asked || job.stop}
          onClick={() => {
            setAsked(true);
            stop(e.id).catch(() => setAsked(false));
          }}
        >
          {asked || job.stop ? t("正在停止") : t("停止")}
        </button>
      </div>
      <div className="ec-listen-s">
        {Object.entries(job.src || {}).map(([k, s]) => (
          <span key={k} className={`ec-src ${s.st}`}>
            <i />
            {pf[k] || k}
            {s.st === "done" ? ` · ${t("{n} 条", { n: s.n })}` : s.why ? ` · ${s.why}` : ""}
          </span>
        ))}
      </div>
    </section>
  );
}

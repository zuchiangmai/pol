// One event's echo: the big theatre and the post picked on it, one sentence,
// a few numbers, the loudest posts, where and who, its peers, what to keep,
// how it was heard; and the sheets over it (sheets.tsx). All of it is drawn
// from the event's theatre and detail as the model hands them; what needs the
// city's echo service (a listening, the review) the model refuses.

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { type CSSProperties, type ReactNode, useState } from "react";
import type { EchoCover, EchoEvent, EchoSummary, EchoTheatre } from "../model.ts";
import { How, Keep, Listening } from "./event-keep.tsx";
import { AddLink, Card, Numbers, Peers, Themes, Timeline, Voices, Where } from "./event-panels.tsx";
import { Legend, Pan, Theater } from "./event-theater.tsx";
import type { EchoProps, T } from "./face.ts";
import { hueOf, keysHref, mdLabel, wall } from "./lib/ev.ts";
import { median } from "./lib/theatre.ts";
import { ageOf, dayName, pct, platformNames, Tag } from "./parts.tsx";
import { Check, ListenSheet, ShareSheet } from "./sheets.tsx";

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

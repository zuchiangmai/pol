// Echo event metrics, timeline, add-link bar, venue/themes/voices/peers panels.
import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useState } from "react";
import type { EchoDetail, EchoEvent, EchoPoint, EchoTheatre } from "../model.ts";
import type { EchoProps, T } from "./face.ts";
import { mdLabel, wall } from "./lib/ev.ts";
import { GEO, median, rankOf } from "./lib/theatre.ts";
import { dayName, Mini, metricsOf, pct, platformNames, Tag, whoNames } from "./parts.tsx";

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** The numbers: check-ins, mentions, engagement, views, media, the city; a category's median by day 7, of others counted. */
export function Numbers({ m, peers, t }: { readonly m: EchoTheatre; readonly peers: readonly EchoTheatre[]; readonly t: T }): ReactNode {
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
export function Timeline({ m, setSel, t }: { readonly m: EchoTheatre; readonly setSel: (id: string) => void; readonly t: T }): ReactNode {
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
export function AddLink({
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

export function Card({ p, onPick, t }: { readonly p: EchoPoint; readonly onPick: () => void; readonly t: T }): ReactNode {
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
export function Where({ m, ed, t }: { readonly m: EchoTheatre; readonly ed: EchoDetail | undefined; readonly t: T }): ReactNode {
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
export function Themes({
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
export function Voices({ loud, t }: { readonly loud: readonly EchoPoint[]; readonly t: T }): ReactNode {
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
export function Peers({ m, peers, t }: { readonly m: EchoTheatre; readonly peers: readonly EchoTheatre[]; readonly t: T }): ReactNode {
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

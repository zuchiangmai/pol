// The sheets over 回声's page, each the parts library's Sheet, open while the
// address names it: a count (what to listen for, where, for how long, at what
// cost), the review (those not sure, those left out, a spot check), the share
// card, and the settings. Closing one goes back to the page under it.

import { fmt } from "@pol/ui/helpers";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { EchoDetail, EchoEvent, EchoHeard, EchoSettings, EchoTheatre } from "../model.ts";
import type { EchoProps } from "./face.ts";
import { dayOf, keysHref, mdLabel, wall } from "./lib/ev.ts";
import { callsOf, FREE, GROUPS, JOA, KEY_OF, onFor, SOURCES } from "./lib/plan.ts";
import { termsOf, tooCommon, windowOf } from "./lib/theatre.ts";
import { dayName, pct, platformNames, Tag } from "./parts.tsx";

const DAY = 86_400_000;
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** A count: what to listen for (brought out, each removable, more to add), where (each with its price), when; the button says at most how many calls and about what it costs. */
export function ListenSheet({
  useEcho,
  suggest,
  listen,
  go,
  t,
  e,
  m,
  ed,
}: EchoProps & { readonly e: EchoEvent; readonly m: EchoTheatre; readonly ed: EchoDetail | undefined }): ReactNode {
  const events = useEcho((s) => s.events);
  const view = useEcho((s) => s.service);
  const plan0 = ed?.plan;
  const [terms, setTerms] = useState<readonly string[]>(() => (plan0?.terms.length ? plan0.terms : termsOf(e, events)));
  const [accounts, setAccounts] = useState<readonly string[]>(() => plan0?.accounts || []);
  const [queries, setQueries] = useState<readonly string[]>(() => plan0?.queries || []);
  const [qAdd, setQAdd] = useState("");
  const [asking, setAsking] = useState(false);
  // Addresses only this event has (its sign-up page): a post naming one is about it. Not listened for yet: taken from its introduction.
  const [links, setLinks] = useState<readonly string[]>(
    () => plan0?.links || [...new Set((e.about || "").match(/https?:\/\/[^\s<>"'，。、）)]+/g) || [])].slice(0, 6),
  );
  const [lnk, setLnk] = useState("");
  const [srcs, setSrcs] = useState<ReadonlySet<string>>(() => new Set(plan0?.sources.length ? plan0.sources : onFor(e)));
  const [add, setAdd] = useState("");
  const [acc, setAcc] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const keys = view?.keys || {};
  const prices = view?.prices || {};
  const use = view?.usage || { calls: 0 };
  const s = view?.settings || { perMonth: 300, perEvent: 40 };
  const [w0, w1] = plan0?.from ? [plan0.from, plan0.to ?? plan0.from] : windowOf(e);
  const oldNews = Date.now() - w0 > 83 * DAY;
  const keyed = (k: string): boolean => FREE.has(k) || !!keys[KEY_OF[k] || "justoneapi"];
  const avail = (k: string): boolean => keyed(k) && !(k === "news" && oldNews);
  const unkeyed = SOURCES.filter((k) => !keyed(k)).length;
  const chosen = SOURCES.filter((k) => srcs.has(k) && avail(k));
  const per = (k: string): number => callsOf(k, terms.length, queries.length);
  const calls = Math.min(
    s.perEvent,
    chosen.reduce((n, k) => n + per(k), 0),
  );
  const fee =
    Math.min(
      1,
      calls /
        Math.max(
          1,
          chosen.reduce((n, k) => n + per(k), 0),
        ),
    ) *
      chosen.reduce((n, k) => n + per(k) * (prices[k] || 0.2), 0) +
    (keys.deepseek ? 0.3 : 0);
  const webOn = chosen.some((k) => KEY_OF[k]);
  const plan = async (): Promise<void> => {
    setAsking(true);
    try {
      setQueries(await suggest(e.id, terms));
    } catch (x) {
      setErr(said(x));
    }
    setAsking(false);
  };
  const common = terms.length > 0 && terms.every(tooCommon);
  const to = [
    chosen.some((k) => JOA.has(k)) ? "Just One API" : "",
    chosen.includes("web") ? "OpenRouter" : "",
    chosen.includes("bocha") ? t("博查") : "",
    chosen.includes("cfweb") ? "Cloudflare" : "",
    chosen.includes("hn") ? "Hacker News" : "",
    chosen.includes("bsky") ? "Bluesky" : "",
    chosen.includes("masto") ? "Mastodon" : "",
  ].filter(Boolean);
  // Asked for on its own: inside another t()'s values its context would be taken for the outer sentence's.
  const sep = t("、", { $ctx: "并列的几个名字之间的分隔号" });
  const pf = platformNames(t);
  const close = (): void => go(`/echo/e/${e.id}`);
  const start = async (): Promise<void> => {
    setBusy(true);
    setErr("");
    try {
      await listen(e.id, { terms, accounts, links, queries, sources: chosen, cat: m.cat });
      close();
    } catch (x) {
      setErr(said(x));
      setBusy(false);
    }
  };
  const chip = (list: readonly string[], set: (next: readonly string[]) => void, x: string): ReactNode => (
    <span key={x} className="ec-chip x">
      {x}
      <button type="button" aria-label={t("移除")} onClick={() => set(list.filter((y) => y !== x))}>
        ×
      </button>
    </span>
  );
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("开始统计")}
      description={e.title}
      closeLabel={t("关闭")}
      className="ec-sheet wide ec-serif-title"
    >
      <div className="ec-sheet-b">
        <b className="ec-lab">{t("关键词")}</b>
        <div className="ec-chips">
          {terms.map((x) =>
            tooCommon(x) ? (
              <span key={x} className="ec-chip x warn">
                {x}
                <button type="button" aria-label={t("移除")} onClick={() => setTerms(terms.filter((y) => y !== x))}>
                  ×
                </button>
              </span>
            ) : (
              chip(terms, setTerms, x)
            ),
          )}
          <input
            className="ec-add"
            value={add}
            placeholder={t("+ 添加")}
            aria-label={t("添加关键词")}
            maxLength={60}
            onChange={(x) => setAdd(x.target.value)}
            onKeyDown={(x) => {
              if (x.key === "Enter" && add.trim()) {
                setTerms([...new Set([...terms, add.trim()])].slice(0, 8));
                setAdd("");
              }
            }}
          />
        </div>
        {common ? <p className="ec-say bad">{t("关键词过于常见，请添加限定词")}</p> : null}
        <b className="ec-lab">{t("主办账号")}</b>
        <div className="ec-chips">
          {accounts.map((x) => chip(accounts, setAccounts, x))}
          <input
            className="ec-add"
            value={acc}
            placeholder={t("+ 账号")}
            aria-label={t("添加主办账号")}
            maxLength={60}
            onChange={(x) => setAcc(x.target.value)}
            onKeyDown={(x) => {
              if (x.key === "Enter" && acc.trim()) {
                setAccounts([...new Set([...accounts, acc.trim().replace(/^@/, "")])].slice(0, 6));
                setAcc("");
              }
            }}
          />
        </div>
        <b className="ec-lab">{t("网址")}</b>
        <div className="ec-chips">
          {links.map((x) => chip(links, setLinks, x))}
          <input
            className="ec-add"
            value={lnk}
            placeholder={t("+ 网址")}
            aria-label={t("添加网址")}
            maxLength={300}
            onChange={(x) => setLnk(x.target.value)}
            onKeyDown={(x) => {
              const v = lnk.trim();
              if (x.key === "Enter" && /^https?:\/\/\S+$/.test(v)) {
                setLinks([...new Set([...links, v])].slice(0, 6));
                setLnk("");
              }
            }}
          />
        </div>
        {webOn ? (
          <>
            <div className="ec-row2">
              <b className="ec-lab">{t("网页检索词")}</b>
              <span className="grow" />
              {keys.deepseek ? (
                <button type="button" className="ec-link" disabled={asking} onClick={() => void plan()}>
                  {asking ? t("正在生成…") : queries.length ? t("重新生成") : t("生成")}
                </button>
              ) : null}
            </div>
            <div className="ec-chips">
              {queries.map((x) => chip(queries, setQueries, x))}
              <input
                className="ec-add"
                value={qAdd}
                placeholder={t("+ 添加")}
                aria-label={t("添加网页检索词")}
                maxLength={60}
                onChange={(x) => setQAdd(x.target.value)}
                onKeyDown={(x) => {
                  if (x.key === "Enter" && qAdd.trim()) {
                    setQueries([...new Set([...queries, qAdd.trim()])].slice(0, 8));
                    setQAdd("");
                  }
                }}
              />
            </div>
            {!queries.length ? <span className="ec-meta">{keys.deepseek ? t("开始后自动生成") : t("按关键词检索")}</span> : null}
          </>
        ) : null}
        {/* pol: only the platforms that can be used are offered; those without a key are said once, under them */}
        {GROUPS.map(([g, ks]) => [g, ks.filter(avail)] as const)
          .filter(([, ks]) => ks.length)
          .map(([g, ks]) => (
            <div key={g}>
              <b className="ec-lab">{g === "cn" ? t("中文平台") : g === "intl" ? t("国际平台") : t("网页")}</b>
              <div className="ec-pills">
                {ks.map((k) => {
                  const onk = srcs.has(k);
                  return (
                    <button
                      key={k}
                      type="button"
                      className={`ec-pill${onk ? " on" : ""}`}
                      aria-pressed={onk}
                      onClick={() => {
                        const n = new Set(srcs);
                        if (n.has(k)) n.delete(k);
                        else n.add(k);
                        setSrcs(n);
                      }}
                    >
                      {pf[k]}
                      <span>{FREE.has(k) ? t("免费") : `¥${fmt.number(prices[k] || 0, { maximumFractionDigits: 2 })}`}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        {unkeyed ? (
          <p className="ec-meta">
            {t("另有 {n} 个平台未配置密钥", { n: unkeyed })} ·{" "}
            <a className="ec-link" href={keysHref(e.polis)}>
              {t("前往大使馆配置 ›")}
            </a>
          </p>
        ) : null}
        <div className="ec-row2">
          <b className="ec-lab">{t("时间")}</b>
          <span>{`${mdLabel(wall(w0, e.tz))} – ${mdLabel(wall(w1, e.tz))}`}</span>
        </div>
      </div>
      <div className="ec-sheet-f">
        <span className="ec-meta">{t("名称与简介将发送至 {to}，检索结果将发送至 DeepSeek", { to: to.join(sep) || "—", $key: true })}</span>
        <div className="ec-sheet-go">
          <span className="ec-warn">{t("按次计费，不退款", { $key: true })}</span>
          <Tag tone="line">{t("本月剩余 {n} 次", { n: Math.max(0, s.perMonth - use.calls) })}</Tag>
          <span className="grow" />
          <span className="ec-meta">
            {t("最多 {n} 次 · 约 ¥{fee}", { n: calls, fee: fmt.number(fee, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) })}
          </span>
          <button
            type="button"
            className="ec-btn primary big"
            disabled={busy || !chosen.length || common || e.scope === "link"}
            onClick={() => void start()}
          >
            {t("开始统计")}
          </button>
        </div>
        {err ? <p className="ec-say bad">{err}</p> : null}
      </div>
    </Sheet>
  );
}

/** One fixed order for the spot check, by the item's id. */
const hash = (s: string): number => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
};
const eff = (x: EchoHeard): string | undefined => x.human || x.ai;

/**
 * The review: one list, three tabs. 待确认: what the model was not sure of, the surest first, by query, judged one or
 * a group at a time; 已排除: left out by the model or by a coordinator, to put back; 抽查: a few the model took and a
 * few it left out, without how it judged them. Keys: J and K move, Y and N judge, X picks.
 */
export function Check(props: EchoProps & { readonly e: EchoEvent; readonly ed: EchoDetail | undefined }): ReactNode {
  const { e, ed, go, t } = props;
  const close = (): void => go(`/echo/e/${e.id}`);
  if (!ed)
    return (
      <Sheet
        open
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={t("审核")}
        closeLabel={t("关闭")}
        className="ec-sheet"
      >
        <p className="ec-none-s">{t("正在载入…")}</p>
      </Sheet>
    );
  return <Review {...props} ed={ed} close={close} />;
}

function Review({
  verdict,
  keys,
  toast,
  t,
  e,
  ed,
  close,
}: EchoProps & { readonly e: EchoEvent; readonly ed: EchoDetail; readonly close: () => void }): ReactNode {
  const items = ed.items;
  const [tab, setTab] = useState<"u" | "n" | "s">("u");
  const [sel, setSel] = useState<ReadonlySet<string>>(() => new Set());
  const [cur, setCur] = useState(0);
  const [busy, setBusy] = useState(false);
  const curRow = useRef<HTMLDivElement>(null);
  // The spot check's few are picked as the sheet opens, and stay while they are judged.
  const [spot] = useState(() => {
    const pick = (v: string): EchoHeard[] =>
      items
        .filter((x) => !x.human && x.ai === v)
        .sort((a, b) => hash(a.id) - hash(b.id))
        .slice(0, 5);
    return [...pick("y"), ...pick("n")].map((x) => x.id);
  });
  const lists = {
    u: items.filter((x) => eff(x) === "u" || (!x.human && !x.ai)).sort((a, b) => (b.sc ?? 0.4) - (a.sc ?? 0.4)),
    n: items.filter((x) => eff(x) === "n").sort((a, b) => (b.sc ?? 0) - (a.sc ?? 0)),
    s: spot.flatMap((id) => items.find((x) => x.id === id) ?? []),
  };
  const list = lists[tab];
  const blind = tab === "s";
  const groups: { k: string; xs: EchoHeard[] }[] = [];
  for (const x of list) {
    const k = blind ? "" : x.q || "";
    const g = groups.find((y) => y.k === k);
    if (g) g.xs.push(x);
    else groups.push({ k, xs: [x] });
  }
  const flat = groups.flatMap((g) => g.xs);
  const judge = async (ids: readonly string[], v: "y" | "n" | ""): Promise<void> => {
    if (!ids.length) return;
    setBusy(true);
    try {
      await verdict(e.id, ids, v);
      setSel(new Set([...sel].filter((x) => !ids.includes(x))));
    } catch (x) {
      toast(said(x), true);
    }
    setBusy(false);
  };
  const toggle = (id: string): void => {
    const n = new Set(sel);
    if (n.has(id)) n.delete(id);
    else n.add(id);
    setSel(n);
  };
  useEffect(() =>
    keys((x) => {
      if (/^(INPUT|TEXTAREA)$/.test((x.target as HTMLElement | null)?.tagName ?? "")) return;
      const it = flat[Math.min(cur, flat.length - 1)];
      if (x.key === "j") setCur(Math.min(flat.length - 1, cur + 1));
      else if (x.key === "k") setCur(Math.max(0, cur - 1));
      else if (it && x.key === "x") toggle(it.id);
      else if (it && (x.key === "y" || x.key === "n") && !busy) void judge([it.id], x.key);
      else return;
      x.preventDefault();
    }),
  );
  useEffect(() => {
    void cur;
    void tab;
    curRow.current?.scrollIntoView({ block: "nearest" });
  }, [cur, tab]);
  const pf = platformNames(t);
  const chosen = [...sel].filter((id) => list.some((x) => x.id === id));
  const tabs = [
    ["u", t("待确认"), lists.u.length],
    ["n", t("已排除"), lists.n.length],
    ["s", t("抽查"), lists.s.length],
  ] as const;
  const row = (x: EchoHeard): ReactNode => {
    const text = x.text || x.title || "";
    const at = !blind && x.span ? text.indexOf(x.span) : -1;
    const i = flat.indexOf(x);
    const cut = (z: string): string => (z.length > 220 ? `${z.slice(0, 220)}…` : z);
    return (
      // biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: the row is moved to with J and K; its controls are buttons
      <div key={x.id} ref={i === cur ? curRow : undefined} className={`ec-rv-row${i === cur ? " cur" : ""}`} onClick={() => setCur(i)}>
        <input type="checkbox" checked={sel.has(x.id)} aria-label={t("选择")} onChange={() => toggle(x.id)} />
        <div className="ec-rv-m">
          <span className="ec-meta">
            {[pf[x.pf] || x.pf, dayName(t, dayOf(x.at || e.start, e)), x.own ? t("主办发布") : x.org ? x.author : t("个人")]
              .filter(Boolean)
              .join(" · ")}
            {x.url ? (
              <>
                {" · "}
                <a href={x.url} target="_blank" rel="noopener noreferrer">
                  {t("原帖 ↗")}
                </a>
              </>
            ) : null}
          </span>
          <p>
            {at >= 0 && x.span ? (
              <>
                {cut(text.slice(0, at))}
                <mark>{x.span}</mark>
                {cut(text.slice(at + x.span.length))}
              </>
            ) : (
              cut(text)
            )}
          </p>
          {!blind ? (
            <div className="ec-tags">
              {x.on ? <Tag tone="line">{t("依据：{on}", { on: x.on })}</Tag> : null}
              {typeof x.sc === "number" && !x.human ? <Tag tone="ai">{t("把握度 {p}", { p: pct(x.sc) })}</Tag> : null}
              {x.human ? <Tag tone="ok">{t("人工确认")}</Tag> : null}
            </div>
          ) : null}
        </div>
        <div className="ec-rv-b">
          {tab === "n" && x.human === "n" ? (
            <button type="button" className="ec-btn sm" disabled={busy} onClick={() => void judge([x.id], "")}>
              {t("撤回确认")}
            </button>
          ) : null}
          {tab !== "n" ? (
            <button type="button" className="ec-btn sm" disabled={busy} onClick={() => void judge([x.id], "n")}>
              {t("不相关")}
            </button>
          ) : null}
          <button type="button" className="ec-btn sm primary" disabled={busy} onClick={() => void judge([x.id], "y")}>
            {t("相关")}
          </button>
        </div>
      </div>
    );
  };
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("审核")}
      closeLabel={t("关闭")}
      className="ec-sheet wide"
    >
      <div className="ec-sheet-h">
        {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as on the page under the sheet; a fieldset would bring its own frame */}
        <div className="ec-seg" role="group" aria-label={t("审核")}>
          {tabs.map(([k, name, n]) => (
            <button
              key={k}
              type="button"
              className={tab === k ? "on" : ""}
              aria-pressed={tab === k}
              onClick={() => {
                setTab(k);
                setCur(0);
                setSel(new Set());
              }}
            >
              {name} {n}
            </button>
          ))}
        </div>
      </div>
      <div className="ec-sheet-b ec-rv">
        {!list.length ? (
          <p className="ec-none-s">{tab === "u" ? t("没有待确认的内容") : tab === "n" ? t("没有已排除的内容") : t("没有可抽查的内容")}</p>
        ) : (
          groups.map((g) => (
            <section key={g.k || "-"}>
              {groups.length > 1 || g.k ? (
                <div className="ec-rv-g">
                  <b>{g.k ? t("检索词「{q}」", { q: g.k }) : t("其他")}</b>
                  <span className="ec-meta">{t("{n} 条", { n: g.xs.length })}</span>
                  <span className="grow" />
                  {tab === "u" ? (
                    <button
                      type="button"
                      className="ec-link"
                      disabled={busy}
                      onClick={() =>
                        void judge(
                          g.xs.map((x) => x.id),
                          "n",
                        )
                      }
                    >
                      {t("整组不相关")}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {g.xs.map(row)}
            </section>
          ))
        )}
      </div>
      <div className="ec-sheet-f">
        <div className="ec-sheet-go">
          <span className="ec-meta">{chosen.length ? t("已选 {n} 条", { n: chosen.length }) : t("J、K 移动 · Y、N 判定 · X 选择")}</span>
          <span className="grow" />
          {chosen.length ? (
            <>
              <button type="button" className="ec-btn" disabled={busy} onClick={() => void judge(chosen, "n")}>
                {t("不相关")}
              </button>
              <button type="button" className="ec-btn primary" disabled={busy} onClick={() => void judge(chosen, "y")}>
                {t("相关")}
              </button>
            </>
          ) : tab === "u" && list.length ? (
            <button
              type="button"
              className="ec-btn"
              disabled={busy}
              onClick={() =>
                void judge(
                  list.map((x) => x.id),
                  "n",
                )
              }
            >
              {t("其余全部不相关")}
            </button>
          ) : null}
        </div>
      </div>
    </Sheet>
  );
}

/** The share card: drawn, looked at, saved as a picture. */
export function ShareSheet({ shareCard, go, toast, t, e, m }: EchoProps & { readonly e: EchoEvent; readonly m: EchoTheatre }): ReactNode {
  const [url, setUrl] = useState("");
  const close = (): void => go(`/echo/e/${e.id}`);
  const theatreRef = useRef(m);
  theatreRef.current = m;
  useEffect(() => {
    void e.id;
    void m.sum.authors;
    void m.sum.city;
    void m.seats.came;
    let live = true;
    shareCard(theatreRef.current).then(
      (got) => {
        if (live) setUrl(got);
      },
      (x: unknown) => toast(said(x), true),
    );
    return () => {
      live = false;
    };
  }, [e.id, m.sum.authors, m.sum.city, m.seats.came, shareCard, toast]);
  const name = `${`${t("回声")}-${String(e.title || "")}`.replace(/[\\/:*?"<>|\s]+/g, "").slice(0, 60)}.png`;
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("分享卡")}
      closeLabel={t("关闭")}
      className="ec-sheet"
    >
      <div className="ec-sheet-b ec-share">{url ? <img src={url} alt={e.title} /> : <p className="ec-none-s">{t("正在生成…")}</p>}</div>
      <div className="ec-sheet-f">
        <div className="ec-sheet-go">
          <span className="grow" />
          <a className={`ec-btn primary${url ? "" : " off"}`} href={url || undefined} download={name}>
            {t("保存图片")}
          </a>
        </div>
      </div>
    </Sheet>
  );
}

/** The settings: listen by itself after each event (days 1, 7 and 30), the limits for an event and a month, the keys. */
export function Settings({ useEcho, saveSettings, go, t }: EchoProps): ReactNode {
  const view = useEcho((s) => s.service);
  const city = useEcho((s) => s.city?.id ?? "");
  const [s, setS] = useState<{ auto: boolean; perEvent: number | ""; perMonth: number | "" }>(
    () => view?.settings || { auto: false, perEvent: 40, perMonth: 300 },
  );
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const keys = view?.keys || {};
  const use = view?.usage || { calls: 0, fee: 0 };
  const close = (): void => go("/echo");
  const save = async (): Promise<void> => {
    setBusy(true);
    try {
      const next: EchoSettings = { auto: s.auto, perEvent: s.perEvent || 1, perMonth: s.perMonth || 1 };
      await saveSettings(next);
      close();
    } catch (x) {
      setErr(said(x));
      setBusy(false);
    }
  };
  // A field emptied stays empty; it is held to at least 1 when saved.
  const num =
    (k: "perEvent" | "perMonth") =>
    (x: { target: { value: string } }): void =>
      setS({ ...s, [k]: x.target.value === "" ? "" : Math.max(1, Number.parseInt(x.target.value, 10) || 1) });
  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
      title={t("设置")}
      closeLabel={t("关闭")}
      className="ec-sheet"
    >
      <div className="ec-sheet-b">
        <label className="ec-switch">
          <span>
            <b>{t("自动统计")}</b>
            <span className="ec-meta">{t("第 1、7、30 天 · 已通过审核的公开活动")}</span>
          </span>
          <input
            type="checkbox"
            role="switch"
            aria-checked={s.auto}
            checked={s.auto}
            onChange={(x) => setS({ ...s, auto: x.target.checked })}
          />
        </label>
        <b className="ec-lab">{t("上限")}</b>
        <div className="ec-row2">
          <label className="ec-num">
            {t("每场最多")}
            <input className="field" type="number" min="1" max="500" value={s.perEvent} onChange={num("perEvent")} />
            {t("次")}
          </label>
          <label className="ec-num">
            {t("每月最多")}
            <input className="field" type="number" min="1" max="10000" value={s.perMonth} onChange={num("perMonth")} />
            {t("次")}
          </label>
        </div>
        <span className="ec-bar-use">
          <i style={{ width: `${Math.min(100, (use.calls / Math.max(1, Number(s.perMonth))) * 100)}%` }} />
        </span>
        <span className="ec-meta">
          {t("本月调用 {n} 次 · 约 ¥{fee}", { n: use.calls, fee: fmt.number(use.fee || 0, { maximumFractionDigits: 1 }) })}
        </span>
        <b className="ec-lab">{t("API 密钥")}</b>
        {(
          [
            ["justoneapi", "Just One API", t("社交平台")],
            ["openrouter", "OpenRouter", t("网页")],
            ["bocha", t("博查"), t("中文网页")],
            ["cloudflare", "Cloudflare", t("网页")],
            ["deepseek", "DeepSeek", t("检索计划与判定")],
          ] as const
        ).map(([k, name, what]) => (
          <div key={k} className="ec-row">
            <b>{name}</b>
            <span className="m">{what}</span>
            <span className="grow" />
            <Tag tone={keys[k] ? "ok" : "line"}>{keys[k] ? t("已配置") : t("未配置")}</Tag>
          </div>
        ))}
        <a className="ec-link" href={keysHref(city)}>
          {t("前往大使馆更换 ›")}
        </a>
      </div>
      <div className="ec-sheet-f">
        <span className="ec-meta">{t("名称与简介将发送至已配置的检索服务，检索结果将发送至 DeepSeek", { $key: true })}</span>
        <div className="ec-sheet-go">
          <span className="grow" />
          <button type="button" className="ec-btn primary" disabled={busy} onClick={() => void save()}>
            {t("保存", { $ctx: "按钮：保存回声的设置" })}
          </button>
        </div>
        {err ? <p className="ec-say bad">{err}</p> : null}
      </div>
    </Sheet>
  );
}

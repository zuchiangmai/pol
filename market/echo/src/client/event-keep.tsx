// Echo event archive-keep panel, coordinator note, listening status, and call log.
import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useEffect, useState } from "react";
import type { EchoDetail, EchoEvent, EchoJob, EchoRun, EchoTheatre } from "../model.ts";
import type { EchoProps } from "./face.ts";
import { platformNames, Tag } from "./parts.tsx";
import { CallLog } from "./table.tsx";

const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What to keep: a few links heard outside put into the event's channel (public, or hidden first); a note only coordinators see. */
export function Keep({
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
export function How({ ed, useName, t }: Pick<EchoProps, "useName" | "t"> & { readonly ed: EchoDetail }): ReactNode {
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
export function Listening({
  e,
  job,
  stop,
  t,
}: Pick<EchoProps, "stop" | "t"> & { readonly e: EchoEvent; readonly job: EchoJob }): ReactNode {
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

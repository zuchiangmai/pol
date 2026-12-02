import {
  type EventFeedbackSummary,
  type FoldedFormEntry,
  type FormReviewStatus,
  recordCodeMap,
  recordSlug,
  resolveRecordSlug,
} from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Ico, Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { dayLabel, wall } from "./lib/ev.ts";
import { CopyApplyLinkButton, contactLine, Find, Head, reviewStatusBadge, titleOf } from "./parts.tsx";

const fmtScore = (val: number | null): string => (val === null ? "—" : val.toFixed(1));

/** Coordinator and curator directory for external hosts and standalone inquiries (`/curate/<city>/hosts`). */
export function ApplicationsView({ k, item }: { readonly k: Kit; readonly item: string }): ReactNode {
  const { t, c, forms } = k;
  const filter = k.useStore((s) => s.appFilter);
  const setFilter = k.ui.setAppFilter;
  const query = k.useStore((s) => s.appQuery);
  const setQuery = k.ui.setAppQuery;
  const all = forms.applications;
  const needle = query.trim().toLowerCase();

  const searched = useMemo(() => {
    if (!needle) return all;
    return all.filter((entry) => {
      const name = typeof entry.answers.name === "string" ? entry.answers.name : "";
      const topic = typeof entry.answers.topic === "string" ? entry.answers.topic : "";
      const background = typeof entry.answers.background === "string" ? entry.answers.background : "";
      const contact = contactLine(entry.answers.contact).label;
      return [name, topic, background, contact, k.nameOf(entry.by), entry.note].join(" ").toLowerCase().includes(needle);
    });
  }, [all, needle, k]);

  const counts = useMemo(
    () => ({
      all: searched.length,
      wait: searched.filter((x) => x.status === "wait").length,
      ok: searched.filter((x) => x.status === "ok").length,
      no: searched.filter((x) => x.status === "no").length,
    }),
    [searched],
  );

  const list = useMemo(() => (filter === "all" ? searched : searched.filter((x) => x.status === filter)), [searched, filter]);
  const appCodes = useMemo(() => recordCodeMap(all.map((x) => x.id)), [all]);
  const appTitleOf = (entry: FoldedFormEntry): string => (typeof entry.answers.topic === "string" ? entry.answers.topic : "");
  const appSlug = (entry: FoldedFormEntry): string => recordSlug(entry.id, appTitleOf(entry), appCodes);
  const picked = item ? resolveRecordSlug(item, all, (x) => x.id, appTitleOf, appCodes) : undefined;
  const pendingCount = all.filter((x) => x.status === "wait").length;

  const idx = picked ? list.findIndex((x) => x.id === picked.id) : -1;
  const prev = idx > 0 ? (list[idx - 1] ?? null) : null;
  const next = idx >= 0 && idx + 1 < list.length ? (list[idx + 1] ?? null) : null;
  const basePath = `${k.base}/hosts`;

  return (
    <>
      <Head title={t("发起人")} sub={pendingCount ? t("{n} 人待审核", { n: pendingCount }) : null}>
        <div className="cu-form-headacts">
          <CopyApplyLinkButton k={k} />
        </div>
        {all.length > 0 ? <Find t={t} q={query} setQ={setQuery} label={t("搜索发起人或联系方式")} /> : null}
      </Head>

      {all.length > 0 ? (
        <div className="cu-chips">
          {(
            [
              ["all", t("全部"), counts.all],
              ["wait", t("待审核", { $ctx: "状态：等待审核" }), counts.wait],
              ["ok", t("已通过"), counts.ok],
              ["no", t("已驳回", { $ctx: "活动的审核状态：没让进城的日历" }), counts.no],
            ] as const
          ).map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className={`cu-chip${filter === key ? " on" : ""}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
              <i>{fmt.number(n)}</i>
            </button>
          ))}
        </div>
      ) : null}

      <div className="cu-split" data-item={picked ? "1" : ""}>
        <div className="cu-listcol">
          {list.length > 0 ? (
            <div className="cu-card cu-flush">
              <ul className="cu-rows cu-pad">
                {list.map((entry) => {
                  const name = (typeof entry.answers.name === "string" && entry.answers.name) || k.nameOf(entry.by);
                  const topic = typeof entry.answers.topic === "string" ? entry.answers.topic : "";
                  const background = typeof entry.answers.background === "string" ? entry.answers.background : "";
                  const contact = contactLine(entry.answers.contact).label;
                  const detail = !entry.ref && topic ? topic : background;
                  const badge = reviewStatusBadge(t, entry.status);
                  return (
                    <li key={entry.id}>
                      <a
                        href={`${basePath}/${appSlug(entry)}`}
                        className={`cu-rowlink${picked?.id === entry.id ? " on" : ""}`}
                        aria-current={picked?.id === entry.id ? "page" : undefined}
                      >
                        <Mark id={entry.by} size={32} />
                        <span className="grow">
                          <b dir="auto">{name}</b>
                          <span className="m cu-wrap" dir="auto">
                            {[contact, detail].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span className="cu-form-tags">
                          <i className={`cu-tag cu-st-${badge.cls}`}>{badge.text}</i>
                          {entry.pending ? <i className="cu-tag">{t("未发送")}</i> : null}
                        </span>
                        <Ico name="go" size={16} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="cu-empty">{needle ? t("未找到匹配的发起人") : t("暂无外部发起人，可复制申请链接分享给意向发起人")}</p>
          )}
        </div>
        {picked ? (
          <ApplicationDrawer k={k} entry={picked} cityName={c.name} close={basePath} slugOf={appSlug} prev={prev} next={next} />
        ) : null}
      </div>
    </>
  );
}

function ApplicationDrawer({
  k,
  entry,
  cityName,
  close,
  slugOf,
  prev,
  next,
}: {
  readonly k: Kit;
  readonly entry: FoldedFormEntry;
  readonly cityName: string;
  readonly close: string;
  readonly slugOf: (entry: FoldedFormEntry) => string;
  readonly prev: FoldedFormEntry | null;
  readonly next: FoldedFormEntry | null;
}): ReactNode {
  const { t } = k;
  const [note, setNote] = useState(entry.note);
  const [busy, setBusy] = useState(false);
  const lastId = useRef(entry.id);
  useEffect(() => {
    if (lastId.current !== entry.id) {
      lastId.current = entry.id;
      setNote(entry.note);
    }
  }, [entry.id, entry.note]);

  const name = (typeof entry.answers.name === "string" && entry.answers.name) || k.nameOf(entry.by);
  const contactInfo = contactLine(entry.answers.contact);
  const background = typeof entry.answers.background === "string" ? entry.answers.background : "";
  const topic = typeof entry.answers.topic === "string" ? entry.answers.topic : "";
  const link = typeof entry.answers.link === "string" ? entry.answers.link : "";
  const linkedEv = entry.ref ? k.evs.find((ev) => ev.id === entry.ref) : undefined;
  const badge = reviewStatusBadge(t, entry.status);

  const copyContact = async (): Promise<void> => {
    if (!contactInfo.copyValue) return;
    if (await k.a.copyText(contactInfo.copyValue)) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  };

  const decide = (status: FormReviewStatus, noteOnly = false) =>
    k.run(async () => {
      setBusy(true);
      try {
        await k.a.reviewApplication(entry.id, status, note);
        k.toast(noteOnly ? t("已保存") : status === "ok" ? t("已通过") : t("已驳回", { $ctx: "活动的审核状态：没让进城的日历" }));
      } finally {
        setBusy(false);
      }
    });

  const step = (x: FoldedFormEntry | null, label: string, icon: "up" | "down"): ReactNode =>
    x ? (
      <a className="cu-ib" href={`${close}/${slugOf(x)}`} aria-label={label} title={label}>
        <Ico name={icon} size={18} />
      </a>
    ) : (
      <button type="button" className="cu-ib" disabled aria-label={label}>
        <Ico name={icon} size={18} />
      </button>
    );

  return (
    <aside className="cu-drawer" aria-label={name}>
      <div className="cu-dbar">
        <a
          className="cu-ib cu-dclose"
          href={close}
          data-up=""
          aria-label={t("关闭")}
          title={t("关闭")}
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            if (k.up) k.up(close);
            else k.go(close);
          }}
        >
          <Ico name="x" size={18} />
        </a>
        <span className="grow" />
        {step(prev, t("上一位"), "up")}
        {step(next, t("下一位"), "down")}
      </div>
      <div className="cu-dbody">
        <div className="cu-form-applicant">
          <Mark id={entry.by} size={38} />
          <div className="grow">
            <h2 className="cu-dtitle" dir="auto">
              {name}
            </h2>
            <p className="cu-sub">
              {cityName} · {fmt.dateTime(entry.at)}
            </p>
          </div>
          <span className="cu-form-tags">
            <i className={`cu-tag cu-st-${badge.cls}`}>{badge.text}</i>
            {entry.pending ? <i className="cu-tag">{t("未发送")}</i> : null}
          </span>
        </div>

        <dl className="cu-form-dl">
          <div>
            <dt>{t("联系方式")}</dt>
            <dd className="cu-vetting-contact" dir="auto">
              <span>{contactInfo.label || "—"}</span>
              {contactInfo.copyValue ? (
                <button type="button" className="cu-b ghost cu-vetting-copy" onClick={() => void copyContact()}>
                  <Ico name="link" size={14} />
                  {t("复制")}
                </button>
              ) : null}
            </dd>
          </div>
          {linkedEv ? (
            <div>
              <dt>{t("活动", { $ctx: "标题：关联的那一场活动" })}</dt>
              <dd dir="auto">
                <a
                  className="link"
                  href={`${k.base}/${linkedEv.review === "wait" ? "inbox" : linkedEv.review === "no" ? "returned" : "calendar"}/${recordSlug(linkedEv.id, linkedEv.title, recordCodeMap(k.evs.map((ev) => ev.id)))}`}
                >
                  {titleOf(t, linkedEv)}
                </a>
              </dd>
            </div>
          ) : topic ? (
            <div>
              <dt>{t("活动设想")}</dt>
              <dd dir="auto">{topic}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t("简介")}</dt>
            <dd dir="auto">{background || "—"}</dd>
          </div>
          {link ? (
            <div>
              <dt>{t("链接")}</dt>
              <dd>
                <a className="link" href={link} target="_blank" rel="noopener noreferrer">
                  {link}
                </a>
              </dd>
            </div>
          ) : null}
          {entry.reviewBy ? (
            <div>
              <dt>{t("最近审核")}</dt>
              <dd>
                {k.nameOf(entry.reviewBy)} · {fmt.dateTime(entry.reviewAt)}
              </dd>
            </div>
          ) : null}
        </dl>

        {k.closed ? (
          <p className="cu-closed">{t("这座城已关闭，不能再修改发起人状态。")}</p>
        ) : (
          <div className="cu-form-vet">
            <label className="cu-form-lbl">
              <span>{t("备注")}</span>
              <textarea
                data-note="1"
                className="cu-sheet-in"
                rows={3}
                disabled={busy}
                placeholder={t("沟通情况或备注")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <div className="cu-actions">
              <button type="button" className="cu-b primary" disabled={busy} onClick={decide("ok")}>
                {t("通过", { $ctx: "按钮：让这一场进城的日历" })}
              </button>
              <button type="button" className="cu-b ghost" disabled={busy} onClick={decide(entry.status, true)}>
                {t("保存")}
              </button>
              <button type="button" className="cu-b danger" disabled={busy} onClick={decide("no")}>
                {t("驳回", { $ctx: "按钮：不让这一场进城的日历" })}
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

/** Curate summary dashboard for post-event feedback ratings, response counts, and comments (`/curate/<city>/feedback`) (#4). */
export function FeedbackView({ k, item }: { readonly k: Kit; readonly item: string }): ReactNode {
  const { t, evs, forms } = k;
  const query = k.useStore((s) => s.feedbackQuery);
  const setQuery = k.ui.setFeedbackQuery;
  const byId = useMemo(() => new Map(evs.map((e) => [e.id, e])), [evs]);
  const needle = query.trim().toLowerCase();

  const summaries = useMemo(() => {
    if (!needle) return forms.feedback;
    return forms.feedback.filter((summary) => {
      const ev = byId.get(summary.target);
      const title = ev?.title ?? summary.target;
      const hosts = (ev?.hosts ?? []).map((h) => k.nameOf(h)).join(" ");
      return `${title} ${hosts} ${summary.target}`.toLowerCase().includes(needle);
    });
  }, [forms.feedback, needle, byId, k]);

  const fbCodes = useMemo(() => recordCodeMap([...evs.map((e) => e.id), ...forms.feedback.map((x) => x.target)]), [evs, forms.feedback]);
  const fbSlug = (target: string): string => recordSlug(target, byId.get(target)?.title ?? "", fbCodes);
  const picked = item
    ? resolveRecordSlug(
        item,
        forms.feedback,
        (x) => x.target,
        (x) => byId.get(x.target)?.title ?? "",
        fbCodes,
      )
    : undefined;
  const basePath = `${k.base}/feedback`;
  const idx = picked ? summaries.findIndex((x) => x.target === picked.target) : -1;
  const prev = idx > 0 ? (summaries[idx - 1] ?? null) : null;
  const next = idx >= 0 && idx + 1 < summaries.length ? (summaries[idx + 1] ?? null) : null;

  return (
    <>
      <Head title={t("反馈")} sub={forms.feedback.length ? t("已有 {n} 场收到反馈", { n: forms.feedback.length }) : null}>
        {forms.feedback.length > 0 ? <Find t={t} q={query} setQ={setQuery} label={t("搜索活动或发起人")} /> : null}
      </Head>

      <div className="cu-split" data-item={picked ? "1" : ""}>
        <div className="cu-listcol">
          {summaries.length > 0 ? (
            <div className="cu-card cu-flush">
              <ul className="cu-rows cu-pad">
                {summaries.map((summary) => {
                  const ev = byId.get(summary.target);
                  const title = ev?.title ?? summary.target;
                  const meta = ev
                    ? `${dayLabel(wall(ev.start, ev.tz))} · ${(ev.hosts.length ? ev.hosts : [ev.host]).map((h) => k.nameOf(h)).join(" · ")}`
                    : "";
                  return (
                    <li key={summary.target}>
                      <a
                        href={`${basePath}/${fbSlug(summary.target)}`}
                        className={`cu-rowlink${picked?.target === summary.target ? " on" : ""}`}
                        aria-current={picked?.target === summary.target ? "page" : undefined}
                      >
                        <span className="cu-ico">
                          <Ico name="star" size={19} />
                        </span>
                        <span className="grow">
                          <b dir="auto">{title}</b>
                          <span className="m cu-wrap">
                            {meta ? `${meta} · ` : ""}
                            {t("整体 {overall} · 沟通 {comm} · 支持 {support}", {
                              overall: fmtScore(summary.averages.overall),
                              comm: fmtScore(summary.averages.communication),
                              support: fmtScore(summary.averages.support),
                            })}
                          </span>
                        </span>
                        <span className="cu-tag">{t("{n} 份反馈", { n: summary.count })}</span>
                        <Ico name="go" size={16} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="cu-empty">{needle ? t("未找到匹配的活动反馈") : t("暂无活动后反馈，可在活动详情或管理页复制反馈表链接收集")}</p>
          )}
        </div>
        {picked ? (
          <FeedbackDrawer
            k={k}
            summary={picked}
            title={byId.get(picked.target)?.title ?? picked.target}
            hosts={(byId.get(picked.target)?.hosts ?? []).map((h) => k.nameOf(h)).join(" · ")}
            close={basePath}
            slugOf={fbSlug}
            prev={prev}
            next={next}
          />
        ) : null}
      </div>
    </>
  );
}

function FeedbackDrawer({
  k,
  summary,
  title,
  hosts,
  close,
  slugOf,
  prev,
  next,
}: {
  readonly k: Kit;
  readonly summary: EventFeedbackSummary;
  readonly title: string;
  readonly hosts: string;
  readonly close: string;
  readonly slugOf: (target: string) => string;
  readonly prev: EventFeedbackSummary | null;
  readonly next: EventFeedbackSummary | null;
}): ReactNode {
  const { t } = k;
  const copyFeedback = k.run(async () => {
    const url = k.a.publicUrl(`/events/${slugOf(summary.target)}/feedback`);
    if (await k.a.copyText(url)) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  });

  const step = (x: EventFeedbackSummary | null, label: string, icon: "up" | "down"): ReactNode =>
    x ? (
      <a className="cu-ib" href={`${close}/${slugOf(x.target)}`} aria-label={label} title={label}>
        <Ico name={icon} size={18} />
      </a>
    ) : (
      <button type="button" className="cu-ib" disabled aria-label={label}>
        <Ico name={icon} size={18} />
      </button>
    );

  return (
    <aside className="cu-drawer" aria-label={title}>
      <div className="cu-dbar">
        <a
          className="cu-ib cu-dclose"
          href={close}
          data-up=""
          aria-label={t("关闭")}
          title={t("关闭")}
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            if (k.up) k.up(close);
            else k.go(close);
          }}
        >
          <Ico name="x" size={18} />
        </a>
        <button type="button" className="cu-b sm ghost" onClick={copyFeedback}>
          <Ico name="link" size={16} />
          {t("复制反馈链接")}
        </button>
        <span className="grow" />
        {step(prev, t("上一场"), "up")}
        {step(next, t("下一场"), "down")}
      </div>
      <div className="cu-dbody">
        <div>
          <h2 className="cu-dtitle" dir="auto">
            {title}
          </h2>
          <p className="cu-sub">
            {hosts ? `${hosts} · ` : ""}
            {t("{n} 份反馈", { n: summary.count })}
          </p>
        </div>

        <dl className="cu-fb-stats">
          <div>
            <dt>{t("整体体验")}</dt>
            <dd>{fmtScore(summary.averages.overall)}</dd>
          </div>
          <div>
            <dt>{t("团队沟通")}</dt>
            <dd>{fmtScore(summary.averages.communication)}</dd>
          </div>
          <div>
            <dt>{t("现场支持")}</dt>
            <dd>{fmtScore(summary.averages.support)}</dd>
          </div>
        </dl>

        <ul className="cu-fb-list">
          {summary.entries.map((entry) => {
            const highlights = typeof entry.answers.highlights === "string" ? entry.answers.highlights : "";
            const issues = typeof entry.answers.issues === "string" ? entry.answers.issues : "";
            return (
              <li key={entry.id} className="cu-fb-item">
                <div className="cu-fb-top">
                  <Mark id={entry.by} size={26} />
                  <b className="grow">{k.nameOf(entry.by)}</b>
                  {entry.pending ? <i className="cu-tag">{t("未发送")}</i> : null}
                  <span className="cu-sub">{fmt.dateTime(entry.at)}</span>
                </div>
                <p className="cu-fb-scores">
                  {t("整体 {o} · 沟通 {c} · 支持 {s}", {
                    o: String(entry.answers.overall ?? "—"),
                    c: String(entry.answers.communication ?? "—"),
                    s: String(entry.answers.support ?? "—"),
                  })}
                </p>
                {highlights ? (
                  <p className="cu-fb-txt" dir="auto">
                    <span>{t("亮点")}：</span>
                    {highlights}
                  </p>
                ) : null}
                {issues ? (
                  <p className="cu-fb-txt" dir="auto">
                    <span>{t("待解决问题")}：</span>
                    {issues}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}

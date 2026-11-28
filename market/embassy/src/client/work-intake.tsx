// 入城 (intake): joins to review, open invitations, newcomers, and per-item review.
import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import type { EmbassyInvite } from "../model.ts";
import type { Desk, T } from "./face.ts";
import { pipeline } from "./lib/people.ts";
import { linkLive, stewardsOf } from "./lib/polis.ts";
import { acct, Face, Head, Ico, InviteButton, ScanButton, sinceText, toReview, viaLine, when } from "./parts.tsx";
import { showInvite, terms } from "./sheets.tsx";

const SEP = " · ";

/* ---------- 入城: one way in ---------- */
/* pol: no 驻留 or 待领签证 source (pol has no residencies and no named visas) */
const SOURCES = (t: T): readonly (readonly [string, string])[] => [
  ["", t("全部")],
  ["join", t("申请", { $ctx: "入城的来源：自己申请的" })],
  ["link", t("邀请链接", { $ctx: "标题：发出去的邀请链接列表" })],
];

/* pol: how joins are admitted, on the city's card: one choice, said in one line under it */
function Admission({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, run, props, closed } = desk;
  if (!c.admit) return null;
  const open = c.admit === "open";
  const pick = (mode: "open" | "manual") => run(() => props.setAdmit(mode));
  const said = <p className="em-quiet">{open ? t("申请加入的人马上成为居民。") : t("申请由协调者逐个审核。")}</p>;
  // A closed city (zumind 0184): how it admitted, said, and no choosing another.
  if (closed) return <div className="em-admit">{said}</div>;
  return (
    <div className="em-admit">
      <div
        className="em-chips"
        role="radiogroup"
        aria-label={t("入城方式", { $ctx: "入城的设置：申请的人直接成为居民，还是等协调者逐个审核" })}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: one of two chips, as 入城's other filters are drawn */}
        <button
          type="button"
          role="radio"
          className={`em-chip${open ? "" : " on"}`}
          aria-checked={!open}
          onClick={open ? pick("manual") : undefined}
        >
          {t("逐个审核", { $ctx: "入城方式：申请由协调者一份一份审" })}
        </button>
        {/* biome-ignore lint/a11y/useSemanticElements: one of two chips, as 入城's other filters are drawn */}
        <button
          type="button"
          role="radio"
          className={`em-chip${open ? " on" : ""}`}
          aria-checked={open}
          onClick={open ? undefined : pick("open")}
        >
          {t("直接入城", { $ctx: "入城方式：申请的人马上成为居民" })}
        </button>
      </div>
      {said}
    </div>
  );
}

const Back = ({ href, children }: { readonly href: string; readonly children: ReactNode }): ReactNode => (
  <a className="em-back show" href={href}>
    <Chevron />
    {children}
  </a>
);
const gateWord = (t: T): string => t("入城", { $ctx: "控制台的一区：申请、待领签证、邀请链接" });

export function Pipeline({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, run, open, props, closed } = desk;
  const now = Date.now();
  const src = props.useStore((s) => s.intakeSource);
  const flow = useMemo(() => pipeline(c), [c]);
  const count = (k: string): number => [...flow.review, ...flow.claim].filter((x) => x.source === k).length;
  const review = src ? flow.review.filter((x) => x.source === src) : flow.review;
  const claim = src ? flow.claim.filter((x) => x.source === src) : flow.claim;
  const ended = c.invites.filter((i) => !linkLive(i)).length;
  const inviterOnly = (who: string): boolean => c.inviters.has(who) && !stewardsOf(c).includes(who);
  return (
    <>
      {/* pol: V0.2's 驻留计划 and 申请链接 are left out until pol has records for them */}
      <Head title={gateWord(t)}>
        {closed ? null : (
          <>
            <ScanButton t={t} onClick={() => open({ kind: "scan" })} />
            <InviteButton t={t} onClick={() => open({ kind: "invite" })} />
          </>
        )}
      </Head>
      <Admission desk={desk} />
      <div className="em-tools">
        <span className="em-label">{t("来源")}</span>
        <div className="em-chips">
          {SOURCES(t).map(([k, label]) => (
            <button
              key={k || "all"}
              type="button"
              className={`em-chip${src === k ? " on" : ""}`}
              aria-pressed={src === k}
              onClick={() => props.actions.setIntakeSource(k)}
            >
              {label}
              {k && count(k) ? <i>{count(k)}</i> : null}
            </button>
          ))}
        </div>
      </div>
      <div className="em-lanes">
        <section className="em-lane">
          {/* pol: a lane's count is said only when there is something in it; 邀请 above is the page's one primary button */}
          <h2>
            {toReview(t)}
            {review.length ? <i>{review.length}</i> : null}
            <span className="grow" />
            {flow.review.length && !closed ? (
              <a className="em-b sm" href={`${base}/review`}>
                {t("逐个审核", { $ctx: "按钮：去逐个审核入城申请" })}
              </a>
            ) : null}
          </h2>
          {review.length ? (
            review.map((x) => (
              <a key={x.id} className="em-k" href={`${base}/review/${x.id}`}>
                <span className="em-k-top">
                  <Face id={x.who} size={32} />
                  <span className="grow">
                    <b>{names.of(x.who)}</b>
                    <span className="m">{t("{date} 申请", { date: when(x.at) })}</span>
                  </span>
                </span>
                {x.j.note ? <p className="em-why">{x.j.note}</p> : null}
                <span className="em-k-tags" />
              </a>
            ))
          ) : (
            <p className="em-quiet">{t("暂无新申请")}</p>
          )}
        </section>
        <section className="em-lane">
          <h2>
            {t("待领取", { $ctx: "入城管线的一段：发出去还没被领走的待领签证、还能用的邀请链接" })}
            {claim.length ? <i>{claim.length}</i> : null}
          </h2>
          {claim.length ? (
            /* pol: one invitation admits one person: no count of people, and every link here is still unused */
            claim.map((x) => (
              <div key={x.id} className="em-k">
                <span className="em-k-top">
                  <span className="em-ico">
                    <Ico name="link" size={18} />
                  </span>
                  <span className="grow">
                    <b>{t("邀请链接", { $ctx: "标题：发出去的邀请链接列表" })}</b>
                    <span className="m">
                      {t("{who} 开设", { who: names.of(x.inv.by) })}
                      {SEP}
                      {when(x.inv.at)} <Unsent pending={x.inv.pending} />
                    </span>
                  </span>
                </span>
                {inviterOnly(x.inv.by) ? (
                  <span className="em-k-tags">
                    <span className="em-tag on">{t("邀请人")}</span>
                  </span>
                ) : null}
                <span className="em-k-acts">
                  <button type="button" className="em-b sm" onClick={run(() => showInvite({ ...desk, props }, x.inv))}>
                    {t("链接", { $ctx: "按钮：再看这张邀请的链接" })}
                  </button>
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(x.inv))}>
                      {t("撤回", { $ctx: "按钮：撤回这张邀请" })}
                    </button>
                  )}
                </span>
              </div>
            ))
          ) : (
            <p className="em-quiet">{t("暂无待领取的邀请")}</p>
          )}
          {ended ? (
            <a className="em-fold" href={`${base}/invites`}>
              {t("全部邀请 · 已结束 {n} 个", { n: ended })}
              <Ico name="right" size={16} />
            </a>
          ) : null}
        </section>
        <section className="em-lane">
          <h2>
            {t("落脚", { $ctx: "入城管线的一段：入城 30 天以内的新居民" })}
            {flow.settle.length ? <i>{flow.settle.length}</i> : null}
          </h2>
          {flow.settle.length ? (
            flow.settle.slice(0, 12).map(({ p }) => (
              <a key={p.id} className="em-k" href={`${base}/people/${p.id}`}>
                <span className="em-k-top">
                  <Face id={p.id} size={32} />
                  <span className="grow">
                    <b>{names.of(p.id)}</b>
                    <span className="m">{[sinceText(t, p.at, now), viaLine(t, names, p)].filter(Boolean).join(SEP)}</span>
                  </span>
                </span>
              </a>
            ))
          ) : (
            <p className="em-quiet">{t("暂无新居民")}</p>
          )}
          {flow.settle.length > 12 ? (
            <a className="em-fold" href={`${base}/people`}>
              {t("全部居民")}
              <Ico name="right" size={16} />
            </a>
          ) : null}
        </section>
      </div>
    </>
  );
}

/* ---------- 逐个审核: one join at a time, admitted, declined or skipped, and on to the next ---------- */
const REASONS = (t: T): string[] => [t("资料不足"), t("与本城方向不符"), t("名额已满")];

export function Review({ desk, item }: { readonly desk: Desk; readonly item: string }): ReactNode {
  const { c, t, names, base, run, open, props, sheet, closed } = desk;
  const list = useMemo(() => [...c.pending].sort((a, b) => a.at - b.at), [c]);
  const pos = useRef(0);
  let idx = list.findIndex((j) => j.id === item);
  if (idx < 0) idx = Math.min(pos.current, list.length - 1);
  pos.current = Math.max(0, idx);
  const j = list[idx] ?? null;
  const next = list[idx + 1] ?? list[0];
  const go = (x: typeof j | undefined): void => {
    if (x && x.id !== j?.id) props.go(`/embassy/${c.id}/review/${x.id}`);
  };
  /* While one admission is being signed, a second press (A twice) signs nothing */
  const busy = useRef(false);
  const admit = run(async () => {
    if (busy.current || !j) return;
    busy.current = true;
    try {
      await props.admit(j);
    } finally {
      busy.current = false;
    }
  });
  const decline = (): void => {
    if (j) open({ kind: "decline", join: j, reasons: REASONS(t) });
  };
  /* Keys: A admits, R declines, J skips (not in a field, not while a sheet is open) */
  const heard = useRef<(e: KeyboardEvent) => void>(() => {});
  heard.current = (e) => {
    const target = e.target as Element | null;
    if (!j || sheet || e.metaKey || e.ctrlKey || e.altKey || target?.closest?.("input, textarea, select, [contenteditable]")) return;
    const k = e.key.toLowerCase();
    // In a closed city A and R admit and decline nothing; J still moves on.
    if (closed && k !== "j") return;
    if (k === "a") {
      e.preventDefault();
      void admit();
    } else if (k === "r") {
      e.preventDefault();
      decline();
    } else if (k === "j") {
      e.preventDefault();
      go(next);
    }
  };
  const { keys } = props;
  useEffect(() => keys((e) => heard.current(e)), [keys]);
  if (!j)
    return (
      <>
        <Back href={`${base}/gate`}>{gateWord(t)}</Back>
        <p className="em-empty">{t("暂无新申请")}</p>
      </>
    );
  const handle = names.handle?.(j.by);
  return (
    <div className="em-review">
      <header className="em-rhead">
        <Back href={`${base}/gate`}>{gateWord(t)}</Back>
        <b>{t("逐个审核", { $ctx: "标题：一次看一份入城申请" })}</b>
        <span className="em-sub">{t("{i} / {n}", { i: idx + 1, n: list.length, $ctx: "逐个审：第几份 / 一共几份" })}</span>
        <span className="em-pips" aria-hidden="true">
          {list.slice(0, 12).map((x, i) => (
            <i key={x.id} className={i <= idx ? "on" : ""} />
          ))}
        </span>
      </header>
      <div className="em-rbody">
        <section className="em-card em-rmain">
          <div className="em-who-big">
            <Face id={j.by} size={64} />
            <span>
              <b>{names.of(j.by)}</b>
              <span className="mono">{acct(j.by)}</span>
            </span>
          </div>
          {j.note ? <p className="em-why">{j.note}</p> : null}
          <p className="em-quiet">{t("{date} 申请", { date: when(j.at) })}</p>
          {handle ? (
            <a className="em-more" href={`/@${handle}`}>
              <Ico name="globe" size={17} />
              {t("查看花园")}
            </a>
          ) : null}
        </section>
        <aside className="em-card em-rside">
          <h3>{t("依据", { $ctx: "逐个审的右栏：判断准不准入时看的几样" })}</h3>
          {/* pol: no window onto who knows whom, and no allies */}
          <p className="em-quiet">{t("暂无认识此人的居民")}</p>
        </aside>
      </div>
      <footer className="em-rfoot">
        {closed ? (
          /* A closed city (zumind 0184): where 准入, 拒绝 and 更换身份 stood, why they are not there */
          <p className="em-quiet em-closed">{t("这座城已关闭，不能再更改。")}</p>
        ) : (
          <>
            <button type="button" className="em-b primary big" onClick={admit}>
              <Ico name="check" size={18} />
              {t("准入", { $ctx: "按钮：准入这个人" })}
              <kbd>A</kbd>
            </button>
            <button type="button" className="em-b ghost big" onClick={decline}>
              {t("拒绝", { $ctx: "按钮：不让这个人住进来" })}
              <kbd>R</kbd>
            </button>
            <button type="button" className="em-b ghost big" onClick={() => open({ kind: "pick", for: "rekey", join: j })}>
              {t("更换身份", { $ctx: "按钮：这份申请的人是本城居民，原来的身份丢了，换到这个新身份上" })}
            </button>
          </>
        )}
        <span className="grow" />
        {list.length > 1 ? (
          <button type="button" className="em-b ghost big" onClick={() => go(next)}>
            {t("跳过", { $ctx: "按钮：先不处理这一份，看下一份" })}
            <kbd>J</kbd>
          </button>
        ) : null}
        {closed ? null : <span className="em-to">{t("发送至本城 · 公开")}</span>}
      </footer>
    </div>
  );
}

/* ---------- 全部邀请: the invitation links, those used or withdrawn too ---------- */
/* pol: no named visas, so no 待领签证 tab and no tab bar: the invitation links, those used or withdrawn below their line */
export function Invites({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, base, open, closed } = desk;
  const links = c.invites;
  return (
    <>
      <Back href={`${base}/gate`}>{gateWord(t)}</Back>
      <Head title={t("全部邀请")}>{closed ? null : <InviteButton t={t} onClick={() => open({ kind: "invite" })} />}</Head>
      <Links desk={desk} links={links} />
    </>
  );
}

function Links({ desk, links }: { readonly desk: Desk; readonly links: readonly EmbassyInvite[] }): ReactNode {
  const { t, names, run, props, closed } = desk;
  const live = links.filter((i) => linkLive(i)).sort((a, b) => b.at - a.at);
  const done = links.filter((i) => !linkLive(i)).sort((a, b) => b.at - a.at);
  const row = (inv: EmbassyInvite): ReactNode => {
    const on = linkLive(inv);
    return (
      <li key={inv.id} className={on ? "" : "done"}>
        <span className="em-ico">
          <Ico name="link" size={19} />
        </span>
        <span className="grow">
          <b>{t("{date} · {who} 创建", { date: when(inv.at), who: names.of(inv.by) })}</b>
          <span className="m">
            {terms(t, inv)} <Unsent pending={inv.pending} />
          </span>
          {inv.used.length ? (
            <span className="m">
              {fmt.list(inv.used.slice(0, 6).map((who) => names.of(who)))}
              {inv.used.length > 6 ? " …" : ""}
            </span>
          ) : null}
        </span>
        {inv.revoked ? null : (
          <button type="button" className="em-b sm" onClick={run(() => showInvite(desk, inv))}>
            {t("链接", { $ctx: "按钮：再看这张邀请的链接" })}
          </button>
        )}
        {on && !closed ? (
          <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(inv))}>
            {t("撤回", { $ctx: "按钮：撤回这张邀请" })}
          </button>
        ) : null}
      </li>
    );
  };
  return (
    <>
      {/* pol: a new invitation is 邀请 at the head of the page */}
      {live.length ? (
        <div className="em-card em-flush">
          <ul className="em-rows em-pad">{live.map(row)}</ul>
        </div>
      ) : (
        <p className="em-empty">{t("暂无有效的邀请链接")}</p>
      )}
      {/* pol: an invitation ends when it is used or withdrawn; shown flat without hiding behind a fold */}
      {done.length ? (
        <>
          <h3 className="em-sec-h">{t("已使用或撤回 {n} 个", { n: done.length })}</h3>
          <div className="em-card em-flush">
            <ul className="em-rows em-pad">{done.map(row)}</ul>
          </div>
        </>
      ) : null}
    </>
  );
}

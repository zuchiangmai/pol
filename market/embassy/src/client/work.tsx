// The work one coordinator's signature settles: 概览 (one queue: the proposals waiting for the person's word first, then
// what waits), 入城 (one way in: joins to review, invitations open, newcomers; reviewed one at a time), 居民 (the list;
// one resident opened shows their lineage), 授权 (inviters and curators), 城的资料, and 城志.
// Each section is given the page's desk (face.ts Desk) and nothing else.

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { EmbassyCity, EmbassyInvite, EmbassyKey, EmbassyMotion } from "../model.ts";
import type { Desk, Names, T } from "./face.ts";
import { ancestors, branchSize, DAY, grants, type Lineage, lineage, pipeline, type Resident, residents, toCsv } from "./lib/people.ts";
import { linkLive, motionsOf, stewardsOf } from "./lib/polis.ts";
import {
  acct,
  Card,
  CityMark,
  daysLeft,
  Editable,
  Face,
  Head,
  Ico,
  type IconName,
  InviteButton,
  KEYS,
  KINDS,
  keyLine,
  logText,
  motionTitle,
  RoleTags,
  roles,
  ScanButton,
  sinceText,
  toReview,
  viaLine,
  viaTag,
  when,
} from "./parts.tsx";
import { showInvite, terms } from "./sheets.tsx";

/* ---------- 概览: one queue ---------- */
/* The proposals waiting for the person's word (a coordinator who has not voted): the top of 概览, and the count on 议案 */
export const myMotions = (c: EmbassyCity, me: string): EmbassyMotion[] => motionsOf(c).filter((m) => !m.votes.has(me));
/* The coordinators who have not said yet: 「你」 first */
export function undecided(t: T, names: Names, c: EmbassyCity, m: EmbassyMotion, me: string): string[] {
  const xs = stewardsOf(c).filter((w) => !m.votes.has(w));
  return [
    ...xs.filter((w) => w === me).map(() => t("你", { $ctx: "议案上还没表态的人：就是看页面的这位协调者" })),
    ...xs.filter((w) => w !== me).map((w) => names.of(w)),
  ];
}

/** What the host said of each keyed service: configured or not, by kind; a kind not read yet is left out. */
const keyStatus = (keys: Readonly<Record<string, EmbassyKey>>): Readonly<Record<string, boolean>> =>
  Object.fromEntries(Object.entries(keys).map(([k, v]) => [k, v.state !== "missing"]));

interface Todo {
  readonly key: string;
  readonly icon: IconName;
  readonly text: string;
  readonly meta: string;
  readonly act: string;
  readonly href: string;
  readonly primary?: boolean;
}

function Stat({
  label,
  value,
  foot,
  attn,
}: {
  readonly label: string;
  readonly value: ReactNode;
  readonly foot: string;
  readonly attn?: boolean;
}): ReactNode {
  return (
    <div className="em-card em-stat">
      <span>{label}</span>
      <b className={attn ? "attn" : ""}>{value}</b>
      <i>{foot}</i>
    </div>
  );
}

const SEP = " · ";

export function Today({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, props, open, me } = desk;
  const now = Date.now();
  const people = useMemo(() => residents(c), [c]);
  const flow = useMemo(() => pipeline(c), [c]);
  const all = props.useEmbassy((s) => s.log);
  const log = useMemo(() => all.filter((e) => e.type !== "polis/join").slice(0, 5), [all]);
  const held = props.useEmbassy((s) => s.keys);
  const owner = useMemo(() => ({ sub: c.id }), [c.id]);
  const week = people.filter((p) => now - p.at < 7 * DAY).length;
  const oldest = c.pending.reduce((m, j) => Math.min(m, j.at), Number.POSITIVE_INFINITY);
  const motions = myMotions(c, me);
  /* A key not set: one line each, 「配置」 leading to the keys' card (only a coordinator sets one). A kind not read yet is left out */
  const keys = keyStatus(held);
  const kinds = Object.entries(KEYS(t));
  const todo: Todo[] = [
    ...(c.pending.length
      ? [
          {
            key: "p",
            icon: "gate" as const,
            text: t("{n} 份入城申请", { n: c.pending.length }),
            meta: t("最早 {date}", { date: when(oldest) }),
            act: t("逐个审核", { $ctx: "按钮：去逐个审核入城申请" }),
            href: `${base}/review`,
            primary: true,
          },
        ]
      : []),
    ...kinds
      .filter(([k]) => keys[k] === false)
      .map(([k, [name, use]]) => ({
        key: `key-${k}`,
        icon: "key" as const,
        text: t("{name} 密钥未配置", { name }),
        meta: t("{use}未启用", { use, $note: "use 是这把钥匙管的几样功能，比如「转写」" }),
        act: t("配置"),
        href: `${base}/foundations/keys`,
      })),
    /* A key set that the host found cannot be used (no balance, refused): one line each */
    ...kinds
      .filter(([k]) => keys[k] === true && (held[k]?.state === "empty" || held[k]?.state === "invalid"))
      .map(([k, [, use]]) => ({
        key: `keyst-${k}`,
        icon: "key" as const,
        text: keyLine(t, c.name, k, held[k]?.state ?? ""),
        meta: use,
        act: t("查看"),
        href: `${base}/foundations/keys`,
        primary: true,
      })),
  ];
  return (
    <>
      <Head title={t("概览", { $ctx: "大使馆的一区：要处理的事，一件一行" })} sub={fmt.date(now)}>
        <ScanButton t={t} onClick={() => open({ kind: "scan" })} />
        <InviteButton t={t} onClick={() => open({ kind: "invite" })} />
      </Head>
      {/* pol: no named visas, so no count of them; a count of none is not said under a number */}
      <div className="em-stats">
        <Stat label={t("居民")} value={fmt.number(c.members.size)} foot={week ? t("本周新增 {n} 位", { n: week }) : ""} />
        <Stat
          label={toReview(t)}
          value={c.pending.length}
          attn={c.pending.length > 0}
          foot={c.pending.length ? t("最早 {date}", { date: when(oldest) }) : ""}
        />
      </div>
      <div className="em-today">
        <div className="em-stack">
          {motions.length ? (
            <>
              <span className="em-kick">
                <Ico name="shield" size={15} />
                {t("议事", { $ctx: "大使馆的两半之一：要几位协调者点头的事" })}
              </span>
              <section className="em-dark em-card em-flush">
                <ul className="em-rows em-pad">
                  {motions.map((m) => (
                    <li key={m.id}>
                      <Face id={m.who} size={34} />
                      <span className="grow">
                        <b>{motionTitle(t, names, m)}</b>
                        <span className="m">
                          {t("{have}/{need} 票 · 剩 {days} 天", { have: m.votes.size, need: m.need, days: daysLeft(m.until, now) })}
                          {SEP}
                          {t("未表态：{who}", { who: fmt.list(undecided(t, names, c, m, me)) })}
                        </span>
                      </span>
                      <span className="em-tag seal">{t("待你表态")}</span>
                      <a className="em-b sm light" href={`${base}/council`}>
                        {t("表态", { $ctx: "按钮：去议案那一页同意或反对" })}
                      </a>
                    </li>
                  ))}
                </ul>
              </section>
            </>
          ) : null}
          <span className="em-kick">{t("待处理", { $ctx: "大使馆概览：等协调者处理的事" })}</span>
          {/* What other apps put here (策展: events to review; Social Layer: a broken link) comes after the page's own lines */}
          <Card className="em-todo">
            {todo.length ? (
              <ul className="em-rows">
                {todo.map((x) => (
                  <li key={x.key}>
                    <span className="em-ico">
                      <Ico name={x.icon} size={19} />
                    </span>
                    <span className="grow">
                      <b>{x.text}</b>
                      <span className="m">{x.meta}</span>
                    </span>
                    <a className={`em-b sm${x.primary ? " primary" : ""}`} href={x.href}>
                      {x.act}
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="em-quiet">{t("暂无待办")}</p>
            )}
            <div className={`em-slot${todo.length ? "" : " first"}`}>{props.renderSlot("embassy.today", owner)}</div>
          </Card>
        </div>
        <div className="em-stack">
          <span className="em-kick">{t("落脚 · 入城 {n} 天内", { n: 30 })}</span>
          <Card
            right={
              flow.settle.length > 5 ? (
                <a className="em-more" href={`${base}/gate`}>
                  {t("全部 {n} 位", { n: flow.settle.length })}
                </a>
              ) : null
            }
          >
            {flow.settle.length ? (
              <ul className="em-rows">
                {flow.settle.slice(0, 5).map(({ p }) => (
                  <li key={p.id}>
                    <Face id={p.id} size={34} />
                    <a className="grow em-plain" href={`${base}/people/${p.id}`}>
                      <b>{names.of(p.id)}</b>
                      <span className="m">{[sinceText(t, p.at, now), viaLine(t, names, p)].filter(Boolean).join(SEP)}</span>
                    </a>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="em-quiet">{t("暂无新居民")}</p>
            )}
          </Card>
          <Card
            title={t("最近动态")}
            right={
              <a className="em-more" href={`${base}/log`}>
                {t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })}
              </a>
            }
          >
            {log.length ? (
              <ul className="em-rows">
                {log.map((e) => (
                  <li key={e.id}>
                    <Face id={e.by} size={28} />
                    <span className="grow">
                      <b>{names.of(e.by)}</b>
                      <span className="m">
                        {logText(t, names, e)}
                        {SEP}
                        {fmt.ago(e.at)}
                      </span>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="em-quiet">{t("暂无记录")}</p>
            )}
          </Card>
          <nav className="em-also" aria-label={t("更多")}>
            <a href={`${base}/profile`}>
              <Ico name="flag" size={18} />
              <span className="grow">{t("城的资料")}</span>
              <Ico name="right" size={16} />
            </a>
            <a href={`${base}/log`}>
              <Ico name="log" size={18} />
              <span className="grow">{t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })}</span>
              <Ico name="right" size={16} />
            </a>
          </nav>
        </div>
      </div>
    </>
  );
}

/* ---------- 入城: one way in ---------- */
/* pol: no 驻留 or 待领签证 source (pol has no residencies and no named visas) */
const SOURCES = (t: T): readonly (readonly [string, string])[] => [
  ["", t("全部")],
  ["join", t("申请", { $ctx: "入城的来源：自己申请的" })],
  ["link", t("邀请链接", { $ctx: "标题：发出去的邀请链接列表" })],
];

/* pol: how joins are admitted, on the city's card: one choice, said in one line under it */
function Admission({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, run, props } = desk;
  if (!c.admit) return null;
  const open = c.admit === "open";
  const pick = (mode: "open" | "manual") => run(() => props.setAdmit(mode));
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
      <p className="em-quiet">{open ? t("申请加入的人马上成为居民。") : t("申请由协调者逐个审核。")}</p>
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
  const { c, t, names, base, run, open, props } = desk;
  const now = Date.now();
  const [src, setSrc] = useState("");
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
        <ScanButton t={t} onClick={() => open({ kind: "scan" })} />
        <InviteButton t={t} onClick={() => open({ kind: "invite" })} />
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
              onClick={() => setSrc(k)}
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
            {flow.review.length ? (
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
                  <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(x.inv))}>
                    {t("撤回", { $ctx: "按钮：撤回这张邀请" })}
                  </button>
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
  const { c, t, names, base, run, open, props, sheet } = desk;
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
          {/* pol: a join carries no application, so the date it came is all there is to say */}
          <p className="em-quiet">{t("{date} 申请", { date: when(j.at) })}</p>
          <a className="em-more" href={`/@${j.by.slice(0, 16)}`}>
            <Ico name="globe" size={17} />
            {t("查看园地")}
          </a>
        </section>
        <aside className="em-card em-rside">
          <h3>{t("依据", { $ctx: "逐个审的右栏：判断准不准入时看的几样" })}</h3>
          {/* pol: no window onto who knows whom, and no allies */}
          <p className="em-quiet">{t("暂无认识此人的居民")}</p>
        </aside>
      </div>
      <footer className="em-rfoot">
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
        <span className="grow" />
        {list.length > 1 ? (
          <button type="button" className="em-b ghost big" onClick={() => go(next)}>
            {t("跳过", { $ctx: "按钮：先不处理这一份，看下一份" })}
            <kbd>J</kbd>
          </button>
        ) : null}
        <span className="em-to">{t("发送至本城 · 公开")}</span>
      </footer>
    </div>
  );
}

/* ---------- 全部邀请: the invitation links, those used or withdrawn too ---------- */
/* pol: no named visas, so no 待领签证 tab and no tab bar: the invitation links, those used or withdrawn below their line */
export function Invites({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, base, open } = desk;
  const links = c.invites;
  return (
    <>
      <Back href={`${base}/gate`}>{gateWord(t)}</Back>
      <Head title={t("全部邀请")}>
        <InviteButton t={t} onClick={() => open({ kind: "invite" })} />
      </Head>
      <Links desk={desk} links={links} />
    </>
  );
}

function Links({ desk, links }: { readonly desk: Desk; readonly links: readonly EmbassyInvite[] }): ReactNode {
  const { t, names, run, props } = desk;
  const [old, setOld] = useState(false);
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
        {on ? (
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
      {/* pol: an invitation ends when it is used or withdrawn; none expires */}
      {done.length ? (
        <button type="button" className="em-fold" aria-expanded={old} onClick={() => setOld(!old)}>
          {t("已使用或撤回 {n} 个", { n: done.length })}
          <Ico name="down" size={16} />
        </button>
      ) : null}
      {old && done.length ? (
        <div className="em-card em-flush">
          <ul className="em-rows em-pad">{done.map(row)}</ul>
        </div>
      ) : null}
    </>
  );
}

/* ---------- 居民: searched, filtered, sorted; of thousands only the rows in sight are drawn; one opened shows their lineage ---------- */
const ROW = 60;
/** The rows of a long list the scroller shows, and ten more each side; asked again as the page scrolls or resizes. */
function useWindow(ref: RefObject<HTMLElement | null>, scroller: Desk["scroller"], count: number): readonly [number, number] {
  const [range, setRange] = useState<readonly [number, number]>([0, Math.min(count, 30)]);
  useLayoutEffect(() => {
    const el = ref.current;
    const box = scroller.ref.current;
    if (!el || !box) return;
    const update = (): void => {
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top;
      const first = Math.max(0, Math.floor(-top / ROW) - 10);
      const last = Math.min(count, Math.ceil((box.clientHeight - top) / ROW) + 10);
      setRange((r) => (r[0] === first && r[1] === last ? r : [first, last]));
    };
    update();
    const off = scroller.onScroll(update);
    const ro = new ResizeObserver(update);
    ro.observe(box);
    return () => {
      off();
      ro.disconnect();
    };
  }, [count, ref, scroller]);
  return range;
}

type Shown = Resident & { readonly name: string };

export function People({ desk, item }: { readonly desk: Desk; readonly item: string }): ReactNode {
  const { c, t, names, base, props } = desk;
  const [q, setQ] = useState("");
  const [f, setF] = useState("all");
  const [sort, setSort] = useState("new");
  const now = Date.now();
  const all = useMemo((): Shown[] => residents(c).map((p) => ({ ...p, name: names.of(p.id) })), [c, names]);
  const tree = useMemo(() => lineage(c), [c]);
  const settles = (p: Resident): boolean => p.via.kind !== "found" && now - p.at < 30 * DAY;
  const n = {
    coord: all.filter((p) => p.role === "coord").length,
    curator: all.filter((p) => p.curator).length,
    inviter: all.filter((p) => p.inviter).length,
    settle: all.filter(settles).length,
  };
  const needle = q.trim().toLowerCase().replace(/\s+/g, "");
  const shown = all
    .filter((p) =>
      f === "coord" ? p.role === "coord" : f === "curator" ? p.curator : f === "inviter" ? p.inviter : f === "settle" ? settles(p) : true,
    )
    .filter((p) => !needle || p.name.toLowerCase().includes(needle) || p.id.startsWith(needle))
    .sort(sort === "name" ? (a, b) => a.name.localeCompare(b.name) : (a, b) => b.at - a.at);
  const body = useRef<HTMLDivElement>(null);
  const [from, to] = useWindow(body, desk.scroller, shown.length);
  const sel = all.find((p) => p.id === item) ?? null;
  const exportCsv = (): void => {
    const rows = [
      [t("名字"), t("账号"), t("角色"), t("入城时间"), t("入城方式")],
      ...shown.map((p) => [
        p.name,
        p.id.slice(0, 16),
        fmt.list(roles(t, p)),
        new Date(p.at).toISOString().slice(0, 10),
        viaLine(t, names, p),
      ]),
    ];
    props.download(`${c.name}.csv`, toCsv(rows), "text/csv;charset=utf-8");
  };
  /* pol: no 经待领签证 filter (pol has no named visas) */
  const chips: readonly (readonly [string, string, number])[] = [
    ["all", t("全部"), all.length],
    ["settle", t("落脚", { $ctx: "居民的筛选：入城 30 天以内的" }), n.settle],
    ["inviter", t("邀请人"), n.inviter],
    ["curator", t("策展人"), n.curator],
    ["coord", t("协调者"), n.coord],
  ];
  return (
    <div className="em-split" data-item={sel ? "1" : ""}>
      <div className="em-listcol">
        <Head title={t("居民")} sub={fmt.number(all.length)}>
          <button type="button" className="em-b ghost" onClick={exportCsv}>
            <Ico name="download" size={18} />
            <span className="em-hide">{t("导出名单")}</span>
          </button>
        </Head>
        <div className="em-tools">
          <label className="em-search">
            <Ico name="search" size={18} />
            <input
              type="search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t("搜索名字或账号")}
              aria-label={t("搜索名字或账号")}
            />
          </label>
          <div className="em-chips">
            {chips.map(([k, label, count]) => (
              <button key={k} type="button" className={`em-chip${f === k ? " on" : ""}`} aria-pressed={f === k} onClick={() => setF(k)}>
                {label}
                <i>{fmt.number(count)}</i>
              </button>
            ))}
          </div>
          <select className="em-sort" value={sort} onChange={(e) => setSort(e.target.value)} aria-label={t("排序")}>
            <option value="new">{t("最新入城")}</option>
            <option value="name">{t("按名字")}</option>
          </select>
        </div>
        <div className="em-card em-flush em-table">
          <div className="em-th">
            <span>{t("居民")}</span>
            <span>{t("角色")}</span>
            <span>{t("入城时间")}</span>
            <span>{t("准入人")}</span>
          </div>
          {shown.length ? (
            <div className="em-tbody" ref={body} style={{ height: shown.length * ROW }}>
              {shown.slice(from, to).map((p, k) => (
                <a
                  key={p.id}
                  href={`${base}/people/${p.id}`}
                  className={`em-tr${sel && sel.id === p.id ? " on" : ""}`}
                  style={{ top: (from + k) * ROW }}
                  aria-current={sel && sel.id === p.id ? "true" : undefined}
                >
                  <span className="c-name">
                    <Face id={p.id} size={32} />
                    <span className="grow">
                      <b>{p.name}</b>
                      <span className="c-acct mono">{acct(p.id)}</span>
                      <span className="c-sub">{[when(p.at), viaLine(t, names, p)].filter(Boolean).join(SEP)}</span>
                    </span>
                  </span>
                  <span className="c-role">
                    <RoleTags t={t} p={p} />
                  </span>
                  <span className="c-at">{when(p.at)}</span>
                  <span className="c-by">
                    {p.via.kind === "found" ? null : (
                      <>
                        <Face id={p.via.by} size={20} />
                        <span className="grow">{names.of(p.via.by)}</span>
                        <span className="em-tag">{viaTag(t, p.via.kind)}</span>
                      </>
                    )}
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <p className="em-empty">{t("未找到")}</p>
          )}
        </div>
      </div>
      {sel ? <Person desk={desk} p={sel} tree={tree} /> : null}
    </div>
  );
}

/* One resident: their name (a coordinator may give another), their offices (each leading to where it is given), how they came in, and their lineage (who brought them, whom they brought) */
function Person({ desk, p, tree }: { readonly desk: Desk; readonly p: Shown; readonly tree: Lineage }): ReactNode {
  const { c, t, names, base, steward, props, open, run } = desk;
  const me = p.id === desk.me;
  const now = Date.now();
  const up = ancestors(tree, p.id);
  const kids = tree.kids.get(p.id) ?? [];
  const total = branchSize(tree, p.id);
  const coordMotion = motionsOf(c).find((m) => m.kind === "coord" && m.who === p.id);
  const Node = ({ id, sub, on }: { readonly id: string; readonly sub?: string; readonly on?: boolean }): ReactNode => (
    <a className={`em-node${on ? " on" : ""}`} href={`${base}/people/${id}`}>
      <Face id={id} size={24} />
      <span>{names.of(id)}</span>
      {sub ? <i>{sub}</i> : null}
    </a>
  );
  return (
    <aside className="em-card em-detail">
      <div className="em-dtop">
        <a className="em-back" href={`${base}/people`}>
          <Chevron />
          {t("居民")}
        </a>
        <a className="em-x" href={`${base}/people`} aria-label={t("关闭")}>
          <Ico name="x" size={18} />
        </a>
      </div>
      <div className="em-who-big">
        <Face id={p.id} size={64} />
        <span>
          <b>
            {steward && !me ? (
              <Editable
                value={names.of(p.id)}
                onSave={async (v) => (v ? props.rename(p.id, v) : false)}
                ph={t("名字", { $ctx: "居民的名字：协调者在这里替 TA 改" })}
                max={40}
                t={t}
              />
            ) : (
              p.name
            )}
          </b>
          <span className="mono">{acct(p.id)}</span>
        </span>
      </div>
      {roles(t, p).length || coordMotion ? (
        <div className="em-rolelinks">
          {p.role === "coord" ? (
            <a className="em-tag dark" href={`${base}/coords`}>
              {t("协调者")}
            </a>
          ) : null}
          {p.inviter ? (
            <a className="em-tag on" href={`${base}/grants`}>
              {t("邀请人")}
            </a>
          ) : null}
          {p.curator ? (
            <a className="em-tag on" href={`${base}/grants`}>
              {t("策展人")}
            </a>
          ) : null}
          {coordMotion ? (
            <a className="em-tag dark" href={`${base}/council`}>
              {coordMotion.on ? t("协调者提名 · 表决中") : t("卸任 · 表决中")}
            </a>
          ) : null}
        </div>
      ) : null}
      <dl className="em-dl">
        <dt>{t("入城时间")}</dt>
        <dd>
          {when(p.at)}
          {p.via.kind === "found" ? "" : `${SEP}${sinceText(t, p.at, now)}`}
        </dd>
        {p.via.kind === "found" ? null : (
          <>
            <dt>{t("入城方式")}</dt>
            <dd>{viaLine(t, names, p)}</dd>
          </>
        )}
      </dl>
      <section className="em-tree">
        <h4 className="em-h4">
          {t("谱系", { $ctx: "居民详情：谁带此人入城、此人又带进来谁" })}
          {total ? `${SEP}${t("经其入城 {n} 位", { n: total })}` : ""}
        </h4>
        {up.length ? (
          <div className="em-up">
            {up.map((id) => (
              <span key={id} className="em-up-step">
                <Node id={id} />
                <Ico name="arrow" size={14} />
              </span>
            ))}
            <Node id={p.id} on />
          </div>
        ) : (
          <div className="em-up">
            <Node id={p.id} on sub={p.via.kind === "found" ? t("建城", { $ctx: "谱系：这个人建了这座城" }) : ""} />
          </div>
        )}
        {kids.length ? (
          <div className="em-kids">
            {kids.slice(0, 8).map((k) => {
              const n = branchSize(tree, k.id);
              return <Node key={k.id} id={k.id} sub={n ? `+${n}` : sinceText(t, k.at, now)} />;
            })}
            {kids.length > 8 ? <span className="em-more-n">{t("另 {n} 位", { n: kids.length - 8 })}</span> : null}
          </div>
        ) : null}
      </section>
      <a className="em-more" href={`/@${p.id.slice(0, 16)}`}>
        <Ico name="globe" size={17} />
        {me ? t("你的园地") : t("查看园地")}
      </a>
      {me || (!p.admit && !steward) ? null : (
        <div className="em-actions">
          {p.admit ? (
            <button type="button" className="em-b" onClick={run(() => props.visa(p.id))}>
              {t("签证码")}
            </button>
          ) : null}
          {steward ? (
            <button type="button" className="em-b ghost" onClick={() => open({ kind: "rekeyFor", from: p.id })}>
              {t("更换身份", { $ctx: "按钮：此人的身份丢了，换成新建的身份" })}
            </button>
          ) : null}
        </div>
      )}
    </aside>
  );
}

/* ---------- 授权: inviters and curators (one coordinator settles it; coordinators are a proposal's) ---------- */
export function Grants({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, run, open, props } = desk;
  const g = useMemo(() => grants(c), [c]);
  const since = (x: { readonly by: string; readonly at: number }): string =>
    x.by ? t("{who} 任命 · {date}起", { who: names.of(x.by), date: when(x.at) }) : t("{date}起", { date: when(x.at) });
  const dismiss = (who: string, kind: "curator" | "inviter") => run(() => props.appoint(who, kind, false));
  const off = (): string => t("卸任", { $ctx: "按钮：策展人、邀请人那一行，让这个人卸任，一位协调者就能决定" });
  return (
    <>
      <Head
        title={t("授权", { $ctx: "控制台的一区：任命、卸任邀请人和策展人" })}
        sub={<span className="em-tag on">{t("一位协调者即可")}</span>}
      >
        <a className="em-more" href={`${base}/coords`}>
          <Ico name="shield" size={16} />
          {t("协调者的任免在议事")}
        </a>
      </Head>
      <div className="em-grants">
        <Card
          className="em-grant"
          title={
            <>
              {t("邀请人")}
              <span className="em-caps">
                <i>{t("开设邀请链接")}</i>
                <i>{t("撤回自己开的")}</i>
              </span>
            </>
          }
          right={
            <button type="button" className="em-b sm primary" onClick={() => open({ kind: "pick", for: "inviter" })}>
              <Ico name="plus" size={16} />
              {t("任命邀请人")}
            </button>
          }
        >
          {g.inviters.length ? (
            <ul className="em-rows">
              {g.inviters.map((x) => (
                <li key={x.who}>
                  <Face id={x.who} size={34} />
                  <a className="grow em-plain" href={`${base}/people/${x.who}`}>
                    <b>{names.of(x.who)}</b>
                    <span className="m">{since(x)}</span>
                  </a>
                  <span className="em-gstat">
                    <b>{x.brought}</b>
                    <span>{t("经其入城", { $ctx: "授权页的一个数：凭这位邀请人的邀请入城的人数" })}</span>
                  </span>
                  <span className="em-gstat">
                    <b>{x.live}</b>
                    <span>{t("有效链接")}</span>
                  </span>
                  <button type="button" className="em-b sm ghost" onClick={dismiss(x.who, "inviter")}>
                    {off()}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("暂无邀请人")}</p>
          )}
        </Card>
        <Card
          className="em-grant"
          title={
            <>
              {t("策展人")}
              <span className="em-caps">
                <i>{t("审核本城活动")}</i>
                <i>{t("城的日历")}</i>
                <i>{t("常用地点")}</i>
              </span>
            </>
          }
          right={
            <button type="button" className="em-b sm primary" onClick={() => open({ kind: "pick", for: "curator" })}>
              <Ico name="plus" size={16} />
              {t("任命策展人")}
            </button>
          }
        >
          {g.curators.length ? (
            <ul className="em-rows">
              {g.curators.map((x) => (
                <li key={x.who}>
                  <Face id={x.who} size={34} />
                  <a className="grow em-plain" href={`${base}/people/${x.who}`}>
                    <b>{names.of(x.who)}</b>
                    <span className="m">{since(x)}</span>
                  </a>
                  <span className="em-gstat">
                    <b>{x.reviewed}</b>
                    <span>{t("近 30 天审核")}</span>
                  </span>
                  <button type="button" className="em-b sm ghost" onClick={dismiss(x.who, "curator")}>
                    {off()}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("暂无策展人")}</p>
          )}
        </Card>
      </div>
    </>
  );
}

/* ---------- 城的资料: the name, the description, the logo, and whether the city is listed ---------- */
export function Profile({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, open, props } = desk;
  const save =
    (key: "name" | "about") =>
    async (value: string): Promise<boolean | string> => {
      if (key === "name" && !value.trim()) return t("城的名称不能为空");
      try {
        await props.edit(key, value.trim());
        return true;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
  return (
    <>
      <Head title={t("城的资料")} />
      <div className="em-set">
        <Card title={t("外观")}>
          <div className="em-look">
            <button type="button" className="em-logo" aria-label={t("城的标志")} onClick={() => open({ kind: "logo" })}>
              <CityMark c={c} size={88} />
            </button>
            <div className="grow">
              <Editable as="h2" className="em-cname" value={c.name} onSave={save("name")} ph={t("城的名称")} max={40} t={t} />
              <Editable as="p" className="em-about" value={c.about} onSave={save("about")} ph={t("城的简介")} max={200} multi t={t} />
              <p className="em-quiet">{t("{date} 建城 · {n} 位居民", { date: when(c.at), n: c.members.size })}</p>
            </div>
          </div>
        </Card>
        {/* pol: V0.2's 地址与公开, its 公开本城 row only: whether the city index lists the city, on the city's card
            (zumind 0153). pol has no short names and no door of its own, so V0.2's short-name row and 主域名 are left out. */}
        <Card title={t("地址与公开")}>
          <ul className="em-rows">
            <li>
              <span className="grow">
                <b>{t("公开本城", { $ctx: "城的设置：列在服务器门口，谁都能来参观、申请" })}</b>
              </span>
              <span className={`em-tag${c.open ? " on" : ""}`}>
                {c.open ? t("已公开", { $ctx: "门口的状态：公开" }) : t("未公开", { $ctx: "门口的状态：不公开" })}
              </span>
              <button type="button" className="em-b sm" onClick={() => open({ kind: "listing", on: !c.open })}>
                {c.open ? t("取消公开", { $ctx: "按钮：不再公开这座城" }) : t("公开", { $ctx: "按钮：公开这座城" })}
              </button>
            </li>
          </ul>
        </Card>
        {/* pol: V0.2's 申请 card (application link and note) is left out until pol has a record for them; whether
            joins are admitted at once is set under 入城. */}
      </div>
    </>
  );
}

/* ---------- 城志: what was signed, newest first ---------- */
export function Log({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, names, props } = desk;
  const [kind, setKind] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState("");
  const [limit, setLimit] = useState(200);
  const all = props.useEmbassy((s) => s.log);
  const needle = q.trim().toLowerCase();
  const shown = all
    .filter((e) => !kind || e.kind === kind)
    .filter((e) => !needle || names.of(e.by).toLowerCase().includes(needle) || logText(t, names, e).toLowerCase().includes(needle));
  const kinds = KINDS(t);
  const label = Object.fromEntries(kinds);
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - DAY).toDateString();
  const day = (at: number): string => {
    const d = new Date(at).toDateString();
    return d === today ? t("今天") : d === yesterday ? t("昨天") : fmt.date(at);
  };
  const out: ReactNode[] = [];
  let last = "";
  for (const e of shown.slice(0, limit)) {
    const d = day(e.at);
    if (d !== last) {
      out.push(
        <li key={`d${e.id}`} className="em-day">
          {d}
        </li>,
      );
      last = d;
    }
    const on = open === e.id;
    out.push(
      <li key={e.id} className={on ? "on" : ""}>
        <button type="button" className="em-logrow" aria-expanded={on} onClick={() => setOpen(on ? "" : e.id)}>
          <span className="em-time">{new Date(e.at).toTimeString().slice(0, 5)}</span>
          <span className="em-what">
            <Face id={e.by} size={26} />
            <span>
              <b>{names.of(e.by)}</b> {logText(t, names, e)}
            </span>
          </span>
          <span className="em-tag">{label[e.kind]}</span>
          <span className="em-seal" title={t("签名已验证")}>
            <Ico name="seal" size={18} />
          </span>
        </button>
        {on ? (
          <dl className="em-rec">
            <dt>{t("记录")}</dt>
            <dd className="mono">
              {e.type}
              {SEP}
              {acct(e.id)}
            </dd>
            <dt>{t("签名")}</dt>
            <dd className="ok">{t("已验证 · {who} 的签名密钥", { who: names.of(e.by) })}</dd>
          </dl>
        ) : null}
      </li>,
    );
  }
  return (
    <>
      <Head title={t("城志", { $ctx: "控制台的一区：这座城里签过名的操作，按时间排" })} sub={fmt.number(all.length)} />
      <div className="em-tools">
        <label className="em-search">
          <Ico name="search" size={18} />
          <input
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={t("搜索成员或操作")}
            aria-label={t("搜索成员或操作")}
          />
        </label>
        <div className="em-chips">
          {kinds.map(([k, l]) => (
            <button
              key={k || "all"}
              type="button"
              className={`em-chip${kind === k ? " on" : ""}`}
              aria-pressed={kind === k}
              onClick={() => setKind(k)}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      {shown.length ? (
        <div className="em-card em-flush">
          <ul className="em-log">{out}</ul>
        </div>
      ) : (
        <p className="em-empty">{t("暂无记录")}</p>
      )}
      {shown.length > limit ? (
        <button type="button" className="em-fold" onClick={() => setLimit(limit + 200)}>
          {t("再显示 {n} 条", { n: Math.min(200, shown.length - limit) })}
          <Ico name="down" size={16} />
        </button>
      ) : null}
    </>
  );
}

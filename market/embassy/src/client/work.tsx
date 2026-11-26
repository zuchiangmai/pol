// The work one coordinator's signature settles: 概览 (one queue: the proposals waiting for the person's word first, then
// what waits), 入城 (one way in: joins to review, invitations open, newcomers; reviewed one at a time), 居民 (the list;
// one resident opened shows their lineage), 授权 (inviters and curators), 城的资料, and 城志.
// Each section is given the page's desk (face.ts Desk) and nothing else.

import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useMemo } from "react";
import type { EmbassyCity, EmbassyKey, EmbassyMotion } from "../model.ts";
import type { Desk, Names, T } from "./face.ts";
import { DAY, pipeline, residents } from "./lib/people.ts";
import { motionsOf, stewardsOf } from "./lib/polis.ts";
import {
  Card,
  daysLeft,
  Face,
  Head,
  Ico,
  type IconName,
  InviteButton,
  KEYS,
  keyLine,
  logText,
  motionTitle,
  ScanButton,
  sinceText,
  toReview,
  viaLine,
  when,
} from "./parts.tsx";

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
  const { c, t, names, base, props, open, me, closed } = desk;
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
        {/* A closed city (zumind 0184): what waits is said, and nothing leads to doing it */}
        {closed ? null : (
          <>
            <ScanButton t={t} onClick={() => open({ kind: "scan" })} />
            <InviteButton t={t} onClick={() => open({ kind: "invite" })} />
          </>
        )}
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
              <section className="em-card em-flush em-council-attn">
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
                      {closed ? null : (
                        <a className="em-b sm primary" href={`${base}/council`}>
                          {t("表态", { $ctx: "按钮：去议案那一页同意或反对" })}
                        </a>
                      )}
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
                    {closed ? null : (
                      <a className={`em-b sm${x.primary ? " primary" : ""}`} href={x.href}>
                        {x.act}
                      </a>
                    )}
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

export { Grants, Log, Profile } from "./work-admin.tsx";
export { Invites, Pipeline, Review } from "./work-intake.tsx";
export { People } from "./work-people.tsx";

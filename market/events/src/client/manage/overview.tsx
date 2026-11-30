import { withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { ClipboardList, CopyPlus, Download, Pencil, Users } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { attendanceCounts, type Ev, eventKeyOf } from "../../model.ts";
import type { PageProps } from "../event.tsx";
import { capabilityOn } from "../jit.ts";
import type { Kit } from "../kit.ts";
import { tally } from "../lib/ev.ts";
import { Count, REVIEW, rejected, reviewOf } from "../parts.tsx";
import { exportGuests } from "./csv.ts";
import { PostHint } from "./redistribute.tsx";
import { Remove, Restore, removable, States } from "./settings.tsx";
import { LinkButton, manageHome, Panel, Row, snapOfKit, useManageOwner } from "./ui.tsx";

export function Overview(props: PageProps): ReactNode {
  if (rejected(props.e)) return <Rejected {...props} />;
  return props.m === "after" ? <After {...props} /> : <Before {...props} />;
}

function Rejected(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const gone = removable(e);
  return (
    <section className="ev-overview" data-phase="rejected">
      <Review k={k} e={e} />
      {gone || m !== "after" ? <Panel>{gone ? <Remove {...props} /> : <States {...props} />}</Panel> : null}
    </section>
  );
}

function Before(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const { t } = k;
  const n = tally(e);
  const home = manageHome(e);
  const owner = useManageOwner(k, e, "prepare");
  const legacy = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const live = m !== "cancelled";
  return (
    <section className="ev-overview" data-phase={live ? "before" : "cancelled"}>
      {live ? null : (
        <Panel>
          <Restore {...props} />
        </Panel>
      )}
      <Review k={k} e={e} />
      {live ? k.renderSlot("events.next", owner) : null}
      <Panel title={t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" })}>
        <div className="ev-ov-sum">
          <p>
            {e.going.size ? (
              <b className="ev-going">{t("{n} 人已报名", { n: e.going.size })}</b>
            ) : n.pending ? null : (
              <span className="meta">{t("暂无报名")}</span>
            )}
            {e.plan ? <span className="meta">{t("计划 {n} 人", { n: e.plan })}</span> : null}
          </p>
          {n.pending ? (
            <LinkButton href={`${home}/guests/pending`}>
              {t("待审批")} <Count n={n.pending} due />
            </LinkButton>
          ) : (
            <LinkButton href={`${home}/guests`}>
              <Users aria-hidden />
              {t("名单", { $ctx: "管理页的标签：报名的人" })}
            </LinkButton>
          )}
        </div>
      </Panel>
      {live ? <div className="ev-strip">{k.renderSlot("events.strip", owner)}</div> : null}
      {live && capabilityOn(e, "poap") ? k.renderSlot("events.poap", legacy) : null}
      {live && capabilityOn(e, "archive") ? k.renderSlot("events.materials", legacy) : null}
      <Panel>
        <Row icon={<Users aria-hidden />} title={t("发起人与协作者")} sub={hostsLine(k, e)} href={`${home}/settings`} />
        <Row
          icon={<Pencil aria-hidden />}
          title={t("编辑活动内容")}
          sub={t("封面、时间地点、介绍与议程")}
          href={withFrom(`/events/${e.id}/edit`, home)}
        />
      </Panel>
      {live ? (
        <Panel>
          <States {...props} />
        </Panel>
      ) : null}
    </section>
  );
}

function After(props: PageProps): ReactNode {
  const { k, e, run } = props;
  const { t } = k;
  const owner = useManageOwner(k, e, "recap");
  const legacy = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const n = attendanceCounts(e);
  const came = n.checked + n.walkIn;
  const showCheckin = e.checkin !== "off" || came > 0;
  const stats: (readonly [string, string])[] = [[t("已报名"), fmt.number(n.approved)]];
  if (showCheckin) {
    stats.push([t("签到人数"), fmt.number(came)]);
    if (n.rate !== null) stats.push([t("签到率"), fmt.number(n.rate, { style: "percent", maximumFractionDigits: 0 })]);
    stats.push([t("临时到场", { $ctx: "会后的数：没报名就到场签到的人数" }), fmt.number(n.walkIn)]);
  }
  const dump = (): void => {
    const out = exportGuests(t, snapOfKit(k), eventKeyOf(e), k.nameOf);
    if (!out.ok) {
      k.toast(t(out.error.messageKey), true);
      return;
    }
    const saved = k.a.save(out.data.name, out.data.text, "text/csv");
    if (saved) k.open({ kind: "dump", dump: saved });
  };
  return (
    <section className="ev-overview" data-phase="after">
      <Review k={k} e={e} />
      {k.renderSlot("events.next", owner)}
      <dl className="ev-ov-stats">
        {stats.map(([label, v]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {k.renderSlot("events.recap", owner)}
      <PostHint k={k} e={e} owner={owner} />
      {capabilityOn(e, "poap") ? k.renderSlot("events.poap", legacy) : null}
      {capabilityOn(e, "archive") ? k.renderSlot("events.materials", legacy) : null}
      <Panel title={t("延续", { $ctx: "会后管理页的一张卡：导出名单、复制办下一期" })}>
        <Row icon={<Download aria-hidden />} title={t("导出名单")} sub={t("CSV，在本机生成")} onClick={run(dump)} />
        <Row
          icon={<CopyPlus aria-hidden />}
          title={t("复制办下一期")}
          sub={t("沿用主题与地点，不带名单")}
          href={`/events/new/copy/${e.id}`}
        />
      </Panel>
    </section>
  );
}

function hostsLine(k: Kit, e: Ev): string {
  const { t } = k;
  const hosts = e.hosts.map((who) => (who === e.host ? t("{name}（发起人）", { name: k.nameOf(who) }) : k.nameOf(who)));
  const crew = e.crew.map((who) => t("{name}（记录员）", { name: k.nameOf(who) }));
  return [...hosts, ...crew].join(" · ");
}

function Review({ k, e }: Pick<PageProps, "k" | "e">): ReactNode {
  const { t } = k;
  const r = reviewOf(e);
  if (r === "off" && e.why)
    return (
      <Panel className="ev-review-why">
        <Row icon={<ClipboardList aria-hidden />} tone="danger" title={t("关闭原因")} sub={<span dir="auto">{e.why}</span>} />
      </Panel>
    );
  if (r !== "no") return null;
  return (
    <Panel className="ev-review-why">
      <Row
        icon={<ClipboardList aria-hidden />}
        tone="danger"
        title={e.why ? t("驳回原因") : REVIEW(t).no}
        sub={e.why ? <span dir="auto">{e.why}</span> : undefined}
        action={
          <LinkButton href={`/events/new/copy/${e.id}`}>
            <CopyPlus aria-hidden />
            {t("复制活动", { $ctx: "按钮：照这一场新建一场活动" })}
          </LinkButton>
        }
      />
    </Panel>
  );
}

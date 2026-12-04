import { withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { ButtonLink } from "@pol/ui-kit/button";
import { ClipboardList, CopyPlus, Download, Link2, Pencil, Users } from "lucide-react";
import type { ReactNode } from "react";
import type { Ev } from "../../model.ts";
import { attendanceCounts, eventKeyOf } from "../../select.ts";
import type { PageProps } from "../event.tsx";
import { errorText, evSlug, type Kit } from "../kit.ts";
import { tally } from "../lib/ev.ts";
import { Count, REVIEW, rejected, reviewOf } from "../parts.tsx";
import { exportGuests } from "./csv.ts";
import { copyFeedbackLink } from "./promote.tsx";
import { PostHint } from "./redistribute.tsx";
import { EndEvent, Remove, Restore, removable, StartEarly, States } from "./settings.tsx";
import { manageHome, Panel, Row, snapOfKit, useManageOwner } from "./ui.tsx";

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
  const { k, e, m, run } = props;
  const { t } = k;
  const n = tally(e);
  const home = manageHome(k, e);
  const owner = useManageOwner(k, e, "prepare");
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
      <Panel title={t("报名", { $ctx: "Heading: sign-up section, shown while nobody has signed up" })}>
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
            <ButtonLink href={`${home}/guests/pending`}>
              {t("待审批")} <Count n={n.pending} due />
            </ButtonLink>
          ) : (
            <ButtonLink href={`${home}/guests`}>
              <Users aria-hidden />
              {t("名单", { $ctx: "Manage page tab: the people who signed up" })}
            </ButtonLink>
          )}
        </div>
      </Panel>
      {live ? <div className="ev-strip">{k.renderSlot("events.strip", owner)}</div> : null}
      <Panel>
        <Row icon={<Users aria-hidden />} title={t("发起人与协作者")} sub={hostsLine(k, e)} href={`${home}/settings`} />
        <Row
          icon={<Pencil aria-hidden />}
          title={t("编辑活动内容")}
          sub={t("封面、时间地点、介绍与议程")}
          href={withFrom(`/events/${evSlug(k, e)}/edit`, home)}
        />
        <Row
          icon={<Link2 aria-hidden />}
          title={t("复制反馈链接")}
          sub={t("复制活动后反馈表地址")}
          onClick={run(() => copyFeedbackLink(k, e))}
        />
      </Panel>
      {live ? (
        <Panel>
          <StartEarly {...props} />
          <EndEvent {...props} />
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
  const n = attendanceCounts(e);
  const came = n.checked + n.walkIn;
  const showCheckin = e.checkin !== "off" || came > 0;
  const stats: (readonly [string, string])[] = [[t("已报名"), fmt.number(n.approved)]];
  if (showCheckin) {
    stats.push([t("签到人数"), fmt.number(came)]);
    if (n.rate !== null) stats.push([t("签到率"), fmt.number(n.rate, { style: "percent", maximumFractionDigits: 0 })]);
    stats.push([t("临时到场", { $ctx: "Post-event number: people who checked in without signing up" }), fmt.number(n.walkIn)]);
  }
  const dump = (): void => {
    const out = exportGuests(t, snapOfKit(k), eventKeyOf(e), k.nameOf);
    if (!out.ok) {
      k.toast(errorText(out.error), true);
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
      <Panel title={t("延续", { $ctx: "Post-event manage page card: export the list, copy to run the next one" })}>
        <Row icon={<Download aria-hidden />} title={t("导出名单")} sub={t("CSV，在本机生成")} onClick={run(dump)} />
        <Row
          icon={<CopyPlus aria-hidden />}
          title={t("复制办下一期")}
          sub={t("沿用主题与地点，不带名单")}
          href={`/events/new/copy/${e.id}`}
        />
        <Row
          icon={<Link2 aria-hidden />}
          title={t("复制反馈链接")}
          sub={t("复制活动后反馈表地址")}
          onClick={run(() => copyFeedbackLink(k, e))}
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
          <ButtonLink href={`/events/new/copy/${evSlug(k, e)}`}>
            <CopyPlus aria-hidden />
            {t("复制活动", { $ctx: "Button: create a new event based on this one" })}
          </ButtonLink>
        }
      />
    </Panel>
  );
}

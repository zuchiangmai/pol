import { fmt } from "@pol/ui/helpers";
import { ClipboardList, CopyPlus, Download, Link2, Pencil, Share2, UserPlus, Users } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import type { PageProps } from "../event.tsx";
import { HostList } from "../hosts.tsx";
import { evSlug, type Kit } from "../kit.ts";
import { tally } from "../lib/ev.ts";
import { Count, REVIEW, rejected, reviewOf } from "../parts.tsx";
import { Stage } from "./live.tsx";
import { CopyEvent, Remove, Restore, removable, States } from "./settings.tsx";
import { LinkButton, Panel, Row } from "./ui.tsx";

export function Overview(props: PageProps): ReactNode {
  if (rejected(props.e)) return <Rejected {...props} />;
  return props.m === "after" ? <After {...props} /> : <Before {...props} />;
}

function Rejected(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const gone = removable(e);
  return (
    <section className="ev-overview">
      <Review k={k} e={e} />
      {gone || m !== "after" ? <Panel>{gone ? <Remove {...props} /> : <States {...props} />}</Panel> : null}
    </section>
  );
}

function Before(props: PageProps): ReactNode {
  const { k, e, m, run } = props;
  const { t } = k;
  const n = tally(e);
  const to = (path: string): string => `/events/${evSlug(k, e)}${path}`;
  const manageOwner = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const materials = m === "cancelled" ? null : k.renderSlot("events.materials", manageOwner);
  const poap = m === "cancelled" ? null : k.renderSlot("events.poap", manageOwner);
  return (
    <section className="ev-overview">
      {m === "cancelled" ? (
        <Panel>
          <Restore {...props} />
        </Panel>
      ) : null}
      <Review k={k} e={e} />
      <Panel>
        <Row icon={<UserPlus aria-hidden />} title={t("邀请")} sub={t("二维码和链接")} onClick={() => k.open({ kind: "invite", e })} />
        <Row icon={<Share2 aria-hidden />} title={t("分享")} sub={t("发给别的应用")} onClick={run(() => share(k, e))} />
        <Row
          icon={<Link2 aria-hidden />}
          title={t("复制反馈链接")}
          sub={t("复制活动后反馈表地址")}
          onClick={run(() => copyFeedbackLink(k, e))}
        />
      </Panel>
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
            <LinkButton href={to("/manage/guests/pending")}>
              {t("待审批")} <Count n={n.pending} due />
            </LinkButton>
          ) : (
            <LinkButton href={to("/manage/guests")}>
              <Users aria-hidden />
              {t("名单", { $ctx: "管理页的标签：报名的人" })}
            </LinkButton>
          )}
        </div>
      </Panel>
      <Panel>
        <HostList {...props} />
      </Panel>
      {poap}
      {materials}
      {m !== "cancelled" ? (
        <Panel>
          <States {...props} />
        </Panel>
      ) : null}
      <Footer {...props} />
    </section>
  );
}

function After(props: PageProps): ReactNode {
  const { k, e, run } = props;
  const { t } = k;
  const n = tally(e);
  const manageOwner = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const materials = k.renderSlot("events.materials", manageOwner);
  const poap = k.renderSlot("events.poap", manageOwner);
  const showCheckin = e.checkin !== "off" || n.checked > 0;
  const stats: [string, string][] = showCheckin
    ? [
        [t("已报名"), fmt.number(e.going.size)],
        [t("签到人数"), fmt.number(n.checked)],
        [t("签到率"), n.rate === null ? "—" : fmt.number(n.rate, { style: "percent", maximumFractionDigits: 0 })],
        [t("临时到场", { $ctx: "会后的数：没报名就到场签到的人数" }), fmt.number(n.walkIn)],
      ]
    : [[t("已报名"), fmt.number(e.going.size)]];
  return (
    <section className="ev-overview">
      <Review k={k} e={e} />
      <dl className="ev-ov-stats">
        {stats.map(([label, v]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {poap}
      {materials}
      <Panel>
        <Row
          icon={<Link2 aria-hidden />}
          title={t("复制反馈链接")}
          sub={t("复制活动后反馈表地址")}
          onClick={run(() => copyFeedbackLink(k, e))}
        />
        <Row
          icon={<Download aria-hidden />}
          title={t("导出名单")}
          sub={t("在名单里导出 CSV")}
          href={`/events/${evSlug(k, e)}/manage/guests`}
        />
        <CopyEvent {...props} />
      </Panel>
      <Stage {...props} />
      <Footer {...props} />
    </section>
  );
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
          <LinkButton href={`/events/new/copy/${evSlug(k, e)}`}>
            <CopyPlus aria-hidden />
            {t("复制活动", { $ctx: "按钮：照这一场新建一场活动" })}
          </LinkButton>
        }
      />
    </Panel>
  );
}

function Footer({ k, e }: PageProps): ReactNode {
  const { t } = k;
  return (
    <Panel>
      <Row
        icon={<Pencil aria-hidden />}
        title={t("编辑活动")}
        sub={t("名称、时间、地点、介绍、标签")}
        href={`/events/${evSlug(k, e)}/edit?from=manage`}
      />
    </Panel>
  );
}

function share(k: Kit, e: PageProps["e"]): Promise<void> | void {
  if (!k.a.canShare()) return k.open({ kind: "invite", e });
  return k.a.share(e.title, k.a.publicUrl(`/events/${evSlug(k, e)}`));
}

async function copyFeedbackLink(k: Kit, e: PageProps["e"]): Promise<void> {
  const url = k.a.publicUrl(`/events/${evSlug(k, e)}/feedback`);
  if (await k.a.copyText(url)) k.toast(k.t("已复制"));
  else k.open({ kind: "dump", dump: { name: k.t("反馈链接"), text: url } });
}

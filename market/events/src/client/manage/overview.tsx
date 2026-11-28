/* 管理 · 概览（spec #350 的 B3）：「活动中」已独立成单独标签（live.tsx），概览只保留纯粹的全局信息与会后复盘，
   不再在活动当天覆盖掉邀请、分享、报名与主办名单，也不堆砌多余的筹备模块。
   - 会前 / 当天切回概览：邀请 · 分享、报名进度、主办名单、本场素材（预传讲义）、编辑活动；取消了的多一行恢复。
   - 会后：已报名、签到人数、签到率、临时到场四个数，本场素材（原地补传照片/讲义/链接），导出名单、复制活动，现场回看与录制，编辑活动。
   - 已驳回：驳回原因与「复制活动」，以及删除或取消。 */
import { fmt } from "@pol/ui/helpers";
import { ClipboardList, CopyPlus, Download, Pencil, Share2, UserPlus, Users } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import type { PageProps } from "../event.tsx";
import { HostList } from "../hosts.tsx";
import type { Kit } from "../kit.ts";
import { tally } from "../lib/ev.ts";
import { Count, REVIEW, rejected, reviewOf } from "../parts.tsx";
import { Stage } from "./live.tsx";
import { CopyEvent, Remove, Restore, removable, States } from "./more.tsx";
import { LinkButton, Panel, Row } from "./ui.tsx";

export function Overview(props: PageProps): ReactNode {
  if (rejected(props.e)) return <Rejected {...props} />;
  return props.m === "after" ? <After {...props} /> : <Before {...props} />;
}

/* pol: a rejected event: why and a copy to submit (Review); then deleting it, or, with people on its list, cancelling
   it (restoring it once cancelled). An ended one that cannot be deleted has only the first */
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

/* 会前与活动期间的概览（取消了的也是这一面，多一行恢复）：发出去、看报名到哪了、谁在办、素材与编辑 */
function Before(props: PageProps): ReactNode {
  const { k, e, m, run } = props;
  const { t } = k;
  const n = tally(e);
  const to = (path: string): string => `/events/${e.id}${path}`;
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
      </Panel>
      <Panel title={t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" })}>
        <div className="ev-ov-sum">
          <p>
            {/* pol: no 「0 人已报名」: with people waiting, the 待审批 button says it; with nobody at all, 暂无报名 */}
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

/* 会后：复盘的四个数、本场素材（原地补传照片/讲义/链接）、导出名单、复制活动 */
function After(props: PageProps): ReactNode {
  const { k, e } = props;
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
        <Row icon={<Download aria-hidden />} title={t("导出名单")} sub={t("在名单里导出 CSV")} href={`/events/${e.id}/manage/guests`} />
        <CopyEvent {...props} />
      </Panel>
      <Stage {...props} />
      <Footer {...props} />
    </section>
  );
}

/* 驳回了的：写原因（有的话），驳回不能再提交，给一个「复制活动」去新建一场（events/new/copy/<一场>）。
   撤回了的有原因才写。待审核、已驳回、已撤回写在顶上的状态里 */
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

/* 各阶段都有的：编辑活动 */
function Footer({ k, e }: PageProps): ReactNode {
  const { t } = k;
  return (
    <Panel>
      <Row
        icon={<Pencil aria-hidden />}
        title={t("编辑活动")}
        sub={t("名称、时间、地点、介绍、标签")}
        href={`/events/${e.id}/edit?from=manage`}
      />
    </Panel>
  );
}

/* 手机上交给别的应用发；没有这个本事的（多数电脑）打开邀请那张纸，里面能复制链接 */
function share(k: Kit, e: PageProps["e"]): Promise<void> | void {
  if (!k.a.canShare()) return k.open({ kind: "invite", e });
  return k.a.share(e.title, k.a.publicUrl(`/events/${e.id}`));
}

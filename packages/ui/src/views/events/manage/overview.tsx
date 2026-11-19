/* 管理 · 概览（spec #350 的 B3）：按此刻（moment）换内容，数字都取自活动折叠（lib/ev.js 的 tally、people），页面里不另算。
   一块一张卡（ui.tsx 的 Panel），卡里一行一件事：图标、标题、一行说明。
   会前：驳回的原因和「复制活动」（撤回的原因）、邀请 · 分享 · 签到、报名进度、主办名单（hosts.tsx）；取消了的多一行恢复。
   当天：「N / M 已签到」分扫码、手动（M 是签到率的分母：开始那一刻已报名的），扫码签到去签到页，刚签到的人。
   会后：已报名（开始那一刻）、签到人数、签到率（分母为零写「—」）、临时到场，导出名单、复制活动（去照这一场填好的新建页，more.tsx）。
   签到页、名单是别的页面和标签，这里只按地址链过去（「待审批 N」直接到名单的待审批）。
   「现场」一张卡各阶段都有：进入现场（/live/<一场>，主办和来的人是同一套页面，#460）、录制（/tape/<一场>）；当天排在签到数下面，会前、会后在编辑活动上面。
   编辑活动各阶段都有。
   pol: a rejected event (parts.tsx rejected) has its own face: why and 复制活动 to submit a copy, then deleting it, or
   cancelling it when people are on its list. Nothing that sends it out or runs it: no invite, share, check-in, live
   room, recording or edit */
import { ClipboardList, CopyPlus, Download, Pencil, ScanLine, Share2, UserPlus, Users } from "lucide-react";
import { publicUrl } from "../../../v02/lib/address.js";
import { domain, fmt } from "../../../v02/lib/i18n.js";
import { Raw } from "../../../v02/lib/live.jsx";
import { sigil } from "../../../v02/lib/ui.js";
import { zoneSuffix } from "../../../v02/ui/zone-picker";
import { HostList } from "../hosts.tsx";
import { clock, tally, wall } from "../lib/ev.js";
import { Count, DOOR, REC, REVIEW, rejected, reviewOf } from "../parts.tsx";
import type { PageProps } from "../types.ts";
import { CopyEvent, Remove, Restore, removable, States } from "./more.tsx";
import { LinkButton, Panel, Row } from "./ui.tsx";

const t = domain("events");

/* 名单上的一个人（lib/ev.js 的 people），这一页只读这几样 */
type Person = { who: string; status: string; kind: string; checkAt: number | null };
/* 刚签到的人列几个 */
const RECENT = 5;

export function Overview(props: PageProps) {
  if (rejected(props.e)) return <Rejected {...props} />;
  return props.m === "day" ? <Day {...props} /> : props.m === "after" ? <After {...props} /> : <Before {...props} />;
}

/* pol: a rejected event: why and a copy to submit (Review); then deleting it, or, with people on its list, cancelling
   it (restoring it once cancelled). An ended one that cannot be deleted has only the first */
function Rejected(props: PageProps) {
  const { e, m } = props;
  const gone = removable(e);
  return (
    <section className="ev-overview">
      <Review e={e} />
      {gone || m !== "after" ? <Panel>{gone ? <Remove {...props} /> : <States {...props} />}</Panel> : null}
    </section>
  );
}

/* 会前（取消了的也是这一面，多一行恢复）：发出去、看报名到哪了、谁在办 */
function Before(props: PageProps) {
  const { api, e, m, run } = props;
  const n = tally(e);
  const to = (path: string) => "/events/" + e.id + path;
  return (
    <section className="ev-overview">
      {m === "cancelled" ? (
        <Panel>
          <Restore {...props} />
        </Panel>
      ) : null}
      <Review e={e} />
      <Panel>
        <Row icon={<UserPlus aria-hidden />} title={t("邀请")} sub={t("二维码和链接")} onClick={run(() => api.invite(e))} />
        <Row icon={<Share2 aria-hidden />} title={t("分享")} sub={t("发给别的应用")} onClick={run(() => share(api, e))} />
        <Row
          icon={<ScanLine aria-hidden />}
          title={t("签到", { $ctx: "管理页概览的一格：去签到页扫门票" })}
          sub={t("扫门票或手动签到")}
          href={to("/checkin")}
        />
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
      <Stage {...props} />
      <Footer {...props} />
    </section>
  );
}

/* 当天（开始前 2 小时到结束）：来了几个、去扫门票、刚签到的人 */
function Day(props: PageProps) {
  const { os, e } = props;
  const n = tally(e);
  const KIND: Record<string, string> = {
    scan: t("扫码", { $ctx: "签到方式：主办扫了来的人的门票" }),
    manual: t("手动", { $ctx: "签到方式：主办在名单里手动签到" }),
    seen: t("手动", { $ctx: "签到方式：主办在名单里手动签到" }),
  };
  const recent = [...e.people.values()]
    .filter((p: Person) => p.status === "checked")
    .sort((a: Person, b: Person) => (b.checkAt ?? 0) - (a.checkAt ?? 0))
    .slice(0, RECENT);
  return (
    <section className="ev-overview">
      <Review e={e} />
      <Panel>
        <div className="ev-ov-sum">
          <p>
            <b className="ev-ov-big">{t("{n} / {m} 已签到", { n: n.checked, m: n.registered })}</b>
            <span className="meta">{t("扫码 {scan} · 手动 {manual}", { scan: n.scan, manual: n.manual })}</span>
          </p>
          <LinkButton variant="primary" href={"/events/" + e.id + "/checkin"}>
            <ScanLine aria-hidden />
            {t("扫码签到", { $ctx: "按钮：主办去签到页扫来的人的门票" })}
          </LinkButton>
        </div>
      </Panel>
      <Stage {...props} />
      <Panel title={t("刚签到", { $ctx: "管理页概览：最近签到的几个人" })}>
        {recent.length ? (
          <ul className="plain ev-recent" aria-label={t("刚签到", { $ctx: "管理页概览：最近签到的几个人" })}>
            {recent.map((p: Person) => (
              <li key={p.who}>
                <Raw html={sigil(os.who(p.who), 28)} />
                <span className="ev-recent-n">{os.name(p.who)}</span>
                <span className="ev-tag">{KIND[p.kind] || KIND.manual}</span>
                <span className="meta">{p.checkAt ? clock(wall(p.checkAt, e.tz)) + zoneSuffix(e.tz, p.checkAt) : ""}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ev-panel-empty">{t("暂无签到", { $ctx: "管理页概览：当天还没有一个人签到" })}</p>
        )}
      </Panel>
      <Footer {...props} />
    </section>
  );
}

/* 会后：复盘的四个数，导出名单（名单标签）、复制活动 */
function After(props: PageProps) {
  const { e } = props;
  const n = tally(e);
  const stats: [string, string][] = [
    [t("已报名"), fmt.number(n.registered)],
    [t("签到人数"), fmt.number(n.checked)],
    [t("签到率"), n.rate === null ? "—" : fmt.number(n.rate, { style: "percent", maximumFractionDigits: 0 })],
    [t("临时到场", { $ctx: "会后的数：没报名就到场签到的人数" }), fmt.number(n.walkIn)],
  ];
  return (
    <section className="ev-overview">
      <Review e={e} />
      <dl className="ev-ov-stats">
        {stats.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <Panel>
        <Row icon={<Download aria-hidden />} title={t("导出名单")} sub={t("在名单里导出 CSV")} href={"/events/" + e.id + "/manage/guests"} />
        <CopyEvent {...props} />
      </Panel>
      <Stage {...props} />
      <Footer {...props} />
    </section>
  );
}

/* 驳回了的：写原因（有的话），驳回不能再提交，给一个「复制活动」去新建一场（events/new/copy/<一场>）。
   撤回了的有原因才写。待审核、已驳回、已撤回写在顶上的状态里 */
function Review({ e }: Pick<PageProps, "e">) {
  const r = reviewOf(e);
  if (r === "off" && e.why)
    return (
      <Panel className="ev-review-why">
        <Row icon={<ClipboardList aria-hidden />} tone="danger" title={t("撤回原因")} sub={<span dir="auto">{e.why}</span>} />
      </Panel>
    );
  if (r !== "no") return null;
  return (
    <Panel className="ev-review-why">
      <Row
        icon={<ClipboardList aria-hidden />}
        tone="danger"
        title={e.why ? t("驳回原因") : REVIEW().no}
        sub={e.why ? <span dir="auto">{e.why}</span> : undefined}
        action={
          <LinkButton href={"/events/new/copy/" + e.id}>
            <CopyPlus aria-hidden />
            {t("复制活动", { $ctx: "按钮：照这一场新建一场活动" })}
          </LinkButton>
        }
      />
    </Panel>
  );
}

/* 各阶段都有的：现场的两个去处。取消了的不摆（现场、录制都不收取消了的那一场） */
function Stage({ e, m }: PageProps) {
  if (m === "cancelled") return null;
  return (
    <Panel title={t("现场", { $ctx: "管理页概览的一张卡：进入现场、录制" })}>
      <Row icon={<Raw html={DOOR} />} title={t("进入现场")} sub={t("想法、点赞、全场观点")} href={"/live/" + e.id} />
      <Row icon={<Raw html={REC} />} title={t("录制")} sub={t("录音和转写")} href={"/tape/" + e.id} />
    </Panel>
  );
}

/* 各阶段都有的：编辑活动 */
function Footer({ e }: PageProps) {
  return (
    <Panel>
      <Row icon={<Pencil aria-hidden />} title={t("编辑活动")} sub={t("名称、时间、地点、介绍、标签")} href={"/events/" + e.id + "/edit"} />
    </Panel>
  );
}

/* 手机上交给别的应用发；没有这个本事的（多数电脑）打开邀请那张纸，里面能复制链接 */
function share(api: PageProps["api"], e: PageProps["e"]) {
  if (typeof navigator.share !== "function") return api.invite(e);
  return navigator.share({ title: e.title, url: publicUrl("/events/" + e.id) }).catch(() => {});
}

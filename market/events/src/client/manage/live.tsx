/* 管理 · 活动中（/events/<一场>/manage/live，当天打开 /manage 默认选中这一格）：
   把活动进行时主办高频要用的三件事独立出来，不覆盖概览，也不做繁琐的现场控台：
   1. 签到进度与入口（「N / M 已签到」、扫码 / 手动明细、待审批提醒、去扫码签到页，底下紧跟刚签到的人）；
   2. 本场素材（events.materials 的 manage 卡片：原地弹出添加抽屉上传照片、讲义 PDF 或链接，公开页即刻同步）；
   3. 现场与录制（进入现场 /live/<一场>、录制 /tape/<一场>）。 */
import { Switch } from "@pol/ui-kit/switch";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { QrCode, ScanLine } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import type { PageProps } from "../event.tsx";
import { DOOR, Raw, REC } from "../icons.tsx";
import { clock, tally, wall } from "../lib/ev.ts";
import { Count, Mark } from "../parts.tsx";
import { LinkButton, Panel, Row } from "./ui.tsx";

const RECENT = 5;

export function Live(props: PageProps): ReactNode {
  const { k, e } = props;
  const { t } = k;
  const n = tally(e);
  const manageOwner = useMemo(() => ({ sub: e.id, variant: "manage" as const }), [e.id]);
  const materials = k.renderSlot("events.materials", manageOwner);
  const KIND: Record<string, string> = {
    scan: t("扫码", { $ctx: "签到方式：主办扫了来的人的门票" }),
    self: t("自助", { $ctx: "签到方式：来宾扫现场二维码自助签到" }),
    manual: t("手动", { $ctx: "签到方式：主办在名单里手动签到" }),
    seen: t("手动", { $ctx: "签到方式：主办在名单里手动签到" }),
  };
  const recent = [...e.people.values()]
    .filter((p) => p.status === "checked")
    .sort((a, b) => (b.checkAt ?? 0) - (a.checkAt ?? 0))
    .slice(0, RECENT);
  const showCheckin = e.checkin !== "off" || n.checked > 0;
  return (
    <section className="ev-overview ev-live-tab">
      {showCheckin ? (
        <Panel>
          <div className="ev-ov-sum">
            <p>
              <b className="ev-ov-big">{t("{n} / {m} 已签到", { n: n.checked, m: n.registered })}</b>
              <span className="meta">
                {e.checkin === "self" ? t("现场自助扫码签到已开启") : t("扫码 {scan} · 手动 {manual}", { scan: n.scan, manual: n.manual })}
              </span>
            </p>
            <div className="ev-mbar">
              {n.pending ? (
                <LinkButton href={`/events/${e.id}/manage/guests/pending`}>
                  {t("待审批")} <Count n={n.pending} due />
                </LinkButton>
              ) : null}
              {e.checkin === "self" ? (
                <button type="button" className="btn primary" onClick={() => k.open({ kind: "checkin-qr", e })}>
                  <QrCode aria-hidden />
                  {t("现场签到码")}
                </button>
              ) : (
                <LinkButton variant="primary" href={`/events/${e.id}/checkin?from=manage`}>
                  <ScanLine aria-hidden />
                  {t("扫码签到", { $ctx: "按钮：主办去签到页扫来的人的门票" })}
                </LinkButton>
              )}
            </div>
          </div>
        </Panel>
      ) : null}
      {materials}
      <Stage {...props} />
      {showCheckin ? (
        <Panel title={t("刚签到", { $ctx: "管理页概览：最近签到的几个人" })}>
          {recent.length ? (
            <ul className="plain ev-recent" aria-label={t("刚签到", { $ctx: "管理页概览：最近签到的几个人" })}>
              {recent.map((p) => (
                <li key={p.who}>
                  <Mark who={p.who} size={28} />
                  <span className="ev-recent-n">{k.nameOf(p.who)}</span>
                  <span className="ev-tag">{KIND[p.kind] || KIND.manual}</span>
                  <span className="meta">{p.checkAt ? clock(wall(p.checkAt, e.tz)) + zoneSuffix(e.tz, p.checkAt) : ""}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ev-panel-empty">{t("暂无签到", { $ctx: "管理页概览：当天还没有一个人签到" })}</p>
          )}
        </Panel>
      ) : null}
    </section>
  );
}

/* 现场的两个去处：进入现场（仅在本场开启现场后显示，未开启时可在此一键开启）、录制。取消了的不摆 */
export function Stage({ k, e, m, run }: PageProps): ReactNode {
  const { t } = k;
  if (m === "cancelled") return null;
  const liveOn = !!e.live;
  return (
    <Panel title={t("现场", { $ctx: "管理页概览的一张卡：进入现场、录制" })}>
      {liveOn ? (
        <Row icon={<Raw>{DOOR}</Raw>} title={t("进入现场")} sub={t("想法、点赞、全场观点")} href={`/live/${e.id}`} />
      ) : m === "after" ? null : (
        <Row
          icon={<Raw>{DOOR}</Raw>}
          title={t("开启现场")}
          sub={t("开启后，所有人当天可进入现场互动")}
          action={
            <Switch
              aria-label={t("开启现场")}
              checked={false}
              onCheckedChange={(on) => {
                if (on) run(() => k.a.edit(e, { live: true }))();
              }}
            />
          }
        />
      )}
      <Row icon={<Raw>{REC}</Raw>} title={t("录制")} sub={t("录音和转写")} href={`/tape/${e.id}`} />
    </Panel>
  );
}

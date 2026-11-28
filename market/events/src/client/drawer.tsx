/* 首页右边的抽屉（/events/peek/<一场>，负责人 2026-11-09 照 Luma）：宽屏上在城的日历、你的活动里点一张卡，不离开列表，右边拉出这一场。
   顶上一排：复制链接、活动页面 ↗（去完整的公开页）、上一场 / 下一场（照列表上看得到的顺序）、关闭（Esc 也关）。
   下面是封面、标题、主办、时间地点（parts.tsx 的 WhenWhere），再按我是谁摆：主办「管理」「签到」（pol: no 签到 for a rejected one）；别人摆公开页那一块报名（public.tsx 的 Join）；
   最后是介绍。打开就算看过这一场（page.tsx 照样 look）。
   窄屏上卡片直接去完整的活动页（home.tsx 的 open）；拿着这个地址在手机上打开，抽屉铺满整屏 */
import { fmt } from "@pol/ui/helpers";
import { ChevronDown, ChevronUp, ExternalLink, Link2, X } from "lucide-react";
import { type ReactNode, useEffect, useMemo } from "react";
import type { Ev } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { coverOf, type Kit } from "./kit.ts";
import { moment, partOf, phase, unheld } from "./lib/ev.ts";
import {
  Box,
  FaceIcon,
  faceKey,
  faceName,
  facesOf,
  kickerOf,
  Mark,
  Missing,
  Poster,
  type Run,
  rejected,
  Unheld,
  WhenWhere,
} from "./parts.tsx";
import { Join, Steward } from "./public.tsx";

export const PEEK = "peek";

interface DrawerProps {
  readonly k: Kit;
  readonly e: Ev | undefined;
  readonly id: string;
  /* 列表上看得到的那几场，按列表的顺序：上一场、下一场照它走 */
  readonly ids: readonly string[];
  readonly run: Run;
}

export function Drawer({ k, e, id, ids, run }: DrawerProps): ReactNode {
  const { t } = k;
  const i = ids.indexOf(id);
  const prev = i > 0 ? (ids[i - 1] ?? "") : "";
  const next = i >= 0 && i < ids.length - 1 ? (ids[i + 1] ?? "") : "";
  /* 从列表点开的（上一条历史就是 /events）退回去，滚到哪儿还在哪儿；直接打开的地址换成 /events */
  const close = (): void => {
    if (!k.a.leavePeek()) k.go("/events");
  };
  const to = (x: string) => () => k.go(`/events/${PEEK}/${x}`);
  useEffect(() => k.a.onEscape(close));
  const copy = async (): Promise<void> => {
    if (await k.a.copyText(k.a.publicUrl(`/events/${id}`))) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  };
  const head = t("活动详情", { $ctx: "首页右边抽屉的无障碍名：点开的一场活动" });
  return (
    <aside className="ev-drawer" aria-label={head}>
      <div className="ev-drawer-bar">
        <button type="button" className="ev-dbtn" onClick={copy}>
          <Link2 aria-hidden />
          {t("复制链接")}
        </button>
        <a className="ev-dbtn" href={`/events/${id}`}>
          {t("活动页面", { $ctx: "按钮：从首页的抽屉去这一场完整的活动页" })}
          <ExternalLink aria-hidden />
        </a>
        <span className="grow" />
        <button
          type="button"
          className="ev-dbtn ico"
          aria-label={t("上一场", { $ctx: "按钮：抽屉里换成列表上的上一场活动" })}
          disabled={!prev}
          onClick={to(prev)}
        >
          <ChevronUp aria-hidden />
        </button>
        <button
          type="button"
          className="ev-dbtn ico"
          aria-label={t("下一场", { $ctx: "按钮：抽屉里换成列表上的下一场活动" })}
          disabled={!next}
          onClick={to(next)}
        >
          <ChevronDown aria-hidden />
        </button>
        <button type="button" className="ev-dbtn ico" aria-label={t("关闭")} onClick={close}>
          <X aria-hidden />
        </button>
      </div>
      {e ? (
        <Body k={k} e={e} run={run} />
      ) : (
        <div className="ev-drawer-b">
          <Missing k={k} id={id} />
        </div>
      )}
    </aside>
  );
}

function Body({ k, e, run }: { readonly k: Kit; readonly e: Ev; readonly run: Run }): ReactNode {
  const { t } = k;
  const now = k.now;
  const m = moment(e, now);
  /* 收进来的一场，能审的人是代管（steward）：照来的人看报名那一块，底下多一行去管理和签到（同公开页，#456） */
  const role = partOf(e, k.me);
  const owner = useMemo(() => ({ sub: e.id }), [e.id]);
  const props: PageProps = { k, e, m, now, role, run, owner };
  const materials = m === "cancelled" || rejected(e) ? null : k.renderSlot("events.materials", owner);
  const p = phase(e, now);
  /* pol: as on the public page, one its city closed before has the pill and no kicker */
  const nh = unheld(e, k.closed);
  const kicker = nh ? "" : kickerOf(t, p, m, e);
  const hosts = e.hosts.length ? e.hosts : [e.host];
  const go = `/events/${e.id}`;
  const faces = e.src ? facesOf(e) : [];
  const only = faces.length === 1 ? faces[0] : undefined;
  const byline = t("{name} 发起", { name: fmt.list(faces.map((f) => faceName(k, f))) });
  const theirs = only && !("who" in only) ? only.url : "";
  return (
    <div className="ev-drawer-b">
      <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      {kicker ? <p className={`ev-kicker ${p}`}>{kicker}</p> : null}
      <h2 className="ev-drawer-t">{e.title || t("未命名")}</h2>
      {e.src ? (
        /* 收进来的一场写那边的主办，不写来源（#456）。只有一位、是那边的人时，这一行点了去他在那边的个人页 */
        <p className="ev-card-m ev-drawer-hosts">
          {faces.map((f) => (
            <FaceIcon key={faceKey(f)} f={f} size={18} />
          ))}
          {theirs ? (
            <a className="link" href={theirs} target="_blank" rel="noopener">
              {byline}
            </a>
          ) : (
            byline
          )}
        </p>
      ) : (
        <p className="ev-card-m ev-drawer-hosts">
          {hosts.map((h) => (
            <Mark key={h} who={h} size={18} />
          ))}
          {t("{name} 发起", { name: fmt.list(hosts.map((h) => k.nameOf(h))) })}
        </p>
      )}
      <WhenWhere k={k} e={e} />
      {nh ? <Unheld t={t} /> : null}
      {role === "host" && k.closed !== undefined ? (
        /* pol: in a closed city the host's box is the public page's (public.tsx Join): no 管理, no 签到 */
        <Join {...props} />
      ) : role === "host" ? (
        <Box head={t("你是发起人")}>
          <div className="ev-drawer-acts">
            <a className="btn primary" href={`${go}/manage`}>
              {t("管理", { $ctx: "链接：去这一场的管理页" })}
            </a>
            {m === "cancelled" || rejected(e) ? null : e.checkin === "host" ? (
              <a className="btn" href={`${go}/checkin`}>
                {t("签到", { $ctx: "链接：去这一场的签到页（主办扫门票）" })}
              </a>
            ) : e.checkin === "self" ? (
              <button type="button" className="btn" onClick={() => k.open({ kind: "checkin-qr", e })}>
                {t("现场签到码")}
              </button>
            ) : null}
          </div>
        </Box>
      ) : (
        <>
          <Join {...props} />
          {role === "steward" ? <Steward k={k} e={e} m={m} /> : null}
        </>
      )}
      {materials ? <div className="ev-after">{materials}</div> : null}
      {e.about ? (
        <>
          <h4 className="ev-sec">{t("关于")}</h4>
          <div className="ev-about" dir="auto">
            {e.about}
          </div>
        </>
      ) : null}
    </div>
  );
}

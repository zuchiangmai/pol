/* 首页右边的抽屉（/events/peek/<一场>，负责人 2026-11-09 照 Luma）：宽屏上在城的日历、你的活动里点一张卡，不离开列表，右边拉出这一场。
   顶上一排：复制链接、活动页面 ↗（去完整的公开页）、上一场 / 下一场（照列表上看得到的顺序，换场不留后退记录）、关闭（Esc 也关）。
   下面是封面、标题、主办、时间地点（parts.tsx 的 WhenWhere），再按我是谁摆：主办「管理」「签到」（pol: no 签到 for a rejected one）；别人摆公开页那一块报名（public.tsx 的 Join，
   收进来的是 Outside）；最后是介绍。打开就算看过这一场（view.jsx 照样 api.look）。
   窄屏上卡片直接去完整的活动页（home.tsx 的 open）；拿着这个地址在手机上打开，抽屉铺满整屏 */
import { ChevronDown, ChevronUp, ExternalLink, Link2, X } from "lucide-react";
import { useEffect } from "react";
import type { ViewOs as OsHandle } from "../../os.ts";
import { publicUrl } from "../../v02/lib/address.js";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/ui.js";
import { moment, partOf, phase } from "./lib/ev.js";
import { Box, FaceIcon, faceKey, faceName, facesOf, kickerOf, Missing, Poster, rejected, WhenWhere } from "./parts.tsx";
import { Join, Steward } from "./public.tsx";
import type { Ev, EventsApi, PageProps } from "./types.ts";

const t = domain("events");

export const PEEK = "peek";
/* 宽屏才开抽屉（和 events.css 的 .ev-drawer 同一个宽度）；窄屏点卡还是去活动页 */
export const wide = () => typeof matchMedia === "function" && matchMedia("(min-width: 1024px)").matches;

interface DrawerProps {
  os: OsHandle;
  api: EventsApi;
  e: Ev | undefined;
  id: string;
  /* 列表上看得到的那几场，按列表的顺序：上一场、下一场照它走 */
  ids: string[];
  run: PageProps["run"];
  renderSlot?: PageProps["renderSlot"];
}

export function Drawer({ os, api, e, id, ids, run, renderSlot }: DrawerProps) {
  const i = ids.indexOf(id),
    prev = i > 0 ? ids[i - 1] : "",
    next = i >= 0 && i < ids.length - 1 ? ids[i + 1] : "";
  /* 从列表点开的（上一条历史就是 /events）退回去，滚到哪儿还在哪儿；直接打开的地址换成 /events */
  const close = () => (history.state?.from === "/events" ? history.back() : os.go("events", { replace: true }));
  const to = (x: string) => () => os.go("events/" + PEEK + "/" + x, { replace: true });
  useEffect(() => {
    const onKey = (k: KeyboardEvent) => {
      if (k.key !== "Escape" || k.defaultPrevented || document.querySelector(".sheet-wrap, .k-wrap")) return;
      if ((k.target as Element | null)?.closest?.("input, textarea, select, [contenteditable]")) return;
      k.preventDefault();
      close();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl("/events/" + id));
      os.toast(t("已复制"));
    } catch {
      os.toast(t("复制失败"), true);
    }
  };
  const head = t("活动详情", { $ctx: "首页右边抽屉的无障碍名：点开的一场活动" });
  return (
    <aside className="ev-drawer" aria-label={head}>
      <div className="ev-drawer-bar">
        <button type="button" className="ev-dbtn" onClick={copy}>
          <Link2 aria-hidden />
          {t("复制链接")}
        </button>
        <a className="ev-dbtn" href={"/events/" + id}>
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
        <Body os={os} api={api} e={e} run={run} renderSlot={renderSlot} />
      ) : (
        <div className="ev-drawer-b">
          <Missing os={os} api={api} id={id} />
        </div>
      )}
    </aside>
  );
}

function Body({ os, api, e, run, renderSlot }: Pick<DrawerProps, "os" | "api" | "run" | "renderSlot"> & { e: Ev }) {
  const now = Date.now(),
    m = moment(e, now),
    /* 收进来的一场，能审的人是代管（steward）：照来的人看报名那一块，底下多一行去管理和签到（同公开页，#456） */
    role = partOf(e, api.me);
  const props: PageProps = { os, api, e, m, now, role, run, renderSlot, owner: { sub: e.id } };
  const p = phase(e, now),
    kicker = kickerOf(p, m, e);
  const hosts: string[] = e.hosts?.length ? e.hosts : [e.host];
  const go = "/events/" + e.id;
  const faces = e.src ? facesOf(api, e) : [],
    only = faces.length === 1 ? faces[0] : null;
  const byline = t("{name} 主办", { name: fmt.list(faces.map((f) => faceName(os, f))) }),
    theirs = only && !("who" in only) ? only.url : "";
  return (
    <div className="ev-drawer-b">
      <Poster e={e} kind="big" os={os} cover={api.coverOf(e)} />
      {kicker ? <p className={"ev-kicker " + p}>{kicker}</p> : null}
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
            <Raw key={h} html={sigil(h, 18)} />
          ))}
          {t("{name} 主办", { name: fmt.list(hosts.map((h) => os.name(h))) })}
        </p>
      )}
      <WhenWhere os={os} e={e} />
      {role === "host" ? (
        <Box head={t("你是主办")}>
          <div className="ev-drawer-acts">
            <a className="btn primary" href={go + "/manage"}>
              {t("管理", { $ctx: "链接：去这一场的管理页" })}
            </a>
            {m === "cancelled" || rejected(e) ? null : (
              <a className="btn" href={go + "/checkin"}>
                {t("签到", { $ctx: "链接：去这一场的签到页（主办扫门票）" })}
              </a>
            )}
          </div>
        </Box>
      ) : (
        <>
          <Join {...props} />
          {role === "steward" ? <Steward e={e} m={m} /> : null}
        </>
      )}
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

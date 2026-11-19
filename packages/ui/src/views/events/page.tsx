/* 一场活动：按地址挑公开页、编辑页、管理页、签到页（checkin）、我的门票（ticket：公开页上盖一张纸）；地址是 new 的是新建活动（new.tsx），new/copy/<一场> 是照那一场填好的新建页。编辑、管理、签到只给主办（lib/ev.js 的 roleOf）；别人打开这几个地址（主办复制地址栏发出去的、通知里点进来的）看到的是公开页，地址不变、不跳转，
   主办的记录晚到一会儿的，到了就换成那一页。晚到的这一会儿在这几个地址上按报名，先现取一遍这一场的记录（index.js 的 hostNow），是主办就不签：
   刚被加进主办名单、ev/hosts 还没到这台设备的人不会签下一条收不回的报名；真不是主办的照常报名。
   每一页拿到同一份 PageProps（types.ts）：这一场、此刻（moment）、我是谁（role）、动作（run）、插槽（renderSlot、owner） */
import { type ReactNode, useMemo } from "react";
import type { ViewOs as OsHandle } from "../../os.ts";
import { CheckinPage } from "./checkin.tsx";
import { EditPage } from "./edit.tsx";
import { moment, partOf } from "./lib/ev.js";
import { Manage } from "./manage/index.tsx";
import { NewPage } from "./new.tsx";
import { Missing } from "./parts.tsx";
import { PublicPage } from "./public.tsx";
import { TicketSheet } from "./ticket.tsx";
import type { Ev, EventsApi, PageProps } from "./types.ts";

interface Props {
  os: OsHandle;
  api: EventsApi;
  w: Map<string, Ev>;
  /* 地址里 events/ 后面的那一段：<一场>、<一场>/edit、<一场>/manage/<标签>[/<名单的筛选>] */
  sub: string;
  run: PageProps["run"];
  renderSlot?: PageProps["renderSlot"];
}

export function EventPage({ os, api, w, sub, run, renderSlot }: Props) {
  const [id, page = "", tab = "", part = ""] = sub.split("/");
  const e = w.get(id);
  /* 别的应用往这一场里放东西时拿到的上下文：同一个对象，重画时不让它白白跟着变 */
  const owner = useMemo(() => ({ sub: id }), [id]);
  if (id === "new") {
    /* 复制活动：照 new/copy/<一场> 那一场填好，换一场就重新填 */
    const like = page === "copy" ? w.get(tab) : undefined;
    if (page === "copy" && !like) return <Missing os={os} api={api} id={tab} wait={false} />;
    return (
      <div className="ev-page wide">
        <NewPage key={like?.id || ""} os={os} api={api} renderSlot={renderSlot} like={like} />
      </div>
    );
  }
  if (!e) return <Missing os={os} api={api} id={id} />;
  const now = Date.now(),
    m = moment(e, now),
    /* 界面上我是谁（lib/ev.js 的 partOf）。收进来的一场，能审的人是代管（steward，#456）：管理、编辑、签到三页照主办给，
       公开页、门票照来的人看——他自己照样报名、拿门票，报名那一块底下多一行去管理和签到 */
    mine = partOf(e, api.me);
  const host = mine === "host" || mine === "steward";
  const props: PageProps = { os, api, e, m, now, role: host ? "host" : mine, run, renderSlot, owner };
  const seen: PageProps = { ...props, role: mine };
  const hostOnly = !host && ["manage", "edit", "checkin"].includes(page);
  const pub: PageProps = hostOnly
    ? {
        ...props,
        api: {
          ...api,
          join: async (x: Ev) => {
            if (!(await api.hostNow(x))) await api.join(x);
          },
        },
      }
    : seen;
  let body: ReactNode;
  if (page === "manage" && host) body = <Manage {...props} tab={tab} part={part} />;
  else if (page === "edit" && host) body = <EditPage {...props} />;
  else if (page === "checkin" && host) body = <CheckinPage {...props} />;
  else if (page === "ticket")
    body = (
      <>
        <PublicPage {...seen} />
        <TicketSheet {...seen} />
      </>
    );
  else body = <PublicPage {...pub} />;
  return (
    <div className={page === "edit" && host ? "ev-page wide" : "ev-page"} data-m={m}>
      {body}
    </div>
  );
}

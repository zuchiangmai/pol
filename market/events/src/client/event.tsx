/* 一场活动：按地址挑公开页、编辑页、管理页、签到页（checkin）、我的门票（ticket：公开页上盖一张纸）；地址是 new 的是新建活动（new.tsx），new/copy/<一场> 是照那一场填好的新建页。
   编辑、管理、签到只给主办（lib/ev.ts 的 partOf）；别人打开这几个地址（主办复制地址栏发出去的、通知里点进来的）看到的是公开页，地址不变、不跳转，
   主办的记录晚到一会儿的，到了就换成那一页。晚到的这一会儿在这几个地址上按报名，先现取一遍这一场的记录（模型的 hostNow），是主办就不签：
   刚被加进主办名单、ev/hosts 还没到这台设备的人不会签下一条收不回的报名；真不是主办的照常报名。
   每一页拿到同一份 PageProps：kit、这一场、此刻（moment）、我是谁（role）、动作（run）、给别的应用的位置的主人那一份（owner） */
import { type ReactNode, useMemo } from "react";
import type { Ev } from "../model.ts";
import { CheckinPage, SelfCheckinPage } from "./checkin.tsx";
import { EditPage } from "./edit.tsx";
import type { Kit } from "./kit.ts";
import { moment, partOf } from "./lib/ev.ts";
import { Manage } from "./manage/index.tsx";
import { NewPage } from "./new.tsx";
import { Missing, type Run } from "./parts.tsx";
import { PublicPage } from "./public.tsx";
import { TicketSheet } from "./ticket.tsx";

/* 一场活动的每一页、管理页的每个标签拿到的都是这一份 */
export interface PageProps {
  readonly k: Kit;
  readonly e: Ev;
  /* 此刻：before、day、after、cancelled（lib/ev.ts 的 moment） */
  readonly m: string;
  readonly now: number;
  /* 我在这一场是谁：host、steward、mod、crew，都不是是空的（lib/ev.ts 的 partOf） */
  readonly role: string;
  readonly run: Run;
  /* 别的应用往这一场里放东西时拿到的那一份（{ sub: 这一场 }），重画时不变 */
  readonly owner: { readonly sub: string };
}

export function EventPage({ k, sub, run }: { readonly k: Kit; readonly sub: string; readonly run: Run }): ReactNode {
  const [id = "", page = "", tab = "", part = ""] = sub.split("/");
  const e = k.world.get(id);
  /* 别的应用往这一场里放东西时拿到的上下文：同一个对象，重画时不让它白白跟着变 */
  const owner = useMemo(() => ({ sub: id }), [id]);
  if (id === "new") {
    /* 复制活动：照 new/copy/<一场> 那一场填好，换一场就重新填 */
    const like = page === "copy" ? k.world.get(tab) : undefined;
    if (page === "copy" && !like) return <Missing k={k} id={tab} wait={false} />;
    return (
      <div className="ev-page wide">
        <NewPage key={like?.id || ""} k={k} like={like} />
      </div>
    );
  }
  if (!e) return <Missing k={k} id={id} />;
  const now = k.now;
  const m = moment(e, now);
  /* 界面上我是谁（lib/ev.ts 的 partOf）。收进来的一场，能审的人是代管（steward，#456）：管理、编辑、签到三页照主办给，
     公开页、门票照来的人看——他自己照样报名、拿门票，报名那一块底下多一行去管理和签到 */
  const mine = partOf(e, k.me);
  const host = mine === "host" || mine === "steward";
  const props: PageProps = { k, e, m, now, role: host ? "host" : mine, run, owner };
  const seen: PageProps = { ...props, role: mine };
  const hostOnly = !host && ["manage", "edit", "checkin"].includes(page);
  const pub: PageProps = hostOnly
    ? {
        ...seen,
        k: {
          ...k,
          a: {
            ...k.a,
            join: async (x: Ev) => {
              if (!(await k.a.hostNow(x))) await k.a.join(x);
            },
          },
        },
      }
    : seen;
  let body: ReactNode;
  /* pol: a closed city (zumind 0184) is only viewed: 管理, 编辑, 签到 and the ticket for the door are its public page */
  if (k.closed !== undefined) body = <PublicPage {...seen} />;
  else if (page === "manage" && host) body = <Manage {...props} tab={tab} part={part} />;
  else if (page === "edit" && host) body = <EditPage {...props} />;
  else if (page === "checkin" && host) body = <CheckinPage {...props} />;
  else if (page === "self-checkin") body = <SelfCheckinPage {...seen} />;
  else if (page === "ticket")
    body = (
      <>
        <PublicPage {...seen} />
        <TicketSheet {...seen} />
      </>
    );
  else body = <PublicPage {...pub} />;
  return (
    <div className={page === "edit" && host && k.closed === undefined ? "ev-page wide" : "ev-page"} data-m={m}>
      {body}
    </div>
  );
}

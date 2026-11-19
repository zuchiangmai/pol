/* 我的门票（/events/<一场>/ticket，spec #350 的 A5）：盖在这一场公开页上的一张纸（src/ui 的 Sheet），点外面、按 Esc、按关闭都收起、回到公开页（events/<一场>）。
   已报名的人在门口出示的码：本人手机每 30 秒现签一张 ev/ticket（api.ticket → os.account.ticket，不进记录、从不发出去），整条画成二维码给主办扫；
   签在签到之前 60 秒以外的不算，截图过一会儿就失效。码下面一圈随换码倒数（减少动效时不转，只写秒数）。
   签名在本机，没网也能出示。签到以后换成纪念章，去护照能导出徽章；没有门票（待审批、未通过、没报名、取消了、结束了）写为什么，未通过的写主办给的原因 */
import { type ReactNode, useEffect, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { qr } from "../../v02/lib/ui.js";
import { Sheet } from "../../v02/ui/sheet";
import { Medal } from "./parts.tsx";
import type { PageProps } from "./types.ts";

const t = domain("events");

/* 几秒换一张 */
const EVERY = 30;

export function TicketSheet({ os, api, e, m, role }: PageProps) {
  const p = e.people.get(api.me);
  let title: string, body: ReactNode;
  if (p?.status === "checked") {
    title = t("已签到", { $ctx: "门票页：主办已经给我签了到" });
    body = (
      <>
        <div className="ev-line">
          <Medal api={api} e={e} />
          <span className="ev-tag ok">{t("已盖章")}</span>
        </div>
        <a className="btn primary wide" href={"/passport/stamp/" + e.id}>
          {t("在护照里查看、导出徽章")}
        </a>
      </>
    );
  } else {
    /* no：未通过，标题写未通过，主办写了原因就先写原因 */
    let why = "",
      no = false;
    if (role === "host") why = t("你是主办，不需要门票");
    else if (m === "cancelled") why = t("活动已取消");
    else if (m === "after") why = t("活动已结束");
    else if (p?.status === "pending") why = t("等待审批：主办通过后才有门票");
    else if (p?.status === "rejected") {
      no = true;
      why = t("未通过审批，暂无门票。可在活动页重新报名");
    } else if (p?.status !== "going") why = t("尚未报名：报名后才有门票");
    title = no ? t("未通过", { $ctx: "门票页标题：主办没通过我的报名" }) : why ? t("暂无门票") : t("门票", { $ctx: "标题：本人出示给主办扫的门票" });
    body = why ? (
      <>
        {no && p?.why ? (
          <p className="ev-door-why" dir="auto">
            {p.why}
          </p>
        ) : null}
        <p className={no ? "meta" : "ev-door-why"}>{why}</p>
        {role === "host" ? (
          <a className="btn wide" href={"/events/" + e.id + "/checkin"}>
            {t("去签到页")}
          </a>
        ) : null}
      </>
    ) : (
      <Code api={api} e={e} />
    );
  }
  return (
    <Sheet open onOpenChange={(on) => (on ? null : os.go("events/" + e.id))} title={title} closeLabel={t("关闭")}>
      <div className="ev-ticket">{body}</div>
    </Sheet>
  );
}

/* 码：一打开就签一张，之后每 30 秒换一张；倒计时照钟算，标签页在后台慢下来也不会错。round 每换一张加一，那一圈跟着从头转 */
function Code({ api, e }: Pick<PageProps, "api" | "e">) {
  const [svg, setSvg] = useState("");
  const [left, setLeft] = useState(EVERY);
  const [round, setRound] = useState(0);
  const [err, setErr] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: as in V0.2
  useEffect(() => {
    let gone = false,
      due = 0;
    const fresh = async () => {
      due = Date.now() + EVERY * 1000;
      setLeft(EVERY);
      setRound((n) => n + 1);
      try {
        const pic = await qr(await api.ticket(e));
        if (!gone) {
          setSvg(pic);
          setErr("");
        }
      } catch (x) {
        if (!gone) setErr((x as Error).message);
      }
    };
    fresh();
    const tick = setInterval(() => {
      const s = Math.ceil((due - Date.now()) / 1000);
      if (s <= 0) fresh();
      else setLeft(s);
    }, 1000);
    return () => {
      gone = true;
      clearInterval(tick);
    };
  }, [e.id]);
  return (
    <>
      {svg ? (
        <span className="qr ev-ticket-qr" role="img" aria-label={t("门票二维码")}>
          <Raw html={svg} />
        </span>
      ) : null}
      {err ? <p className="ev-door-why bad">{err}</p> : null}
      <p className="ev-ticket-left" aria-live="off">
        <svg key={round} className="ev-ring" viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="15" pathLength="100" />
          <circle className="ev-ring-on" cx="18" cy="18" r="15" pathLength="100" style={{ animationDuration: EVERY + "s" }} />
        </svg>
        {t("{n} 秒后换码", { n: left })}
      </p>
      <p className="meta">{t("给主办扫码签到，截图无效")}</p>
    </>
  );
}

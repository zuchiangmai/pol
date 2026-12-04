import { hostsEvent } from "@pol/app-kit";
import { Qr } from "@pol/ui-kit/figures";
import { Sheet } from "@pol/ui-kit/sheet";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { PageProps } from "./event.tsx";
import { Raw } from "./icons.tsx";
import { evSlug } from "./kit.ts";

const EVERY = 30;

export function TicketSheet({ k, e, m, view }: PageProps): ReactNode {
  const { t } = k;
  const hosting = hostsEvent(view?.role ?? "");
  const slug = evSlug(k, e);
  let title: string;
  let body: ReactNode;
  if (view?.myCheckedIn) {
    title = t("已签到", { $ctx: "Ticket page: the host has checked me in" });
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag ok">{t("已签到", { $ctx: "Ticket page: the host has checked me in" })}</span>
        </div>
        <a className="ev-sbtn primary wide" href={`/events/${slug}`}>
          {t("返回活动页")}
        </a>
      </>
    );
  } else {
    let why = "";
    let no = false;
    if (hosting) why = t("你是发起人，不需要门票");
    else if (m === "cancelled") why = t("活动已取消");
    else if (m === "after") why = t("活动已结束");
    else if (view?.mySignup === "pending") why = t("等待审批：发起人通过后才有门票");
    else if (view?.mySignup === "rejected") {
      no = true;
      why = t("未通过审批，暂无门票。可在活动页重新报名");
    } else if (view?.mySignup !== "going") why = t("尚未报名：报名后才有门票");
    title = no
      ? t("未通过", { $ctx: "Ticket page title: the host didn't approve my sign-up" })
      : why
        ? t("暂无门票")
        : t("门票", { $ctx: "Title: the ticket the person shows to the host to scan" });
    body = why ? (
      <>
        {no && view?.myDecline ? (
          <p className="ev-door-why" dir="auto">
            {view.myDecline}
          </p>
        ) : null}
        <p className={no ? "ev-sheet-meta" : "ev-door-why"}>{why}</p>
        {hosting ? (
          <a className="ev-sbtn wide" href={`/events/${slug}/checkin`}>
            {t("去签到页")}
          </a>
        ) : null}
      </>
    ) : (
      <Code k={k} e={e} />
    );
  }
  return (
    <Sheet
      tone="warm"
      open
      onOpenChange={(on) => (on ? null : k.go(`/events/${slug}`))}
      title={title}
      closeLabel={t("关闭")}
      className="ev-sheet"
    >
      <div className="ev-ticket">{body}</div>
    </Sheet>
  );
}

function Code({ k, e }: Pick<PageProps, "k" | "e">): ReactNode {
  const { t } = k;
  const [code, setCode] = useState("");
  const [left, setLeft] = useState(EVERY);
  const [round, setRound] = useState(0);
  const [err, setErr] = useState("");
  const evRef = useRef(e);
  evRef.current = e;
  useEffect(() => {
    void e.id;
    let gone = false;
    let due = 0;
    const fresh = async (): Promise<void> => {
      due = Date.now() + EVERY * 1000;
      setLeft(EVERY);
      setRound((n) => n + 1);
      try {
        const signed = await k.a.ticket(evRef.current);
        if (!gone) {
          setCode(signed);
          setErr("");
        }
      } catch (x) {
        if (!gone) setErr((x as Error).message);
      }
    };
    void fresh();
    const tick = setInterval(() => {
      const s = Math.ceil((due - Date.now()) / 1000);
      if (s <= 0) void fresh();
      else setLeft(s);
    }, 1000);
    return () => {
      gone = true;
      clearInterval(tick);
    };
  }, [e.id, k.a.ticket]);
  return (
    <>
      {code ? (
        <span className="ev-qr-box ev-ticket-qr" role="img" aria-label={t("门票二维码")}>
          <Raw>
            <Qr value={code} className="ev-qr" />
          </Raw>
        </span>
      ) : null}
      {err ? <p className="ev-door-why bad">{err}</p> : null}
      <p className="ev-ticket-left" aria-live="off">
        <svg key={round} className="ev-ring" viewBox="0 0 36 36" aria-hidden="true">
          <circle cx="18" cy="18" r="15" pathLength="100" />
          <circle className="ev-ring-on" cx="18" cy="18" r="15" pathLength="100" style={{ animationDuration: `${EVERY}s` }} />
        </svg>
        {t("{n} 秒后换码", { n: left })}
      </p>
      <p className="ev-sheet-meta">{t("给发起人扫码签到，截图无效")}</p>
    </>
  );
}

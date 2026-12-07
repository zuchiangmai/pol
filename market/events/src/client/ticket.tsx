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
    title = t("Checked in", { $ctx: "Ticket page: the host has checked me in" });
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag ok">{t("Checked in", { $ctx: "Ticket page: the host has checked me in" })}</span>
        </div>
        <a className="ev-sbtn primary wide" href={`/events/${slug}`}>
          {t("Back to Event")}
        </a>
      </>
    );
  } else {
    let why = "";
    let no = false;
    if (hosting) why = t("You’re hosting, so you don’t need a ticket.");
    else if (m === "cancelled") why = t("This event was canceled.");
    else if (m === "after") why = t("Event ended");
    else if (view?.mySignup === "pending") why = t("Waiting for approval. You get a ticket when a host approves you.");
    else if (view?.mySignup === "rejected") {
      no = true;
      why = t("Your sign-up wasn’t approved, so there’s no ticket. You can sign up again on the event page.");
    } else if (view?.mySignup !== "going") why = t("Not signed up yet. You get a ticket when you sign up.");
    title = no
      ? t("Not approved", { $ctx: "Ticket page title: the host didn't approve my sign-up" })
      : why
        ? t("No ticket yet")
        : t("Ticket", { $ctx: "Title: the ticket the person shows to the host to scan" });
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
            {t("Go to Check-In")}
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
      closeLabel={t("Close")}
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
        const signed = await k.a.ticket(evRef.current.id);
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
        <span className="ev-qr-box ev-ticket-qr" role="img" aria-label={t("Ticket QR code")}>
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
        {t("New code in {n} s", { n: left })}
      </p>
      <p className="ev-sheet-meta">{t("Show this to a host to check in. Screenshots won’t work.")}</p>
    </>
  );
}

import { withFrom } from "@pol/contract/routes";
import { ButtonLink } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { QrCode, ScanLine } from "lucide-react";
import { type ReactNode, useMemo } from "react";
import { attendanceOf, eventKeyOf, venueQrOf } from "../../select.ts";
import type { PageProps } from "../event.tsx";
import { evSlug } from "../kit.ts";
import { clock, tally, wall } from "../lib/ev.ts";
import { Count, Mark } from "../parts.tsx";
import { KIND } from "./csv.ts";
import { EndEvent, StartEarly } from "./settings.tsx";
import { MoreTools } from "./tools.tsx";
import { GuestMark, manageHome, Panel, useManageOwner, useSnap } from "./ui.tsx";

const RECENT = 5;

/**
 * The day of the event: check-in progress, the venue code, the strip of what is switched on, more tools and the newest
 * arrivals; before the day it offers to start now, and on the day to end it.
 */
export function Live(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const { t } = k;
  const n = tally(e);
  const home = manageHome(k, e);
  const owner = useManageOwner(k, e, "live");
  const snap = useSnap(k);
  const { nameOf } = k;
  const venue = useMemo(() => venueQrOf(snap, eventKeyOf(e)), [snap, e]);
  const list = useMemo(
    () => attendanceOf(snap, { key: eventKeyOf(e), filter: "checked", page: { limit: RECENT } }, nameOf),
    [snap, e, nameOf],
  );
  const counts = list.ok ? list.data.counts : undefined;
  const recent = list.ok ? list.data.recent.items : [];
  const kind = KIND(t);
  const showCheckin = e.checkin !== "off" || n.checked > 0;
  const recentTitle = t("Just Checked In", { $ctx: "Manage page overview: the most recent check-ins" });
  return (
    <section className="ev-overview ev-live-tab" data-phase="day">
      {m === "before" ? (
        <Panel>
          <StartEarly {...props} />
        </Panel>
      ) : null}
      {showCheckin ? (
        <Panel>
          <div className="ev-ov-sum">
            <p>
              <b className="ev-ov-big">{t("{n} of {m} checked in", { n: counts?.checked ?? 0, m: counts?.approved ?? 0 })}</b>
              <span className="meta">
                {e.checkin === "self"
                  ? t("Venue QR self check-in is on")
                  : t("Scanned {scan} · Manual {manual}", { scan: n.scan, manual: n.manual })}
              </span>
              {counts?.walkIn ? <span className="meta">{t("{n} walk-ins", { n: counts.walkIn })}</span> : null}
            </p>
            <div className="ev-mbar">
              {n.pending ? (
                <ButtonLink href={`${home}/guests/pending`}>
                  {t("Pending approval")} <Count n={n.pending} due />
                </ButtonLink>
              ) : null}
              {venue.ok ? (
                <button type="button" className="btn primary" onClick={() => k.open({ kind: "checkin-qr", e })}>
                  <QrCode aria-hidden />
                  {t("Venue Check-in QR")}
                </button>
              ) : (
                <ButtonLink variant="primary" href={withFrom(`/events/${evSlug(k, e)}/checkin`, home)}>
                  <ScanLine aria-hidden />
                  {t("Scan Tickets", { $ctx: "Button: the host scans arriving guests' tickets on the check-in page" })}
                </ButtonLink>
              )}
            </div>
          </div>
        </Panel>
      ) : null}
      <div className="ev-strip">
        {k.renderSlot("events.strip", owner)}
        <MoreTools k={k} e={e} />
      </div>
      {showCheckin ? (
        <Panel title={recentTitle}>
          {recent.length ? (
            <ul className="plain ev-recent" aria-label={recentTitle}>
              {recent.map((p) => (
                <li key={p.who}>
                  <Mark who={p.who} size={28} />
                  <span className="ev-recent-n">{p.displayName}</span>
                  <GuestMark k={k} e={e} who={p.who} at="feed" from={`${home}/live`} className="ev-recent-x" />
                  <span className="ev-tag">{kind[p.method ?? "manual"]}</span>
                  <Unsent pending={p.sync.state === "pending"} />
                  <span className="meta">{p.checkedAt ? clock(wall(p.checkedAt, e.tz)) + zoneSuffix(e.tz, p.checkedAt) : ""}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="ev-panel-empty">
              {t("No check-ins yet", { $ctx: "Manage page overview: nobody has checked in yet on the day" })}
            </p>
          )}
        </Panel>
      ) : null}
      {m === "day" ? (
        <Panel>
          <EndEvent {...props} />
        </Panel>
      ) : null}
    </section>
  );
}

import { withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { ButtonLink } from "@pol/ui-kit/button";
import { ClipboardList, CopyPlus, Download, Link2, Pencil, Users } from "lucide-react";
import type { ReactNode } from "react";
import type { Ev } from "../../model.ts";
import { attendanceCounts, eventKeyOf } from "../../select.ts";
import type { PageProps } from "../event.tsx";
import { errorText, evSlug, type Kit, materialOwner } from "../kit.ts";
import { tally } from "../lib/ev.ts";
import { Count, REVIEW, rejected, reviewOf } from "../parts.tsx";
import { exportGuests } from "./csv.ts";
import { copyFeedbackLink } from "./promote.tsx";
import { PostHint } from "./redistribute.tsx";
import { EndEvent, Remove, Restore, removable, StartEarly, States } from "./settings.tsx";
import { manageHome, Panel, Row, snapOfKit, useManageOwner } from "./ui.tsx";

export function Overview(props: PageProps): ReactNode {
  if (rejected(props.e)) return <Rejected {...props} />;
  return props.m === "after" ? <After {...props} /> : <Before {...props} />;
}

function Rejected(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const gone = removable(e);
  return (
    <section className="ev-overview" data-phase="rejected">
      <Review k={k} e={e} />
      {gone || m !== "after" ? <Panel>{gone ? <Remove {...props} /> : <States {...props} />}</Panel> : null}
    </section>
  );
}

function Before(props: PageProps): ReactNode {
  const { k, e, m, run } = props;
  const { t } = k;
  const n = tally(e);
  const home = manageHome(k, e);
  const owner = useManageOwner(k, e, "prepare");
  const live = m !== "cancelled";
  return (
    <section className="ev-overview" data-phase={live ? "before" : "cancelled"}>
      {live ? null : (
        <Panel>
          <Restore {...props} />
        </Panel>
      )}
      <Review k={k} e={e} />
      {live ? k.renderSlot("events.next", owner) : null}
      <Panel title={t("Sign-Up", { $ctx: "Heading: sign-up section, shown while nobody has signed up" })}>
        <div className="ev-ov-sum">
          <p>
            {e.going.size ? (
              <b className="ev-going">{t("{n} signed up", { n: e.going.size })}</b>
            ) : n.pending ? null : (
              <span className="meta">{t("No sign-ups yet")}</span>
            )}
            {e.plan ? <span className="meta">{t("{n} planned", { n: e.plan })}</span> : null}
          </p>
          {n.pending ? (
            <ButtonLink href={`${home}/guests/pending`}>
              {t("Pending approval")} <Count n={n.pending} due />
            </ButtonLink>
          ) : (
            <ButtonLink href={`${home}/guests`}>
              <Users aria-hidden />
              {t("Guests", { $ctx: "Manage page tab: the people who signed up" })}
            </ButtonLink>
          )}
        </div>
      </Panel>
      {live ? <div className="ev-strip">{k.renderSlot("events.strip", materialOwner(owner, props.materials))}</div> : null}
      <Panel>
        <Row icon={<Users aria-hidden />} title={t("Hosts and collaborators")} sub={hostsLine(k, e)} href={`${home}/settings`} />
        <Row
          icon={<Pencil aria-hidden />}
          title={t("Edit event details")}
          sub={t("Cover, time and place, description and agenda")}
          href={withFrom(`/events/${evSlug(k, e)}/edit`, home)}
        />
        <Row
          icon={<Link2 aria-hidden />}
          title={t("Copy Feedback Link")}
          sub={t("Copy the post-event feedback form URL")}
          onClick={run(() => copyFeedbackLink(k, e))}
        />
      </Panel>
      {live ? (
        <Panel>
          <StartEarly {...props} />
          <EndEvent {...props} />
          <States {...props} />
        </Panel>
      ) : null}
    </section>
  );
}

function After(props: PageProps): ReactNode {
  const { k, e, run } = props;
  const { t } = k;
  const owner = useManageOwner(k, e, "recap");
  const n = attendanceCounts(e);
  const came = n.checked + n.walkIn;
  const showCheckin = e.checkin !== "off" || came > 0;
  const stats: (readonly [string, string])[] = [[t("Signed up"), fmt.number(n.approved)]];
  if (showCheckin) {
    stats.push([t("Checked in", { $ctx: "check-in count stat" }), fmt.number(came)]);
    if (n.rate !== null) stats.push([t("Check-in rate"), fmt.number(n.rate, { style: "percent", maximumFractionDigits: 0 })]);
    stats.push([t("Walk-ins", { $ctx: "Post-event number: people who checked in without signing up" }), fmt.number(n.walkIn)]);
  }
  const dump = (): void => {
    const out = exportGuests(t, snapOfKit(k), eventKeyOf(e), k.nameOf);
    if (!out.ok) {
      k.toast(errorText(out.error), true);
      return;
    }
    const saved = k.a.save(out.data.name, out.data.text, "text/csv");
    if (saved) k.open({ kind: "dump", dump: saved });
  };
  return (
    <section className="ev-overview" data-phase="after">
      <Review k={k} e={e} />
      {k.renderSlot("events.next", owner)}
      <dl className="ev-ov-stats">
        {stats.map(([label, v]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {k.renderSlot("events.recap", materialOwner(owner, props.materials))}
      <PostHint k={k} e={e} owner={owner} />
      <Panel title={t("Follow-up", { $ctx: "Post-event manage page card: export the list, copy to run the next one" })}>
        <Row icon={<Download aria-hidden />} title={t("Export Guest List")} sub={t("CSV, made on this device")} onClick={run(dump)} />
        <Row
          icon={<CopyPlus aria-hidden />}
          title={t("Copy for the next one")}
          sub={t("Keeps the topic and place, not the guest list")}
          href={`/events/new/copy/${e.id}`}
        />
        <Row
          icon={<Link2 aria-hidden />}
          title={t("Copy Feedback Link")}
          sub={t("Copy the post-event feedback form URL")}
          onClick={run(() => copyFeedbackLink(k, e))}
        />
      </Panel>
    </section>
  );
}

function hostsLine(k: Kit, e: Ev): string {
  const { t } = k;
  const hosts = e.hosts.map((who) => (who === e.host ? t("{name} (host)", { name: k.nameOf(who) }) : k.nameOf(who)));
  const crew = e.crew.map((who) => t("{name} (recorder)", { name: k.nameOf(who) }));
  return [...hosts, ...crew].join(" · ");
}

function Review({ k, e }: Pick<PageProps, "k" | "e">): ReactNode {
  const { t } = k;
  const r = reviewOf(e);
  if (r === "off" && e.why)
    return (
      <Panel className="ev-review-why">
        <Row icon={<ClipboardList aria-hidden />} tone="danger" title={t("Reason Closed")} sub={<span dir="auto">{e.why}</span>} />
      </Panel>
    );
  if (r !== "no") return null;
  return (
    <Panel className="ev-review-why">
      <Row
        icon={<ClipboardList aria-hidden />}
        tone="danger"
        title={e.why ? t("Reason for declining") : REVIEW(t).no}
        sub={e.why ? <span dir="auto">{e.why}</span> : undefined}
        action={
          <ButtonLink href={`/events/new/copy/${evSlug(k, e)}`}>
            <CopyPlus aria-hidden />
            {t("Copy Event", { $ctx: "Button: create a new event based on this one" })}
          </ButtonLink>
        }
      />
    </Panel>
  );
}

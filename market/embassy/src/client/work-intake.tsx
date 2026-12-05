import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import type { EmbassyInvite } from "../model.ts";
import { type Desk, personSegment, resolvePersonSegment, type T } from "./face.ts";
import { pipeline } from "./lib/people.ts";
import { linkLive, stewardsOf } from "./lib/polis.ts";
import { acct, Face, Head, Ico, InviteButton, ScanButton, sinceText, toReview, viaLine, when } from "./parts.tsx";
import { showInvite, terms } from "./sheets.tsx";

const SEP = " · ";

const SOURCES = (t: T): readonly (readonly [string, string])[] => [
  ["", t("All")],
  ["join", t("Application", { $ctx: "Source of joining: applied on their own" })],
  ["link", t("Invite Links", { $ctx: "Title: list of invite links sent out" })],
];

function Admission({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, run, props, closed } = desk;
  if (!c.admit) return null;
  const open = c.admit === "open";
  const pick = (mode: "open" | "manual") => run(() => props.setAdmit(mode));
  const said = (
    <p className="em-quiet">{open ? t("People who apply become residents right away.") : t("A coordinator reviews each application.")}</p>
  );
  if (closed) return <div className="em-admit">{said}</div>;
  return (
    <div className="em-admit">
      <div
        className="em-chips"
        role="radiogroup"
        aria-label={t("How people join", {
          $ctx: "Joining setting: applicants become residents directly, or wait for coordinators to review each one",
        })}
      >
        {/* biome-ignore lint/a11y/useSemanticElements: one of two chips, as 入城's other filters are drawn */}
        <button
          type="button"
          role="radio"
          className={`em-chip${open ? "" : " on"}`}
          aria-checked={!open}
          onClick={open ? pick("manual") : undefined}
        >
          {t("Review Each Request", { $ctx: "Joining method: coordinators review applications one by one" })}
        </button>
        {/* biome-ignore lint/a11y/useSemanticElements: one of two chips, as 入城's other filters are drawn */}
        <button
          type="button"
          role="radio"
          className={`em-chip${open ? " on" : ""}`}
          aria-checked={open}
          onClick={open ? undefined : pick("open")}
        >
          {t("Join Right Away", { $ctx: "Joining method: applicants become residents immediately" })}
        </button>
      </div>
      {said}
    </div>
  );
}

const gateWord = (t: T): string => t("Joining", { $ctx: "Console section: applications, pending visas, invitation links" });

export function Pipeline({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, me, run, open, props, closed } = desk;
  const now = Date.now();
  const src = props.useStore((s) => s.intakeSource);
  const flow = useMemo(() => pipeline(c), [c]);
  const count = (k: string): number => [...flow.review, ...flow.claim].filter((x) => x.source === k).length;
  const review = src ? flow.review.filter((x) => x.source === src) : flow.review;
  const claim = src ? flow.claim.filter((x) => x.source === src) : flow.claim;
  const ended = c.invites.filter((i) => !linkLive(i)).length;
  const inviterOnly = (who: string): boolean => c.inviters.has(who) && !stewardsOf(c).includes(who);
  return (
    <>
      <Head title={gateWord(t)}>
        {closed ? null : (
          <>
            <ScanButton t={t} onClick={() => open({ kind: "scan" })} />
            <InviteButton t={t} onClick={() => open({ kind: "invite" })} />
          </>
        )}
      </Head>
      <Admission desk={desk} />
      <div className="em-tools">
        <span className="em-label">{t("Source")}</span>
        <div className="em-chips">
          {SOURCES(t).map(([k, label]) => (
            <button
              key={k || "all"}
              type="button"
              className={`em-chip${src === k ? " on" : ""}`}
              aria-pressed={src === k}
              onClick={() => props.actions.setIntakeSource(k)}
            >
              {label}
              {k && count(k) ? <i>{count(k)}</i> : null}
            </button>
          ))}
        </div>
      </div>
      <div className="em-lanes">
        <section className="em-lane">
          <h2>
            {toReview(t)}
            {review.length ? <i>{review.length}</i> : null}
            <span className="grow" />
            {flow.review.length && !closed ? (
              <a className="em-b sm" href={`${base}/review`}>
                {t("Review One by One", { $ctx: "Button: go review join applications one by one" })}
              </a>
            ) : null}
          </h2>
          {review.length ? (
            review.map((x) => (
              <a
                key={x.id}
                className="em-k"
                href={`${base}/review/${personSegment(
                  c,
                  names,
                  x.who,
                  review.map((r) => r.who),
                )}`}
              >
                <span className="em-k-top">
                  <Face id={x.who} size={32} />
                  <span className="grow">
                    <b>{names.of(x.who)}</b>
                    <span className="m">{t("Applied {date}", { date: when(x.at) })}</span>
                  </span>
                </span>
                {x.j.note ? <p className="em-why">{x.j.note}</p> : null}
                <span className="em-k-tags" />
              </a>
            ))
          ) : (
            <p className="em-quiet">{t("No new applications")}</p>
          )}
        </section>
        <section className="em-lane">
          <h2>
            {t("To be claimed", { $ctx: "Joining pipeline stage: pending visas and usable invite links that have not been claimed" })}
            {claim.length ? <i>{claim.length}</i> : null}
          </h2>
          {claim.length ? (
            claim.map((x) => (
              <div key={x.id} className="em-k">
                <span className="em-k-top">
                  <span className="em-ico">
                    <Ico name="link" size={18} />
                  </span>
                  <span className="grow">
                    <b>{x.inv.seat ? `@${x.inv.seat.name}` : t("Invite Links", { $ctx: "Title: list of invite links sent out" })}</b>
                    <span className="m">
                      {t("Created by {who}", { who: names.of(x.inv.by) })}
                      {SEP}
                      {when(x.inv.at)} <Unsent pending={x.inv.pending} />
                    </span>
                  </span>
                </span>
                {x.inv.seat?.state === "open" && x.inv.by === me && !closed
                  ? props.renderSlot("embassy.seat", { seat: x.inv.id, name: x.inv.seat.name })
                  : null}
                {inviterOnly(x.inv.by) ? (
                  <span className="em-k-tags">
                    <span className="em-tag on">{t("Inviter")}</span>
                  </span>
                ) : null}
                <span className="em-k-acts">
                  <button type="button" className="em-b sm" onClick={run(() => showInvite({ ...desk, props }, x.inv))}>
                    {t("Link", { $ctx: "Button: view this invitation's link again" })}
                  </button>
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(x.inv))}>
                      {t("Revoke", { $ctx: "Button: withdraw this invitation" })}
                    </button>
                  )}
                </span>
              </div>
            ))
          ) : (
            <p className="em-quiet">{t("No invitations waiting to be claimed")}</p>
          )}
          {ended || c.invites.some((i) => i.seat !== undefined) ? (
            <a className="em-fold" href={`${base}/invites`}>
              {ended ? t("All invitations · {n} ended", { n: ended }) : t("All Invitations")}
              <Ico name="right" size={16} />
            </a>
          ) : null}
        </section>
        <section className="em-lane">
          <h2>
            {t("Settling in", { $ctx: "Joining pipeline stage: new residents within 30 days of joining" })}
            {flow.settle.length ? <i>{flow.settle.length}</i> : null}
          </h2>
          {flow.settle.length ? (
            flow.settle.slice(0, 12).map(({ p }) => (
              <a key={p.id} className="em-k" href={`${base}/people/${personSegment(c, names, p.id)}`}>
                <span className="em-k-top">
                  <Face id={p.id} size={32} />
                  <span className="grow">
                    <b>{names.of(p.id)}</b>
                    <span className="m">{[sinceText(t, p.at, now), viaLine(t, names, p)].filter(Boolean).join(SEP)}</span>
                  </span>
                </span>
              </a>
            ))
          ) : (
            <p className="em-quiet">{t("No new residents")}</p>
          )}
          {flow.settle.length > 12 ? (
            <a className="em-fold" href={`${base}/people`}>
              {t("All Residents")}
              <Ico name="right" size={16} />
            </a>
          ) : null}
        </section>
      </div>
    </>
  );
}

const REASONS = (t: T): string[] => [t("Not enough information"), t("Not a fit for this city"), t("No places left")];

export function Review({ desk, item }: { readonly desk: Desk; readonly item: string }): ReactNode {
  const { c, t, names, base, run, open, props, sheet, closed } = desk;
  const list = useMemo(() => [...c.pending].sort((a, b) => a.at - b.at), [c]);
  const applicants = useMemo(() => list.map((j) => j.by), [list]);
  const pos = useRef(0);
  const resolvedWho = item ? resolvePersonSegment(item, applicants, names) : undefined;
  let idx = list.findIndex((j) => j.id === item || (resolvedWho !== undefined && j.by === resolvedWho));
  if (idx < 0) idx = Math.min(pos.current, list.length - 1);
  pos.current = Math.max(0, idx);
  const j = list[idx] ?? null;
  const next = list[idx + 1] ?? list[0];
  const go = (x: typeof j | undefined): void => {
    if (x && x.id !== j?.id) props.go(`${base}/review/${personSegment(c, names, x.by, applicants)}`);
  };
  const busy = useRef(false);
  const admit = run(async () => {
    if (busy.current || !j) return;
    busy.current = true;
    try {
      await props.admit(j);
    } finally {
      busy.current = false;
    }
  });
  const decline = (): void => {
    if (j) open({ kind: "decline", join: j, reasons: REASONS(t) });
  };
  const heard = useRef<(e: KeyboardEvent) => void>(() => {});
  heard.current = (e) => {
    const target = e.target as Element | null;
    if (!j || sheet || e.metaKey || e.ctrlKey || e.altKey || target?.closest?.("input, textarea, select, [contenteditable]")) return;
    const k = e.key.toLowerCase();
    if (closed && k !== "j") return;
    if (k === "a") {
      e.preventDefault();
      void admit();
    } else if (k === "r") {
      e.preventDefault();
      decline();
    } else if (k === "j") {
      e.preventDefault();
      go(next);
    }
  };
  const { keys } = props;
  useEffect(() => keys((e) => heard.current(e)), [keys]);
  if (!j) return <p className="em-empty">{t("No new applications")}</p>;
  const handle = names.handle?.(j.by);
  return (
    <div className="em-review">
      <header className="em-rhead">
        <b>{t("Review One by One", { $ctx: "Title: review one join application at a time" })}</b>
        <span className="em-sub">
          {t("{i} / {n}", { i: idx + 1, n: list.length, $ctx: "Case-by-case review: which request of how many" })}
        </span>
        <span className="em-pips" aria-hidden="true">
          {list.slice(0, 12).map((x, i) => (
            <i key={x.id} className={i <= idx ? "on" : ""} />
          ))}
        </span>
      </header>
      <div className="em-rbody">
        <section className="em-card em-rmain">
          <div className="em-who-big">
            <Face id={j.by} size={64} />
            <span>
              <b>{names.of(j.by)}</b>
              <span className="mono">{acct(j.by)}</span>
            </span>
          </div>
          {j.note ? <p className="em-why">{j.note}</p> : null}
          <p className="em-quiet">{t("Applied {date}", { date: when(j.at) })}</p>
          {handle ? (
            <a className="em-more" href={`/@${handle}`}>
              <Ico name="globe" size={17} />
              {t("View Garden")}
            </a>
          ) : null}
        </section>
        <aside className="em-card em-rside">
          <h3>{t("Context", { $ctx: "Case-by-case review, right column: the items to look at when deciding on admission" })}</h3>
          <p className="em-quiet">{t("No residents know this person")}</p>
        </aside>
      </div>
      <footer className="em-rfoot">
        {closed ? (
          <p className="em-quiet em-closed">{t("This city has closed. Nothing here can be changed.")}</p>
        ) : (
          <>
            <button type="button" className="em-b primary big" onClick={admit}>
              <Ico name="check" size={18} />
              {t("Admit", { $ctx: "Button: admit this person" })}
              <kbd>A</kbd>
            </button>
            <button type="button" className="em-b ghost big" onClick={decline}>
              {t("Decline", { $ctx: "Button: do not let this person in" })}
              <kbd>R</kbd>
            </button>
            <button type="button" className="em-b ghost big" onClick={() => open({ kind: "pick", for: "rekey", join: j })}>
              {t("Change Identity", {
                $ctx: "Button: the applicant is a resident of this city who lost their old identity; move them to this new identity",
              })}
            </button>
          </>
        )}
        <span className="grow" />
        {list.length > 1 ? (
          <button type="button" className="em-b ghost big" onClick={() => go(next)}>
            {t("Skip", { $ctx: "Button: set this request aside and look at the next one" })}
            <kbd>J</kbd>
          </button>
        ) : null}
        {closed ? null : <span className="em-to">{t("Sent to this city · public")}</span>}
      </footer>
    </div>
  );
}

export function Invites({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, open, closed } = desk;
  const links = c.invites.filter((i) => i.seat === undefined);
  const seats = c.invites.filter((i) => i.seat !== undefined && !i.revoked).sort((a, b) => b.at - a.at);
  return (
    <>
      <Head title={t("All Invitations")}>{closed ? null : <InviteButton t={t} onClick={() => open({ kind: "invite" })} />}</Head>
      {seats.length ? <Seats desk={desk} seats={seats} /> : null}
      <Links desk={desk} links={links} />
    </>
  );
}

const seatLine = (t: T, names: Desk["names"], inv: EmbassyInvite): string => {
  const seat = inv.seat;
  if (seat?.state === "claimed")
    return seat.claimer ? t("Claimed by {name}", { name: names.of(seat.claimer) }) : t("Claimed", { $ctx: "Reserved visa status" });
  if (seat?.state === "expired") return t("Expired", { $ctx: "Reserved visa status: it ran out unclaimed" });
  return t("Waiting to be claimed", { $ctx: "Reserved visa status" });
};

function Seats({ desk, seats }: { readonly desk: Desk; readonly seats: readonly EmbassyInvite[] }): ReactNode {
  const { t, names, me, run, props, closed } = desk;
  return (
    <>
      <h3 className="em-sec-h">{t("Reserved Visas")}</h3>
      <div className="em-card em-flush">
        <ul className="em-rows em-pad">
          {seats.map((inv) => {
            const open = inv.seat?.state === "open";
            const mine = inv.by === me;
            return (
              <li key={inv.id} className={open ? "" : "done"}>
                <span className="em-ico">
                  <Ico name="link" size={19} />
                </span>
                <span className="grow">
                  <b>{`@${inv.seat?.name ?? ""}`}</b>
                  <span className="m">
                    {seatLine(t, names, inv)}
                    {SEP}
                    {t("{date} · created by {who}", { date: when(inv.at), who: names.of(inv.by) })} <Unsent pending={inv.pending} />
                  </span>
                  {open && mine && !closed ? props.renderSlot("embassy.seat", { seat: inv.id, name: inv.seat?.name ?? "" }) : null}
                </span>
                {open ? (
                  <button type="button" className="em-b sm" onClick={run(() => showInvite(desk, inv))}>
                    {t("Link", { $ctx: "Button: view this invitation's link again" })}
                  </button>
                ) : null}
                {mine && !closed && inv.seat?.state !== "claimed" ? (
                  <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(inv))}>
                    {t("Revoke", { $ctx: "Button: withdraw this invitation" })}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

function Links({ desk, links }: { readonly desk: Desk; readonly links: readonly EmbassyInvite[] }): ReactNode {
  const { t, names, run, props, closed } = desk;
  const live = links.filter((i) => linkLive(i)).sort((a, b) => b.at - a.at);
  const done = links.filter((i) => !linkLive(i)).sort((a, b) => b.at - a.at);
  const row = (inv: EmbassyInvite): ReactNode => {
    const on = linkLive(inv);
    return (
      <li key={inv.id} className={on ? "" : "done"}>
        <span className="em-ico">
          <Ico name="link" size={19} />
        </span>
        <span className="grow">
          <b>{t("{date} · created by {who}", { date: when(inv.at), who: names.of(inv.by) })}</b>
          <span className="m">
            {terms(t, inv)} <Unsent pending={inv.pending} />
          </span>
          {inv.used.length ? (
            <span className="m">
              {fmt.list(inv.used.slice(0, 6).map((who) => names.of(who)))}
              {inv.used.length > 6 ? " …" : ""}
            </span>
          ) : null}
        </span>
        {inv.revoked ? null : (
          <button type="button" className="em-b sm" onClick={run(() => showInvite(desk, inv))}>
            {t("Link", { $ctx: "Button: view this invitation's link again" })}
          </button>
        )}
        {on && !closed ? (
          <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(inv))}>
            {t("Revoke", { $ctx: "Button: withdraw this invitation" })}
          </button>
        ) : null}
      </li>
    );
  };
  return (
    <>
      {live.length ? (
        <div className="em-card em-flush">
          <ul className="em-rows em-pad">{live.map(row)}</ul>
        </div>
      ) : (
        <p className="em-empty">{t("No active invite links")}</p>
      )}
      {done.length ? (
        <>
          <h3 className="em-sec-h">{t("{n} used or revoked", { n: done.length })}</h3>
          <div className="em-card em-flush">
            <ul className="em-rows em-pad">{done.map(row)}</ul>
          </div>
        </>
      ) : null}
    </>
  );
}

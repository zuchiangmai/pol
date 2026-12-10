import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useMemo } from "react";
import type { EmbassyCity } from "../model.ts";
import { APPROVE_DAYS, motionsOf, need, stewardsOf, votersOf } from "../polis.ts";
import { Card, daysLeft, Face, Head, Ico, logText, motionTitle, when } from "./parts.tsx";
import { Facts } from "./sheets.tsx";
import { type Desk, personSegment, type T } from "./types.ts";
import { undecided } from "./work.tsx";

const SEP = " · ";

export function Motions({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, me, open, props, closed } = desk;
  const now = Date.now();
  const motions = motionsOf(c, now);
  const voters = votersOf(c);
  const n = voters.length;
  const log = props.useEmbassy((s) => s.log);
  const past = useMemo(
    () => log.filter((e) => e.kind === "coord" && !e.pending && !e.approve && e.type === "polis/coord").slice(0, 6),
    [log],
  );
  return (
    <>
      <Head
        title={t("Motions", { $ctx: "Deliberation section: appointments and removals still waiting for votes" })}
        serif
        sub={t("{n} coordinators · new motions need {k} votes", { n, k: need(n) })}
      >
        {closed ? null : (
          <button type="button" className="em-b primary" onClick={() => open({ kind: "pick", for: "nominate" })}>
            <Ico name="plus" size={18} />
            {t("Nominate a Coordinator")}
          </button>
        )}
      </Head>
      {motions.length ? (
        <div className="em-motions">
          {motions.map((m) => {
            const voted = m.votes.has(me);
            return (
              <section key={m.id} className={`em-card em-motion${voted ? "" : " mine"}`}>
                <div className="em-mtop">
                  <span className="em-tag light">{t("Vote", { $ctx: "Motion method: needs half of the coordinators to agree" })}</span>
                  {voted ? null : <span className="em-tag seal">{t("Needs your vote")}</span>}
                  <span className="grow" />
                  <span className="em-sub">{t("{days} days left", { days: daysLeft(m.until, now) })}</span>
                </div>
                <div className="em-mhead">
                  <Face id={m.who} size={48} />
                  <span className="grow">
                    <b className="em-serif">{motionTitle(t, names, m)}</b>
                    <span className="m">{t("Proposed by {who} · {date}", { who: names.of(m.by), date: when(m.at) })}</span>
                  </span>
                </div>
                {m.why ? (
                  <p className="em-why" dir="auto">
                    {m.why}
                  </p>
                ) : null}
                <Facts t={t} names={names} c={c} who={m.who} />
                <div className="em-voters">
                  {voters.map((w) => (
                    <span key={w} className={`em-voter${m.votes.has(w) ? " yes" : ""}`}>
                      <Face id={w} size={24} />
                      {w === me
                        ? t("You", { $ctx: "Person on a motion who has not yet voted: the coordinator viewing the page" })
                        : names.of(w)}
                      {SEP}
                      {m.votes.has(w) ? t("Agreed") : t("Not voted yet")}
                    </span>
                  ))}
                  <span className="grow" />
                  {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: the pips are read out as the count they draw */}
                  <span className="em-pips" aria-label={t("{have} of {need} votes", { have: m.votes.size, need: m.need })}>
                    {Array.from({ length: m.need }, (_, i) => i + 1).map((n) => (
                      <i key={n} className={n <= m.votes.size ? "on" : ""} />
                    ))}
                    <b>
                      {m.votes.size} / {m.need}
                    </b>
                  </span>
                </div>
                <div className="em-mfoot">
                  <span className="em-sub">
                    {voted ? t("Not voted yet: {who}", { who: fmt.list(undecided(t, names, c, m, me)) || "—" }) : ""}
                  </span>
                  <span className="grow" />
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={() => open({ kind: "object", motion: m })}>
                      {t("Object…")}
                    </button>
                  )}
                  {voted ? (
                    <span className="em-tag light">{t("Agreed")}</span>
                  ) : closed ? null : (
                    <button type="button" className="em-b sm primary" onClick={() => open({ kind: "approve", motion: m })}>
                      <Ico name="shield" size={16} />
                      {t("Agree…", { $ctx: "Button: open the confirmation page to agree to this motion" })}
                    </button>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      ) : (
        <p className="em-empty">{t("No open motions")}</p>
      )}
      {past.length ? (
        <Card
          className="em-past"
          title={t("Recent Appointments and Removals")}
          right={
            <a className="em-more" href={`${base}/log`}>
              {t("City Log", { $ctx: "Console section: signed actions in this city, ordered by time" })}
            </a>
          }
        >
          <ul className="em-rows">
            {past.map((e) => (
              <li key={e.id}>
                <Face id={e.by} size={28} />
                <span className="grow">
                  <b>{names.of(e.by)}</b>
                  <span className="m">
                    {logText(t, names, e)}
                    {SEP}
                    {fmt.ago(e.at)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}

export function Coords({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, me, open, closed } = desk;
  const all = stewardsOf(c);
  const n = votersOf(c).length;
  const motions = motionsOf(c, Date.now());
  const since = (who: string) => (c.coordLog.get(who) ?? []).filter((x) => x.on).pop();
  return (
    <>
      <Head title={t("Coordinator")} serif sub={t("{n} · {k} votes to appoint or remove", { n: all.length, k: need(n) })}>
        {closed ? null : (
          <button type="button" className="em-b primary" onClick={() => open({ kind: "pick", for: "nominate" })}>
            <Ico name="plus" size={18} />
            {t("Nominate a Coordinator")}
          </button>
        )}
      </Head>
      <Card className="em-flush">
        <ul className="em-rows em-pad">
          {all.map((who) => {
            const x = since(who);
            const out = motions.find((m) => m.kind === "coord" && !m.on && m.who === who);
            return (
              <li key={who}>
                <Face id={who} size={36} />
                <a className="grow em-plain" href={`${base}/people/${personSegment(c, names, who)}`}>
                  <b>
                    {names.of(who)}
                    {who === me ? <i className="em-tag light">{t("You")}</i> : null}
                  </b>
                  <span className="m">{x ? t("Appointed by {who} · since {date}", { who: names.of(x.by), date: when(x.at) }) : ""}</span>
                </a>
                {out ? (
                  <a className="em-tag seal" href={`${base}/council`}>
                    {t("Stepping down · vote open")}
                  </a>
                ) : all.length > 1 && !closed ? (
                  <button type="button" className="em-b sm ghost" onClick={() => open({ kind: "remove", who })}>
                    {t("Step Down", {
                      $ctx: "Button: have this coordinator step down; your own row takes effect at once, another person's row is a proposal or agreement that needs half of the coordinators",
                    })}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      </Card>
      <p className="em-quiet">
        <a className="em-more" href={`${base}/charter`}>
          <Ico name="charter" size={16} />
          {t("Charter")}
        </a>
      </p>
    </>
  );
}

type Tier = "half" | "one" | "self" | "all";
function charterOf(t: T, c: EmbassyCity): readonly { readonly tier: Tier; readonly title: string; readonly text: string }[] {
  const n = votersOf(c).length;
  const k = need(n);
  return [
    {
      tier: "half",
      title: t("Threshold", { $ctx: "City rule: how many votes appointing or removing a coordinator takes" }),
      text: t(
        "Appointing or removing a coordinator requires half of the current coordinators plus one (rounded down). With {n, plural, one {# coordinator} other {# coordinators}}, {k, plural, one {# vote is} other {# votes are}} required.",
        { n, k },
      ),
    },
    {
      tier: "half",
      title: t("Time Limit", { $ctx: "City rule: how long a motion stays open before it expires" }),
      text: t(
        "A motion that doesn’t reach the threshold within {days} days expires. Motions about the same matter are merged, and a later one counts as approval.",
        { days: APPROVE_DAYS },
      ),
    },
    {
      tier: "one",
      title: t("Day-to-Day Matters", { $ctx: "City rule: which matters count with a single coordinator's signature" }),
      text: t("Admit residents; issue invitations; appoint and remove inviters and curators."),
    },
    {
      tier: "self",
      title: t("Stepping Down", { $ctx: "City rule" }),
      text: t(
        "Anyone can step down from their own role, effective at once. When the last coordinator steps down, the city has no coordinator until the city appoints one again. No one can appoint themselves.",
      ),
    },
    {
      tier: "all",
      title: t("Appointments", { $ctx: "City rule: what an appointed person must satisfy" }),
      text: t("Coordinators, curators and inviters must be residents of this city. Leaving the city ends all of a person’s roles."),
    },
    {
      tier: "all",
      title: t("Invitations", { $ctx: "City rule: the limit on invitation links" }),
      text: t("Each invitation admits one person and never expires. Only the person who issued it can revoke it."),
    },
    {
      tier: "all",
      title: t("City", { $ctx: "City rule: the city's operator" }),
      text: t(
        "Operators holding the city’s key can admit, appoint, or remove anyone at any time. These records are signed as the city and visible to everyone.",
      ),
    },
  ];
}

export function Charter({ c, t }: { readonly c: EmbassyCity; readonly t: T }): ReactNode {
  const list = charterOf(t, c);
  const tier: Readonly<Record<Tier, string>> = {
    half: t("Half must agree", { $ctx: "City rule marker: needs half of the coordinators to agree" }),
    one: t("One coordinator decides"),
    self: t("Self", { $ctx: "City rule marker: decided by the person themselves" }),
    all: t("General", { $ctx: "City rule marker: applies to everyone" }),
  };
  return (
    <article className="em-charter">
      <header>
        <span className="em-tag light">{t("Visible to the whole city")}</span>
        <h2 className="em-serif">{t("{city} · Charter", { city: c.name })}</h2>
      </header>
      {list.map((x, i) => (
        <section key={x.title} className="em-art">
          <h3 className="em-serif">{t("Article {n}", { n: i + 1, $ctx: "City rule number" })}</h3>
          <div>
            <b>
              {x.title}
              <i className={`em-tier ${x.tier}`}>{tier[x.tier]}</i>
            </b>
            <p>{x.text}</p>
          </div>
        </section>
      ))}
    </article>
  );
}

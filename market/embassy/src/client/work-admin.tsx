import { iconTypeOf } from "@pol/contract/logo";
import { homeTitle } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useMemo, useState } from "react";
import type { EmbassyCity } from "../model.ts";
import { type Desk, personSegment } from "./face.ts";
import { DAY, grants } from "./lib/people.ts";
import { Card, CityMark, Editable, Face, Head, Ico, KINDS, logText, when } from "./parts.tsx";

export function Grants({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, base, run, open, props, closed } = desk;
  const g = useMemo(() => grants(c), [c]);
  const since = (x: { readonly by: string; readonly at: number }): string =>
    x.by ? t("Appointed by {who} · since {date}", { who: names.of(x.by), date: when(x.at) }) : t("Since {date}", { date: when(x.at) });
  const dismiss = (who: string, kind: "curator" | "inviter") => run(() => props.appoint(who, kind, false));
  const off = (): string =>
    t("Step Down", { $ctx: "Button: on a curator or inviter row, step this person down; a single coordinator can decide" });
  return (
    <>
      <Head
        title={t("Appointments", { $ctx: "Console section: appointing and stepping down inviters and curators" })}
        sub={<span className="em-tag on">{t("One coordinator decides")}</span>}
      >
        <a className="em-more" href={`${base}/coords`}>
          <Ico name="shield" size={16} />
          {t("Coordinators are appointed in the Council.")}
        </a>
      </Head>
      <div className="em-grants">
        <Card
          className="em-grant"
          title={
            <>
              {t("Inviter")}
              <span className="em-caps">
                <i>{t("Create invite links")}</i>
                <i>{t("Revoke their own")}</i>
              </span>
            </>
          }
          right={
            closed ? null : (
              <button type="button" className="em-b sm primary" onClick={() => open({ kind: "pick", for: "inviter" })}>
                <Ico name="plus" size={16} />
                {t("Appoint an Inviter")}
              </button>
            )
          }
        >
          {g.inviters.length ? (
            <ul className="em-rows">
              {g.inviters.map((x) => (
                <li key={x.who}>
                  <Face id={x.who} size={34} />
                  <a className="grow em-plain" href={`${base}/people/${personSegment(c, names, x.who)}`}>
                    <b>{names.of(x.who)}</b>
                    <span className="m">{since(x)}</span>
                  </a>
                  <span className="em-gstat">
                    <b>{x.brought}</b>
                    <span>
                      {t("Joined through them", { $ctx: "Authorization page count: people who joined through this inviter's invitations" })}
                    </span>
                  </span>
                  <span className="em-gstat">
                    <b>{x.live}</b>
                    <span>{t("Active Links")}</span>
                  </span>
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={dismiss(x.who, "inviter")}>
                      {off()}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("No inviters yet")}</p>
          )}
        </Card>
        <Card
          className="em-grant"
          title={
            <>
              {t("Curator")}
              <span className="em-caps">
                <i>{t("Review This City’s Events")}</i>
                <i>{t("City Calendar")}</i>
                <i>{t("Usual places")}</i>
              </span>
            </>
          }
          right={
            closed ? null : (
              <button type="button" className="em-b sm primary" onClick={() => open({ kind: "pick", for: "curator" })}>
                <Ico name="plus" size={16} />
                {t("Appoint a Curator")}
              </button>
            )
          }
        >
          {g.curators.length ? (
            <ul className="em-rows">
              {g.curators.map((x) => (
                <li key={x.who}>
                  <Face id={x.who} size={34} />
                  <a className="grow em-plain" href={`${base}/people/${personSegment(c, names, x.who)}`}>
                    <b>{names.of(x.who)}</b>
                    <span className="m">{since(x)}</span>
                  </a>
                  <span className="em-gstat">
                    <b>{x.reviewed}</b>
                    <span>{t("Reviewed in the last 30 days")}</span>
                  </span>
                  {closed ? null : (
                    <button type="button" className="em-b sm ghost" onClick={dismiss(x.who, "curator")}>
                      {off()}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("No curators yet")}</p>
          )}
        </Card>
      </div>
    </>
  );
}

export function Profile({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, open, props, closed } = desk;
  const { origin } = props;
  const site = useMemo(() => origin(), [origin]);
  const save =
    (key: "name" | "tagline" | "about") =>
    async (value: string): Promise<boolean | string> => {
      if (key === "name" && !value.trim()) return t("Enter a city name.");
      try {
        await props.edit(key, value.trim());
        return true;
      } catch (e) {
        return e instanceof Error ? e.message : String(e);
      }
    };
  return (
    <>
      <Head title={t("City Profile")} />
      <div className="em-set">
        <Card title={t("Appearance")}>
          <div className="em-look">
            {closed ? (
              <span className="em-logo">
                <CityMark c={c} size={88} />
              </span>
            ) : (
              <button type="button" className="em-logo" aria-label={t("City logo")} onClick={() => open({ kind: "logo" })}>
                <CityMark c={c} size={88} />
              </button>
            )}
            {closed ? (
              <div className="grow">
                <h2 className="em-cname">{c.name}</h2>
                {c.tagline ? <p className="em-tagline">{c.tagline}</p> : null}
                {c.about ? <p className="em-about">{c.about}</p> : null}
                <p className="em-quiet">
                  {t("Founded {date} · {n, plural, one {# resident} other {# residents}}", { date: when(c.at), n: c.members.size })}
                </p>
              </div>
            ) : (
              <div className="grow">
                <Editable as="h2" className="em-cname" value={c.name} onSave={save("name")} ph={t("City name")} max={40} t={t} />
                <Editable as="p" className="em-tagline" value={c.tagline} onSave={save("tagline")} ph={t("City tagline")} max={60} t={t} />
                <Editable
                  as="p"
                  className="em-about"
                  value={c.about}
                  onSave={save("about")}
                  ph={t("City description")}
                  max={200}
                  multi
                  t={t}
                />
                <p className="em-quiet">
                  {t("Founded {date} · {n, plural, one {# resident} other {# residents}}", { date: when(c.at), n: c.members.size })}
                </p>
              </div>
            )}
          </div>
        </Card>
        <Card title={t("Address and Listing")}>
          <ul className="em-rows">
            <li>
              <span className="grow">
                <b>
                  {t("List this city publicly", { $ctx: "City setting: listed at the server's front door so anyone can visit and apply" })}
                </b>
                <span className="em-say">
                  {c.open
                    ? t("Listed on the server’s front page. Search engines can index it.")
                    : t("Not listed on the server’s front page. Search engines won’t index it.")}
                </span>
              </span>
              <span className={`em-tag${c.open ? " on" : ""}`}>
                {c.open
                  ? t("Public", { $ctx: "Front door status: listed publicly" })
                  : t("Not public", { $ctx: "Front door status: not listed publicly" })}
              </span>
              {closed ? null : (
                <button type="button" className="em-b sm" onClick={() => open({ kind: "listing", on: !c.open })}>
                  {c.open
                    ? t("Stop Listing", { $ctx: "Button: stop listing this city publicly" })
                    : t("List Publicly", { $ctx: "Button: list this city publicly" })}
                </button>
              )}
            </li>
          </ul>
        </Card>
        <Preview c={c} t={t} site={site} />
        <Closing desk={desk} />
      </div>
    </>
  );
}

function Closing({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, run, props } = desk;
  const [sure, setSure] = useState(false);
  const open = c.closed === 0;
  const press = run(async () => {
    if (open && !sure) return setSure(true);
    await props.setClosed(open);
    setSure(false);
  });
  return (
    <Card className="em-closing">
      <ul className="em-rows">
        <li>
          <span className="grow">
            <b>{open ? t("Close This City") : t("Closed {date}", { date: when(c.closed) })}</b>
            <span className="em-say">
              {open
                ? t("Once closed, the city can be viewed but not changed. Its data stays on everyone’s devices.")
                : t("This city is closed and can only be viewed.")}
            </span>
          </span>
          <button type="button" className="em-b sm" onClick={() => void press()}>
            {!open ? t("Reopen This City") : sure ? t("Select again to close {name}", { name: c.name }) : t("Close This City…")}
          </button>
        </li>
      </ul>
    </Card>
  );
}

const POL_ICON = "/icon-192.png";

function Preview({ c, t, site }: { readonly c: EmbassyCity; readonly t: Desk["t"]; readonly site: string }): ReactNode {
  const icon = useMemo(() => (iconTypeOf(c.logo) === undefined ? POL_ICON : c.logo), [c.logo]);
  return (
    <Card className="em-serp-card" title={t("Search Result Preview")}>
      {c.open ? (
        <>
          <div className="em-serp">
            <div className="em-serp-site">
              <img className="em-serp-icon" src={icon} width={26} height={26} alt="" draggable={false} />
              <span>
                <b>{c.name}</b>
                <i>{site}</i>
              </span>
            </div>
            <div className="em-serp-title">{homeTitle(c.name, c.tagline)}</div>
            {c.about ? (
              <div className="em-serp-desc">{c.about}</div>
            ) : (
              <div className="em-serp-desc none">{t("No city description yet, so the search result shows no description.")}</div>
            )}
          </div>
          <p className="em-quiet em-serp-note">
            {t(
              "Taken from the city name, tagline and description. Search engines take days to weeks to update, and they decide what is shown.",
            )}
          </p>
        </>
      ) : (
        <p className="em-quiet">{t("This city isn’t public, so search engines won’t index it.")}</p>
      )}
    </Card>
  );
}

export function Log({ desk }: { readonly desk: Desk }): ReactNode {
  const { t, names, props } = desk;
  const kind = props.useStore((s) => s.logKind);
  const q = props.useStore((s) => s.logQuery);
  const limit = props.useStore((s) => s.logLimit);
  const all = props.useEmbassy((s) => s.log);
  const needle = q.trim().toLowerCase();
  const shown = all
    .filter((e) => !kind || e.kind === kind)
    .filter((e) => !needle || names.of(e.by).toLowerCase().includes(needle) || logText(t, names, e).toLowerCase().includes(needle));
  const kinds = KINDS(t);
  const label = Object.fromEntries(kinds);
  const today = new Date().toDateString();
  const yesterday = new Date(Date.now() - DAY).toDateString();
  const day = (at: number): string => {
    const d = new Date(at).toDateString();
    return d === today ? t("Today") : d === yesterday ? t("Yesterday") : fmt.date(at);
  };
  const out: ReactNode[] = [];
  let last = "";
  for (const e of shown.slice(0, limit)) {
    const d = day(e.at);
    if (d !== last) {
      out.push(
        <li key={`d${e.id}`} className="em-day">
          {d}
        </li>,
      );
      last = d;
    }
    out.push(
      <li key={e.id}>
        <div className="em-logrow">
          <span className="em-time">{new Date(e.at).toTimeString().slice(0, 5)}</span>
          <span className="em-what">
            <Face id={e.by} size={26} />
            <span>
              <b>{names.of(e.by)}</b> {logText(t, names, e)}
            </span>
          </span>
          <span className="em-tag">{label[e.kind]}</span>
          <span className="em-seal" title={t("Signature verified")}>
            <Ico name="seal" size={18} />
          </span>
        </div>
      </li>,
    );
  }
  return (
    <>
      <Head title={t("City Log", { $ctx: "Console section: signed actions in this city, ordered by time" })} sub={fmt.number(all.length)} />
      <div className="em-tools">
        <label className="em-search">
          <Ico name="search" size={18} />
          <input
            type="search"
            value={q}
            onChange={(e) => props.actions.setLogQuery(e.target.value)}
            placeholder={t("Search people or actions")}
            aria-label={t("Search people or actions")}
          />
        </label>
        <div className="em-chips">
          {kinds.map(([k, l]) => (
            <button
              key={k || "all"}
              type="button"
              className={`em-chip${kind === k ? " on" : ""}`}
              aria-pressed={kind === k}
              onClick={() => props.actions.setLogKind(k)}
            >
              {l}
            </button>
          ))}
        </div>
      </div>
      {shown.length ? (
        <div className="em-card em-flush">
          <ul className="em-log">{out}</ul>
        </div>
      ) : (
        <p className="em-empty">{t("No records yet")}</p>
      )}
      {shown.length > limit ? (
        <button type="button" className="em-fold" onClick={() => props.actions.moreLog()}>
          {t("Show {n} more", { n: Math.min(200, shown.length - limit) })}
          <Ico name="down" size={16} />
        </button>
      ) : null}
    </>
  );
}

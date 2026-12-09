import { fmt } from "@pol/ui/helpers";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useState } from "react";
import { inferSolaKind, KINDS, type SolaBind } from "../model.ts";
import type { Group } from "../pull.ts";
import { bindOf, Mark, picksOf, reviews, ruleOf, statusAt, statusOf, useRun } from "./common.tsx";
import { placeKey } from "./lib/ev.ts";
import type { SolaFace, SolaProps } from "./page.tsx";
import "./sola.css";
import "./auto.css";

const KIND = (k: string): string => k.charAt(0).toUpperCase() + k.slice(1);

const venueName = (
  id: string,
  venues: readonly { readonly id: string; readonly name: string }[] | null,
  names: Readonly<Record<string, string>>,
  t: SolaProps["t"],
): string => (id ? (venues || []).find((v) => v.id === id)?.name || names[id] || id : t("Name only, no venue"));

export function useGroup(group: SolaFace["group"], b: SolaBind | null): Group | null | undefined {
  const [got, setGot] = useState<Group | null | undefined>(undefined);
  const id = b?.group.id;
  useEffect(() => {
    let live = true;
    if (id !== undefined)
      group(id).then(
        (g) => {
          if (live) setGot(g);
        },
        () => {
          if (live) setGot(null);
        },
      );
    return () => {
      live = false;
    };
  }, [group, id]);
  return got;
}

export interface NewOwner {
  readonly scope?: string;
  readonly review?: boolean;
}

export function NewLine({ sub, scope, review, useLayer, t }: SolaProps & NewOwner): ReactNode {
  const b = useLayer((l) => bindOf(l, sub));
  const r = useLayer((l) => ruleOf(l, sub));
  if (!b || scope !== "public") return null;
  if (r.policy === "off") return null;
  const text =
    r.policy === "pick"
      ? t("Also posted to Social Layer if a curator picks it · {group}", { group: b.group.nickname, $key: true })
      : review
        ? t("Also posted to Social Layer once approved · {group}", { group: b.group.nickname, $key: true })
        : t("Also posted to Social Layer · {group}", { group: b.group.nickname, $key: true });
  return <p className="sl-new">{text}</p>;
}

export interface CityOwner {
  readonly city: string;
}

export function ReviewRows({ sub, city, useLayer, useCity, group, pick, retry, toast, t }: SolaProps & CityOwner): ReactNode {
  const l = useLayer((x) => x);
  const closed = useCity((c) => c.closed !== undefined);
  const [run, busy] = useRun(toast);
  const e = l.events.get(sub);
  const b = bindOf(l, city);
  const venues = useGroup(group, b)?.venues ?? null;
  if (!e || !b || e.src || e.scope !== "public" || e.polis !== city || !reviews(l, city)) return null;
  const r = ruleOf(l, city);
  const p = picksOf(l, e);
  const s = statusOf(l, e, t);
  const hostOff = p.host === false;
  const cityOn = p.city ?? r.policy === "auto";
  const on = !hostOff && cityOn && r.policy !== "off";
  const venue = p.venue ?? (r.venues[placeKey(e.place)] || "");
  const autoKind = inferSolaKind(e.title, e.tags ?? []);
  const fallbackKind = r.kind && r.kind !== "other" ? r.kind : "";
  const resolvedKind = p.kind || autoKind || fallbackKind;
  const kindValue = p.kind ?? "";
  const autoLabel = autoKind || fallbackKind ? `${t("Automatic")} (${KIND(autoKind || fallbackKind)})` : t("Automatic");
  const keep = { ...(p.venue != null ? { venue: p.venue } : {}), ...(p.kind != null ? { kind: p.kind } : {}) };
  const set = (extra: { venue?: string; kind?: string }) => run(() => pick(e, cityOn, { ...keep, ...extra }));
  const again = (novenue?: boolean) => async (): Promise<void> => {
    await retry(e, novenue);
    toast(t("Resubmitted"));
  };
  const tag = hostOff ? (
    <i className="cu-tag">{t("Host opted out")}</i>
  ) : s && !["wait", "cityoff", "hostoff"].includes(s.key) ? (
    <i className={`cu-tag ${s.cls}`}>{s.label}</i>
  ) : null;
  if (closed)
    return (
      <ReviewShown
        group={b.group.nickname}
        tag={tag}
        venue={on ? venueName(venue, venues, r.names, t) : ""}
        kind={on ? (resolvedKind ? KIND(resolvedKind) : t("Automatic")) : ""}
        t={t}
      />
    );
  return (
    <div className="sl-review">
      <dl className="cu-dl sl-dl">
        <dt>{t("Also post to")}</dt>
        <dd className="cu-inline">
          <Switch
            className="sl-switch"
            aria-label={t("Also post to Social Layer")}
            checked={on}
            disabled={busy || hostOff || r.policy === "off"}
            onCheckedChange={() => void run(() => pick(e, !cityOn, keep))()}
          />
          <span>Social Layer · {b.group.nickname}</span>
          {tag}
        </dd>
        {s?.key === "failed" ? (
          <>
            <dt>{t("Couldn’t send.")}</dt>
            <dd className="cu-inline">
              <span dir="auto">{s.why}</span>
              {venue ? (
                <button type="button" className="cu-b sm" disabled={busy} onClick={run(again(true))}>
                  {t("Post Without Venue")}
                </button>
              ) : null}
              <button type="button" className="cu-b sm ghost" disabled={busy} onClick={run(again())}>
                {t("Try Again")}
              </button>
            </dd>
          </>
        ) : null}
        {on ? (
          <>
            <dt>{t("Social Layer venue")}</dt>
            <dd>
              <select
                className="sl-select"
                aria-label={t("Venue on Social Layer")}
                value={venue}
                disabled={busy}
                onChange={(ev) => set({ venue: ev.target.value })()}
              >
                <option value="">{t("Name only, no venue")}</option>
                {venue && !(venues || []).some((v) => v.id === venue) ? <option value={venue}>{r.names[venue] || venue}</option> : null}
                {(venues || []).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </dd>
            <dt>{t("Type")}</dt>
            <dd>
              <select
                className="sl-select"
                aria-label={t("Type on Social Layer")}
                value={kindValue}
                disabled={busy}
                onChange={(ev) => set({ kind: ev.target.value })()}
              >
                <option value="">{autoLabel}</option>
                {KINDS.map((k) => (
                  <option key={k} value={k}>
                    {KIND(k)}
                  </option>
                ))}
              </select>
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}

function ReviewShown({
  group,
  tag,
  venue,
  kind,
  t,
}: {
  readonly group: string;
  readonly tag: ReactNode;
  readonly venue: string;
  readonly kind: string;
  readonly t: SolaProps["t"];
}): ReactNode {
  return (
    <div className="sl-review">
      <dl className="cu-dl sl-dl">
        <dt>{t("Also post to")}</dt>
        <dd className="cu-inline">
          <span>Social Layer · {group}</span>
          {tag}
        </dd>
        {kind ? (
          <>
            <dt>{t("Social Layer venue")}</dt>
            <dd dir="auto">{venue}</dd>
            <dt>{t("Type")}</dt>
            <dd>{kind}</dd>
          </>
        ) : null}
      </dl>
      <p className="cu-to">{t("This city has closed. You can no longer change what it posts.")}</p>
    </div>
  );
}

export function RowTag({ sub, useLayer, t }: SolaProps): ReactNode {
  const l = useLayer((x) => x);
  const s = statusOf(l, l.events.get(sub), t);
  if (!s || ["wait", "cityoff"].includes(s.key)) return null;
  return (
    <i className={`cu-tag sl-tag ${s.cls}`}>
      <Mark size={14} />
      {s.label}
    </i>
  );
}

export function PlaceVenue({ sub, city, useLayer, useCity, group, setRule, toast, t }: SolaProps & CityOwner): ReactNode {
  const b = useLayer((l) => bindOf(l, city));
  const closed = useCity((c) => c.closed !== undefined);
  const r = useLayer((l) => ruleOf(l, city));
  const may = useLayer((l) => reviews(l, city));
  const [run, busy] = useRun(toast);
  const venues = useGroup(group, b)?.venues ?? null;
  if (!b || !may) return null;
  const key = placeKey(sub);
  const cur = r.venues[key] || "";
  if (closed) return cur ? <span className="sl-venue">{venueName(cur, venues, r.names, t)}</span> : null;
  const choose = (id: string) =>
    run(async () => {
      const venuesNext: Record<string, string> = { ...r.venues };
      const names: Record<string, string> = { ...r.names };
      if (id) {
        venuesNext[key] = id;
        names[id] = (venues || []).find((v) => v.id === id)?.name || names[id] || "";
      } else delete venuesNext[key];
      await setRule({ id: city }, { venues: venuesNext, names });
    });
  return (
    <select
      className="sl-select sl-venue"
      aria-label={t("Social Layer venue for “{place}”", { place: sub })}
      value={cur}
      disabled={busy}
      onChange={(ev) => choose(ev.target.value)()}
    >
      <option value="">{t("Name only, no venue")}</option>
      {cur && !(venues || []).some((v) => v.id === cur) ? <option value={cur}>{r.names[cur] || cur}</option> : null}
      {(venues || []).map((v) => (
        <option key={v.id} value={v.id}>
          {v.name}
        </option>
      ))}
    </select>
  );
}

export function TodayRows({ sub, useLayer, useNow, useCity, t }: SolaProps): ReactNode {
  const b = useLayer((l) => bindOf(l, sub));
  const closed = useCity((c) => c.closed !== undefined);
  const st = useLayer((l) => statusAt(l, sub));
  const now = useNow((n) => n);
  if (!b || !st) return null;
  const failed = Object.values(st.events).filter((x) => x.state === "failed");
  const href = "/curate/sola";
  return (
    <>
      {st.broken && !closed ? (
        <div className="cu-today slot-row">
          <span className="cu-today-i sl-ti">
            <Mark size={20} />
          </span>
          <span className="grow">
            <b>{t("Social Layer is disconnected")}</b>
            <span className="m">{t("Posting resumes when a coordinator reconnects.")}</span>
          </span>
          <a className="cu-b sm primary" href="/embassy/channels">
            {t("Configure")}
          </a>
        </div>
      ) : null}
      {(!st.broken || closed) && failed.length ? (
        <div className="cu-today slot-row">
          <span className="cu-today-i sl-ti">
            <Mark size={20} />
          </span>
          <span className="grow">
            <b>{t("{n, plural, one {# event} other {# events}} not posted to Social Layer", { n: failed.length })}</b>
            <span className="m">{t("Earliest: {date}", { date: fmt.date(Math.min(...failed.map((x) => x.at || now))) })}</span>
          </span>
          <a className="cu-b sm" href={href}>
            {t("View")}
          </a>
        </div>
      ) : null}
    </>
  );
}
